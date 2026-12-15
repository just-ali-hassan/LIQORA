import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  DEFAULT_SMC_BASELINE_PARAMS,
  SMC_ICT_BASELINE_RULE_AST,
  computeStrategyHash,
} from '@liqora/analysis-engine';
import { FEATURE_FLAGS, type Candle, type SignalRecord } from '@liqora/contracts';
import type { BrokerFetchFn } from '@liqora/execution/live';
import { DEFAULT_TESTNET_ACCOUNT_ID, type StorageRuntime } from '@liqora/storage';
import { createBackendApp } from '../app.js';

const BASE_NOW = Date.UTC(2026, 11, 1, 12, 0, 0);
const FAKE_KEY = 'testnet-turbo-key-never-leak-11111';
const FAKE_SECRET = 'testnet-turbo-secret-never-leak-22222';
const DEFAULT_HEADERS = { host: '127.0.0.1:8787' } as const;

function createWsClient(url: string): Promise<{
  ws: WebSocket;
  frames: Array<{ kind: string; topic?: string; seq?: number; data?: unknown }>;
  waitForFrame: (
    predicate: (frame: { kind: string; topic?: string; seq?: number; data?: unknown }) => boolean,
  ) => Promise<{ kind: string; topic?: string; seq?: number; data?: unknown }>;
  close: () => Promise<void>;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, {
      headers: { Origin: url.replace(/^ws/, 'http').replace('/ws', '') },
    });
    const frames: Array<{ kind: string; topic?: string; seq?: number; data?: unknown }> = [];
    const waiters: Array<{
      predicate: (frame: { kind: string; topic?: string; seq?: number; data?: unknown }) => boolean;
      resolve: (frame: { kind: string; topic?: string; seq?: number; data?: unknown }) => void;
    }> = [];

    ws.on('message', (raw) => {
      const parsed = JSON.parse(raw.toString('utf8')) as {
        kind: string;
        topic?: string;
        seq?: number;
        data?: unknown;
      };
      frames.push(parsed);
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        const w = waiters[i];
        if (w && w.predicate(parsed)) {
          waiters.splice(i, 1);
          w.resolve(parsed);
        }
      }
    });
    ws.on('open', () => {
      resolve({
        ws,
        frames,
        waitForFrame: (predicate) => {
          const existing = frames.find(predicate);
          if (existing) {
            return Promise.resolve(existing);
          }
          return new Promise((res) => {
            waiters.push({ predicate, resolve: res });
          });
        },
        close: () =>
          new Promise<void>((res) => {
            if (ws.readyState === WebSocket.CLOSED) {
              res();
              return;
            }
            ws.once('close', () => res());
            ws.close();
          }),
      });
    });
    ws.on('error', reject);
  });
}

function seedEligibleSoakGate(
  storage: StorageRuntime,
  startNowUtcMs: number,
  advanceClock: (ms: number) => void,
): void {
  storage.repos.live.syncAccountBalances('testnet', 'binance-spot-testnet', {
    balance: '10000.00',
    equity: '10000.00',
  });

  for (let i = 0; i < 20; i += 1) {
    const suffix = String(i).padStart(2, '0');
    const ticketId = `01JEZ9W8R0A7V5T4Q3N2M1K4${suffix}`;
    const orderId = `01JEZ9W8R0A7V5T4Q3N2M1K5${suffix}`;
    const clientOrderId = `lq-01JEZ9W8R0A7V5T4Q3N2M1K6${suffix}` as const;

    const ticket = storage.repos.live.createApprovalTicket({
      ticket: {
        id: ticketId,
        idempotencyKey: clientOrderId,
        signalId: null,
        strategyId: 'smc-ict-baseline',
        symbol: 'BTCUSDT',
        side: 'BUY',
        orderType: 'LIMIT',
        entryPrice: '90000.00',
        stopLoss: '88000.00',
        takeProfit: '94000.00',
        quantity: '0.0100',
        riskAmount: '20.00',
        riskPercent: 0.5,
        executionTarget: 'testnet',
        status: 'PENDING',
        createdAtUtc: startNowUtcMs + i * 1000,
        expiresAtUtc: startNowUtcMs + i * 1000 + 30_000,
        approvedAtUtc: null,
        dispatchedAtUtc: null,
        terminalAtUtc: null,
        decisionReason: null,
        filledQuantity: '0',
        brokerOrderId: null,
        riskSnapshot: {
          equity: '10000.00',
          openRiskPercent: 0,
          dailyLossPercent: 0,
          drawdownPercent: 0,
          openPositionsCount: 0,
          symbolExposurePercent: 9,
          worstCaseLossAmount: '20.00',
          notionalExposure: '900.00',
          rrRatio: 2.0,
          feedState: 'HEALTHY',
          evaluatedAtUtc: startNowUtcMs + i * 1000,
        },
        approvalHash: 'c'.repeat(64),
      },
      provider: 'binance-spot-testnet',
      riskVerdictSummary: { verdict: 'ALLOWED', vetoReasons: [], rrRatio: 2.0, riskPercent: 0.5 },
      audit: { source: 'test:soak-seed' },
    });

    storage.repos.live.commitApprovalWriteAheadOrder({
      approvedTicket: {
        ...ticket,
        status: 'APPROVED',
        approvedAtUtc: startNowUtcMs + i * 1000,
      },
      orderId,
      accountId: DEFAULT_TESTNET_ACCOUNT_ID,
      provider: 'binance-spot-testnet',
      mode: 'APPROVAL',
      audit: { source: 'test:soak-seed' },
    });

    storage.repos.live.recordBrokerOutcome({
      orderId,
      approvalRequestId: ticketId,
      brokerOrderId: `seed-brk-${i}`,
      orderStatus: 'FILLED',
      ticketStatus: 'FILLED',
      filledQty: '0.0100',
      avgFillPrice: '90000.00',
      openPositionRiskAmount: '20.00',
      openPositionRiskPct: 0.2,
      audit: { source: 'test:soak-seed' },
    });
  }

  // Close all seeded completed approval positions cleanly with small profit so open exposure = 0
  const seededOpenPositions = storage.repos.live.listPositions({ status: 'OPEN' });
  for (const pos of seededOpenPositions) {
    storage.repos.live.closePositionRecord(
      pos.id,
      '25.00',
      '10000.00',
      { source: 'test:soak-seed-close' },
      { nowUtcMs: startNowUtcMs + 25_000 },
    );
  }

  storage.repos.audit.append({
    eventType: 'EmergencyStopEngaged',
    occurredUtcMs: startNowUtcMs + 30_000,
    source: 'test:soak-drill',
    correlationId: null,
    payload: { reason: 'Phase 8 E-Stop interruption verified' },
  });
  storage.repos.live.overrideLiveTilt({
    reason: 'Phase 8 Tilt drill verified for soak gate',
    audit: { source: 'test:soak-drill' },
  });

  // Advance 14 days + 1 hour so soak duration >= 14d
  advanceClock(14 * 86_400_000 + 3_600_000);
}

