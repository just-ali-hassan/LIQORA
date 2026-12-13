import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  AI_EXPLAIN_PROMPT_VERSION,
  MANDATORY_AI_CAVEAT,
  type AiExplanationResult,
  type SignalEvidence,
} from '@liqora/contracts';
import { BASELINE_STRATEGY_VERSION_ID, bootStorage } from '../index.js';

const TEMP_DIRS: string[] = [];

function createRepoTmpDbPath(name: string): string {
  const repoTmp = path.resolve(process.cwd(), '.tmp', 'test-storage-ai');
  fs.mkdirSync(repoTmp, { recursive: true });
  TEMP_DIRS.push(repoTmp);
  return path.join(repoTmp, `${name}-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
}

afterAll(() => {
  for (const dir of TEMP_DIRS) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeEvidence(): SignalEvidence {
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
    status: 'PENDING_ENTRY',
    outcome: null,
    anchorTimeUtc: 1765478100000,
    confirmedAtUtc: 1765479900000,
    activatedAtUtc: null,
    completedAtUtc: null,
    invalidatedAtUtc: null,
    expiredAtUtc: null,
    activeKillzones: ['NY_AM'],
  };
}

function makeAiResult(
  signalId: string,
  inputHash: string,
  overrides: Partial<AiExplanationResult> = {},
): AiExplanationResult {
  return {
    signalId,
    promptVersion: AI_EXPLAIN_PROMPT_VERSION,
    inputHash,
    explanationMode: 'AI_ENRICHED',
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    cached: false,
    generatedUtcMs: 1765480005000,
    latencyMs: 140,
    degradedReason: null,
    explanation: {
      rationale:
        'Bullish 1D/4h alignment with a confirmed sell-side sweep and active 15m order block inside NY AM.',
      invalidationSummary: 'Setup invalidates on a 15m candle close below 94000.00.',
      riskRewardSummary: 'Entry 94200.00, SL 93950.00, TP1 94825.00, TP2 95075.00 (R:R 2.50).',
      qualifiedConfidence: {
        level: 'HIGH',
        evidenceBasis: '6/6 deterministic rules confirmed with ALIGNED_BULLISH MTF confluence.',
      },
      evidenceChecklist: ['HTF_BIAS_ALIGNED: 1D/4h bullish', 'LIQUIDITY_SWEEP: SSL swept'],
      caveat: MANDATORY_AI_CAVEAT,
      groundedLevels: {
        direction: 'LONG',
        grade: 'A+',
        entryPrice: '94200.00',
        slPrice: '93950.00',
        tp1Price: '94825.00',
        tp2Price: '95075.00',
        invalidationPrice: '94000.00',
        rrRatio: 2.5,
      },
    },
    tokenUsage: { inputTokens: 310, outputTokens: 175 },
    ...overrides,
  };
}

describe('@liqora/storage Phase 4 AiExplanationRepo & migration', () => {
  it('persists (signalId, promptVersion) cache hits/misses, syncs signals, writes immutable audit events, and keeps WAL pragmas', async () => {
    let now = 1765480000000;
    const dbPath = createRepoTmpDbPath('ai-cache');
    const runtime = await bootStorage({
      dbPath,
      clock: { nowUtcMs: () => now },
    });

    try {
      expect(runtime.journalMode).toBe('wal');
      expect(runtime.bootStatus.quickCheck).toBe('ok');
      expect(runtime.bootStatus.auditVerification.valid).toBe(true);

      const hashA = 'a'.repeat(64);
      const hashB = 'b'.repeat(64);

      const inserted = runtime.repos.analysis.upsertSignal({
        provider: 'mock-seeded',
        isMock: true,
        symbol: 'BTCUSDT',
        tf: '15m',
        candleOpenUtcMs: 1765479000000,
        strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
        poiId: 'ob_bull_1765478100000',
        direction: 'LONG',
        grade: 'A+',
        evidence: makeEvidence(),
        invalidationPrice: '94000.00',
        entryPrice: '94200.00',
        slPrice: '93950.00',
        tp1Price: '94825.00',
        tp2Price: '95075.00',
        rrRatio: 2.5,
        inputHash: hashA,
        createdUtcMs: now,
      });

      const signalId = inserted.signal.id;

      // Initial cache miss
      expect(
        runtime.repos.aiExplanations.getCached(signalId, AI_EXPLAIN_PROMPT_VERSION, hashA),
      ).toBeNull();

      // Save Gemini explanation + audit AiExplanationReady
      now += 5000;
      const geminiResult = makeAiResult(signalId, hashA);
      runtime.repos.aiExplanations.saveAndAudit({
        result: geminiResult,
        source: 'test:ai',
        correlationId: 'req_01J00000000000000000000001',
      });

      // Cache hit with matching inputHash returns cached=true
      const cachedHit = runtime.repos.aiExplanations.getCached(
        signalId,
        AI_EXPLAIN_PROMPT_VERSION,
        hashA,
      );
      expect(cachedHit).not.toBeNull();
      expect(cachedHit?.cached).toBe(true);
      expect(cachedHit?.provider).toBe('gemini');
      expect(cachedHit?.explanation.rationale).toBe(geminiResult.explanation.rationale);

      // Changed inputHash invalidates cache lookup
      expect(
        runtime.repos.aiExplanations.getCached(signalId, AI_EXPLAIN_PROMPT_VERSION, hashB),
      ).toBeNull();

      // Signal row synced with AI rationale & provider
      const updatedSignal = runtime.repos.analysis.getSignalById(signalId);
      expect(updatedSignal?.explanationMode).toBe('AI_ENRICHED');
      expect(updatedSignal?.aiProvider).toBe('gemini');
      expect(updatedSignal?.aiGeneratedUtcMs).toBe(geminiResult.generatedUtcMs);

      // Upsert deterministic-only fallback (with secret-like pattern scrubbed in audit) -> AiDegraded audit + clears aiProvider
      now += 5000;
      const syntheticSecret = ['AIza', 'SyFakeTestSecretKey123456789012345678901'].join('');
      runtime.repos.aiExplanations.saveAndAudit({
        result: makeAiResult(signalId, hashA, {
          explanationMode: 'DETERMINISTIC_ONLY',
          provider: 'deterministic-only',
          model: 'deterministic-engine',
          degradedReason: `Gemini failed with ${syntheticSecret}; Ollama ECONNREFUSED`,
          tokenUsage: undefined,
        }),
        source: 'test:ai',
        correlationId: 'req_01J00000000000000000000002',
      });

      const afterDegradeSignal = runtime.repos.analysis.getSignalById(signalId);
      expect(afterDegradeSignal?.explanationMode).toBe('DETERMINISTIC_ONLY');
      expect(afterDegradeSignal?.aiProvider).toBeNull();
      expect(afterDegradeSignal?.aiRationale).toBeNull();

      const auditPage = runtime.repos.audit.list({ limit: 10 });
      expect(auditPage.items.map((e) => e.eventType)).toEqual(['AiDegraded', 'AiExplanationReady']);
      expect(auditPage.items[0]?.payloadJson).not.toContain(syntheticSecret);
      expect(auditPage.items[0]?.payloadJson).toContain('[REDACTED]');
      expect(runtime.repos.audit.verifyHashChain().valid).toBe(true);
    } finally {
      runtime.close();
    }
  });
});
