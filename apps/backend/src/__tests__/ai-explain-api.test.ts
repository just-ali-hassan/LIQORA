import { PassThrough } from 'node:stream';
import WebSocket from 'ws';
import { describe, expect, it } from 'vitest';
import type { AiFetchFn } from '@liqora/ai-layer';
import {
  AI_EXPLAIN_PROMPT_VERSION,
  AiExplanationResultSchema,
  MANDATORY_AI_CAVEAT,
  SystemHealthSchema,
  WsServerFrameSchema,
  type Clock,
  type WsServerFrame,
} from '@liqora/contracts';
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

function makeStructuredPayloadJson(opts: {
  readonly direction: 'LONG' | 'SHORT' | 'NO_SETUP';
  readonly grade: 'A+' | 'A' | 'B' | 'SKIP';
  readonly entryPrice: string;
  readonly slPrice: string;
  readonly tp1Price: string;
  readonly tp2Price: string | null;
  readonly invalidationPrice: string;
  readonly rrRatio: number;
  readonly rationale: string;
}) {
  return JSON.stringify({
    rationale: opts.rationale,
    invalidationSummary: `Setup invalidates on a 15m close beyond ${opts.invalidationPrice}.`,
    riskRewardSummary: `Entry ${opts.entryPrice}, SL ${opts.slPrice}, TP1 ${opts.tp1Price} (R:R ${opts.rrRatio.toFixed(2)}).`,
    qualifiedConfidence: {
      level: 'MODERATE',
      evidenceBasis: 'Deterministic checklist rules and MTF confluence verified.',
    },
    evidenceChecklist: [
      'HTF_BIAS_ALIGNED: Verified deterministic alignment',
      'UNMITIGATED_POI: Active POI zone',
    ],
    caveat: MANDATORY_AI_CAVEAT,
    groundedLevels: {
      direction: opts.direction,
      grade: opts.grade,
      entryPrice: opts.entryPrice,
      slPrice: opts.slPrice,
      tp1Price: opts.tp1Price,
      tp2Price: opts.tp2Price,
      invalidationPrice: opts.invalidationPrice,
      rrRatio: opts.rrRatio,
    },
  });
}

function createWsQueue(ws: WebSocket) {
  const queue: WsServerFrame[] = [];
  const waiters: Array<(frame: WsServerFrame) => void> = [];

  ws.on('message', (data) => {
    const parsed = WsServerFrameSchema.parse(JSON.parse(data.toString('utf8')) as unknown);
    const waiter = waiters.shift();
    if (waiter) {
      waiter(parsed);
    } else {
      queue.push(parsed);
    }
  });

  return {
    next(): Promise<WsServerFrame> {
      const existing = queue.shift();
      if (existing) {
        return Promise.resolve(existing);
      }
      return new Promise((resolve) => {
        waiters.push(resolve);
      });
    },
    async nextMatching(predicate: (frame: WsServerFrame) => boolean): Promise<WsServerFrame> {
      while (true) {
        const frame = await this.next();
        if (predicate(frame)) {
          return frame;
        }
      }
    },
  };
}

function waitForOpen(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', (err) => reject(err));
  });
}

function waitForClose(ws: WebSocket): Promise<void> {
  if (ws.readyState === WebSocket.CLOSED) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    ws.once('close', () => resolve());
    ws.close();
  });
}

