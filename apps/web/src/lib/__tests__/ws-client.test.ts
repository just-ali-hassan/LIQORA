// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectLiqoraWs } from '../ws-client.js';

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readonly sentFrames: string[] = [];
  readyState = FakeWebSocket.CONNECTING;
  readonly #listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(public readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    let set = this.#listeners.get(type);
    if (!set) {
      set = new Set();
      this.#listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.#listeners.get(type)?.delete(listener);
  }

  send(data: string): void {
    this.sentFrames.push(data);
  }

  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.dispatch('close', {});
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.dispatch('open', {});
  }

  receive(payload: unknown): void {
    this.dispatch('message', { data: JSON.stringify(payload) });
  }

  dispatch(type: string, event: unknown): void {
    for (const listener of this.#listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

describe('apps/web ws-client dynamic topic switching & cleanup', () => {
  const originalWebSocket = window.WebSocket;

  beforeEach(() => {
    FakeWebSocket.instances = [];
    Object.defineProperty(window, 'WebSocket', {
      configurable: true,
      writable: true,
      value: FakeWebSocket,
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'WebSocket', {
      configurable: true,
      writable: true,
      value: originalWebSocket,
    });
    vi.restoreAllMocks();
  });

  it('subscribes to global + active view topics, unsubscribes prior view topics on switch, and cleans up on disconnect', () => {
    const onConnectionChange = vi.fn();
    const onFrame = vi.fn();
    const onResyncNeeded = vi.fn();

    const client = connectLiqoraWs({
      initialView: { symbol: 'BTCUSDT', tf: '15m' },
      onConnectionChange,
      onFrame,
      onResyncNeeded,
    });

    const socket = FakeWebSocket.instances[0];
    expect(socket).toBeDefined();
    socket!.open();

    expect(onConnectionChange).toHaveBeenCalledWith(true);
    expect(JSON.parse(socket!.sentFrames[0]!)).toEqual({
      v: 1,
      op: 'subscribe',
      topics: [
        'system_health',
        'risk_state',
        'mode_state',
        'alerts',
        'execution',
        'turbo',
        'market:BTCUSDT:15m',
        'overlays:BTCUSDT:15m',
      ],
    });

    // Switch symbol/tf -> unsubscribes old view topics and subscribes new ones
    client.setViewTopics('ETHUSDT', '4h');
    expect(JSON.parse(socket!.sentFrames[1]!)).toEqual({
      v: 1,
      op: 'unsubscribe',
      topics: ['market:BTCUSDT:15m', 'overlays:BTCUSDT:15m'],
    });
    expect(JSON.parse(socket!.sentFrames[2]!)).toEqual({
      v: 1,
      op: 'subscribe',
      topics: ['market:ETHUSDT:4h', 'overlays:ETHUSDT:4h'],
    });

    // Duplicate call with same symbol/tf does not emit extra frames
    client.setViewTopics('ETHUSDT', '4h');
    expect(socket!.sentFrames).toHaveLength(3);

    // Sequence gap on active view topic triggers resync
    socket!.receive({
      v: 1,
      kind: 'snapshot_ref',
      topic: 'market:ETHUSDT:4h',
      seq: 1,
      snapshotVersion: 1,
      sentAtUtcMs: 1_765_480_000_000,
      data: { subscribed: true },
    });
    socket!.receive({
      v: 1,
      kind: 'delta',
      topic: 'market:ETHUSDT:4h',
      seq: 4,
      snapshotVersion: 1,
      sentAtUtcMs: 1_765_480_002_000,
      data: { ok: true },
    });
    expect(onResyncNeeded).toHaveBeenCalledWith('market:ETHUSDT:4h');

    // Disconnect closes socket and removes window wake listeners
    const removeWindowSpy = vi.spyOn(window, 'removeEventListener');
    client.disconnect();
    expect(socket!.readyState).toBe(FakeWebSocket.CLOSED);
    expect(removeWindowSpy).toHaveBeenCalledWith('online', expect.any(Function));
  });
});
