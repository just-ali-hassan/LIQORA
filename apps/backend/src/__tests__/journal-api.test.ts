import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { AiFetchFn } from '@liqora/ai-layer';
import {
  AI_JOURNAL_REVIEW_PROMPT_VERSION,
  JournalAiReviewResultSchema,
  JournalAttachmentDescriptorSchema,
  JournalEntrySchema,
  MANDATORY_AI_CAVEAT,
  MAX_JOURNAL_ATTACHMENT_BYTES,
  type Clock,
} from '@liqora/contracts';
import { BASELINE_STRATEGY_VERSION_ID } from '@liqora/storage';
import { createBackendApp } from '../app.js';

class VirtualClock implements Clock {
  #nowUtcMs: number;
  constructor(initialUtcMs: number) {
    this.#nowUtcMs = initialUtcMs;
  }
  nowUtcMs(): number {
    return this.#nowUtcMs;
  }
  advanceBy(ms: number): void {
    this.#nowUtcMs += ms;
  }
}

const PNG_SAMPLE = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('IHDR-fake-png-chart-screenshot'),
]);

const WEBP_SAMPLE = Buffer.concat([
  Buffer.from('RIFF', 'ascii'),
  Buffer.from([0x28, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'ascii'),
  Buffer.from('VP8 -fake-webp-chart-screenshot'),
]);

const TEMP_DIRS: string[] = [];

function createTempAttachmentsDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `liqora-7b-${prefix}-`));
  TEMP_DIRS.push(dir);
  return dir;
}

