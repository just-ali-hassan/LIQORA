import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, describe, expect, it } from 'vitest';
import type { AnalysisSnapshotPayload, SignalEvidence } from '@liqora/contracts';
import { BASELINE_STRATEGY_ID, BASELINE_STRATEGY_VERSION_ID, bootStorage } from '../index.js';

const TEMP_DIRS: string[] = [];

function createRepoTmpDbPath(name: string): string {
  const repoTmp = path.resolve(process.cwd(), '.tmp', 'test-storage-analysis');
  fs.mkdirSync(repoTmp, { recursive: true });
  TEMP_DIRS.push(repoTmp);
  return path.join(repoTmp, `${name}-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
}

afterAll(() => {
  for (const dir of TEMP_DIRS) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeEvidence(status: SignalEvidence['status'] = 'PENDING_ENTRY'): SignalEvidence {
  return {
    poiId: 'ob_bull_1765478100000',
    poiKind: 'OB',
    poiHighPrice: '94200.00',
    poiLowPrice: '94000.00',
    checklist: [
      {
        ruleKey: 'HTF_BIAS_ALIGNED',
        gateType: 'MANDATORY',
        passed: true,
        reason: 'Aligned 1D/4h BULLISH',
        evidenceRefIds: ['bos_4h'],
      },
      {
        ruleKey: 'LIQUIDITY_SWEEP',
        gateType: 'CONFLUENCE',
        passed: true,
        reason: 'SSL sweep',
        evidenceRefIds: ['sweep_1'],
      },
      {
        ruleKey: 'DISPLACEMENT_STRUCTURE',
        gateType: 'CONFLUENCE',
        passed: true,
        reason: 'Displacement + BOS',
        evidenceRefIds: ['bos_1'],
      },
      {
        ruleKey: 'UNMITIGATED_POI',
        gateType: 'MANDATORY',
        passed: true,
        reason: 'Active OB',
        evidenceRefIds: ['ob_bull_1765478100000'],
      },
      {
        ruleKey: 'ACTIVE_KILLZONE',
        gateType: 'CONFLUENCE',
        passed: true,
        reason: 'NY AM Killzone',
        evidenceRefIds: ['kz_1'],
      },
      {
        ruleKey: 'MIN_RR_SATISFIED',
        gateType: 'MANDATORY',
        passed: true,
        reason: 'RR 2.50 >= 2.00',
        evidenceRefIds: ['ob_bull_1765478100000'],
      },
    ],
    passedRulesCount: 6,
    mandatoryPassed: true,
    mtfConfluence: {
      htfBias: {
        overallBias: 'BULLISH',
        byTimeframe: { '1D': 'BULLISH', '4h': 'BULLISH', '1h': 'BULLISH' },
        confirmedCount: 3,
      },
      ltfBias: 'BULLISH',
      alignment: 'ALIGNED_BULLISH',
      alignedTimeframes: ['1D', '4h', '1h'],
      conflictingTimeframes: [],
      htfStructureCount: 2,
      htfPoiCount: 1,
      confluenceScore: 100,
    },
    invalidationRule: 'Closed candle below 94000.00',
    explanationMode: 'DETERMINISTIC_ONLY',
    status,
    outcome: status === 'COMPLETED' ? 'TP1_HIT' : null,
    anchorTimeUtc: 1765478100000,
    confirmedAtUtc: 1765479900000,
    activatedAtUtc: status === 'ACTIVE' || status === 'COMPLETED' ? 1765480800000 : null,
    completedAtUtc: status === 'COMPLETED' ? 1765481700000 : null,
    invalidatedAtUtc: null,
    expiredAtUtc: null,
    activeKillzones: ['NY_AM'],
  };
}

describe('@liqora/storage Phase 3 AnalysisRepo & strategy_versions immutability', () => {
  it('seeds smc-ict-baseline v1 on boot and enforces strategy_versions UPDATE/DELETE triggers (invariant a)', async () => {
    const dbPath = createRepoTmpDbPath('strategy-triggers');
    const runtime = await bootStorage({
      dbPath,
      clock: { nowUtcMs: () => 1765480000000 },
    });

    try {
      expect(runtime.journalMode).toBe('wal');
      const strategies = runtime.repos.analysis.listStrategies();
      expect(strategies).toHaveLength(1);
      expect(strategies[0]?.id).toBe(BASELINE_STRATEGY_ID);
      expect(strategies[0]?.slug).toBe('smc-ict-baseline');
      expect(strategies[0]?.isDefault).toBe(true);
      expect(strategies[0]?.isEnabled).toBe(true);
      expect(strategies[0]?.activeVersion?.id).toBe(BASELINE_STRATEGY_VERSION_ID);
      expect(strategies[0]?.activeVersion?.versionNumber).toBe(1);
      expect(strategies[0]?.activeVersion?.params['swingLookback']).toBe(5);
    } finally {
      runtime.close();
    }

    const rawDb = new Database(dbPath);
    try {
      expect(() => {
        rawDb
          .prepare("UPDATE strategy_versions SET params_json = '{}' WHERE version_number = 1")
          .run();
      }).toThrow(/strategy_versions is immutable: UPDATE forbidden/);

      expect(() => {
        rawDb.prepare('DELETE FROM strategy_versions WHERE version_number = 1').run();
      }).toThrow(/strategy_versions is immutable: DELETE forbidden/);
    } finally {
      rawDb.close();
    }
  });

  it('persists and deduplicates analysis_snapshots and graded signals with provenance & cursor pagination', async () => {
    let now = 1765480000000;
    const runtime = await bootStorage({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => now },
    });

    try {
      const hashA = 'a'.repeat(64);
      const hashB = 'b'.repeat(64);

      const snapshotPayload: AnalysisSnapshotPayload = {
        symbol: 'BTCUSDT',
        tf: '15m',
        provenance: {
          source: 'binance-public',
          isMock: false,
          feedState: 'HEALTHY',
          asOfUtcMs: 1765479900000,
        },
        strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
        evaluationNowUtc: 1765479900000,
        inputHash: hashA,
        explanationMode: 'DETERMINISTIC_ONLY',
        atrLatest: '150.00',
        ltfBias: 'BULLISH',
        mtfConfluence: makeEvidence().mtfConfluence,
        overlays: [],
        activeSignal: null,
        grades: ['A+'],
        referenceLevels: [],
      };

      const saved1 = runtime.repos.analysis.saveSnapshot({
        provider: 'binance-public',
        isMock: false,
        feedState: 'HEALTHY',
        symbol: 'BTCUSDT',
        tf: '15m',
        strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
        evaluationNowUtcMs: 1765479900000,
        inputHash: hashA,
        snapshot: snapshotPayload,
      });

      const savedDup = runtime.repos.analysis.saveSnapshot({
        provider: 'binance-public',
        isMock: false,
        feedState: 'HEALTHY',
        symbol: 'BTCUSDT',
        tf: '15m',
        strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
        evaluationNowUtcMs: 1765479900000,
        inputHash: hashA,
        snapshot: snapshotPayload,
      });
      expect(savedDup.id).toBe(saved1.id);

      const latest = runtime.repos.analysis.getLatestSnapshot({
        provider: 'binance-public',
        symbol: 'BTCUSDT',
        tf: '15m',
      });
      expect(latest?.id).toBe(saved1.id);
      expect(latest?.provenance.isMock).toBe(false);
      expect(latest?.provenance.source).toBe('binance-public');

      // Signal upsert + deduplication + lifecycle transition
      const s1 = runtime.repos.analysis.upsertSignal({
        provider: 'binance-public',
        isMock: false,
        symbol: 'BTCUSDT',
        tf: '15m',
        candleOpenUtcMs: 1765479000000,
        strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
        poiId: 'ob_bull_1765478100000',
        direction: 'LONG',
        grade: 'A+',
        evidence: makeEvidence('PENDING_ENTRY'),
        invalidationPrice: '94000.00',
        entryPrice: '94200.00',
        slPrice: '93950.00',
        tp1Price: '94825.00',
        tp2Price: '95075.00',
        rrRatio: 2.5,
        inputHash: hashA,
        createdUtcMs: now,
      });
      expect(s1.created).toBe(true);

      // Re-upsert same POI with lifecycle update to ACTIVE -> same ID, lifecycleChanged = true
      const s1Active = runtime.repos.analysis.upsertSignal({
        provider: 'binance-public',
        isMock: false,
        symbol: 'BTCUSDT',
        tf: '15m',
        candleOpenUtcMs: 1765479000000,
        strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
        poiId: 'ob_bull_1765478100000',
        direction: 'LONG',
        grade: 'A+',
        evidence: makeEvidence('ACTIVE'),
        invalidationPrice: '94000.00',
        entryPrice: '94200.00',
        slPrice: '93950.00',
        tp1Price: '94825.00',
        tp2Price: '95075.00',
        rrRatio: 2.5,
        inputHash: hashA,
        createdUtcMs: now,
      });
      expect(s1Active.created).toBe(false);
      expect(s1Active.lifecycleChanged).toBe(true);
      expect(s1Active.signal.id).toBe(s1.signal.id);
      expect(s1Active.signal.evidence.status).toBe('ACTIVE');

      // Second mock signal (XAUUSD, SKIP)
      now += 1000;
      const s2 = runtime.repos.analysis.upsertSignal({
        provider: 'mock-seeded',
        isMock: true,
        symbol: 'XAUUSD',
        tf: '1h',
        candleOpenUtcMs: 1765479000000,
        strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
        poiId: 'fvg_bear_1765478100000',
        direction: 'SHORT',
        grade: 'SKIP',
        evidence: makeEvidence('PENDING_ENTRY'),
        invalidationPrice: '2650.00',
        entryPrice: '2640.00',
        slPrice: '2652.00',
        tp1Price: '2628.00',
        tp2Price: null,
        rrRatio: 1.0,
        inputHash: hashB,
        createdUtcMs: now,
      });
      expect(s2.created).toBe(true);
      expect(s2.signal.provenance.isMock).toBe(true);
      expect(s2.signal.provenance.source).toBe('mock-seeded');

      // Cursor pagination (limit = 1)
      const page1 = runtime.repos.analysis.listSignals({ limit: 1 });
      expect(page1.items).toHaveLength(1);
      expect(page1.items[0]?.id).toBe(s2.signal.id);
      expect(page1.nextCursor).not.toBeNull();

      const page2 = runtime.repos.analysis.listSignals({ limit: 1, cursor: page1.nextCursor! });
      expect(page2.items).toHaveLength(1);
      expect(page2.items[0]?.id).toBe(s1.signal.id);
      expect(page2.nextCursor).toBeNull();

      // Filters: includeSkip=false, symbol, grade
      expect(runtime.repos.analysis.listSignals({ includeSkip: false }).items).toHaveLength(1);
      expect(
        runtime.repos.analysis.listSignals({ symbol: 'BTCUSDT', grade: 'A+' }).items,
      ).toHaveLength(1);
      expect(runtime.repos.analysis.getSignalById(s1.signal.id)?.inputHash).toBe(hashA);
    } finally {
      runtime.close();
    }
  });
});
