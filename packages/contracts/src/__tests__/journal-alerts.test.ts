import { describe, expect, it } from 'vitest';
import {
  AI_JOURNAL_REVIEW_PROMPT_VERSION,
  AlertDeliveryRecordSchema,
  AlertEventSchema,
  AlertRuleSchema,
  AuditEventTypeSchema,
  CreateJournalEntryRequestSchema,
  FEATURE_FLAGS,
  JournalAiReviewResultSchema,
  JournalAttachmentDescriptorSchema,
  JournalPostTradeReviewStructuredSchema,
  MANDATORY_AI_CAVEAT,
  MAX_JOURNAL_ATTACHMENT_BYTES,
} from '../index.js';

describe('@liqora/contracts Phase 7 journal & alerts', () => {
  it('keeps FEATURE_FLAGS.JOURNAL_AND_ALERTS disabled during Slice 7A', () => {
    expect(FEATURE_FLAGS.JOURNAL_AND_ALERTS.enabled).toBe(false);
    expect(FEATURE_FLAGS.JOURNAL_AND_ALERTS.plannedLabel).toBe('Planned — Phase 7');
  });

  it('validates CreateJournalEntryRequestSchema and rejects multi-trade linking', () => {
    const valid = CreateJournalEntryRequestSchema.safeParse({
      environment: 'PAPER',
      paperPositionId: '01J0000000000000000000PP01',
      symbol: 'BTCUSDT',
      tf: '15m',
      side: 'LONG',
      setupGrade: 'A+',
      planned: {
        entryPrice: '94200.00',
        slPrice: '93950.00',
        tp1Price: '94825.00',
        rrRatio: 2.5,
      },
      actual: {
        entryPrice: '94205.00',
        exitPrice: '94825.00',
        qty: '0.2000',
        pnl: '124.00',
        realizedRr: 2.48,
        closeReason: 'TP',
      },
      tags: ['ny-am', 'liquidity-sweep'],
      emotionNotes: 'Calm execution, waited for candle close.',
      ownerNotes: 'Followed 6/6 checklist cleanly.',
    });
    expect(valid.success).toBe(true);

    const invalidMultiLink = CreateJournalEntryRequestSchema.safeParse({
      environment: 'PAPER',
      paperPositionId: '01J0000000000000000000PP01',
      backtestTradeId: '01J0000000000000000000BT01',
      symbol: 'BTCUSDT',
      tf: '15m',
    });
    expect(invalidMultiLink.success).toBe(false);
  });

  it('validates attachment descriptors and enforces ULID path and 10 MB cap', () => {
    expect(MAX_JOURNAL_ATTACHMENT_BYTES).toBe(10_485_760);

    const validAtt = JournalAttachmentDescriptorSchema.safeParse({
      id: '01J0000000000000000000AT01',
      journalEntryId: '01J0000000000000000000JE01',
      relPath: 'attachments/2026/12/01J0000000000000000000AT01.png',
      mimeType: 'image/png',
      byteSize: 2048,
      sha256: 'a'.repeat(64),
      caption: '15m OB entry chart',
      createdUtcMs: 1765480000000,
    });
    expect(validAtt.success).toBe(true);

    const traversalPath = JournalAttachmentDescriptorSchema.safeParse({
      id: '01J0000000000000000000AT01',
      journalEntryId: '01J0000000000000000000JE01',
      relPath: 'attachments/2026/12/../../evil.png',
      mimeType: 'image/png',
      byteSize: 2048,
      sha256: 'a'.repeat(64),
      caption: '',
      createdUtcMs: 1765480000000,
    });
    expect(traversalPath.success).toBe(false);
  });

  it('enforces mandatory non-empty caveat on AI post-trade review schemas', () => {
    const structured = {
      summary: 'Clean NY AM liquidity sweep into 15m bullish order block with disciplined TP exit.',
      executionAdherence: 'ALIGNED' as const,
      confidence: 'HIGH' as const,
      strengths: ['Waited for confirmed 15m candle close before entry.'],
      mistakes: [],
      actionableTakeaways: ['Keep journaling entry trigger timestamps consistently.'],
      groundedMetrics: {
        environment: 'PAPER' as const,
        symbol: 'BTCUSDT',
        tf: '15m' as const,
        setupGrade: 'A+' as const,
        realizedPnl: '124.00',
        realizedRr: 2.48,
      },
      caveat: MANDATORY_AI_CAVEAT,
    };

    expect(JournalPostTradeReviewStructuredSchema.safeParse(structured).success).toBe(true);
    expect(
      JournalPostTradeReviewStructuredSchema.safeParse({ ...structured, caveat: '   ' }).success,
    ).toBe(false);

    expect(
      JournalAiReviewResultSchema.safeParse({
        journalEntryId: '01J0000000000000000000JE01',
        promptVersion: AI_JOURNAL_REVIEW_PROMPT_VERSION,
        inputHash: 'b'.repeat(64),
        reviewMode: 'AI_ENRICHED',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        cached: false,
        generatedUtcMs: 1765480001000,
        latencyMs: 95,
        degradedReason: null,
        review: structured,
      }).success,
    ).toBe(true);
  });

  it('validates alert rules, events, delivery records, and Phase 7 audit event types', () => {
    expect(AuditEventTypeSchema.safeParse('AlertDeliveryFailed').success).toBe(true);
    expect(AuditEventTypeSchema.safeParse('JournalAttachmentUploaded').success).toBe(true);

    const rule = AlertRuleSchema.safeParse({
      id: '01J0000000000000000000AR01',
      name: 'High-grade BTC alerts',
      eventType: 'SETUP_DETECTED',
      isEnabled: true,
      minGrade: 'A',
      symbols: ['BTCUSDT'],
      channels: {
        inAppToast: true,
        audioChime: true,
        browserNotification: false,
        telegram: true,
      },
      cooldownMs: 60_000,
      createdUtcMs: 1765480000000,
      updatedUtcMs: 1765480000000,
    });
    expect(rule.success).toBe(true);

    const delivery = AlertDeliveryRecordSchema.parse({
      id: '01J0000000000000000000AD01',
      alertEventId: '01J0000000000000000000AE01',
      channel: 'TELEGRAM',
      status: 'SENT',
      attemptCount: 1,
      providerMessageId: '99123',
      errorMessage: null,
      suppressedReason: null,
      dispatchedUtcMs: 1765480001000,
      createdUtcMs: 1765480001000,
    });

    const event = AlertEventSchema.safeParse({
      id: '01J0000000000000000000AE01',
      ruleId: '01J0000000000000000000AR01',
      eventType: 'SETUP_DETECTED',
      severity: 'INFO',
      symbol: 'BTCUSDT',
      tf: '15m',
      dedupKey: 'signal:01J0000000000000000000SG01',
      title: 'A+ LONG setup on BTCUSDT 15m',
      message: 'All 6 rules confirmed.',
      screenRef: '/signals',
      payload: { grade: 'A+' },
      acknowledged: false,
      acknowledgedUtcMs: null,
      occurredUtcMs: 1765480001000,
      createdUtcMs: 1765480001000,
      deliveries: [delivery],
    });
    expect(event.success).toBe(true);
  });
});
