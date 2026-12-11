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
}
