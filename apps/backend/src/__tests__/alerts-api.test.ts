import { PassThrough } from 'node:stream';
import WebSocket from 'ws';
import { describe, expect, it } from 'vitest';
import {
  AlertEventSchema,
  AlertRuleSchema,
  TelegramStatusResponseSchema,
  TestAlertResponseSchema,
  WsServerFrameSchema,
  type Clock,
  type WsServerFrame,
} from '@liqora/contracts';
import { createBackendApp } from '../app.js';
import type { TelegramFetchFn } from '../services/telegram-client.js';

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

describe('apps/backend Phase 7B Alerts, Outbound Telegram & /ws Integration', () => {
  const baseNowUtcMs = Date.UTC(2026, 2, 10, 15, 0, 0);
  const syntheticToken = ['987654321', ':AAHTestPhase7BTelegramToken0123456789abc'].join('');
  const syntheticChatId = '888999000';

  it('handles Alert Rule CRUD, Telegram status redaction, rate-limited test dispatch, /ws alerts broadcast, feed acknowledge/dismiss, and LIVE_LOCKED', async () => {
    const clock = new VirtualClock(baseNowUtcMs);
    const logStream = new PassThrough();
    const logLines: string[] = [];
    logStream.on('data', (chunk) => {
      logLines.push(chunk.toString('utf8'));
    });

    const tgCalls: Array<{ url: string; body: string }> = [];
    const fakeTgFetch: TelegramFetchFn = async (url, init) => {
      tgCalls.push({ url, body: String(init?.body ?? '') });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 7771 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const handle = await createBackendApp({
      dbPath: ':memory:',
      clock,
      loggerDestination: logStream,
      configOverrides: { port: 0, host: '127.0.0.1' },
      telegramOptions: {
        botToken: syntheticToken,
        chatId: syntheticChatId,
        fetchFn: fakeTgFetch,
        delayFn: async () => undefined,
      },
      alertDispatcherOptions: {
        defaultCooldownMs: 0,
      },
    });

    const address = await handle.app.listen({ port: 0, host: '127.0.0.1' });
    const port = new URL(address).port;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
      headers: { origin: `http://127.0.0.1:${port}` },
    });

    try {
      await waitForOpen(ws);
      const wsQueue = createWsQueue(ws);
      ws.send(JSON.stringify({ v: 1, op: 'subscribe', topics: ['alerts'] }));
      const subAck = await wsQueue.nextMatching(
        (frame) => frame.kind === 'snapshot_ref' && frame.topic === 'alerts',
      );
      expect(subAck.kind).toBe('snapshot_ref');

      // Enable Telegram channel in alerts settings
      const setRes = await handle.app.inject({
        method: 'PUT',
        url: '/api/v1/settings/alerts',
        headers: { host: '127.0.0.1:8787' },
        payload: {
          inAppToasts: true,
          audioChime: true,
          browserNotifications: false,
          telegramEnabled: true,
          minGradeForAlert: 'A',
        },
      });
      expect(setRes.statusCode).toBe(200);

      // Check Telegram status readout (zero token / raw chatId exposure)
      const statusRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/alerts/telegram/status',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(statusRes.statusCode).toBe(200);
      expect(statusRes.headers['cache-control']).toBe('no-store');
      expect(statusRes.body).not.toContain(syntheticToken);
      expect(statusRes.body).not.toContain(syntheticChatId);
      const statusData = TelegramStatusResponseSchema.parse(
        (statusRes.json() as { data: unknown }).data,
      );
      expect(statusData.configured).toBe(true);
      expect(statusData.enabled).toBe(true);
      expect(statusData.chatIdConfigured).toBe(true);
      expect(statusData.permissionScope).toBe('outbound-only-phase7');

      // Alert Rule CRUD
      const createRule = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/alert-rules',
        headers: { host: '127.0.0.1:8787' },
        payload: {
          name: 'High Grade BTC Setups',
          eventType: 'SETUP_DETECTED',
          isEnabled: true,
          minGrade: 'A',
          symbols: ['btcusdt'],
          channels: {
            inAppToast: true,
            audioChime: true,
            browserNotification: false,
            telegram: true,
          },
          cooldownMs: 0,
        },
      });
      expect(createRule.statusCode).toBe(201);
      expect(createRule.headers['cache-control']).toBe('no-store');
      const rule = AlertRuleSchema.parse((createRule.json() as { data: unknown }).data);
      expect(rule.symbols).toEqual(['BTCUSDT']);

      const listRules = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/alert-rules?enabledOnly=true',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(listRules.statusCode).toBe(200);
      expect((listRules.json() as { data: { items: unknown[] } }).data.items).toHaveLength(1);

      const patchRule = await handle.app.inject({
        method: 'PATCH',
        url: `/api/v1/alert-rules/${rule.id}`,
        headers: { host: '127.0.0.1:8787' },
        payload: { name: 'Updated BTC Alert Rule' },
      });
      expect(patchRule.statusCode).toBe(200);
      expect((patchRule.json() as { data: { name: string } }).data.name).toBe(
        'Updated BTC Alert Rule',
      );

      // Dispatch test alert -> persists + sends scrubbed Telegram + broadcasts over /ws 'alerts'
      const testRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/alerts/test',
        headers: { host: '127.0.0.1:8787' },
        payload: {
          symbol: 'BTCUSDT',
          tf: '15m',
          severity: 'INFO',
          title: 'Setup Alert Test',
          message: `Test balance: $50,000 on https://home.tailnet.ts.net with ${syntheticToken}`,
        },
      });
      expect(testRes.statusCode).toBe(200);
      expect(testRes.headers['cache-control']).toBe('no-store');
      expect(testRes.body).not.toContain(syntheticToken);
      expect(testRes.body).not.toContain(syntheticChatId);
      expect(testRes.body).not.toContain('50,000');
      expect(testRes.body).not.toContain('tailnet.ts.net');

      const testData = TestAlertResponseSchema.parse((testRes.json() as { data: unknown }).data);
      expect(testData.dispatched).toBe(true);
      expect(testData.alert).not.toBeNull();
      expect(testData.telegramDelivery?.status).toBe('SENT');
      expect(tgCalls).toHaveLength(1);
      expect(tgCalls[0]?.body).not.toContain(syntheticToken);
      expect(tgCalls[0]?.body).not.toContain('50,000');

      const wsAlertFrame = await wsQueue.nextMatching(
        (frame) => frame.kind === 'delta' && frame.topic === 'alerts',
      );
      expect(wsAlertFrame.kind).toBe('delta');
      if (wsAlertFrame.kind === 'delta') {
        const wsPayload = wsAlertFrame.data as { alert: { id: string } };
        expect(wsPayload.alert.id).toBe(testData.alert?.id);
      }

      // Feed query (?acknowledged=false), acknowledge, dismiss
      const unackFeed = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/alerts?acknowledged=false',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(unackFeed.statusCode).toBe(200);
      expect(unackFeed.headers['cache-control']).toBe('no-store');
      expect((unackFeed.json() as { data: { items: unknown[] } }).data.items).toHaveLength(1);

      const ackRes = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/alerts/${testData.alert!.id}/acknowledge`,
        headers: { host: '127.0.0.1:8787' },
      });
      expect(ackRes.statusCode).toBe(200);
      const ackAlert = AlertEventSchema.parse((ackRes.json() as { data: unknown }).data);
      expect(ackAlert.acknowledged).toBe(true);

      const unackAfter = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/alerts?acknowledged=false',
        headers: { host: '127.0.0.1:8787' },
      });
      expect((unackAfter.json() as { data: { items: unknown[] } }).data.items).toHaveLength(0);

      const dismissRes = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/alerts/${testData.alert!.id}/dismiss`,
        headers: { host: '127.0.0.1:8787' },
      });
      expect(dismissRes.statusCode).toBe(200);

      const allAfterDismiss = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/alerts',
        headers: { host: '127.0.0.1:8787' },
      });
      expect((allAfterDismiss.json() as { data: { items: unknown[] } }).data.items).toHaveLength(0);

      // Rate limit on POST /api/v1/alerts/test (10 req / min)
      for (let i = 2; i <= 10; i += 1) {
        const res = await handle.app.inject({
          method: 'POST',
          url: '/api/v1/alerts/test',
          headers: { host: '127.0.0.1:8787' },
          payload: {},
        });
        expect(res.statusCode).toBe(200);
      }
      const limitedRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/alerts/test',
        headers: { host: '127.0.0.1:8787' },
        payload: {},
      });
      expect(limitedRes.statusCode).toBe(429);
      expect(limitedRes.headers['retry-after']).toBeDefined();

      // Delete alert rule
      const delRule = await handle.app.inject({
        method: 'DELETE',
        url: `/api/v1/alert-rules/${rule.id}`,
        headers: { host: '127.0.0.1:8787' },
      });
      expect(delRule.statusCode).toBe(200);

      // Verify LIVE_LOCKED untouched
      const liveRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/live/orders',
        headers: { host: '127.0.0.1:8787' },
        payload: {},
      });
      expect(liveRes.statusCode).toBe(403);
      expect((liveRes.json() as { error: { code: string } }).error.code).toBe('LIVE_LOCKED');

      // Verify zero token leaks in logs and audit_events
      expect(logLines.join('\n')).not.toContain(syntheticToken);
      const auditPage = handle.storage.repos.audit.list({ limit: 100 });
      for (const auditRow of auditPage.items) {
        expect(auditRow.payloadJson).not.toContain(syntheticToken);
        expect(auditRow.payloadJson).not.toContain(syntheticChatId);
      }
      expect(handle.storage.repos.audit.verifyHashChain().valid).toBe(true);
    } finally {
      await waitForClose(ws);
      await handle.close();
    }
  });
});