function makeClosedCandle(closeTimeUtcMs: number, isClosed = true): Candle {
  return {
    openTimeUtcMs: closeTimeUtcMs - 900_000,
    closeTimeUtcMs,
    open: '89900.00',
    high: '90200.00',
    low: '89800.00',
    close: '90000.00',
    volume: '12.5000',
    isClosed,
  };
}

function makeHealthySignal(
  id: string,
  strategyVersionId: string,
  confirmedAtUtc: number,
  symbol = 'BTCUSDT',
): SignalRecord {
  return {
    id,
    provider: 'binance-public',
    provenance: {
      source: 'binance-public',
      isMock: false,
      feedState: 'HEALTHY',
      asOfUtcMs: confirmedAtUtc,
    },
    symbol,
    tf: '15m',
    candleOpenUtcMs: confirmedAtUtc - 900_000,
    strategyVersionId,
    direction: 'LONG',
    grade: 'A',
    evidence: {
      poiId: `poi-${id}`,
      poiKind: 'OB',
      poiHighPrice: '90100.00',
      poiLowPrice: '89800.00',
      checklist: [
        {
          ruleKey: 'HTF_BIAS_ALIGNED',
          gateType: 'MANDATORY',
          passed: true,
          reason: 'Aligned',
          evidenceRefIds: [`poi-${id}`],
        },
        {
          ruleKey: 'LIQUIDITY_SWEEP',
          gateType: 'CONFLUENCE',
          passed: true,
          reason: 'Swept',
          evidenceRefIds: [`poi-${id}`],
        },
        {
          ruleKey: 'DISPLACEMENT_STRUCTURE',
          gateType: 'CONFLUENCE',
          passed: true,
          reason: 'Displaced',
          evidenceRefIds: [`poi-${id}`],
        },
        {
          ruleKey: 'UNMITIGATED_POI',
          gateType: 'MANDATORY',
          passed: true,
          reason: 'Fresh',
          evidenceRefIds: [`poi-${id}`],
        },
        {
          ruleKey: 'ACTIVE_KILLZONE',
          gateType: 'CONFLUENCE',
          passed: true,
          reason: 'NY Open',
          evidenceRefIds: [`poi-${id}`],
        },
        {
          ruleKey: 'MIN_RR_SATISFIED',
          gateType: 'MANDATORY',
          passed: true,
          reason: 'R:R 2.50',
          evidenceRefIds: [`poi-${id}`],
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
        alignedTimeframes: ['1h', '4h', '1D'],
        conflictingTimeframes: [],
        htfStructureCount: 2,
        htfPoiCount: 1,
        confluenceScore: 90,
      },
      invalidationRule: 'Close below OB low',
      explanationMode: 'DETERMINISTIC_ONLY',
      status: 'PENDING_ENTRY',
      outcome: null,
      anchorTimeUtc: confirmedAtUtc - 900_000,
      confirmedAtUtc,
      activatedAtUtc: null,
      completedAtUtc: null,
      invalidatedAtUtc: null,
      expiredAtUtc: null,
      activeKillzones: ['NY_OPEN'],
    },
    invalidationPrice: '88000.00',
    entryPrice: '90000.00',
    slPrice: '88000.00',
    tp1Price: '95000.00',
    tp2Price: '97000.00',
    rrRatio: 2.5,
    inputHash: 'd'.repeat(64),
    explanationMode: 'DETERMINISTIC_ONLY',
    aiRationale: null,
    aiProvider: null,
    aiGeneratedUtcMs: null,
    createdUtcMs: confirmedAtUtc,
  };
}

describe('apps/backend Phase 9 Slice 9B Turbo REST, Runner, Reactive Hooks & /ws integration', () => {
  it('enforces soak gate, confirmation phrase, E-Stop, strategy hash, LIVE_LOCKED, and disarm-on-edit', async () => {
    let nowUtcMs = BASE_NOW;
    const handle = await createBackendApp({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => nowUtcMs },
      configOverrides: {
        nodeEnv: 'production',
        port: 0,
        host: '127.0.0.1',
        liveTradingEnabled: false,
        binanceTestnetEnabled: true,
      },
      executionOptions: {
        credentialsProvider: () => ({ apiKey: FAKE_KEY, apiSecret: FAKE_SECRET }),
      },
    });

    try {
      expect(FEATURE_FLAGS.TURBO_EXECUTION.enabled).toBe(false);

      const statusRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/turbo/status',
        headers: DEFAULT_HEADERS,
      });
      expect(statusRes.statusCode).toBe(200);
      expect(statusRes.headers['cache-control']).toBe('no-store');
      const statusBody = statusRes.json() as {
        ok: boolean;
        data: {
          state: { status: string };
          policyHash: string;
          soakGate: { eligible: boolean };
          activeStrategy: { strategyHash: string };
          liveTradingEnabled: boolean;
          turboFeatureFlagEnabled: boolean;
        };
      };
      expect(statusBody.data.state.status).toBe('DISARMED');
      expect(statusBody.data.soakGate.eligible).toBe(false);
      expect(statusBody.data.liveTradingEnabled).toBe(false);
      expect(statusBody.data.turboFeatureFlagEnabled).toBe(false);

      // Client-side soak-gate spoofing fields MUST be rejected
      const spoofRes = await handle.app.inject({
        method: 'PUT',
        url: '/api/v1/turbo/policy',
        headers: DEFAULT_HEADERS,
        payload: {
          allowedSymbols: ['BTCUSDT'],
          allowedTimeframes: ['15m'],
          soakGate: { soakDaysCompleted: 99, completedApprovalTrades: 100 },
        },
      });
      expect(spoofRes.statusCode).toBe(400);
      expect((spoofRes.json() as { error: { code: string } }).error.code).toBe('VALIDATION_ERROR');

      // Wrong confirmation phrase -> 400 CONFIRMATION_REQUIRED
      const badPhraseRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/turbo/arm',
        headers: DEFAULT_HEADERS,
        payload: {
          confirmationPhrase: 'ARM_PLEASE',
          policyHash: statusBody.data.policyHash,
          pinnedStrategyHash: statusBody.data.activeStrategy.strategyHash,
        },
      });
      expect(badPhraseRes.statusCode).toBe(400);
      expect((badPhraseRes.json() as { error: { code: string } }).error.code).toBe(
        'CONFIRMATION_REQUIRED',
      );

      // Unmet soak gate -> 422 RISK_REJECTED
      const unmetSoakRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/turbo/arm',
        headers: DEFAULT_HEADERS,
        payload: {
          confirmationPhrase: 'TURBO',
          policyHash: statusBody.data.policyHash,
          pinnedStrategyHash: statusBody.data.activeStrategy.strategyHash,
        },
      });
      expect(unmetSoakRes.statusCode).toBe(422);
      expect((unmetSoakRes.json() as { error: { code: string } }).error.code).toBe('RISK_REJECTED');

      // Satisfy soak gate deterministically in SQLite
      seedEligibleSoakGate(handle.storage, BASE_NOW, (ms) => {
        nowUtcMs += ms;
      });

      // Targeting 'live' when LIVE_TRADING_ENABLED=false -> 403 LIVE_LOCKED
      const livePolicyRes = await handle.app.inject({
        method: 'PATCH',
        url: '/api/v1/turbo/policy',
        headers: DEFAULT_HEADERS,
        payload: { executionTarget: 'live' },
      });
      expect(livePolicyRes.statusCode).toBe(200);
      const livePolicyHash = (livePolicyRes.json() as { data: { status: { policyHash: string } } })
        .data.status.policyHash;

      const armLiveRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/turbo/arm',
        headers: DEFAULT_HEADERS,
        payload: {
          confirmationPhrase: 'TURBO',
          policyHash: livePolicyHash,
          pinnedStrategyHash: statusBody.data.activeStrategy.strategyHash,
        },
      });
      expect(armLiveRes.statusCode).toBe(403);
      expect((armLiveRes.json() as { error: { code: string } }).error.code).toBe('LIVE_LOCKED');

      // Switch back to testnet
      const testnetPolicyRes = await handle.app.inject({
        method: 'PATCH',
        url: '/api/v1/turbo/policy',
        headers: DEFAULT_HEADERS,
        payload: { executionTarget: 'testnet' },
      });
      const testnetPolicyHash = (
        testnetPolicyRes.json() as { data: { status: { policyHash: string } } }
      ).data.status.policyHash;

      // Mismatched strategyHash -> 409 PAYLOAD_MISMATCH
      const mismatchStratRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/turbo/arm',
        headers: DEFAULT_HEADERS,
        payload: {
          confirmationPhrase: 'TURBO',
          policyHash: testnetPolicyHash,
          pinnedStrategyHash: 'f'.repeat(64),
        },
      });
      expect(mismatchStratRes.statusCode).toBe(409);
      expect((mismatchStratRes.json() as { error: { code: string } }).error.code).toBe(
        'PAYLOAD_MISMATCH',
      );

      // Active E-Stop -> 423 EMERGENCY_STOP_ACTIVE
      await handle.app.inject({
        method: 'POST',
        url: '/api/v1/safety/emergency-stop',
        headers: DEFAULT_HEADERS,
        payload: { scope: 'ALL', reason: 'Test active E-Stop arm rejection' },
      });
      const estopArmRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/turbo/arm',
        headers: DEFAULT_HEADERS,
        payload: {
          confirmationPhrase: 'TURBO',
          policyHash: testnetPolicyHash,
          pinnedStrategyHash: statusBody.data.activeStrategy.strategyHash,
        },
      });
      expect(estopArmRes.statusCode).toBe(423);
      expect((estopArmRes.json() as { error: { code: string } }).error.code).toBe(
        'EMERGENCY_STOP_ACTIVE',
      );

      // Disarm E-Stop -> arm Turbo succeeds!
      await handle.app.inject({
        method: 'POST',
        url: '/api/v1/safety/emergency-stop/disarm',
        headers: DEFAULT_HEADERS,
        payload: { confirmationPhrase: 'DISARM', reason: 'Resume testnet verification' },
      });
      const armOkRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/turbo/arm',
        headers: DEFAULT_HEADERS,
        payload: {
          confirmationPhrase: 'TURBO',
          policyHash: testnetPolicyHash,
          pinnedStrategyHash: statusBody.data.activeStrategy.strategyHash,
        },
      });
      expect(armOkRes.statusCode).toBe(200);
      expect((armOkRes.json() as { data: { state: { status: string } } }).data.state.status).toBe(
        'ARMED',
      );

      // Editing policy while ARMED automatically disarms!
      const editWhileArmedRes = await handle.app.inject({
        method: 'PATCH',
        url: '/api/v1/turbo/policy',
        headers: DEFAULT_HEADERS,
        payload: { maxOrdersPerDay: 2 },
      });
      expect(editWhileArmedRes.statusCode).toBe(200);
      const editBody = editWhileArmedRes.json() as {
        data: { disarmedOnEdit: boolean; status: { state: { status: string } } };
      };
      expect(editBody.data.disarmedOnEdit).toBe(true);
      expect(editBody.data.status.state.status).toBe('DISARMED');

      // Idempotent zero-friction manual disarm
      const manualDisarmRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/turbo/disarm',
        headers: DEFAULT_HEADERS,
        payload: {},
      });
      expect(manualDisarmRes.statusCode).toBe(200);
      expect(
        (manualDisarmRes.json() as { data: { state: { status: string; disarmReason: string } } })
          .data.state.disarmReason,
      ).toBe('MANUAL_DISARM');

      expect(handle.storage.repos.audit.verifyHashChain().valid).toBe(true);
    } finally {
      await handle.close();
    }
  });

  it('executes closed-candle Testnet dispatch, deduplicates identical bars, and keeps secrets out of logs/API', async () => {
    let nowUtcMs = BASE_NOW;
    const brokerCalls: Array<{ url: string; method: string; body?: string }> = [];
    const logChunks: string[] = [];
    const logStream = new PassThrough();
    logStream.on('data', (chunk: Buffer) => {
      logChunks.push(chunk.toString('utf8'));
    });

    const fakeFetch: BrokerFetchFn = async (url, init) => {
      brokerCalls.push({
        url,
        method: init?.method ?? 'GET',
        ...(init?.body !== undefined ? { body: String(init.body) } : {}),
      });
      const bodyStr = String(init?.body ?? '');
      const clientOrderMatch = /newClientOrderId=(lq-[0-9A-HJKMNP-TV-Z]{26})/.exec(bodyStr);
      const clientOrderId = clientOrderMatch?.[1] ?? 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0Z0';

      return new Response(
        JSON.stringify({
          orderId: 500100 + brokerCalls.length,
          clientOrderId,
          status: 'FILLED',
          executedQty: '0.0250',
          cummulativeQuoteQty: '2250.00',
          transactTime: nowUtcMs,
          fills: [
            {
              price: '90000.00',
              qty: '0.0250',
              commission: '0.0250',
              commissionAsset: 'USDT',
              tradeId: 910000 + brokerCalls.length,
            },
          ],
        }),
        { status: 200 },
      );
    };

    const handle = await createBackendApp({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => nowUtcMs },
      loggerDestination: logStream,
      configOverrides: {
        nodeEnv: 'production',
        port: 0,
        host: '127.0.0.1',
        liveTradingEnabled: false,
        binanceTestnetEnabled: true,
      },
      executionOptions: {
        fetchFn: fakeFetch,
        credentialsProvider: () => ({ apiKey: FAKE_KEY, apiSecret: FAKE_SECRET }),
      },
    });

    const address = await handle.app.listen({ host: '127.0.0.1', port: 0 });
    const wsClient = await createWsClient(`${address.replace(/^http/, 'ws')}/ws`);

    try {
      wsClient.ws.send(JSON.stringify({ v: 1, op: 'subscribe', topics: ['turbo', 'execution'] }));
      await wsClient.waitForFrame((f) => f.kind === 'snapshot_ref' && f.topic === 'turbo');

      seedEligibleSoakGate(handle.storage, BASE_NOW, (ms) => {
        nowUtcMs += ms;
      });

      const statusRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/turbo/status',
        headers: DEFAULT_HEADERS,
      });
      const statusData = (
        statusRes.json() as {
          data: { policyHash: string; activeStrategy: { strategyHash: string } };
        }
      ).data;

      await handle.app.inject({
        method: 'POST',
        url: '/api/v1/turbo/arm',
        headers: DEFAULT_HEADERS,
        payload: {
          confirmationPhrase: 'TURBO',
          policyHash: statusData.policyHash,
          pinnedStrategyHash: statusData.activeStrategy.strategyHash,
        },
      });

      const armedFrame = await wsClient.waitForFrame(
        (f) =>
          f.kind === 'delta' &&
          f.topic === 'turbo' &&
          (f.data as { kind?: string })?.kind === 'TURBO_ARMED',
      );
      expect(armedFrame.topic).toBe('turbo');

      const activeStrat = handle.storage.repos.strategies.getActiveStrategy()!;
      const stratVerId = activeStrat.activeVersion!.id;

      // 1. Forming candle (isClosed=false) MUST NOT dispatch
      const openRes = await handle.turboService.onClosedCandle({
        symbol: 'BTCUSDT',
        tf: '15m',
        candle: makeClosedCandle(nowUtcMs, false),
        provenance: {
          source: 'binance-public',
          isMock: false,
          feedState: 'HEALTHY',
          asOfUtcMs: nowUtcMs,
        },
        activeSignal: makeHealthySignal('sig-open-1', stratVerId, nowUtcMs),
      });
      expect(openRes.status).toBe('SKIPPED');
      expect(brokerCalls).toHaveLength(0);

      // 2. Closed candle with non-mock healthy feed -> DISPATCHED!
      const barCloseUtc = nowUtcMs;
      const signal = makeHealthySignal('sig-closed-1', stratVerId, barCloseUtc);
      const dispatchRes = await handle.turboService.onClosedCandle({
        symbol: 'BTCUSDT',
        tf: '15m',
        candle: makeClosedCandle(barCloseUtc, true),
        provenance: {
          source: 'binance-public',
          isMock: false,
          feedState: 'HEALTHY',
          asOfUtcMs: nowUtcMs,
        },
        activeSignal: signal,
      });

      expect(dispatchRes.status).toBe('DISPATCHED');
      if (dispatchRes.status === 'DISPATCHED') {
        expect(dispatchRes.order.mode).toBe('TURBO');
        expect(dispatchRes.order.approvalRequestId).toBeNull();
        expect(dispatchRes.order.clientOrderId).toMatch(/^lq-[0-9A-HJKMNP-TV-Z]{26}$/);
        expect(dispatchRes.order.status).toBe('FILLED');
      }
      expect(brokerCalls).toHaveLength(1);

      const wsDispatchFrame = await wsClient.waitForFrame(
        (f) =>
          f.kind === 'delta' &&
          f.topic === 'turbo' &&
          (f.data as { kind?: string })?.kind === 'TURBO_DISPATCHED',
      );
      expect(wsDispatchFrame.topic).toBe('turbo');

      // 3. Replaying the EXACT same closed candle MUST deduplicate and NOT hit broker again
      nowUtcMs += 5_000;
      const replayRes = await handle.turboService.onClosedCandle({
        symbol: 'BTCUSDT',
        tf: '15m',
        candle: makeClosedCandle(barCloseUtc, true),
        provenance: {
          source: 'binance-public',
          isMock: false,
          feedState: 'HEALTHY',
          asOfUtcMs: nowUtcMs,
        },
        activeSignal: signal,
      });
      expect(replayRes.status).toBe('SKIPPED');
      if (replayRes.status === 'SKIPPED') {
        expect(replayRes.reason).toBe('DUPLICATE_CANDLE_SIGNAL');
      }
      expect(brokerCalls).toHaveLength(1);

      // 4. Mock-feed mismatch when allowMockForTestnet=false MUST block & auto-disarm (FEED_DEGRADED)
      nowUtcMs += 31 * 60_000; // past cooldown
      const mockBarClose = nowUtcMs;
      const mockRes = await handle.turboService.onClosedCandle({
        symbol: 'BTCUSDT',
        tf: '15m',
        candle: makeClosedCandle(mockBarClose, true),
        provenance: {
          source: 'mock-seeded',
          isMock: true,
          feedState: 'HEALTHY',
          asOfUtcMs: nowUtcMs,
        },
        activeSignal: makeHealthySignal('sig-mock-1', stratVerId, mockBarClose),
      });
      expect(mockRes.status).toBe('AUTO_DISARMED');
      if (mockRes.status === 'AUTO_DISARMED') {
        expect(mockRes.disarmReason).toBe('FEED_DEGRADED');
      }
      expect(brokerCalls).toHaveLength(1);

      // Evaluations endpoint lists ledger entries
      const evalsRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/turbo/evaluations',
        headers: DEFAULT_HEADERS,
      });
      expect(evalsRes.statusCode).toBe(200);
      const evalItems = (evalsRes.json() as { data: { items: Array<{ outcome: string }> } }).data
        .items;
      expect(evalItems.length).toBeGreaterThanOrEqual(2);

      // Zero secret leakage in logs or audit
      const combinedLogs = logChunks.join('');
      expect(combinedLogs).not.toContain(FAKE_KEY);
      expect(combinedLogs).not.toContain(FAKE_SECRET);

      const auditEvents = handle.storage.repos.audit.list({ limit: 100 }).items;
      for (const ev of auditEvents) {
        expect(ev.payloadJson).not.toContain(FAKE_KEY);
        expect(ev.payloadJson).not.toContain(FAKE_SECRET);
      }
      expect(handle.storage.repos.audit.verifyHashChain().valid).toBe(true);
    } finally {
      await wsClient.close();
      await handle.close();
    }
  });

  it('auto-disarms with /ws deltas on E-Stop, strategy drift, feed degradation, UNKNOWN order, daily cap, and consecutive-loss breach', async () => {
    let nowUtcMs = BASE_NOW;
    let brokerMode: 'FILLED' | 'UNKNOWN' = 'FILLED';
    const brokerCalls: number[] = [];

    const fakeFetch: BrokerFetchFn = async (_url, init) => {
      brokerCalls.push(1);
      if (brokerMode === 'UNKNOWN') {
        return new Response(JSON.stringify({ code: -1000, msg: 'Unknown execution error' }), {
          status: 500,
        });
      }
      const bodyStr = String(init?.body ?? '');
      const clientOrderMatch = /newClientOrderId=(lq-[0-9A-HJKMNP-TV-Z]{26})/.exec(bodyStr);
      const clientOrderId = clientOrderMatch?.[1] ?? 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0Z0';
      return new Response(
        JSON.stringify({
          orderId: 600100 + brokerCalls.length,
          clientOrderId,
          status: 'FILLED',
          executedQty: '0.0250',
          cummulativeQuoteQty: '2250.00',
          transactTime: nowUtcMs,
          fills: [
            {
              price: '90000.00',
              qty: '0.0250',
              commission: '0.0250',
              commissionAsset: 'USDT',
              tradeId: 920000 + brokerCalls.length,
            },
          ],
        }),
        { status: 200 },
      );
    };

    const handle = await createBackendApp({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => nowUtcMs },
      configOverrides: {
        nodeEnv: 'production',
        port: 0,
        host: '127.0.0.1',
        liveTradingEnabled: false,
        binanceTestnetEnabled: true,
      },
      executionOptions: {
        fetchFn: fakeFetch,
        credentialsProvider: () => ({ apiKey: FAKE_KEY, apiSecret: FAKE_SECRET }),
      },
    });

    const address = await handle.app.listen({ host: '127.0.0.1', port: 0 });
    const wsClient = await createWsClient(`${address.replace(/^http/, 'ws')}/ws`);

    const armNow = async () => {
      const sRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/turbo/status',
        headers: DEFAULT_HEADERS,
      });
      const sData = (
        sRes.json() as {
          data: { policyHash: string; activeStrategy: { strategyHash: string } };
        }
      ).data;
      const aRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/turbo/arm',
        headers: DEFAULT_HEADERS,
        payload: {
          confirmationPhrase: 'TURBO',
          policyHash: sData.policyHash,
          pinnedStrategyHash: sData.activeStrategy.strategyHash,
        },
      });
      expect(aRes.statusCode).toBe(200);
    };

    const getTurboStatus = async () => {
      const r = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/turbo/status',
        headers: DEFAULT_HEADERS,
      });
      return (
        r.json() as {
          data: { state: { status: string; disarmReason: string | null } };
        }
      ).data.state;
    };

    try {
      wsClient.ws.send(JSON.stringify({ v: 1, op: 'subscribe', topics: ['turbo'] }));
      await wsClient.waitForFrame((f) => f.kind === 'snapshot_ref' && f.topic === 'turbo');

      seedEligibleSoakGate(handle.storage, BASE_NOW, (ms) => {
        nowUtcMs += ms;
      });

      // Lower caps for testing daily order & consecutive-loss breakers cleanly
      await handle.app.inject({
        method: 'PATCH',
        url: '/api/v1/turbo/policy',
        headers: DEFAULT_HEADERS,
        payload: {
          maxOrdersPerDay: 2,
          maxConsecutiveLosses: 1,
          cooldownMinutes: 0,
        },
      });

      // 1. E-Stop trigger -> AUTO_DISARMED (E_STOP_ACTIVE) + /ws delta
      await armNow();
      await handle.app.inject({
        method: 'POST',
        url: '/api/v1/safety/emergency-stop',
        headers: DEFAULT_HEADERS,
        payload: { scope: 'ALL', reason: 'Chaos E-Stop interruption' },
      });
      expect(await getTurboStatus()).toMatchObject({
        status: 'AUTO_DISARMED',
        disarmReason: 'E_STOP_ACTIVE',
      });
      const estopWs = await wsClient.waitForFrame(
        (f) =>
          f.kind === 'delta' &&
          f.topic === 'turbo' &&
          (f.data as { disarmReason?: string })?.disarmReason === 'E_STOP_ACTIVE',
      );
      expect(estopWs.topic).toBe('turbo');

      await handle.app.inject({
        method: 'POST',
        url: '/api/v1/safety/emergency-stop/disarm',
        headers: DEFAULT_HEADERS,
        payload: { confirmationPhrase: 'DISARM', reason: 'Clear for strategy drift check' },
      });

      // 2. Strategy switch -> AUTO_DISARMED (STRATEGY_HASH_DRIFT)
      const customRuleAst = {
        ...SMC_ICT_BASELINE_RULE_AST,
        minConfluences: 1,
      };
      const customHash = computeStrategyHash({ ...DEFAULT_SMC_BASELINE_PARAMS }, customRuleAst);
      const customStrat = handle.storage.repos.strategies.createStrategy({
        name: 'Turbo Drift Custom Strategy',
        params: { ...DEFAULT_SMC_BASELINE_PARAMS },
        ruleAst: customRuleAst,
        strategyHash: customHash,
        audit: { source: 'test:turbo-drift' },
      });

      await armNow();
      await handle.app.inject({
        method: 'POST',
        url: `/api/v1/strategies/${customStrat.strategy.id}/activate`,
        headers: DEFAULT_HEADERS,
      });
      expect(await getTurboStatus()).toMatchObject({
        status: 'AUTO_DISARMED',
        disarmReason: 'STRATEGY_HASH_DRIFT',
      });
      await wsClient.waitForFrame(
        (f) =>
          f.kind === 'delta' &&
          f.topic === 'turbo' &&
          (f.data as { disarmReason?: string })?.disarmReason === 'STRATEGY_HASH_DRIFT',
      );

      // Re-activate default baseline strategy
      const baseline = handle.storage.repos.strategies.getStrategyBySlug('smc-ict-baseline')!;
      await handle.app.inject({
        method: 'POST',
        url: `/api/v1/strategies/${baseline.id}/activate`,
        headers: DEFAULT_HEADERS,
      });

      // 3. Feed degradation -> AUTO_DISARMED (FEED_DEGRADED)
      await armNow();
      handle.marketAdapter.mockAdapter.setScenario('stale_dropout');
      await handle.emitMockTick();
      expect(await getTurboStatus()).toMatchObject({
        status: 'AUTO_DISARMED',
        disarmReason: 'FEED_DEGRADED',
      });
      await wsClient.waitForFrame(
        (f) =>
          f.kind === 'delta' &&
          f.topic === 'turbo' &&
          (f.data as { disarmReason?: string })?.disarmReason === 'FEED_DEGRADED',
      );
      handle.marketAdapter.mockAdapter.setScenario('normal');
      await handle.emitMockTick();

      // 4. UNKNOWN broker order lock -> AUTO_DISARMED (UNKNOWN_ORDER_LOCK)
      await armNow();
      brokerMode = 'UNKNOWN';
      nowUtcMs += 60_000;
      const unknownCandleClose = nowUtcMs;
      const unknownOut = await handle.turboService.onClosedCandle({
        symbol: 'BTCUSDT',
        tf: '15m',
        candle: makeClosedCandle(unknownCandleClose, true),
        provenance: {
          source: 'binance-public',
          isMock: false,
          feedState: 'HEALTHY',
          asOfUtcMs: nowUtcMs,
        },
        activeSignal: makeHealthySignal(
          'sig-unknown-1',
          baseline.activeVersion!.id,
          unknownCandleClose,
        ),
      });
      expect(unknownOut.status).toBe('BROKER_UNKNOWN');
      expect(await getTurboStatus()).toMatchObject({
        status: 'AUTO_DISARMED',
        disarmReason: 'UNKNOWN_ORDER_LOCK',
      });
      await wsClient.waitForFrame(
        (f) =>
          f.kind === 'delta' &&
          f.topic === 'turbo' &&
          (f.data as { disarmReason?: string })?.disarmReason === 'UNKNOWN_ORDER_LOCK',
      );

      // Reconcile UNKNOWN order cleanly so we can test cap & loss breakers
      const unknownOrd = handle.storage.repos.live.listOrders({ status: 'UNKNOWN' }).items[0]!;
      handle.storage.repos.live.recordBrokerOutcome({
        orderId: unknownOrd.id,
        approvalRequestId: null,
        brokerOrderId: 'reconciled-brk-1',
        orderStatus: 'CANCELLED',
        reconciliationNote: 'Not found on broker during test reconciliation',
        audit: { source: 'test:reconcile' },
      });

      // 5. Daily order cap breach (maxOrdersPerDay = 1) -> AUTO_DISARMED (DAILY_ORDER_CAP)
      // Advance to next UTC day so prior test dispatches don't share today's daily window
      nowUtcMs += 86_400_000;
      brokerMode = 'FILLED';
      await handle.app.inject({
        method: 'PATCH',
        url: '/api/v1/turbo/policy',
        headers: DEFAULT_HEADERS,
        payload: { maxOrdersPerDay: 1 },
      });
      await armNow();
      const dayCapBar1 = nowUtcMs;
      const firstFill = await handle.turboService.onClosedCandle({
        symbol: 'BTCUSDT',
        tf: '15m',
        candle: makeClosedCandle(dayCapBar1, true),
        provenance: {
          source: 'binance-public',
          isMock: false,
          feedState: 'HEALTHY',
          asOfUtcMs: nowUtcMs,
        },
        activeSignal: makeHealthySignal('sig-cap-1', baseline.activeVersion!.id, dayCapBar1),
      });
      expect(firstFill.status).toBe('DISPATCHED');

      nowUtcMs += 900_000;
      const dayCapBar2 = nowUtcMs;
      const secondBar = await handle.turboService.onClosedCandle({
        symbol: 'BTCUSDT',
        tf: '15m',
        candle: makeClosedCandle(dayCapBar2, true),
        provenance: {
          source: 'binance-public',
          isMock: false,
          feedState: 'HEALTHY',
          asOfUtcMs: nowUtcMs,
        },
        activeSignal: makeHealthySignal('sig-cap-2', baseline.activeVersion!.id, dayCapBar2),
      });
      expect(secondBar.status).toBe('AUTO_DISARMED');
      if (secondBar.status === 'AUTO_DISARMED') {
        expect(secondBar.disarmReason).toBe('DAILY_ORDER_CAP');
      }
      await wsClient.waitForFrame(
        (f) =>
          f.kind === 'delta' &&
          f.topic === 'turbo' &&
          (f.data as { disarmReason?: string })?.disarmReason === 'DAILY_ORDER_CAP',
      );

      // 6. Consecutive-loss breaker (maxConsecutiveLosses = 1) -> AUTO_DISARMED (CONSECUTIVE_LOSS_BREAKER)
      await handle.app.inject({
        method: 'PATCH',
        url: '/api/v1/turbo/policy',
        headers: DEFAULT_HEADERS,
        payload: { maxOrdersPerDay: 5, maxConsecutiveLosses: 1 },
      });
      await armNow();

      const openPos = handle.storage.repos.live.listPositions({ status: 'OPEN' })[0]!;
      handle.storage.repos.live.closePositionRecord(openPos.id, '-50.00', '10000.00', {
        source: 'test:loss-close',
      });
      handle.eventBus.emit({
        type: 'PositionClosed',
        source: 'test:loss-close',
        payload: { positionId: openPos.id, realizedPnl: '-50.00' },
      });

      expect(await getTurboStatus()).toMatchObject({
        status: 'AUTO_DISARMED',
        disarmReason: 'CONSECUTIVE_LOSS_BREAKER',
      });
      await wsClient.waitForFrame(
        (f) =>
          f.kind === 'delta' &&
          f.topic === 'turbo' &&
          (f.data as { disarmReason?: string })?.disarmReason === 'CONSECUTIVE_LOSS_BREAKER',
      );

      expect(handle.storage.repos.audit.verifyHashChain().valid).toBe(true);
    } finally {
      await wsClient.close();
      await handle.close();
    }
  });
});
