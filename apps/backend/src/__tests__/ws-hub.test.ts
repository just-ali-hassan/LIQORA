import WebSocket from 'ws';
import { describe, expect, it } from 'vitest';
import { WsServerFrameSchema, type WsServerFrame } from '@liqora/contracts';
import { createBackendApp } from '../app.js';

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

function createMessageQueue(ws: WebSocket) {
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

describe('apps/backend multiplexed /ws hub', () => {
  const fixedNowUtcMs = Date.UTC(2026, 11, 11, 18, 5, 0);

  it('rejects cross-origin /ws upgrades with HTTP 403', async () => {
    const handle = await createBackendApp({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => fixedNowUtcMs },
      configOverrides: { nodeEnv: 'test', host: '127.0.0.1', port: 0 },
    });

    const address = await handle.app.listen({ host: '127.0.0.1', port: 0 });
    const port = new URL(address).port;

    try {
      await expect(
        new Promise((resolve, reject) => {
          const badWs = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
            headers: {
              Host: `127.0.0.1:${port}`,
              Origin: 'https://evil.example',
            },
          });
          badWs.once('open', () => {
            badWs.close();
            resolve('opened');
          });
          badWs.once('unexpected-response', (_req, res) => {
            res.resume();
            reject(new Error(`HTTP_${res.statusCode}`));
          });
          badWs.once('error', (err) => reject(err));
        }),
      ).rejects.toThrow(/HTTP_403/);
    } finally {
      await handle.close();
    }
  });

  it('streams validated topic deltas only to subscribed topics and emits RESYNC_REQUIRED', async () => {
    let nowUtcMs = fixedNowUtcMs;
    const handle = await createBackendApp({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => nowUtcMs },
      configOverrides: { nodeEnv: 'test', host: '127.0.0.1', port: 0 },
    });

    const address = await handle.app.listen({ host: '127.0.0.1', port: 0 });
    const port = new URL(address).port;

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: `http://127.0.0.1:${port}`,
      },
    });

    try {
      await waitForOpen(ws);
      const messages = createMessageQueue(ws);

      ws.send(
        JSON.stringify({
          v: 1,
          op: 'subscribe',
          topics: ['market:BTCUSDT:15m', 'risk_state', 'system_health'],
        }),
      );

      const sub1 = await messages.next();
      const sub2 = await messages.next();
      const sub3 = await messages.next();
      expect([sub1.kind, sub2.kind, sub3.kind]).toEqual([
        'snapshot_ref',
        'snapshot_ref',
        'snapshot_ref',
      ]);

      nowUtcMs += 5_000;
      await handle.emitMockTick();

      const btcDelta = await messages.nextMatching(
        (frame) => frame.kind === 'delta' && frame.topic === 'market:BTCUSDT:15m',
      );
      expect(btcDelta.kind).toBe('delta');
      if (btcDelta.kind === 'delta') {
        expect(btcDelta.seq).toBe(1);
      }

      const healthDelta = await messages.nextMatching(
        (frame) => frame.kind === 'delta' && frame.topic === 'system_health',
      );
      expect(healthDelta.kind).toBe('delta');

      handle.wsHub.emitResyncRequired('market:BTCUSDT:15m', 2);
      const resyncFrame = await messages.nextMatching((frame) => frame.kind === 'error');
      expect(resyncFrame.kind).toBe('error');
      if (resyncFrame.kind === 'error') {
        expect(resyncFrame.code).toBe('RESYNC_REQUIRED');
        expect(resyncFrame.expectedSeq).toBe(2);
      }

      // Invalid client frame returns INVALID_FRAME error frame
      ws.send(JSON.stringify({ v: 1, op: 'unknown_op' }));
      const invalidFrame = await messages.nextMatching(
        (frame) => frame.kind === 'error' && frame.code === 'INVALID_FRAME',
      );
      expect(invalidFrame.kind).toBe('error');

      // Unsubscribe from market:BTCUSDT:15m and use a FIFO subscribe barrier on mode_state (zero sleep)
      ws.send(
        JSON.stringify({
          v: 1,
          op: 'unsubscribe',
          topics: ['market:BTCUSDT:15m'],
        }),
      );
      ws.send(
        JSON.stringify({
          v: 1,
          op: 'subscribe',
          topics: ['mode_state'],
        }),
      );
      await messages.nextMatching(
        (frame) => frame.kind === 'snapshot_ref' && frame.topic === 'mode_state',
      );

      nowUtcMs += 5_000;
      await handle.emitMockTick();

      const nextHealth = await messages.nextMatching(
        (frame) => frame.kind === 'delta' && frame.topic === 'system_health',
      );
      expect(nextHealth.kind).toBe('delta');

      await waitForClose(ws);
    } finally {
      await handle.close();
    }
  });
});
