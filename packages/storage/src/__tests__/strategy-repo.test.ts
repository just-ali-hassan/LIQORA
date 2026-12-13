import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, describe, expect, it } from 'vitest';
import {
  BASELINE_STRATEGY_ID,
  BASELINE_STRATEGY_VERSION_ID,
  StrategyRepoError,
  bootStorage,
} from '../index.js';

const TEMP_DIRS: string[] = [];

function createRepoTmpDbPath(name: string): string {
  const repoTmp = path.resolve(process.cwd(), '.tmp', 'test-storage-strategy');
  fs.mkdirSync(repoTmp, { recursive: true });
  TEMP_DIRS.push(repoTmp);
  return path.join(repoTmp, `${name}-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
}

afterAll(() => {
  for (const dir of TEMP_DIRS) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const SAMPLE_VALID_AST = {
  dslVersion: 1,
  kind: 'strategy_rule_ast',
  root: {
    op: 'ALL',
    rules: [
      { predicate: 'htf_bias', tf: '4h', equals: 'ALIGNED' },
      { predicate: 'fvg_overlap', tf: '15m', unmitigatedOnly: true },
      { predicate: 'rr_ratio', operator: '>=', value: 2.5 },
    ],
  },
  confluenceRules: [
    {
      key: 'NY_SESSION_KILLZONE',
      label: 'NY AM killzone window',
      rule: { predicate: 'in_killzone', killzones: ['NY_AM'] },
    },
  ],
  invalidation: {
    mode: 'POI_DISTAL',
    atrBufferMultiple: 0.1,
    requireCloseInvalidation: true,
  },
  risk: {
    minRrRatio: 2.5,
    maxRiskPerTradePct: 1.0,
    allowedDirections: ['LONG'],
    allowedTimeframes: ['15m', '1h'],
  },
};

describe('@liqora/storage Phase 5 StrategyRepo, versioning, single-active invariant & audit chain', () => {
  it('boots cleanly on :memory: SQLite, supports CRUD, version increments, single-active invariant & hash-chained audit events', async () => {
    let now = 1765500000000;
    const runtime = await bootStorage({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => now },
    });

    try {
      expect(runtime.bootStatus.quickCheck).toBe('ok');
      expect(runtime.bootStatus.auditVerification.valid).toBe(true);

      // Baseline preset is present and active by default
      const initialList = runtime.repos.strategies.listStrategies();
      expect(initialList).toHaveLength(1);
      expect(initialList[0]?.id).toBe(BASELINE_STRATEGY_ID);
      expect(initialList[0]?.isDefault).toBe(true);
      expect(initialList[0]?.isEnabled).toBe(true);

      // 1. Create custom strategy A -> starts disabled (isEnabled = false), v1
      now += 1000;
      const createdA = runtime.repos.strategies.createStrategy({
        name: 'NY FVG Long Only',
        description: 'Custom NY AM FVG strategy',
        params: { swingLookback: 5, atrPeriod: 14 },
        ruleAst: SAMPLE_VALID_AST,
        strategyHash: 'a'.repeat(64),
        audit: { source: 'test:strategy', correlationId: 'corr-1' },
      });
      expect(createdA.strategy.slug).toBe('ny-fvg-long-only');
      expect(createdA.strategy.isDefault).toBe(false);
      expect(createdA.strategy.isEnabled).toBe(false);
      expect(createdA.version.versionNumber).toBe(1);
      expect(createdA.version.strategyHash).toBe('a'.repeat(64));

      // Baseline remains active while A is disabled
      expect(runtime.repos.strategies.getActiveStrategy()?.id).toBe(BASELINE_STRATEGY_ID);

      // 2. Append v2 to A -> increments versionNumber to 2 and resets/keeps isEnabled = false
      now += 1000;
      const v2 = runtime.repos.strategies.createStrategyVersion({
        strategyId: createdA.strategy.id,
        params: { swingLookback: 7, atrPeriod: 14 },
        ruleAst: SAMPLE_VALID_AST,
        strategyHash: 'b'.repeat(64),
        audit: { source: 'test:strategy', correlationId: 'corr-2' },
      });
      expect(v2.version.versionNumber).toBe(2);
      expect(v2.strategy.activeVersionId).toBe(v2.version.id);
      expect(v2.strategy.isEnabled).toBe(false);

      const versionsA = runtime.repos.strategies.listVersions(createdA.strategy.id);
      expect(versionsA.map((v) => v.versionNumber)).toEqual([2, 1]);

      // 3. Create custom strategy B (via clone of A)
      now += 1000;
      const clonedB = runtime.repos.strategies.cloneStrategy({
        sourceStrategyId: createdA.strategy.id,
        name: 'NY FVG Fork',
        audit: { source: 'test:strategy', correlationId: 'corr-3' },
      });
      expect(clonedB.strategy.isEnabled).toBe(false);
      expect(clonedB.strategy.isDefault).toBe(false);
      expect(clonedB.version.versionNumber).toBe(1);

      // 4. Single-active-strategy invariant: activate A -> baseline disabled, A enabled
      now += 1000;
      const activeA = runtime.repos.strategies.activateStrategy(createdA.strategy.id, {
        source: 'test:strategy',
        correlationId: 'corr-4',
      });
      expect(activeA.isEnabled).toBe(true);
      expect(runtime.repos.strategies.getStrategyById(BASELINE_STRATEGY_ID)?.isEnabled).toBe(false);
      expect(runtime.repos.strategies.getActiveStrategy()?.id).toBe(createdA.strategy.id);

      // Activate B -> A automatically disabled, only B enabled
      now += 1000;
      const activeB = runtime.repos.strategies.activateStrategy(clonedB.strategy.id, {
        source: 'test:strategy',
        correlationId: 'corr-5',
      });
      expect(activeB.isEnabled).toBe(true);
      expect(runtime.repos.strategies.getStrategyById(createdA.strategy.id)?.isEnabled).toBe(false);

      const enabledCount = runtime.repos.strategies
        .listStrategies()
        .filter((s) => s.isEnabled).length;
      expect(enabledCount).toBe(1);

      // 5. Saving new version v2 on active B resets isEnabled = false for safety review
      now += 1000;
      const v2B = runtime.repos.strategies.createStrategyVersion({
        strategyId: clonedB.strategy.id,
        params: { swingLookback: 6, atrPeriod: 14 },
        ruleAst: SAMPLE_VALID_AST,
        strategyHash: 'c'.repeat(64),
        audit: { source: 'test:strategy', correlationId: 'corr-6' },
      });
      expect(v2B.version.versionNumber).toBe(2);
      expect(v2B.strategy.isEnabled).toBe(false);

      // 6. Deactivate & Archive A
      now += 1000;
      runtime.repos.strategies.activateStrategy(createdA.strategy.id, {
        source: 'test:strategy',
      });
      now += 1000;
      const deactivatedA = runtime.repos.strategies.deactivateStrategy(createdA.strategy.id, {
        source: 'test:strategy',
      });
      expect(deactivatedA.isEnabled).toBe(false);

      now += 1000;
      const archivedA = runtime.repos.strategies.archiveStrategy(createdA.strategy.id, {
        source: 'test:strategy',
      });
      expect(archivedA.isArchived).toBe(true);
      expect(archivedA.isEnabled).toBe(false);
      expect(archivedA.archivedUtcMs).toBe(now);

      // Archived strategy excluded by default, visible when includeArchived = true
      expect(
        runtime.repos.strategies.listStrategies().some((s) => s.id === createdA.strategy.id),
      ).toBe(false);
      expect(
        runtime.repos.strategies
          .listStrategies({ includeArchived: true })
          .some((s) => s.id === createdA.strategy.id),
      ).toBe(true);

      // 7. Translation audit event
      now += 1000;
      runtime.repos.strategies.recordTranslationAudit({
        promptVersion: 'rule-translate-v1',
        status: 'VALID',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        strategyHash: 'd'.repeat(64),
        descriptionLength: 64,
        issueCount: 0,
        degradedReason: null,
        audit: { source: 'test:strategy', correlationId: 'corr-7' },
      });

      // 8. Verify complete hash-chained audit_events integrity
      const auditVerify = runtime.repos.audit.verifyHashChain();
      expect(auditVerify.valid).toBe(true);
      expect(auditVerify.checkedRows).toBeGreaterThanOrEqual(8);

      const eventTypes = runtime.repos.audit.list({ limit: 50 }).items.map((e) => e.eventType);
      expect(eventTypes).toContain('StrategyCreated');
      expect(eventTypes).toContain('StrategyVersionCreated');
      expect(eventTypes).toContain('StrategyActivated');
      expect(eventTypes).toContain('StrategyDeactivated');
      expect(eventTypes).toContain('StrategyArchived');
      expect(eventTypes).toContain('StrategyTranslated');
    } finally {
      runtime.close();
    }
  });

  it('protects built-in smc-ict-baseline v1 from overwrite/delete while allowing cloning, and enforces DB triggers + partial unique index', async () => {
    const dbPath = createRepoTmpDbPath('protected-preset');
    let now = 1765500000000;
    const runtime = await bootStorage({
      dbPath,
      clock: { nowUtcMs: () => now },
    });

    try {
      expect(runtime.journalMode).toBe('wal');

      // Cannot create new version on built-in preset
      expect(() =>
        runtime.repos.strategies.createStrategyVersion({
          strategyId: BASELINE_STRATEGY_ID,
          params: { swingLookback: 6 },
          ruleAst: SAMPLE_VALID_AST,
          strategyHash: 'e'.repeat(64),
          audit: { source: 'test:protect' },
        }),
      ).toThrowError(StrategyRepoError);

      // Cannot modify built-in preset name/description
      expect(() =>
        runtime.repos.strategies.updateStrategyMetadata({
          id: BASELINE_STRATEGY_ID,
          name: 'Tampered Baseline',
          audit: { source: 'test:protect' },
        }),
      ).toThrowError(StrategyRepoError);

      // Cannot archive/delete built-in preset
      expect(() =>
        runtime.repos.strategies.archiveStrategy(BASELINE_STRATEGY_ID, {
          source: 'test:protect',
        }),
      ).toThrowError(StrategyRepoError);

      // CAN clone built-in preset into a disabled custom strategy
      now += 1000;
      const forked = runtime.repos.strategies.cloneStrategy({
        sourceStrategyId: BASELINE_STRATEGY_ID,
        name: 'My Baseline Fork',
        audit: { source: 'test:protect' },
      });
      expect(forked.strategy.isDefault).toBe(false);
      expect(forked.strategy.isEnabled).toBe(false);
      expect(forked.strategy.activeVersionId).not.toBe(BASELINE_STRATEGY_VERSION_ID);
    } finally {
      runtime.close();
    }

    // Raw SQLite checks: partial unique index on single active strategy + DELETE trigger on default + immutable strategy_versions
    const rawDb = new Database(dbPath);
    try {
      expect(() => {
        rawDb.prepare('UPDATE strategies SET is_enabled = 1 WHERE is_default = 0').run();
      }).toThrow(/UNIQUE constraint failed/);

      expect(() => {
        rawDb.prepare('DELETE FROM strategies WHERE id = ?').run(BASELINE_STRATEGY_ID);
      }).toThrow(/built-in default strategy cannot be deleted/);

      expect(() => {
        rawDb
          .prepare('DELETE FROM strategy_versions WHERE id = ?')
          .run(BASELINE_STRATEGY_VERSION_ID);
      }).toThrow(/strategy_versions is immutable: DELETE forbidden/);
    } finally {
      rawDb.close();
    }
  });
});