function listAllFilesRecursive(dir: string): string[] {
  if (!fs.existsSync(dir)) {
    return [];
  }
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listAllFilesRecursive(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

function buildMultipartPayload(
  parts: Array<{
    name: string;
    filename?: string;
    contentType?: string;
    content: Buffer | string;
  }>,
): { payload: Buffer; contentType: string } {
  const boundary = '----LiqoraTestBoundary7B123456';
  const chunks: Buffer[] = [];
  for (const part of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\n`, 'utf8'));
    if (part.filename !== undefined) {
      chunks.push(
        Buffer.from(
          `Content-Disposition: form-data; name="${part.name}"; filename="${part.filename}"\r\n`,
          'utf8',
        ),
      );
      chunks.push(
        Buffer.from(
          `Content-Type: ${part.contentType ?? 'application/octet-stream'}\r\n\r\n`,
          'utf8',
        ),
      );
    } else {
      chunks.push(
        Buffer.from(`Content-Disposition: form-data; name="${part.name}"\r\n\r\n`, 'utf8'),
      );
    }
    chunks.push(Buffer.isBuffer(part.content) ? part.content : Buffer.from(part.content, 'utf8'));
    chunks.push(Buffer.from('\r\n', 'utf8'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return {
    payload: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

function makeStructuredReviewJson(opts: {
  environment: 'MANUAL' | 'PAPER' | 'BACKTEST' | 'LIVE';
  symbol: string;
  tf: '15m' | '1h' | '4h' | '1D';
  setupGrade: 'A+' | 'A' | 'B' | 'SKIP' | null;
  realizedPnl: string | null;
  realizedRr: number | null;
}): string {
  return JSON.stringify({
    summary:
      'Disciplined execution aligned with the 15m order block plan and respected stop placement.',
    executionAdherence: 'ALIGNED',
    confidence: 'MODERATE',
    strengths: ['Waited for HTF bias alignment before entering at planned POI.'],
    mistakes: ['Slightly early partial exit before TP2 liquidity sweep.'],
    actionableTakeaways: ['Keep journaling NY AM session entries with full rule checklist.'],
    groundedMetrics: {
      environment: opts.environment,
      symbol: opts.symbol,
      tf: opts.tf,
      setupGrade: opts.setupGrade,
      realizedPnl: opts.realizedPnl,
      realizedRr: opts.realizedRr,
    },
    caveat: MANDATORY_AI_CAVEAT,
  });
}

afterAll(() => {
  for (const dir of TEMP_DIRS) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('apps/backend Phase 7B Journal, Attachment & AI Post-Trade Review REST APIs', () => {
  const baseNowUtcMs = Date.UTC(2026, 2, 10, 14, 0, 0);
  const fakeGeminiSecret = ['AIza', 'SyFakeGeminiJournalKey0123456789ABCDE'].join('');

  it('supports journal CRUD, filtering (symbol/tag/strategy/outcome/date), and signal/paper trade linking', async () => {
    const clock = new VirtualClock(baseNowUtcMs);
    const attachmentsDir = createTempAttachmentsDir('crud-filters');
    const handle = await createBackendApp({
      dbPath: ':memory:',
      attachmentsDir,
      clock,
      configOverrides: { port: 0, host: '127.0.0.1' },
    });

    try {
      const snapRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/analysis/latest?symbol=BTCUSDT&tf=15m',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(snapRes.statusCode).toBe(200);

      const sigPage = handle.storage.repos.analysis.listSignals({ limit: 1 });
      const linkedSignalId = sigPage.items[0]?.id ?? null;

      // 1. Create winning manual entry linked to strategyVersionId & optional signalId
      const createWin = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/journal',
        headers: { host: '127.0.0.1:8787' },
        payload: {
          environment: 'MANUAL',
          signalId: linkedSignalId,
          strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
          symbol: 'btcusdt',
          tf: '15m',
          side: 'LONG',
          setupGrade: 'A+',
          planned: {
            entryPrice: '94000.00',
            slPrice: '93500.00',
            tp1Price: '95250.00',
            tp2Price: null,
            invalidationPrice: '93600.00',
            rrRatio: 2.5,
          },
          actual: {
            entryPrice: '94010.00',
            exitPrice: '95250.00',
            qty: '0.2000',
            pnl: '248.00',
            realizedRr: 2.48,
            closeReason: 'TP1',
          },
          tags: ['ny-am', 'ob-mitigation'],
          emotionNotes: 'Calm',
          ownerNotes: 'Followed baseline checklist.',
          openedUtcMs: baseNowUtcMs - 3_600_000,
          closedUtcMs: baseNowUtcMs - 1_800_000,
        },
      });
      expect(createWin.statusCode).toBe(201);
      expect(createWin.headers['cache-control']).toBe('no-store');
      const winBody = createWin.json() as { ok: true; data: unknown };
      const winEntry = JournalEntrySchema.parse(winBody.data);
      expect(winEntry.symbol).toBe('BTCUSDT');
      expect(winEntry.strategyVersionId).toBe(BASELINE_STRATEGY_VERSION_ID);

      // 2. Create losing paper entry
      const createLoss = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/journal',
        headers: { host: '127.0.0.1:8787' },
        payload: {
          environment: 'PAPER',
          symbol: 'ETHUSDT',
          tf: '1h',
          side: 'SHORT',
          setupGrade: 'B',
          actual: {
            entryPrice: '2500.00',
            exitPrice: '2525.00',
            qty: '1.0',
            pnl: '-25.00',
            realizedRr: -1.0,
            closeReason: 'SL',
          },
          tags: ['london'],
          ownerNotes: 'Chased weak structure.',
          openedUtcMs: baseNowUtcMs - 1_000_000,
          closedUtcMs: baseNowUtcMs - 500_000,
        },
      });
      expect(createLoss.statusCode).toBe(201);

      // 3. Create open entry (no PnL yet)
      const createOpen = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/journal',
        headers: { host: '127.0.0.1:8787' },
        payload: {
          environment: 'MANUAL',
          symbol: 'SOLUSDT',
          tf: '4h',
          tags: ['swing'],
          openedUtcMs: baseNowUtcMs,
        },
      });
      expect(createOpen.statusCode).toBe(201);

      // 4. Reject non-existent foreign key gracefully with 400
      const badFk = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/journal',
        headers: { host: '127.0.0.1:8787' },
        payload: {
          environment: 'PAPER',
          paperPositionId: '01J0000000000000000000NONE',
          symbol: 'BTCUSDT',
          tf: '15m',
        },
      });
      expect(badFk.statusCode).toBe(400);

      // Filter by outcome=WIN, strategyVersionId, symbol, tag, date range
      const winList = await handle.app.inject({
        method: 'GET',
        url: `/api/v1/journal?symbol=BTCUSDT&outcome=WIN&tag=ny-am&strategyVersionId=${BASELINE_STRATEGY_VERSION_ID}&fromUtcMs=${baseNowUtcMs - 4_000_000}&toUtcMs=${baseNowUtcMs - 3_000_000}`,
        headers: { host: '127.0.0.1:8787' },
      });
      expect(winList.statusCode).toBe(200);
      expect(winList.headers['cache-control']).toBe('no-store');
      const winItems = (winList.json() as { data: { items: Array<{ id: string }> } }).data.items;
      expect(winItems.map((i) => i.id)).toEqual([winEntry.id]);

      const lossList = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/journal?outcome=LOSS',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(
        (lossList.json() as { data: { items: Array<{ symbol: string }> } }).data.items,
      ).toHaveLength(1);

      const openList = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/journal?outcome=OPEN',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(
        (openList.json() as { data: { items: Array<{ symbol: string }> } }).data.items[0]?.symbol,
      ).toBe('SOLUSDT');

      // Patch entry
      const patchRes = await handle.app.inject({
        method: 'PATCH',
        url: `/api/v1/journal/${winEntry.id}`,
        headers: { host: '127.0.0.1:8787' },
        payload: {
          ownerNotes: 'Updated post-session note.',
          tags: ['ny-am', 'ob-mitigation', 'a-plus'],
        },
      });
      expect(patchRes.statusCode).toBe(200);
      const patched = JournalEntrySchema.parse((patchRes.json() as { data: unknown }).data);
      expect(patched.ownerNotes).toBe('Updated post-session note.');
      expect(patched.tags).toContain('a-plus');
    } finally {
      await handle.close();
    }
  });

  it('enforces PNG/WebP magic bytes, size caps, security headers, zero-orphan rejection, and atomic deletion', async () => {
    const clock = new VirtualClock(baseNowUtcMs);
    const attachmentsDir = createTempAttachmentsDir('attachments');
    const handle = await createBackendApp({
      dbPath: ':memory:',
      attachmentsDir,
      clock,
      configOverrides: { port: 0, host: '127.0.0.1' },
    });

    try {
      const createdRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/journal',
        headers: { host: '127.0.0.1:8787' },
        payload: {
          environment: 'MANUAL',
          symbol: 'BTCUSDT',
          tf: '15m',
        },
      });
      const entry = JournalEntrySchema.parse((createdRes.json() as { data: unknown }).data);

      // 1. Valid PNG upload + fetch with strict headers
      const pngMultipart = buildMultipartPayload([
        { name: 'caption', content: '15m Sweep Chart' },
        {
          name: 'file',
          filename: '../../evil-path.png',
          contentType: 'image/png',
          content: PNG_SAMPLE,
        },
      ]);
      const pngUpload = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/journal/${entry.id}/attachments`,
        headers: {
          host: '127.0.0.1:8787',
          'content-type': pngMultipart.contentType,
        },
        payload: pngMultipart.payload,
      });
      expect(pngUpload.statusCode).toBe(201);
      expect(pngUpload.headers['cache-control']).toBe('no-store');
      const pngDesc = JournalAttachmentDescriptorSchema.parse(
        (pngUpload.json() as { data: unknown }).data,
      );
      expect(pngDesc.mimeType).toBe('image/png');
      expect(pngDesc.relPath).toMatch(/^attachments\/\d{4}\/\d{2}\/[0-9A-HJKMNP-TV-Z]{26}\.png$/);

      const pngGet = await handle.app.inject({
        method: 'GET',
        url: `/api/v1/attachments/${pngDesc.id}`,
        headers: { host: '127.0.0.1:8787' },
      });
      expect(pngGet.statusCode).toBe(200);
      expect(pngGet.headers['content-type']).toBe('image/png');
      expect(pngGet.headers['x-content-type-options']).toBe('nosniff');
      expect(pngGet.headers['content-disposition']).toBe('inline');
      expect(pngGet.headers['content-security-policy']).toBe('sandbox');
      expect(pngGet.headers['cache-control']).toBe('no-store');
      expect(pngGet.rawPayload.equals(PNG_SAMPLE)).toBe(true);

      // 2. Valid WebP upload + fetch
      const webpMultipart = buildMultipartPayload([
        {
          name: 'file',
          filename: 'chart.webp',
          contentType: 'image/webp',
          content: WEBP_SAMPLE,
        },
      ]);
      const webpUpload = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/journal/${entry.id}/attachments`,
        headers: {
          host: '127.0.0.1:8787',
          'content-type': webpMultipart.contentType,
        },
        payload: webpMultipart.payload,
      });
      expect(webpUpload.statusCode).toBe(201);
      const webpDesc = JournalAttachmentDescriptorSchema.parse(
        (webpUpload.json() as { data: unknown }).data,
      );
      const webpGet = await handle.app.inject({
        method: 'GET',
        url: `/api/v1/attachments/${webpDesc.id}`,
        headers: { host: '127.0.0.1:8787' },
      });
      expect(webpGet.statusCode).toBe(200);
      expect(webpGet.headers['content-type']).toBe('image/webp');
      expect(webpGet.rawPayload.equals(WEBP_SAMPLE)).toBe(true);

      const filesBeforeRejections = listAllFilesRecursive(attachmentsDir);
      expect(filesBeforeRejections).toHaveLength(2);

      // 3. Reject SVG XSS payload disguised as PNG
      const svgMultipart = buildMultipartPayload([
        {
          name: 'file',
          filename: 'xss.png',
          contentType: 'image/png',
          content: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
        },
      ]);
      const svgRes = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/journal/${entry.id}/attachments`,
        headers: { host: '127.0.0.1:8787', 'content-type': svgMultipart.contentType },
        payload: svgMultipart.payload,
      });
      expect(svgRes.statusCode).toBe(400);

      // 4. Reject spoofed MIME (PNG magic bytes claiming image/webp)
      const spoofMultipart = buildMultipartPayload([
        {
          name: 'file',
          filename: 'spoof.webp',
          contentType: 'image/webp',
          content: PNG_SAMPLE,
        },
      ]);
      const spoofRes = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/journal/${entry.id}/attachments`,
        headers: { host: '127.0.0.1:8787', 'content-type': spoofMultipart.contentType },
        payload: spoofMultipart.payload,
      });
      expect(spoofRes.statusCode).toBe(400);

      // 5. Reject oversized (> 10 MB) upload cleanly
      const oversizedBuf = Buffer.concat([
        PNG_SAMPLE,
        Buffer.alloc(MAX_JOURNAL_ATTACHMENT_BYTES + 128, 0x41),
      ]);
      const oversizedMultipart = buildMultipartPayload([
        {
          name: 'file',
          filename: 'huge.png',
          contentType: 'image/png',
          content: oversizedBuf,
        },
      ]);
      const oversizedRes = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/journal/${entry.id}/attachments`,
        headers: { host: '127.0.0.1:8787', 'content-type': oversizedMultipart.contentType },
        payload: oversizedMultipart.payload,
      });
      expect(oversizedRes.statusCode).toBe(413);

      // 6. Reject > 1 file in multipart upload
      const multiFile = buildMultipartPayload([
        { name: 'file1', filename: 'a.png', contentType: 'image/png', content: PNG_SAMPLE },
        { name: 'file2', filename: 'b.webp', contentType: 'image/webp', content: WEBP_SAMPLE },
      ]);
      const multiRes = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/journal/${entry.id}/attachments`,
        headers: { host: '127.0.0.1:8787', 'content-type': multiFile.contentType },
        payload: multiFile.payload,
      });
      expect(multiRes.statusCode).toBe(400);

      // 7. Reject path traversal param
      const traversalRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/attachments/..%2F..%2Fetc%2Fpasswd',
        headers: { host: '127.0.0.1:8787' },
      });
      expect([400, 404]).toContain(traversalRes.statusCode);

      // Zero orphan files created during rejected uploads!
      expect(listAllFilesRecursive(attachmentsDir)).toEqual(filesBeforeRejections);

      // 8. Delete single attachment atomically removes disk file
      const delPng = await handle.app.inject({
        method: 'DELETE',
        url: `/api/v1/attachments/${pngDesc.id}`,
        headers: { host: '127.0.0.1:8787' },
      });
      expect(delPng.statusCode).toBe(200);
      expect(listAllFilesRecursive(attachmentsDir)).toHaveLength(1);

      const getDeleted = await handle.app.inject({
        method: 'GET',
        url: `/api/v1/attachments/${pngDesc.id}`,
        headers: { host: '127.0.0.1:8787' },
      });
      expect(getDeleted.statusCode).toBe(404);

      // 9. Deleting parent journal entry atomically removes remaining WebP file on disk
      const delEntry = await handle.app.inject({
        method: 'DELETE',
        url: `/api/v1/journal/${entry.id}`,
        headers: { host: '127.0.0.1:8787' },
      });
      expect(delEntry.statusCode).toBe(200);
      expect(
        (delEntry.json() as { data: { removedAttachments: number } }).data.removedAttachments,
      ).toBe(1);
      expect(listAllFilesRecursive(attachmentsDir)).toHaveLength(0);
    } finally {
      await handle.close();
    }
  });

  it('caches AI post-trade review by (journalEntryId, promptVersion), enforces 429 rate limit, and degrades cleanly to DETERMINISTIC_ONLY', async () => {
    const clock = new VirtualClock(baseNowUtcMs);
    const attachmentsDir = createTempAttachmentsDir('ai-review');
    let geminiCalls = 0;

    const fakeAiFetch: AiFetchFn = async (url) => {
      if (url.includes('generativelanguage.googleapis.com')) {
        geminiCalls += 1;
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: makeStructuredReviewJson({
                        environment: 'MANUAL',
                        symbol: 'BTCUSDT',
                        tf: '15m',
                        setupGrade: 'A+',
                        realizedPnl: '150.00',
                        realizedRr: 2.5,
                      }),
                    },
                  ],
                },
              },
            ],
            usageMetadata: {
              promptTokenCount: 120,
              candidatesTokenCount: 95,
              totalTokenCount: 215,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error('Ollama unreachable');
    };

    const handle = await createBackendApp({
      dbPath: ':memory:',
      attachmentsDir,
      clock,
      configOverrides: { port: 0, host: '127.0.0.1' },
      aiOptions: {
        geminiApiKey: fakeGeminiSecret,
        fetchFn: fakeAiFetch,
      },
    });

    try {
      const createdRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/journal',
        headers: { host: '127.0.0.1:8787' },
        payload: {
          environment: 'MANUAL',
          symbol: 'BTCUSDT',
          tf: '15m',
          side: 'LONG',
          setupGrade: 'A+',
          actual: {
            entryPrice: '94000.00',
            exitPrice: '94750.00',
            qty: '0.2000',
            pnl: '150.00',
            realizedRr: 2.5,
            closeReason: 'TP1',
          },
          ownerNotes: 'Executed on clean OB retest.',
        },
      });
      const entry = JournalEntrySchema.parse((createdRes.json() as { data: unknown }).data);

      // 1st review -> AI_ENRICHED, cached=false, 1 Gemini call
      const r1 = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/journal/${entry.id}/review`,
        headers: { host: '127.0.0.1:8787' },
        payload: { promptVersion: AI_JOURNAL_REVIEW_PROMPT_VERSION },
      });
      expect(r1.statusCode).toBe(200);
      expect(r1.headers['cache-control']).toBe('no-store');
      const parsed1 = JournalAiReviewResultSchema.parse((r1.json() as { data: unknown }).data);
      expect(parsed1.reviewMode).toBe('AI_ENRICHED');
      expect(parsed1.cached).toBe(false);
      expect(geminiCalls).toBe(1);

      // 2nd review -> cache hit, zero extra Gemini calls
      const r2 = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/journal/${entry.id}/review`,
        headers: { host: '127.0.0.1:8787' },
        payload: { promptVersion: AI_JOURNAL_REVIEW_PROMPT_VERSION },
      });
      expect(r2.statusCode).toBe(200);
      const parsed2 = JournalAiReviewResultSchema.parse((r2.json() as { data: unknown }).data);
      expect(parsed2.cached).toBe(true);
      expect(geminiCalls).toBe(1);

      // Calls 3..10 succeed, call 11 hits 429 RATE_LIMITED (10 req / min)
      for (let i = 3; i <= 10; i += 1) {
        const okRes = await handle.app.inject({
          method: 'POST',
          url: `/api/v1/journal/${entry.id}/review`,
          headers: { host: '127.0.0.1:8787' },
          payload: {},
        });
        expect(okRes.statusCode).toBe(200);
      }
      const rateLimited = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/journal/${entry.id}/review`,
        headers: { host: '127.0.0.1:8787' },
        payload: {},
      });
      expect(rateLimited.statusCode).toBe(429);
      expect(rateLimited.headers['retry-after']).toBeDefined();
      expect((rateLimited.json() as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
      expect(geminiCalls).toBe(1);

      // Unconfigured / failing AI provider degrades cleanly to DETERMINISTIC_ONLY
      const unconfigured = await createBackendApp({
        dbPath: ':memory:',
        attachmentsDir,
        clock,
        configOverrides: { port: 0, host: '127.0.0.1' },
        aiOptions: {
          geminiApiKey: '',
          fetchFn: async () => {
            throw new Error('Ollama ECONNREFUSED');
          },
        },
      });
      try {
        const eRes = await unconfigured.app.inject({
          method: 'POST',
          url: '/api/v1/journal',
          headers: { host: '127.0.0.1:8787' },
          payload: {
            environment: 'PAPER',
            symbol: 'ETHUSDT',
            tf: '1h',
            actual: { pnl: '-12.00', realizedRr: -0.8 },
          },
        });
        const e = JournalEntrySchema.parse((eRes.json() as { data: unknown }).data);
        const degradedRes = await unconfigured.app.inject({
          method: 'POST',
          url: `/api/v1/journal/${e.id}/review`,
          headers: { host: '127.0.0.1:8787' },
          payload: {},
        });
        expect(degradedRes.statusCode).toBe(200);
        const degraded = JournalAiReviewResultSchema.parse(
          (degradedRes.json() as { data: unknown }).data,
        );
        expect(degraded.reviewMode).toBe('DETERMINISTIC_ONLY');
        expect(degraded.provider).toBe('deterministic-only');
        expect(degraded.review.caveat).toBe(MANDATORY_AI_CAVEAT);
      } finally {
        await unconfigured.close();
      }
    } finally {
      await handle.close();
    }
  });
});
