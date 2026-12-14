import type Database from 'better-sqlite3';
import {
  RiskScopeSchema,
  RiskStateSchema,
  type Clock,
  type RiskScope,
  type RiskState,
} from '@liqora/contracts';

interface RawRiskStateRow {
  scope: string;
  emergency_stop_engaged: number;
  emergency_stop_reason: string | null;
  emergency_stop_at_utc_ms: number | null;
  close_open_positions_on_stop: number;
  daily_realized_pnl: string;
  daily_loss_pct: number;
  daily_trade_count: number;
  daily_window_date_utc: string;
  weekly_realized_pnl: string;
  weekly_loss_pct: number;
  weekly_window_start_utc: string;
  consecutive_losses: number;
  tilt_locked: number;
  tilt_lock_reason: string | null;
  tilt_cooldown_until_utc_ms: number | null;
  updated_utc_ms: number;
}

function formatUtcDate(utcMs: number): string {
  return new Date(utcMs).toISOString().slice(0, 10);
}

function computeIsoWeekStartUtc(utcMs: number): string {
  const date = new Date(utcMs);
  const day = date.getUTCDay();
  const diffToMonday = day === 0 ? -6 : 1 - day;
  const monday = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + diffToMonday),
  );
  return monday.toISOString().slice(0, 10);
}

const PNL_SCALE = 8;
const PNL_SCALE_FACTOR = 10n ** BigInt(PNL_SCALE);

function parseDecimalScaled(value: string): bigint {
  const trimmed = value.trim();
  const match = /^(-)?(\d+)(?:\.(\d+))?$/.exec(trimmed);
  if (!match) {
    return 0n;
  }
  const neg = match[1] === '-';
  const intPart = BigInt(match[2] ?? '0');
  const fracRaw = (match[3] ?? '').slice(0, PNL_SCALE).padEnd(PNL_SCALE, '0');
  const fracPart = BigInt(fracRaw || '0');
  const abs = intPart * PNL_SCALE_FACTOR + fracPart;
  return neg ? -abs : abs;
}

function formatDecimalScaled(scaled: bigint, decimals = 2): string {
  const neg = scaled < 0n;
  const abs = neg ? -scaled : scaled;
  const divisor = 10n ** BigInt(PNL_SCALE - decimals);
  const rounded = abs / divisor;
  const factor = 10n ** BigInt(decimals);
  const intPart = rounded / factor;
  const fracPart = (rounded % factor).toString().padStart(decimals, '0');
  return `${neg && rounded > 0n ? '-' : ''}${intPart.toString()}.${fracPart}`;
}

function mapRiskStateRow(row: RawRiskStateRow): RiskState {
  return RiskStateSchema.parse({
    scope: row.scope,
    emergencyStopEngaged: row.emergency_stop_engaged === 1,
    emergencyStopReason: row.emergency_stop_reason,
    emergencyStopAtUtcMs: row.emergency_stop_at_utc_ms,
    closeOpenPositionsOnStop: row.close_open_positions_on_stop === 1,
    dailyRealizedPnl: row.daily_realized_pnl,
    dailyLossPct: row.daily_loss_pct,
    dailyTradeCount: row.daily_trade_count,
    dailyWindowDateUtc: row.daily_window_date_utc,
    weeklyRealizedPnl: row.weekly_realized_pnl,
    weeklyLossPct: row.weekly_loss_pct,
    weeklyWindowStartUtc: row.weekly_window_start_utc,
    consecutiveLosses: row.consecutive_losses,
    tiltLocked: row.tilt_locked === 1,
    tiltLockReason: row.tilt_lock_reason,
    tiltCooldownUntilUtcMs: row.tilt_cooldown_until_utc_ms,
    updatedUtcMs: row.updated_utc_ms,
  });
}

/**
 * Persisted safety state repository (`risk_state`, `DATABASE.md §6.7`).
 * Guarantees Emergency Stop and Tilt Lock flags survive restarts.
 */
export class RiskStateRepo {
  readonly #sqlite: Database.Database;
  readonly #clock: Clock;

  constructor(sqlite: Database.Database, clock: Clock) {
    this.#sqlite = sqlite;
    this.#clock = clock;
  }

