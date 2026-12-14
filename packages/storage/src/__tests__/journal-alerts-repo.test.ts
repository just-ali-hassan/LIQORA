import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  AI_JOURNAL_REVIEW_PROMPT_VERSION,
  MANDATORY_AI_CAVEAT,
  type JournalAiReviewResult,
} from '@liqora/contracts';
import { AttachmentStore, AttachmentStoreError, JournalRepoError, bootStorage } from '../index.js';

const PNG_SAMPLE = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('IHDR-fake-png-payload-for-test'),
]);

const WEBP_SAMPLE = Buffer.concat([
  Buffer.from('RIFF', 'ascii'),
  Buffer.from([0x24, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'ascii'),
  Buffer.from('VP8 -fake-webp-payload-for-test'),
]);

const TEMP_DIRS: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `liqora-p7-${prefix}-`));
  TEMP_DIRS.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of TEMP_DIRS) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('@liqora/storage Phase 7 Journal, Attachments & Alerts persistence', () => {
  it('boots Phase 7 migration cleanly, handles journal CRUD, pagination, and review cache', async () => {
    const attachmentsDir = createTempDir('journal-crud');
    let now = 1_765_480_000_000;
    const runtime = await bootStorage({
      dbPath: ':memory:',
      attachmentsDir,
      clock: { nowUtcMs: () => now },
    });

    try {
      expect(runtime.bootStatus.quickCheck).toBe('ok');
      expect(runtime.bootStatus.auditVerification.valid).toBe(true);

      const entry1 = runtime.repos.journal.createEntry(
        {
          environment: 'MANUAL',
          signalId: null,
          paperPositionId: null,
          backtestTradeId: null,
          livePositionId: null,
          strategyVersionId: null,
          symbol: 'BTCUSDT',
          tf: '15m',
          side: 'LONG',
          setupGrade: 'A+',
          planned: {
            entryPrice: '94200.00',
            slPrice: '93950.00',
            tp1Price: '94825.00',
            tp2Price: null,
            invalidationPrice: '94000.00',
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
          ruleContext: {
            strategyName: 'SMC/ICT Baseline v1',
            passedRulesCount: 6,
            checklist: [],
            notes: 'Clean NY AM sweep.',
          },
          tags: ['ny-am', 'sweep'],
          emotionNotes: 'Patient and disciplined.',
          ownerNotes: 'Entered on 15m OB mitigation.',
          openedUtcMs: now,
          closedUtcMs: now + 900_000,
        },
        { source: 'test:journal' },
      );

      now += 10_000;
      const entry2 = runtime.repos.journal.createEntry(
        {
          environment: 'PAPER',
          signalId: null,
          paperPositionId: null,
          backtestTradeId: null,
          livePositionId: null,
          strategyVersionId: null,
          symbol: 'ETHUSDT',
          tf: '1h',
          side: 'SHORT',
          setupGrade: 'B',
          planned: {
            entryPrice: null,
            slPrice: null,
            tp1Price: null,
            tp2Price: null,
            invalidationPrice: null,
            rrRatio: null,
          },
          actual: {
            entryPrice: null,
            exitPrice: null,
            qty: null,
            pnl: '-45.00',
            realizedRr: -1.0,
            closeReason: 'SL',
          },
          ruleContext: {
            strategyName: null,
            passedRulesCount: 4,
            checklist: [],
            notes: null,
          },
          tags: ['london'],
          emotionNotes: 'FOMO slightly early.',
          ownerNotes: 'Should wait for displacement close.',
          openedUtcMs: now,
          closedUtcMs: now + 600_000,
        },
        { source: 'test:journal' },
      );

      // Update notes & tags
      now += 5_000;
      const updated = runtime.repos.journal.updateEntry(
        entry1.id,
        {
          ownerNotes: 'Updated post-session review notes.',
          tags: ['ny-am', 'sweep', 'a-plus'],
        },
        { source: 'test:journal' },
      );
      expect(updated.ownerNotes).toBe('Updated post-session review notes.');
      expect(updated.tags).toEqual(['ny-am', 'sweep', 'a-plus']);

      // Cursor pagination & tag filtering
      const page1 = runtime.repos.journal.listEntries({ limit: 1 });
      expect(page1.items.map((x) => x.id)).toEqual([entry2.id]);
      expect(page1.nextCursor).not.toBeNull();

      const page2 = runtime.repos.journal.listEntries({
        limit: 1,
        ...(page1.nextCursor ? { cursor: page1.nextCursor } : {}),
      });
      expect(page2.items.map((x) => x.id)).toEqual([entry1.id]);
      expect(page2.nextCursor).toBeNull();

      const tagFiltered = runtime.repos.journal.listEntries({ tag: 'a-plus' });
      expect(tagFiltered.items.map((x) => x.id)).toEqual([entry1.id]);

      // (journalEntryId, promptVersion) AI review cache
      const inputHash1 = 'c'.repeat(64);
      expect(
        runtime.repos.journal.getCachedAiReview(
          entry1.id,
          AI_JOURNAL_REVIEW_PROMPT_VERSION,
          inputHash1,
        ),
      ).toBeNull();

      const reviewPayload: JournalAiReviewResult = {
        journalEntryId: entry1.id,
        promptVersion: AI_JOURNAL_REVIEW_PROMPT_VERSION,
        inputHash: inputHash1,
        reviewMode: 'AI_ENRICHED',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        cached: false,
        generatedUtcMs: now,
        latencyMs: 80,
        degradedReason: null,
        review: {
          summary:
            'Disciplined A+ LONG execution on BTCUSDT 15m following sweep and OB mitigation.',
          executionAdherence: 'ALIGNED',
          confidence: 'HIGH',
          strengths: ['Patient entry after sweep and 6/6 checklist alignment.'],
          mistakes: [],
          actionableTakeaways: ['Maintain same entry discipline during NY AM window.'],
          groundedMetrics: {
            environment: 'MANUAL',
            symbol: 'BTCUSDT',
            tf: '15m',
            setupGrade: 'A+',
            realizedPnl: '124.00',
            realizedRr: 2.48,
          },
          caveat: MANDATORY_AI_CAVEAT,
        },
        tokenUsage: { inputTokens: 250, outputTokens: 120 },
      };

      runtime.repos.journal.saveAiReviewAndAudit({
        result: reviewPayload,
        source: 'test:ai-review',
      });

      const cachedHit = runtime.repos.journal.getCachedAiReview(
        entry1.id,
        AI_JOURNAL_REVIEW_PROMPT_VERSION,
        inputHash1,
      );
      expect(cachedHit).not.toBeNull();
      expect(cachedHit?.cached).toBe(true);
      expect(cachedHit?.provider).toBe('gemini');

      // Hash mismatch invalidates cache lookup cleanly
      expect(
        runtime.repos.journal.getCachedAiReview(
          entry1.id,
          AI_JOURNAL_REVIEW_PROMPT_VERSION,
          'd'.repeat(64),
        ),
      ).toBeNull();

      const reloaded = runtime.repos.journal.getEntryById(entry1.id);
      expect(reloaded?.aiReview?.review.executionAdherence).toBe('ALIGNED');

      // Audit chain integrity check
      expect(runtime.repos.audit.verifyHashChain().valid).toBe(true);
      const reviewAudits = runtime.repos.audit.list({ eventType: 'JournalAiReviewReady' });
      expect(reviewAudits.items).toHaveLength(1);
    } finally {
      runtime.close();
    }
  });

  it('accepts valid PNG/WebP, rejects spoofed/oversized/traversal payloads, and cleans disk files atomically', async () => {
    const repoTmp = createTempDir('attachments-disk');
    const dbPath = path.join(repoTmp, 'test.db');
    const attachmentsDir = path.join(repoTmp, 'attachments');
    const now = Date.UTC(2026, 11, 14, 12, 0, 0);

    const runtime = await bootStorage({
      dbPath,
      attachmentsDir,
      clock: { nowUtcMs: () => now },
    });

    try {
      expect(runtime.journalMode).toBe('wal');

      const entry = runtime.repos.journal.createEntry(
        {
          environment: 'MANUAL',
          signalId: null,
          paperPositionId: null,
          backtestTradeId: null,
          livePositionId: null,
          strategyVersionId: null,
          symbol: 'BTCUSDT',
          tf: '15m',
          side: 'LONG',
          setupGrade: 'A',
          planned: {
            entryPrice: null,
            slPrice: null,
            tp1Price: null,
            tp2Price: null,
            invalidationPrice: null,
            rrRatio: null,
          },
          actual: {
            entryPrice: null,
            exitPrice: null,
            qty: null,
            pnl: null,
            realizedRr: null,
            closeReason: null,
          },
          ruleContext: {
            strategyName: null,
            passedRulesCount: null,
            checklist: [],
            notes: null,
          },
          tags: [],
          emotionNotes: '',
          ownerNotes: 'Screenshot attachment check.',
          openedUtcMs: now,
          closedUtcMs: null,
        },
        { source: 'test:attachments' },
      );

      // 1. Accept PNG & WebP with opaque ULID paths
      const pngAtt = runtime.repos.journal.addAttachment({
        journalEntryId: entry.id,
        buffer: PNG_SAMPLE,
        claimedMimeType: 'image/png',
        caption: 'PNG chart',
        audit: { source: 'test:attachments' },
      });
      expect(pngAtt.relPath).toMatch(/^attachments\/2026\/12\/[0-9A-HJKMNP-TV-Z]{26}\.png$/);
      expect(pngAtt.mimeType).toBe('image/png');
      expect(fs.existsSync(path.join(repoTmp, pngAtt.relPath))).toBe(true);

      const webpAtt = runtime.repos.journal.addAttachment({
        journalEntryId: entry.id,
        buffer: WEBP_SAMPLE,
        claimedMimeType: 'image/webp',
        caption: 'WebP chart',
        audit: { source: 'test:attachments' },
      });
      expect(webpAtt.relPath).toMatch(/^attachments\/2026\/12\/[0-9A-HJKMNP-TV-Z]{26}\.webp$/);
      expect(webpAtt.mimeType).toBe('image/webp');
      expect(fs.existsSync(path.join(repoTmp, webpAtt.relPath))).toBe(true);

      // 2. Reject spoofed MIME types, SVG/HTML/JS, executables, empty, and oversized buffers
      expect(() =>
        runtime.repos.journal.addAttachment({
          journalEntryId: entry.id,
          buffer: Buffer.from('<svg><script>alert(1)</script></svg>'),
          claimedMimeType: 'image/png',
          audit: { source: 'test:attachments' },
        }),
      ).toThrowError(AttachmentStoreError);

      expect(() =>
        runtime.repos.journal.addAttachment({
          journalEntryId: entry.id,
          buffer: Buffer.from('MZ\x90\x00executable-header'),
          claimedMimeType: 'image/webp',
          audit: { source: 'test:attachments' },
        }),
      ).toThrowError(AttachmentStoreError);

      // Mismatched claim (PNG bytes claimed as image/webp)
      expect(() =>
        runtime.repos.journal.addAttachment({
          journalEntryId: entry.id,
          buffer: PNG_SAMPLE,
          claimedMimeType: 'image/webp',
          audit: { source: 'test:attachments' },
        }),
      ).toThrowError(AttachmentStoreError);

      // Empty buffer
      expect(() =>
        runtime.repos.journal.addAttachment({
          journalEntryId: entry.id,
          buffer: Buffer.alloc(0),
          audit: { source: 'test:attachments' },
        }),
      ).toThrowError(AttachmentStoreError);

      // Oversized (> 10 MB)
      const oversized = Buffer.concat([PNG_SAMPLE, Buffer.alloc(10 * 1024 * 1024)]);
      expect(() =>
        runtime.repos.journal.addAttachment({
          journalEntryId: entry.id,
          buffer: oversized,
          claimedMimeType: 'image/png',
          audit: { source: 'test:attachments' },
        }),
      ).toThrowError(/exceeds 10485760 byte limit/);

      // 3. Path traversal rejection on AttachmentStore
      const store = new AttachmentStore({ attachmentsRootDir: attachmentsDir });
      expect(() => store.resolveSafePath('../../etc/passwd')).toThrowError(AttachmentStoreError);
      expect(() => store.resolveSafePath('attachments/2026/12/..\\evil.png')).toThrowError(
        AttachmentStoreError,
      );
      expect(() => store.resolveSafePath('attachments/2026/12/not-a-ulid.png\0.png')).toThrowError(
        AttachmentStoreError,
      );

      // 4. Delete single attachment -> removes DB row + disk file + writes audit event
      runtime.repos.journal.deleteAttachment(pngAtt.id, { source: 'test:attachments' });
      expect(fs.existsSync(path.join(repoTmp, pngAtt.relPath))).toBe(false);
      expect(runtime.repos.journal.getAttachmentById(pngAtt.id)).toBeNull();

      // 5. Delete entry -> cascades remaining attachment & removes disk file atomically
      const delResult = runtime.repos.journal.deleteEntry(entry.id, {
        source: 'test:attachments',
      });
      expect(delResult).toEqual({ deleted: true, removedAttachments: 1 });
      expect(fs.existsSync(path.join(repoTmp, webpAtt.relPath))).toBe(false);
      expect(runtime.repos.journal.getEntryById(entry.id)).toBeNull();

      // 6. Verify hash-chained audit events recorded for create/upload/delete
      const verify = runtime.repos.audit.verifyHashChain();
      expect(verify.valid).toBe(true);
      expect(verify.checkedRows).toBe(5);
    } finally {
      runtime.close();
    }
  });

  it('refuses disk attachment writes on :memory: DB when attachmentsDir is omitted', async () => {
    const runtime = await bootStorage({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => 1_765_480_000_000 },
    });
    try {
      const entry = runtime.repos.journal.createEntry(
        {
          environment: 'MANUAL',
          signalId: null,
          paperPositionId: null,
          backtestTradeId: null,
          livePositionId: null,
          strategyVersionId: null,
          symbol: 'BTCUSDT',
          tf: '15m',
          side: null,
          setupGrade: null,
          planned: {
            entryPrice: null,
            slPrice: null,
            tp1Price: null,
            tp2Price: null,
            invalidationPrice: null,
            rrRatio: null,
          },
          actual: {
            entryPrice: null,
            exitPrice: null,
            qty: null,
            pnl: null,
            realizedRr: null,
            closeReason: null,
          },
          ruleContext: {
            strategyName: null,
            passedRulesCount: null,
            checklist: [],
            notes: null,
          },
          tags: [],
          emotionNotes: '',
          ownerNotes: 'No attachments dir configured.',
          closedUtcMs: null,
        },
        { source: 'test:mem' },
      );

      expect(() =>
        runtime.repos.journal.addAttachment({
          journalEntryId: entry.id,
          buffer: PNG_SAMPLE,
          claimedMimeType: 'image/png',
          audit: { source: 'test:mem' },
        }),
      ).toThrowError(JournalRepoError);
    } finally {
      runtime.close();
    }
  });
});
