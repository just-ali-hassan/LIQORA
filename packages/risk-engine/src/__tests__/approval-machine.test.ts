import { describe, expect, it } from 'vitest';
import type {
  ApprovalTicket,
  RiskAccountSnapshot,
  RiskMarketSnapshot,
  RiskOrderIntent,
} from '@liqora/contracts';
import {
  computeApprovalHash,
  createApprovalTicket,
  createInitialEmergencyStopState,
  disarmEmergencyStop,
  engageEmergencyStop,
  mintApprovalToken,
  transitionApprovalTicket,
  verifyApprovalToken,
  verifyTicketApprovalHash,
} from '../index.js';

const NOW_UTC = 1_765_480_000_000;
const TICKET_ID = '01JEZ9W8R0A7V5T4Q3N2M1K0J0';
const IDEMPOTENCY_KEY = 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0J1';
const HMAC_SECRET = 'liqora-phase8-test-ephemeral-hmac-secret-256bit';

function makeAccount(): RiskAccountSnapshot {
  return {
    equity: '10000.00',
    balance: '10000.00',
    freeMargin: '10000.00',
    peakEquity: '10000.00',
    openPositionsCount: 0,
    openRiskAmount: '0.00',
    openRiskPct: 0,
    symbolNotionalExposureBySymbol: {},
    dailyLossPct: 0,
    weeklyLossPct: 0,
    dailyTradeCount: 0,
    consecutiveLosses: 0,
    tiltLocked: false,
    tiltCooldownUntilUtcMs: null,
  };
}

function makeMarket(nowUtcMs = NOW_UTC): RiskMarketSnapshot {
  return {
    symbol: 'BTCUSDT',
    feedState: 'HEALTHY',
    lastFeedUpdateUtcMs: nowUtcMs - 500,
    markPrice: '90000.00',
    clockDriftMs: 25,
  };
}

function makeIntent(): RiskOrderIntent & { readonly idempotencyKey: typeof IDEMPOTENCY_KEY } {
  return {
    idempotencyKey: IDEMPOTENCY_KEY,
    signalId: '01JEZ9W8R0A7V5T4Q3N2M1K0J2',
    strategyId: 'smc-ict-baseline',
    symbol: 'BTCUSDT',
    side: 'BUY',
    orderType: 'LIMIT',
    entryPrice: '90000.00',
    stopLoss: '88000.00',
    takeProfit: '95000.00',
    executionTarget: 'testnet',
    priceScale: 2,
    qtyScale: 4,
    moneyScale: 2,
  };
}

describe('@liqora/risk-engine Emergency Stop state machine', () => {
  it('engages immediately with 1 tap and requires exact DISARM phrase + reason to release', () => {
    const initial = createInitialEmergencyStopState();
    expect(initial.status).toBe('DISARMED');
    expect(initial.closeOpenPositionsOnStop).toBe(false);

    const engaged = engageEmergencyStop(initial, {
      action: 'ENGAGE',
      reason: 'Owner 1-tap kill switch',
      source: 'OWNER_UI',
      occurredAtUtc: NOW_UTC,
    });
    expect(engaged.ok).toBe(true);
    if (!engaged.ok) return;
    expect(engaged.state.status).toBe('ENGAGED');
    expect(engaged.state.engaged).toBe(true);
    expect(engaged.state.closeOpenPositionsOnStop).toBe(false);
    expect(engaged.event.sequence).toBe(1);

    const wrongPhrase = disarmEmergencyStop(engaged.state, {
      action: 'DISARM',
      confirmationPhrase: 'disarm',
      reason: 'Feed is healthy now',
      source: 'OWNER_UI',
      occurredAtUtc: NOW_UTC + 1000,
    });
    expect(wrongPhrase.ok).toBe(false);
    if (!wrongPhrase.ok) {
      expect(wrongPhrase.errorCode).toBe('CONFIRMATION_REQUIRED');
    }

    const shortReason = disarmEmergencyStop(engaged.state, {
      action: 'DISARM',
      confirmationPhrase: 'DISARM',
      reason: 'ok',
      source: 'OWNER_UI',
      occurredAtUtc: NOW_UTC + 1000,
    });
    expect(shortReason.ok).toBe(false);

    const disarmed = disarmEmergencyStop(engaged.state, {
      action: 'DISARM',
      confirmationPhrase: 'DISARM',
      reason: 'Feed & clock drift verified clean',
      source: 'OWNER_UI',
      occurredAtUtc: NOW_UTC + 2000,
    });
    expect(disarmed.ok).toBe(true);
    if (!disarmed.ok) return;
    expect(disarmed.state.status).toBe('DISARMED');
    expect(disarmed.state.engaged).toBe(false);

    const doubleDisarm = disarmEmergencyStop(disarmed.state, {
      action: 'DISARM',
      confirmationPhrase: 'DISARM',
      reason: 'Already disarmed',
      source: 'OWNER_UI',
      occurredAtUtc: NOW_UTC + 3000,
    });
    expect(doubleDisarm.ok).toBe(false);
  });
});