  /**
   * Inserts default `PAPER` and `LIVE` rows only if absent—never resets persisted safety locks.
   */
  ensureDefaults(): { paper: RiskState; live: RiskState } {
    const nowUtcMs = this.#clock.nowUtcMs();
    const dailyDate = formatUtcDate(nowUtcMs);
    const weeklyDate = computeIsoWeekStartUtc(nowUtcMs);

    const insertDefault = this.#sqlite.prepare(`
      INSERT OR IGNORE INTO risk_state (
        scope, emergency_stop_engaged, emergency_stop_reason, emergency_stop_at_utc_ms,
        close_open_positions_on_stop, daily_realized_pnl, daily_loss_pct, daily_trade_count,
        daily_window_date_utc, weekly_realized_pnl, weekly_loss_pct, weekly_window_start_utc,
        consecutive_losses, tilt_locked, tilt_lock_reason, tilt_cooldown_until_utc_ms, updated_utc_ms
      ) VALUES (?, 0, NULL, NULL, 0, '0', 0.0, 0, ?, '0', 0.0, ?, 0, 0, NULL, NULL, ?)
    `);

    const txn = this.#sqlite.transaction(() => {
      insertDefault.run('PAPER', dailyDate, weeklyDate, nowUtcMs);
      insertDefault.run('LIVE', dailyDate, weeklyDate, nowUtcMs);
    });
    txn.immediate();

    return {
      paper: this.get('PAPER'),
      live: this.get('LIVE'),
    };
  }

  get(scope: RiskScope): RiskState {
    const validatedScope = RiskScopeSchema.parse(scope);
    const row = this.#sqlite
      .prepare('SELECT * FROM risk_state WHERE scope = ?')
      .get(validatedScope) as RawRiskStateRow | undefined;
    if (!row) {
      throw new Error(`risk_state row missing for scope=${validatedScope}`);
    }
    return mapRiskStateRow(row);
  }

  getAll(): { paper: RiskState; live: RiskState } {
    return {
      paper: this.get('PAPER'),
      live: this.get('LIVE'),
    };
  }

  engageEmergencyStop(
    scope: RiskScope,
    reason: string,
    options: { closeOpenPositionsOnStop?: boolean } = {},
  ): RiskState {
    const validatedScope = RiskScopeSchema.parse(scope);
    const nowUtcMs = this.#clock.nowUtcMs();
    const closeFlag = options.closeOpenPositionsOnStop === true ? 1 : 0;

    this.#sqlite
      .prepare(
        `UPDATE risk_state
         SET emergency_stop_engaged = 1,
             emergency_stop_reason = ?,
             emergency_stop_at_utc_ms = ?,
             close_open_positions_on_stop = CASE WHEN ? = 1 THEN 1 ELSE close_open_positions_on_stop END,
             updated_utc_ms = ?
         WHERE scope = ?`,
      )
      .run(reason, nowUtcMs, closeFlag, nowUtcMs, validatedScope);

    return this.get(validatedScope);
  }

  disarmEmergencyStop(scope: RiskScope): RiskState {
    const validatedScope = RiskScopeSchema.parse(scope);
    const nowUtcMs = this.#clock.nowUtcMs();

    this.#sqlite
      .prepare(
        `UPDATE risk_state
         SET emergency_stop_engaged = 0,
             emergency_stop_reason = NULL,
             emergency_stop_at_utc_ms = NULL,
             updated_utc_ms = ?
         WHERE scope = ?`,
      )
      .run(nowUtcMs, validatedScope);

    return this.get(validatedScope);
  }

  setTiltLock(
    scope: RiskScope,
    locked: boolean,
    options: {
      reason?: string | null;
      cooldownUntilUtcMs?: number | null;
      consecutiveLosses?: number;
    } = {},
  ): RiskState {
    const validatedScope = RiskScopeSchema.parse(scope);
    const nowUtcMs = this.#clock.nowUtcMs();
    const current = this.get(validatedScope);

    this.#sqlite
      .prepare(
        `UPDATE risk_state
         SET tilt_locked = ?,
             tilt_lock_reason = ?,
             tilt_cooldown_until_utc_ms = ?,
             consecutive_losses = ?,
             updated_utc_ms = ?
         WHERE scope = ?`,
      )
      .run(
        locked ? 1 : 0,
        options.reason ?? null,
        options.cooldownUntilUtcMs ?? null,
        options.consecutiveLosses ?? current.consecutiveLosses,
        nowUtcMs,
        validatedScope,
      );

    return this.get(validatedScope);
  }

  rolloverWindowsIfNeeded(scope: RiskScope, nowUtcMs = this.#clock.nowUtcMs()): RiskState {
    const validatedScope = RiskScopeSchema.parse(scope);
    const current = this.get(validatedScope);
    const currentDaily = formatUtcDate(nowUtcMs);
    const currentWeekly = computeIsoWeekStartUtc(nowUtcMs);

    const dailyChanged = current.dailyWindowDateUtc !== currentDaily;
    const weeklyChanged = current.weeklyWindowStartUtc !== currentWeekly;

    if (!dailyChanged && !weeklyChanged) {
      return current;
    }

    this.#sqlite
      .prepare(
        `UPDATE risk_state
         SET daily_realized_pnl = CASE WHEN ? = 1 THEN '0' ELSE daily_realized_pnl END,
             daily_loss_pct = CASE WHEN ? = 1 THEN 0.0 ELSE daily_loss_pct END,
             daily_trade_count = CASE WHEN ? = 1 THEN 0 ELSE daily_trade_count END,
             daily_window_date_utc = ?,
             weekly_realized_pnl = CASE WHEN ? = 1 THEN '0' ELSE weekly_realized_pnl END,
             weekly_loss_pct = CASE WHEN ? = 1 THEN 0.0 ELSE weekly_loss_pct END,
             weekly_window_start_utc = ?,
             updated_utc_ms = ?
         WHERE scope = ?`,
      )
      .run(
        dailyChanged ? 1 : 0,
        dailyChanged ? 1 : 0,
        dailyChanged ? 1 : 0,
        currentDaily,
        weeklyChanged ? 1 : 0,
        weeklyChanged ? 1 : 0,
        currentWeekly,
        nowUtcMs,
        validatedScope,
      );

    return this.get(validatedScope);
  }

  incrementDailyTradeCount(scope: RiskScope, nowUtcMs = this.#clock.nowUtcMs()): RiskState {
    const rolled = this.rolloverWindowsIfNeeded(scope, nowUtcMs);
    this.#sqlite
      .prepare(
        `UPDATE risk_state
         SET daily_trade_count = ?,
             updated_utc_ms = ?
         WHERE scope = ?`,
      )
      .run(rolled.dailyTradeCount + 1, nowUtcMs, rolled.scope);
    return this.get(rolled.scope);
  }

  recordClosedTradeOutcome(
    scope: RiskScope,
    input: {
      readonly realizedPnl: string;
      readonly accountEquity: string;
      readonly tiltConsecutiveLosses?: number;
      readonly maxDailyLossPct?: number;
      readonly nowUtcMs?: number;
    },
  ): RiskState {
    const nowUtcMs = input.nowUtcMs ?? this.#clock.nowUtcMs();
    const rolled = this.rolloverWindowsIfNeeded(scope, nowUtcMs);
    const pnlScaled = parseDecimalScaled(input.realizedPnl);
    const equityScaled = parseDecimalScaled(input.accountEquity);

    const nextDailyPnl = parseDecimalScaled(rolled.dailyRealizedPnl) + pnlScaled;
    const nextWeeklyPnl = parseDecimalScaled(rolled.weeklyRealizedPnl) + pnlScaled;

    const computeLossPct = (pnlVal: bigint): number => {
      if (pnlVal >= 0n || equityScaled <= 0n) {
        return 0;
      }
      const lossAbs = -pnlVal;
      const pctBps = (lossAbs * 10_000n) / equityScaled;
      return Number(pctBps) / 100;
    };

    const dailyLossPct = computeLossPct(nextDailyPnl);
    const weeklyLossPct = computeLossPct(nextWeeklyPnl);
    const nextConsecutiveLosses = pnlScaled < 0n ? rolled.consecutiveLosses + 1 : 0;
    const tiltThreshold = input.tiltConsecutiveLosses ?? 3;
    const dailyCap = input.maxDailyLossPct ?? 3.0;

    let tiltLocked = rolled.tiltLocked;
    let tiltLockReason = rolled.tiltLockReason;
    let tiltCooldownUntilUtcMs = rolled.tiltCooldownUntilUtcMs;

    if (nextConsecutiveLosses >= tiltThreshold) {
      tiltLocked = true;
      tiltLockReason = `${tiltThreshold}_CONSECUTIVE_LOSSES`;
      tiltCooldownUntilUtcMs = Date.UTC(
        new Date(nowUtcMs).getUTCFullYear(),
        new Date(nowUtcMs).getUTCMonth(),
        new Date(nowUtcMs).getUTCDate() + 1,
        0,
        0,
        0,
        0,
      );
    } else if (dailyLossPct >= dailyCap) {
      tiltLocked = true;
      tiltLockReason = 'DAILY_LOSS_LIMIT';
      tiltCooldownUntilUtcMs = Date.UTC(
        new Date(nowUtcMs).getUTCFullYear(),
        new Date(nowUtcMs).getUTCMonth(),
        new Date(nowUtcMs).getUTCDate() + 1,
        0,
        0,
        0,
        0,
      );
    }

    this.#sqlite
      .prepare(
        `UPDATE risk_state
         SET daily_realized_pnl = ?,
             daily_loss_pct = ?,
             weekly_realized_pnl = ?,
             weekly_loss_pct = ?,
             consecutive_losses = ?,
             tilt_locked = ?,
             tilt_lock_reason = ?,
             tilt_cooldown_until_utc_ms = ?,
             updated_utc_ms = ?
         WHERE scope = ?`,
      )
      .run(
        formatDecimalScaled(nextDailyPnl, 2),
        dailyLossPct,
        formatDecimalScaled(nextWeeklyPnl, 2),
        weeklyLossPct,
        nextConsecutiveLosses,
        tiltLocked ? 1 : 0,
        tiltLockReason,
        tiltCooldownUntilUtcMs,
        nowUtcMs,
        rolled.scope,
      );

    return this.get(rolled.scope);
  }
}