describe('apps/backend Phase 4B AI explanation routes, cache, failover, telemetry & zero-leak checks', () => {
  const baseNowUtcMs = Date.UTC(2026, 2, 9, 14, 0, 0);
  const fakeGeminiSecret = ['AIza', 'SyFakeSecretKeyForTesting0123456789ABCDEF'].join('');

  async function seedSignalFromLiquiditySweep(
    handle: Awaited<ReturnType<typeof createBackendApp>>,
  ) {
    const latestRes = await handle.app.inject({
      method: 'GET',
      url: '/api/v1/analysis/latest?symbol=BTCUSDT&tf=15m',
      headers: { host: '127.0.0.1:8787' },
    });
    expect(latestRes.statusCode).toBe(200);

    const listRes = await handle.app.inject({
      method: 'GET',
      url: '/api/v1/signals?symbol=BTCUSDT&tf=15m&limit=5',
      headers: { host: '127.0.0.1:8787' },
    });
    const listBody = listRes.json() as {
      data: {
        items: Array<{
          id: string;
          direction: 'LONG' | 'SHORT' | 'NO_SETUP';
          grade: 'A+' | 'A' | 'B' | 'SKIP';
          entryPrice: string;
          slPrice: string;
          tp1Price: string;
          tp2Price: string | null;
          invalidationPrice: string;
          rrRatio: number;
        }>;
      };
    };
    const signal = listBody.data.items[0];
    if (!signal) {
      throw new Error('Expected deterministic signal from liquidity_sweep scenario');
    }
    return signal;
  }

  it('serves Gemini primary explanation, caches (signalId, promptVersion) without burning quota, broadcasts /ws delta, and never leaks secrets', async () => {
    const clock = new VirtualClock(baseNowUtcMs);
    const logChunks: string[] = [];
    const logStream = new PassThrough();
    logStream.on('data', (chunk: Buffer) => logChunks.push(chunk.toString('utf8')));

    let fetchCalls = 0;
    const fetchFn: AiFetchFn = async (url, init) => {
      fetchCalls += 1;
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        contents?: Array<{ parts?: Array<{ text?: string }> }>;
      };
      expect(String(url)).toContain('generativelanguage.googleapis.com');
      expect(body.contents?.[0]?.parts?.[0]?.text).toContain('<deterministic_signal>');
      // Extract deterministic snapshot echoed in prompt
      const promptText = body.contents?.[0]?.parts?.[0]?.text ?? '';
      const jsonMatch = promptText.match(
        /<deterministic_signal>\n([\s\S]*?)\n<\/deterministic_signal>/,
      );
      const snapshot = JSON.parse(jsonMatch?.[1] ?? '{}') as {
        deterministicSetup: {
          direction: 'LONG' | 'SHORT' | 'NO_SETUP';
          grade: 'A+' | 'A' | 'B' | 'SKIP';
          entryPrice: string;
          slPrice: string;
          tp1Price: string;
          tp2Price: string | null;
          invalidationPrice: string;
          rrRatio: number;
        };
      };

      const rawText = makeStructuredPayloadJson({
        ...snapshot.deterministicSetup,
        rationale:
          'Deterministic bullish structure aligned across HTF and LTF with liquidity sweep confirmed.',
      });

      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: rawText }] } }],
          usageMetadata: { promptTokenCount: 250, candidatesTokenCount: 140 },
        }),
        { status: 200 },
      );
    };

    const handle = await createBackendApp({
      dbPath: ':memory:',
      clock,
      scenario: 'liquidity_sweep',
      loggerDestination: logStream,
      configOverrides: {
        nodeEnv: 'production',
        host: '127.0.0.1',
        port: 0,
        providersConfigured: {
          binancePublic: false,
          gemini: true,
          ollama: true,
          mt5Sidecar: false,
          telegram: false,
        },
      },
      aiOptions: {
        geminiApiKey: fakeGeminiSecret,
        ollamaBaseUrl: 'http://127.0.0.1:11434',
        fetchFn,
      },
    });

    const address = await handle.app.listen({ host: '127.0.0.1', port: 0 });
    const port = new URL(address).port;
    const hostHeader = `127.0.0.1:${port}`;
    const originHeader = `http://${hostHeader}`;

    const ws = new WebSocket(`ws://${hostHeader}/ws`, {
      headers: { Host: hostHeader, Origin: originHeader },
    });

    try {
      await waitForOpen(ws);
      const messages = createWsQueue(ws);
      ws.send(JSON.stringify({ v: 1, op: 'subscribe', topics: ['signals', 'system_health'] }));
      await messages.nextMatching((f) => f.kind === 'snapshot_ref' && f.topic === 'signals');
      await messages.nextMatching((f) => f.kind === 'snapshot_ref' && f.topic === 'system_health');

      // Seed deterministic signal
      const latestRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/analysis/latest?symbol=BTCUSDT&tf=15m',
        headers: { host: hostHeader },
      });
      expect(latestRes.statusCode).toBe(200);
      const listRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/signals?symbol=BTCUSDT&tf=15m&limit=5',
        headers: { host: hostHeader },
      });
      const signalId = (listRes.json() as { data: { items: Array<{ id: string }> } }).data.items[0]!
        .id;

      // Unknown signalId -> 404 NOT_FOUND
      const notFoundRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/signals/01J00000000000000000000999/explain',
        headers: { host: hostHeader, origin: originHeader },
        payload: {},
      });
      expect(notFoundRes.statusCode).toBe(404);
      expect(notFoundRes.headers['cache-control']).toBe('no-store');

      // Unsupported promptVersion -> 400 VALIDATION_ERROR
      const badPromptRes = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/signals/${signalId}/explain`,
        headers: { host: hostHeader, origin: originHeader },
        payload: { promptVersion: 'unsupported-v99' },
      });
      expect(badPromptRes.statusCode).toBe(400);

      // 1st explain -> cache miss -> calls Gemini once
      const explain1 = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/signals/${signalId}/explain`,
        headers: { host: hostHeader, origin: originHeader },
        payload: {},
      });
      expect(explain1.statusCode).toBe(200);
      expect(explain1.headers['cache-control']).toBe('no-store');
      const body1 = explain1.json() as { ok: boolean; data: unknown };
      const parsed1 = AiExplanationResultSchema.parse(body1.data);
      expect(parsed1.provider).toBe('gemini');
      expect(parsed1.explanationMode).toBe('AI_ENRICHED');
      expect(parsed1.cached).toBe(false);
      expect(parsed1.promptVersion).toBe(AI_EXPLAIN_PROMPT_VERSION);
      expect(fetchCalls).toBe(1);

      // Verify /ws broadcast for AiExplanationReady
      const wsSigDelta = await messages.nextMatching(
        (f) =>
          f.kind === 'delta' &&
          f.topic === 'signals' &&
          (f.data as { eventType?: string }).eventType === 'AiExplanationReady',
      );
      expect(wsSigDelta.kind).toBe('delta');

      // 2nd explain -> cache hit -> zero Gemini call, zero quota burned
      clock.advanceBy(2_000);
      const explain2 = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/signals/${signalId}/explain`,
        headers: { host: hostHeader, origin: originHeader },
        payload: {},
      });
      expect(explain2.statusCode).toBe(200);
      const parsed2 = AiExplanationResultSchema.parse((explain2.json() as { data: unknown }).data);
      expect(parsed2.cached).toBe(true);
      expect(parsed2.provider).toBe('gemini');
      expect(fetchCalls).toBe(1);

      // Health & settings never leak Gemini key and show dailyCallsUsed === 1
      const healthRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/system/health',
        headers: { host: hostHeader },
      });
      expect(healthRes.statusCode).toBe(200);
      expect(healthRes.headers['cache-control']).toBe('no-store');
      const healthParsed = SystemHealthSchema.parse((healthRes.json() as { data: unknown }).data);
      expect(healthParsed.ai?.status).toBe('GEMINI_READY');
      expect(healthParsed.ai?.dailyCallsUsed).toBe(1);
      expect(healthParsed.ai?.gemini.configured).toBe(true);

      const settingsRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/settings',
        headers: { host: hostHeader },
      });
      expect(settingsRes.body).not.toContain(fakeGeminiSecret);
      expect(healthRes.body).not.toContain(fakeGeminiSecret);
      expect(explain1.body).not.toContain(fakeGeminiSecret);
      expect(logChunks.join('\n')).not.toContain(fakeGeminiSecret);

      // Audit chain remains valid with AiExplanationReady
      const auditRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/audit?eventType=AiExplanationReady',
        headers: { host: hostHeader },
      });
      const auditBody = auditRes.json() as { data: { items: Array<{ eventType: string }> } };
      expect(auditBody.data.items).toHaveLength(1);

      await waitForClose(ws);
    } finally {
      await handle.close();
    }
  });

  it('fails over Gemini -> Ollama -> DETERMINISTIC_ONLY cleanly on outage, preserves MOCK provenance, and enforces 10/min rate limit', async () => {
    const clock = new VirtualClock(baseNowUtcMs);
    let ollamaFail = false;

    const fetchFn: AiFetchFn = async (url, init) => {
      if (String(url).includes('generativelanguage.googleapis.com')) {
        return new Response('Rate limited', { status: 429 });
      }
      if (ollamaFail) {
        throw new Error(`connect ECONNREFUSED 127.0.0.1:11434 ${fakeGeminiSecret}`);
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role: string; content: string }>;
      };
      const userPrompt = body.messages?.find((m) => m.role === 'user')?.content ?? '';
      const jsonMatch = userPrompt.match(
        /<deterministic_signal>\n([\s\S]*?)\n<\/deterministic_signal>/,
      );
      const snapshot = JSON.parse(jsonMatch?.[1] ?? '{}') as {
        deterministicSetup: {
          direction: 'LONG' | 'SHORT' | 'NO_SETUP';
          grade: 'A+' | 'A' | 'B' | 'SKIP';
          entryPrice: string;
          slPrice: string;
          tp1Price: string;
          tp2Price: string | null;
          invalidationPrice: string;
          rrRatio: number;
        };
      };

      const rawText = makeStructuredPayloadJson({
        ...snapshot.deterministicSetup,
        rationale: 'Local Ollama fallback narrative preserving all deterministic levels.',
      });

      return new Response(
        JSON.stringify({
          model: 'qwen2.5:7b',
          message: { content: rawText },
          prompt_eval_count: 190,
          eval_count: 110,
        }),
        { status: 200 },
      );
    };

    const handle = await createBackendApp({
      dbPath: ':memory:',
      clock,
      scenario: 'liquidity_sweep',
      configOverrides: {
        nodeEnv: 'test',
        host: '127.0.0.1',
        port: 8787,
        providersConfigured: {
          binancePublic: false,
          gemini: true,
          ollama: true,
          mt5Sidecar: false,
          telegram: false,
        },
      },
      aiOptions: {
        geminiApiKey: fakeGeminiSecret,
        ollamaBaseUrl: 'http://127.0.0.1:11434',
        fetchFn,
        circuitBreaker: { failureThreshold: 2, failureWindowMs: 120_000, cooldownMs: 60_000 },
      },
    });

    try {
      const signal = await seedSignalFromLiquiditySweep(handle);

      // 1. Gemini 429 -> Ollama local succeeds
      const ollamaRes = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/signals/${signal.id}/explain`,
        headers: { host: '127.0.0.1:8787' },
        payload: {},
      });
      expect(ollamaRes.statusCode).toBe(200);
      const ollamaParsed = AiExplanationResultSchema.parse(
        (ollamaRes.json() as { data: unknown }).data,
      );
      expect(ollamaParsed.provider).toBe('ollama');
      expect(ollamaParsed.explanationMode).toBe('AI_ENRICHED');
      expect(ollamaParsed.cached).toBe(false);

      // 2. Both Gemini & Ollama fail on forceRefresh -> DETERMINISTIC_ONLY graceful degradation
      ollamaFail = true;
      const degradedRes = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/signals/${signal.id}/explain`,
        headers: { host: '127.0.0.1:8787' },
        payload: { forceRefresh: true },
      });
      expect(degradedRes.statusCode).toBe(200);
      const degradedParsed = AiExplanationResultSchema.parse(
        (degradedRes.json() as { data: unknown }).data,
      );
      expect(degradedParsed.provider).toBe('deterministic-only');
      expect(degradedParsed.explanationMode).toBe('DETERMINISTIC_ONLY');
      expect(degradedParsed.degradedReason).not.toContain(fakeGeminiSecret);
      expect(degradedParsed.explanation.groundedLevels.entryPrice).toBe(signal.entryPrice);
      expect(degradedParsed.explanation.caveat).toBe(MANDATORY_AI_CAVEAT);

      // Underlying signal provenance remains MOCK DATA
      const sigAfter = await handle.app.inject({
        method: 'GET',
        url: `/api/v1/signals/${signal.id}`,
        headers: { host: '127.0.0.1:8787' },
      });
      const sigJson = sigAfter.json() as {
        data: { provenance: { isMock: boolean; source: string }; explanationMode: string };
      };
      expect(sigJson.data.provenance.isMock).toBe(true);
      expect(sigJson.data.provenance.source).toBe('mock-seeded');
      expect(sigJson.data.explanationMode).toBe('DETERMINISTIC_ONLY');

      // Circuit breaker opens for Gemini after 2nd failure
      const healthRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/system/health',
        headers: { host: '127.0.0.1:8787' },
      });
      const healthParsed = SystemHealthSchema.parse((healthRes.json() as { data: unknown }).data);
      expect(healthParsed.ai?.gemini.circuitState).toBe('OPEN');

      // 3. Rate limit (10 req / min) -> already made 2 requests; next 8 pass, 11th returns 429 RATE_LIMITED
      for (let i = 0; i < 8; i += 1) {
        const res = await handle.app.inject({
          method: 'POST',
          url: `/api/v1/signals/${signal.id}/explain`,
          headers: { host: '127.0.0.1:8787' },
          payload: {},
        });
        expect(res.statusCode).toBe(200);
      }
      const rateLimitedRes = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/signals/${signal.id}/explain`,
        headers: { host: '127.0.0.1:8787' },
        payload: {},
      });
      expect(rateLimitedRes.statusCode).toBe(429);
      expect(rateLimitedRes.headers['retry-after']).toBeDefined();
      const errJson = rateLimitedRes.json() as { error: { code: string } };
      expect(errJson.error.code).toBe('RATE_LIMITED');
    } finally {
      await handle.close();
    }
  });
});