describe('@liqora/risk-engine Approval State Machine & HMAC Tokens', () => {
  it('enforces full lifecycle PENDING -> APPROVED -> DISPATCHED -> PARTIAL -> FILLED', () => {
    const eStop = createInitialEmergencyStopState();
    const created = createApprovalTicket({
      id: TICKET_ID,
      intent: makeIntent(),
      account: makeAccount(),
      market: makeMarket(),
      emergencyStop: eStop,
      nowUtcMs: NOW_UTC,
    });

    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.ticket.status).toBe('PENDING');
    expect(created.ticket.expiresAtUtc).toBe(NOW_UTC + 30_000);
    expect(verifyTicketApprovalHash(created.ticket).valid).toBe(true);

    // Cannot skip directly PENDING -> DISPATCHED
    const jumpAttempt = transitionApprovalTicket(created.ticket, {
      action: 'DISPATCH',
      expectedApprovalHash: created.ticket.approvalHash,
      idempotencyKey: IDEMPOTENCY_KEY,
      nowUtcMs: NOW_UTC + 1000,
      emergencyStop: eStop,
    });
    expect(jumpAttempt.ok).toBe(false);
    if (!jumpAttempt.ok) {
      expect(jumpAttempt.errorCode).toBe('APPROVAL_REQUIRED');
    }

    // Human APPROVE at +5s
    const approved = transitionApprovalTicket(created.ticket, {
      action: 'APPROVE',
      expectedApprovalHash: created.ticket.approvalHash,
      idempotencyKey: IDEMPOTENCY_KEY,
      nowUtcMs: NOW_UTC + 5000,
      account: makeAccount(),
      market: makeMarket(NOW_UTC + 5000),
      emergencyStop: eStop,
    });
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    expect(approved.ticket.status).toBe('APPROVED');
    expect(approved.ticket.approvedAtUtc).toBe(NOW_UTC + 5000);

    // DISPATCH at +6s
    const dispatched = transitionApprovalTicket(approved.ticket, {
      action: 'DISPATCH',
      expectedApprovalHash: approved.ticket.approvalHash,
      idempotencyKey: IDEMPOTENCY_KEY,
      nowUtcMs: NOW_UTC + 6000,
      emergencyStop: eStop,
    });
    expect(dispatched.ok).toBe(true);
    if (!dispatched.ok) return;
    expect(dispatched.ticket.status).toBe('DISPATCHED');

    // PARTIAL fill
    const halfQty = (Number(dispatched.ticket.quantity) / 2).toFixed(4);
    const partial = transitionApprovalTicket(dispatched.ticket, {
      action: 'RECORD_FILL',
      filledQuantity: halfQty,
      brokerOrderId: 'BINANCE-1001',
      nowUtcMs: NOW_UTC + 7000,
      isFinal: false,
    });
    expect(partial.ok).toBe(true);
    if (!partial.ok) return;
    expect(partial.ticket.status).toBe('PARTIAL');

    // FILLED
    const filled = transitionApprovalTicket(partial.ticket, {
      action: 'RECORD_FILL',
      filledQuantity: partial.ticket.quantity,
      nowUtcMs: NOW_UTC + 8000,
      isFinal: true,
    });
    expect(filled.ok).toBe(true);
    if (!filled.ok) return;
    expect(filled.ticket.status).toBe('FILLED');
    expect(filled.ticket.terminalAtUtc).toBe(NOW_UTC + 8000);

    // Terminal state rejects further transitions
    const afterTerminal = transitionApprovalTicket(filled.ticket, {
      action: 'CANCEL',
      reason: 'Too late',
      nowUtcMs: NOW_UTC + 9000,
    });
    expect(afterTerminal.ok).toBe(false);
  });

  it('detects any price/SL/size tamper via approvalHash verification', () => {
    const eStop = createInitialEmergencyStopState();
    const created = createApprovalTicket({
      id: TICKET_ID,
      intent: makeIntent(),
      account: makeAccount(),
      market: makeMarket(),
      emergencyStop: eStop,
      nowUtcMs: NOW_UTC,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const tamperedTicket: ApprovalTicket = {
      ...created.ticket,
      stopLoss: '87999.00', // mutated SL after creation!
    };

    const res = transitionApprovalTicket(tamperedTicket, {
      action: 'APPROVE',
      expectedApprovalHash: created.ticket.approvalHash,
      idempotencyKey: IDEMPOTENCY_KEY,
      nowUtcMs: NOW_UTC + 1000,
      account: makeAccount(),
      market: makeMarket(NOW_UTC + 1000),
      emergencyStop: eStop,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errorCode).toBe('APPROVAL_HASH_MISMATCH');
    }

    const wrongCallerHash = transitionApprovalTicket(created.ticket, {
      action: 'APPROVE',
      expectedApprovalHash: computeApprovalHash({
        ...created.ticket,
        quantity: '9.9999',
      }),
      idempotencyKey: IDEMPOTENCY_KEY,
      nowUtcMs: NOW_UTC + 1000,
      account: makeAccount(),
      market: makeMarket(NOW_UTC + 1000),
      emergencyStop: eStop,
    });
    expect(wrongCallerHash.ok).toBe(false);
    if (!wrongCallerHash.ok) {
      expect(wrongCallerHash.errorCode).toBe('APPROVAL_HASH_MISMATCH');
    }
  });

  it('auto-expires tickets when nowUtc > expiresAtUtc and vetoes approval or dispatch', () => {
    const eStop = createInitialEmergencyStopState();
    const created = createApprovalTicket({
      id: TICKET_ID,
      intent: makeIntent(),
      account: makeAccount(),
      market: makeMarket(),
      emergencyStop: eStop,
      nowUtcMs: NOW_UTC,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const expiredApprove = transitionApprovalTicket(created.ticket, {
      action: 'APPROVE',
      expectedApprovalHash: created.ticket.approvalHash,
      idempotencyKey: IDEMPOTENCY_KEY,
      nowUtcMs: NOW_UTC + 30_001,
      account: makeAccount(),
      market: makeMarket(NOW_UTC + 30_001),
      emergencyStop: eStop,
    });
    expect(expiredApprove.ok).toBe(false);
    expect(expiredApprove.ticket.status).toBe('EXPIRED');
    if (!expiredApprove.ok) {
      expect(expiredApprove.errorCode).toBe('APPROVAL_EXPIRED');
    }

    // Also test APPROVED ticket expiring right before DISPATCH
    const approved = transitionApprovalTicket(created.ticket, {
      action: 'APPROVE',
      expectedApprovalHash: created.ticket.approvalHash,
      idempotencyKey: IDEMPOTENCY_KEY,
      nowUtcMs: NOW_UTC + 29_000,
      account: makeAccount(),
      market: makeMarket(NOW_UTC + 29_000),
      emergencyStop: eStop,
    });
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;

    const expiredDispatch = transitionApprovalTicket(approved.ticket, {
      action: 'DISPATCH',
      expectedApprovalHash: approved.ticket.approvalHash,
      idempotencyKey: IDEMPOTENCY_KEY,
      nowUtcMs: NOW_UTC + 30_001,
      emergencyStop: eStop,
    });
    expect(expiredDispatch.ok).toBe(false);
    expect(expiredDispatch.ticket.status).toBe('EXPIRED');
    if (!expiredDispatch.ok) {
      expect(expiredDispatch.errorCode).toBe('APPROVAL_EXPIRED');
    }
  });

  it('enforces unbypassable E-Stop preemption on create, approve, and dispatch', () => {
    const disarmed = createInitialEmergencyStopState();
    const engagedRes = engageEmergencyStop(disarmed, {
      action: 'ENGAGE',
      reason: 'Sudden volatility halt',
      source: 'OWNER_UI',
      occurredAtUtc: NOW_UTC,
    });
    expect(engagedRes.ok).toBe(true);
    if (!engagedRes.ok) return;
    const engaged = engagedRes.state;

    // 1. Veto creation
    const createBlocked = createApprovalTicket({
      id: TICKET_ID,
      intent: makeIntent(),
      account: makeAccount(),
      market: makeMarket(),
      emergencyStop: engaged,
      nowUtcMs: NOW_UTC,
    });
    expect(createBlocked.ok).toBe(false);
    if (!createBlocked.ok) {
      expect(createBlocked.vetoReasons).toContain('E_STOP_ACTIVE');
    }

    // 2. Create while disarmed, then engage E-Stop before APPROVE & before DISPATCH
    const created = createApprovalTicket({
      id: TICKET_ID,
      intent: makeIntent(),
      account: makeAccount(),
      market: makeMarket(),
      emergencyStop: disarmed,
      nowUtcMs: NOW_UTC,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const approveBlocked = transitionApprovalTicket(created.ticket, {
      action: 'APPROVE',
      expectedApprovalHash: created.ticket.approvalHash,
      idempotencyKey: IDEMPOTENCY_KEY,
      nowUtcMs: NOW_UTC + 1000,
      account: makeAccount(),
      market: makeMarket(NOW_UTC + 1000),
      emergencyStop: engaged,
    });
    expect(approveBlocked.ok).toBe(false);
    if (!approveBlocked.ok) {
      expect(approveBlocked.errorCode).toBe('E_STOP_ACTIVE');
    }

    const approved = transitionApprovalTicket(created.ticket, {
      action: 'APPROVE',
      expectedApprovalHash: created.ticket.approvalHash,
      idempotencyKey: IDEMPOTENCY_KEY,
      nowUtcMs: NOW_UTC + 1000,
      account: makeAccount(),
      market: makeMarket(NOW_UTC + 1000),
      emergencyStop: disarmed,
    });
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;

    const dispatchBlocked = transitionApprovalTicket(approved.ticket, {
      action: 'DISPATCH',
      expectedApprovalHash: approved.ticket.approvalHash,
      idempotencyKey: IDEMPOTENCY_KEY,
      nowUtcMs: NOW_UTC + 2000,
      emergencyStop: engaged,
    });
    expect(dispatchBlocked.ok).toBe(false);
    if (!dispatchBlocked.ok) {
      expect(dispatchBlocked.errorCode).toBe('E_STOP_ACTIVE');
    }
  });

  it('enforces lq-<ULID> idempotency across create, approve, and dispatch', () => {
    const eStop = createInitialEmergencyStopState();
    const created = createApprovalTicket({
      id: TICKET_ID,
      intent: makeIntent(),
      account: makeAccount(),
      market: makeMarket(),
      emergencyStop: eStop,
      nowUtcMs: NOW_UTC,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const registry = new Map<string, ApprovalTicket>([
      [created.ticket.idempotencyKey, created.ticket],
    ]);

    // Same key + same payload => idempotentReplay: true
    const replayCreate = createApprovalTicket({
      id: '01JEZ9W8R0A7V5T4Q3N2M1K0J9',
      intent: makeIntent(),
      account: makeAccount(),
      market: makeMarket(),
      emergencyStop: eStop,
      nowUtcMs: NOW_UTC + 500,
      existingTicketsByIdempotencyKey: registry,
    });
    expect(replayCreate.ok).toBe(true);
    if (replayCreate.ok) {
      expect(replayCreate.idempotentReplay).toBe(true);
      expect(replayCreate.ticket.id).toBe(created.ticket.id);
    }

    // Same key + mutated entryPrice => DUPLICATE_IDEMPOTENCY_KEY conflict
    const conflictCreate = createApprovalTicket({
      id: '01JEZ9W8R0A7V5T4Q3N2M1K0J9',
      intent: { ...makeIntent(), entryPrice: '90100.00' },
      account: makeAccount(),
      market: makeMarket(),
      emergencyStop: eStop,
      nowUtcMs: NOW_UTC + 500,
      existingTicketsByIdempotencyKey: registry,
    });
    expect(conflictCreate.ok).toBe(false);
    if (!conflictCreate.ok) {
      expect(conflictCreate.errorCode).toBe('DUPLICATE_IDEMPOTENCY_KEY');
    }

    const approved = transitionApprovalTicket(created.ticket, {
      action: 'APPROVE',
      expectedApprovalHash: created.ticket.approvalHash,
      idempotencyKey: IDEMPOTENCY_KEY,
      nowUtcMs: NOW_UTC + 1000,
      account: makeAccount(),
      market: makeMarket(NOW_UTC + 1000),
      emergencyStop: eStop,
    });
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;

    // Duplicate APPROVE returns idempotentReplay: true
    const approveReplay = transitionApprovalTicket(approved.ticket, {
      action: 'APPROVE',
      expectedApprovalHash: approved.ticket.approvalHash,
      idempotencyKey: IDEMPOTENCY_KEY,
      nowUtcMs: NOW_UTC + 1100,
      account: makeAccount(),
      market: makeMarket(NOW_UTC + 1100),
      emergencyStop: eStop,
    });
    expect(approveReplay.ok).toBe(true);
    if (approveReplay.ok) {
      expect(approveReplay.idempotentReplay).toBe(true);
    }

    const dispatched = transitionApprovalTicket(approved.ticket, {
      action: 'DISPATCH',
      expectedApprovalHash: approved.ticket.approvalHash,
      idempotencyKey: IDEMPOTENCY_KEY,
      nowUtcMs: NOW_UTC + 2000,
      emergencyStop: eStop,
    });
    expect(dispatched.ok).toBe(true);
    if (!dispatched.ok) return;

    // Duplicate DISPATCH never double-dispatches
    const dispatchReplay = transitionApprovalTicket(dispatched.ticket, {
      action: 'DISPATCH',
      expectedApprovalHash: dispatched.ticket.approvalHash,
      idempotencyKey: IDEMPOTENCY_KEY,
      nowUtcMs: NOW_UTC + 2100,
      emergencyStop: eStop,
    });
    expect(dispatchReplay.ok).toBe(true);
    if (dispatchReplay.ok) {
      expect(dispatchReplay.idempotentReplay).toBe(true);
      expect(dispatchReplay.ticket.dispatchedAtUtc).toBe(NOW_UTC + 2000);
    }
  });

  it('mints and verifies single-use 30s HMAC-SHA256 approval tokens', () => {
    const payloadHash = 'a'.repeat(64);
    const { token } = mintApprovalToken({
      tokenId: 'tok_01',
      clientOrderId: IDEMPOTENCY_KEY,
      payloadHash,
      mode: 'APPROVAL',
      issuedAtUtc: NOW_UTC,
      ttlMs: 30_000,
      secret: HMAC_SECRET,
    });

    const consumed = new Set<string>();
    const ok = verifyApprovalToken(token, payloadHash, NOW_UTC + 10_000, {
      secret: HMAC_SECRET,
      expectedClientOrderId: IDEMPOTENCY_KEY,
      consumedTokenIds: consumed,
    });
    expect(ok.valid).toBe(true);

    // Replay rejected
    const replay = verifyApprovalToken(token, payloadHash, NOW_UTC + 11_000, {
      secret: HMAC_SECRET,
      consumedTokenIds: consumed,
    });
    expect(replay.valid).toBe(false);

    // Expiry rejected
    const expired = verifyApprovalToken(token, payloadHash, NOW_UTC + 30_001, {
      secret: HMAC_SECRET,
    });
    expect(expired.valid).toBe(false);

    // Payload hash mismatch rejected
    const mismatch = verifyApprovalToken(token, 'b'.repeat(64), NOW_UTC + 5_000, {
      secret: HMAC_SECRET,
    });
    expect(mismatch.valid).toBe(false);

    // Missing secret fails closed (backwards-compatible 3-arg call)
    const noSecret = verifyApprovalToken(token, payloadHash, NOW_UTC + 5_000);
    expect(noSecret.valid).toBe(false);

    // TTL > 30s rejected at mint
    expect(() =>
      mintApprovalToken({
        tokenId: 'tok_02',
        clientOrderId: IDEMPOTENCY_KEY,
        payloadHash,
        mode: 'APPROVAL',
        issuedAtUtc: NOW_UTC,
        ttlMs: 30_001,
        secret: HMAC_SECRET,
      }),
    ).toThrow();

    // Additional mint validation errors
    expect(() =>
      mintApprovalToken({
        tokenId: 'tok_03',
        clientOrderId: IDEMPOTENCY_KEY,
        payloadHash,
        mode: 'APPROVAL',
        issuedAtUtc: NOW_UTC,
        secret: 'short',
      }),
    ).toThrow();
    expect(() =>
      mintApprovalToken({
        tokenId: 'tok_04',
        clientOrderId: 'bad-id' as typeof IDEMPOTENCY_KEY,
        payloadHash,
        mode: 'APPROVAL',
        issuedAtUtc: NOW_UTC,
        secret: HMAC_SECRET,
      }),
    ).toThrow();
    expect(() =>
      mintApprovalToken({
        tokenId: 'tok_05',
        clientOrderId: IDEMPOTENCY_KEY,
        payloadHash: 'not-hex',
        mode: 'APPROVAL',
        issuedAtUtc: NOW_UTC,
        secret: HMAC_SECRET,
      }),
    ).toThrow();
    expect(() =>
      mintApprovalToken({
        tokenId: 'tok_06',
        clientOrderId: IDEMPOTENCY_KEY,
        payloadHash,
        mode: 'APPROVAL',
        issuedAtUtc: -1,
        secret: HMAC_SECRET,
      }),
    ).toThrow();

    // Malformed token, wrong timestamp, clientOrderId mismatch, before issuedAtUtc
    expect(verifyApprovalToken(token, payloadHash, -1, { secret: HMAC_SECRET }).valid).toBe(false);
    expect(
      verifyApprovalToken('invalid-no-dot', payloadHash, NOW_UTC, { secret: HMAC_SECRET }).valid,
    ).toBe(false);
    expect(verifyApprovalToken('a.b.c', payloadHash, NOW_UTC, { secret: HMAC_SECRET }).valid).toBe(
      false,
    );
    expect(
      verifyApprovalToken(`${token}x`, payloadHash, NOW_UTC, { secret: HMAC_SECRET }).valid,
    ).toBe(false);
    expect(
      verifyApprovalToken(token, payloadHash, NOW_UTC - 1, { secret: HMAC_SECRET }).valid,
    ).toBe(false);
    expect(
      verifyApprovalToken(token, payloadHash, NOW_UTC + 1000, {
        secret: Buffer.from(HMAC_SECRET, 'utf8'),
        expectedClientOrderId: 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0ZZ',
      }).valid,
    ).toBe(false);
  });

  it('covers validation, LIVE_LOCKED transitions, live risk re-check failure, REJECT/CANCEL/EXPIRE, and E-Stop invalid engage', () => {
    const eStop = createInitialEmergencyStopState();
    const badEngage = engageEmergencyStop(eStop, {
      action: 'ENGAGE',
      reason: '',
      source: 'OWNER_UI',
      occurredAtUtc: NOW_UTC,
    });
    expect(badEngage.ok).toBe(false);

    // Invalid ticket creation inputs
    expect(
      createApprovalTicket({
        id: 'bad-ulid',
        intent: makeIntent(),
        account: makeAccount(),
        market: makeMarket(),
        emergencyStop: eStop,
        nowUtcMs: NOW_UTC,
      }).ok,
    ).toBe(false);
    expect(
      createApprovalTicket({
        id: TICKET_ID,
        intent: { ...makeIntent(), idempotencyKey: 'bad' as typeof IDEMPOTENCY_KEY },
        account: makeAccount(),
        market: makeMarket(),
        emergencyStop: eStop,
        nowUtcMs: NOW_UTC,
      }).ok,
    ).toBe(false);
    expect(
      createApprovalTicket({
        id: TICKET_ID,
        intent: makeIntent(),
        account: makeAccount(),
        market: makeMarket(),
        emergencyStop: eStop,
        nowUtcMs: -10,
      }).ok,
    ).toBe(false);
    expect(
      createApprovalTicket({
        id: TICKET_ID,
        intent: makeIntent(),
        account: makeAccount(),
        market: makeMarket(),
        emergencyStop: eStop,
        nowUtcMs: NOW_UTC,
        ttlMs: 0,
      }).ok,
    ).toBe(false);

    const created = createApprovalTicket({
      id: TICKET_ID,
      intent: makeIntent(),
      account: makeAccount(),
      market: makeMarket(),
      emergencyStop: eStop,
      nowUtcMs: NOW_UTC,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    // Invalid nowUtcMs on transition
    expect(
      transitionApprovalTicket(created.ticket, {
        action: 'EXPIRE',
        nowUtcMs: -1,
      }).ok,
    ).toBe(false);

    // Premature EXPIRE fails
    expect(
      transitionApprovalTicket(created.ticket, {
        action: 'EXPIRE',
        nowUtcMs: NOW_UTC + 1000,
      }).ok,
    ).toBe(false);

    // Explicit EXPIRE after TTL succeeds
    const explicitExpired = transitionApprovalTicket(created.ticket, {
      action: 'EXPIRE',
      nowUtcMs: NOW_UTC + 30_001,
    });
    expect(explicitExpired.ok).toBe(true);
    expect(explicitExpired.ticket.status).toBe('EXPIRED');

    // APPROVE fails if live risk re-check detects stale market
    const staleApprove = transitionApprovalTicket(created.ticket, {
      action: 'APPROVE',
      expectedApprovalHash: created.ticket.approvalHash,
      idempotencyKey: IDEMPOTENCY_KEY,
      nowUtcMs: NOW_UTC + 1000,
      account: makeAccount(),
      market: { ...makeMarket(NOW_UTC + 1000), feedState: 'STALE' },
      emergencyStop: eStop,
    });
    expect(staleApprove.ok).toBe(false);
    if (!staleApprove.ok) {
      expect(staleApprove.errorCode).toBe('RISK_VETOED');
    }

    // Mismatched idempotencyKey on APPROVE
    const badApproveKey = transitionApprovalTicket(created.ticket, {
      action: 'APPROVE',
      expectedApprovalHash: created.ticket.approvalHash,
      idempotencyKey: 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0ZZ',
      nowUtcMs: NOW_UTC + 1000,
      account: makeAccount(),
      market: makeMarket(NOW_UTC + 1000),
      emergencyStop: eStop,
    });
    expect(badApproveKey.ok).toBe(false);

    // Explicit REJECT and terminal rejection
    const rejected = transitionApprovalTicket(created.ticket, {
      action: 'REJECT',
      reason: 'Owner declined setup',
      nowUtcMs: NOW_UTC + 1000,
    });
    expect(rejected.ok).toBe(true);
    expect(rejected.ticket.status).toBe('REJECTED');

    expect(
      transitionApprovalTicket(rejected.ticket, {
        action: 'APPROVE',
        expectedApprovalHash: rejected.ticket.approvalHash,
        idempotencyKey: IDEMPOTENCY_KEY,
        nowUtcMs: NOW_UTC + 2000,
        account: makeAccount(),
        market: makeMarket(NOW_UTC + 2000),
        emergencyStop: eStop,
      }).ok,
    ).toBe(false);
    expect(
      transitionApprovalTicket(rejected.ticket, {
        action: 'DISPATCH',
        expectedApprovalHash: rejected.ticket.approvalHash,
        idempotencyKey: IDEMPOTENCY_KEY,
        nowUtcMs: NOW_UTC + 2000,
        emergencyStop: eStop,
      }).ok,
    ).toBe(false);
    expect(
      transitionApprovalTicket(rejected.ticket, {
        action: 'REJECT',
        reason: 'Again',
        nowUtcMs: NOW_UTC + 2000,
      }).ok,
    ).toBe(false);

    // LIVE target ticket blocks APPROVE & DISPATCH when LIVE_TRADING_ENABLED=false
    const liveCreated = createApprovalTicket({
      id: '01JEZ9W8R0A7V5T4Q3N2M1K0J5',
      intent: {
        ...makeIntent(),
        idempotencyKey: 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0J6',
        executionTarget: 'live',
      },
      account: makeAccount(),
      market: makeMarket(),
      config: { liveTradingEnabled: true, autoTradingGate: true },
      emergencyStop: eStop,
      nowUtcMs: NOW_UTC,
    });
    expect(liveCreated.ok).toBe(true);
    if (!liveCreated.ok) return;

    const liveApproveBlocked = transitionApprovalTicket(liveCreated.ticket, {
      action: 'APPROVE',
      expectedApprovalHash: liveCreated.ticket.approvalHash,
      idempotencyKey: liveCreated.ticket.idempotencyKey,
      nowUtcMs: NOW_UTC + 1000,
      account: makeAccount(),
      market: makeMarket(NOW_UTC + 1000),
      config: { liveTradingEnabled: false, autoTradingGate: true },
      emergencyStop: eStop,
    });
    expect(liveApproveBlocked.ok).toBe(false);
    if (!liveApproveBlocked.ok) {
      expect(liveApproveBlocked.errorCode).toBe('LIVE_LOCKED');
    }

    const liveApproved = transitionApprovalTicket(liveCreated.ticket, {
      action: 'APPROVE',
      expectedApprovalHash: liveCreated.ticket.approvalHash,
      idempotencyKey: liveCreated.ticket.idempotencyKey,
      nowUtcMs: NOW_UTC + 1000,
      account: makeAccount(),
      market: makeMarket(NOW_UTC + 1000),
      config: { liveTradingEnabled: true, autoTradingGate: true },
      emergencyStop: eStop,
    });
    expect(liveApproved.ok).toBe(true);
    if (!liveApproved.ok) return;

    const liveDispatchBlocked = transitionApprovalTicket(liveApproved.ticket, {
      action: 'DISPATCH',
      expectedApprovalHash: liveApproved.ticket.approvalHash,
      idempotencyKey: liveApproved.ticket.idempotencyKey,
      nowUtcMs: NOW_UTC + 2000,
      config: { liveTradingEnabled: false, autoTradingGate: true },
      emergencyStop: eStop,
    });
    expect(liveDispatchBlocked.ok).toBe(false);
    if (!liveDispatchBlocked.ok) {
      expect(liveDispatchBlocked.errorCode).toBe('LIVE_LOCKED');
    }

    // Bad RECORD_FILL qty (> ticket.quantity or <= 0) on DISPATCHED ticket
    const liveDispatched = transitionApprovalTicket(liveApproved.ticket, {
      action: 'DISPATCH',
      expectedApprovalHash: liveApproved.ticket.approvalHash,
      idempotencyKey: liveApproved.ticket.idempotencyKey,
      nowUtcMs: NOW_UTC + 2000,
      config: { liveTradingEnabled: true, autoTradingGate: true },
      emergencyStop: eStop,
    });
    expect(liveDispatched.ok).toBe(true);
    if (!liveDispatched.ok) return;

    expect(
      transitionApprovalTicket(liveDispatched.ticket, {
        action: 'RECORD_FILL',
        filledQuantity: '0',
        nowUtcMs: NOW_UTC + 3000,
        isFinal: true,
      }).ok,
    ).toBe(false);
    expect(
      transitionApprovalTicket(liveDispatched.ticket, {
        action: 'RECORD_FILL',
        filledQuantity: '999.0000',
        nowUtcMs: NOW_UTC + 3000,
        isFinal: true,
      }).ok,
    ).toBe(false);
  });
});
