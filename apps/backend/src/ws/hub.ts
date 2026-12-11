import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import {
  WsClientFrameSchema,
  WsServerFrameSchema,
  type Clock,
  type WsServerFrame,
  type WsTopic,
} from '@liqora/contracts';

interface ClientSession {
  readonly socket: WebSocket;
  readonly topics: Set<WsTopic>;
  lastPongUtcMs: number;
}

export interface WsHubOptions {
  clock: Clock;
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  onClientDrop?: () => void;
}

/**
 * Single multiplexed `/ws` hub (`API.md §7`, `ARCHITECTURE.md §6`).
 * Validates all inbound/outbound frames against `@liqora/contracts`, maintains monotonic
 * per-topic `seq` + `snapshotVersion`, and runs `10s`/`20s` heartbeat checks.
 */
export class WsHub {
  readonly #clock: Clock;
  readonly #clients = new Set<ClientSession>();
  readonly #topicSeq = new Map<string, number>();
  readonly #topicSnapshotVersion = new Map<string, number>();
  readonly #heartbeatIntervalMs: number;
  readonly #heartbeatTimeoutMs: number;
  readonly #onClientDrop: (() => void) | undefined;
  #heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: WsHubOptions) {
    this.#clock = options.clock;
    this.#heartbeatIntervalMs = options.heartbeatIntervalMs ?? 10_000;
    this.#heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? 20_000;
    this.#onClientDrop = options.onClientDrop;
  }

  get clientCount(): number {
    return this.#clients.size;
  }

  getTopicCursor(topic: WsTopic): { seq: number; snapshotVersion: number } {
    return {
      seq: this.#topicSeq.get(topic) ?? 0,
      snapshotVersion: this.#topicSnapshotVersion.get(topic) ?? 1,
    };
  }

  startHeartbeat(): void {
    if (this.#heartbeatTimer !== null) {
      return;
    }
    this.#heartbeatTimer = setInterval(() => {
      this.runHeartbeatSweep();
    }, this.#heartbeatIntervalMs);
    this.#heartbeatTimer.unref?.();
  }

  stopHeartbeat(): void {
    if (this.#heartbeatTimer !== null) {
      clearInterval(this.#heartbeatTimer);
      this.#heartbeatTimer = null;
    }
  }

  runHeartbeatSweep(): void {
    const nowUtcMs = this.#clock.nowUtcMs();
    for (const session of this.#clients) {
      if (nowUtcMs - session.lastPongUtcMs > this.#heartbeatTimeoutMs) {
        session.socket.terminate();
        this.#clients.delete(session);
        this.#onClientDrop?.();
        continue;
      }
      if (session.socket.readyState === 1) {
        session.socket.ping();
        this.#sendFrame(session.socket, {
          v: 1,
          kind: 'ping',
          sentAtUtcMs: nowUtcMs,
        });
      }
    }
  }

  registerRoutes(app: FastifyInstance): void {
    app.get('/ws', { websocket: true }, (socket) => {
      const session: ClientSession = {
        socket,
        topics: new Set<WsTopic>(),
        lastPongUtcMs: this.#clock.nowUtcMs(),
      };
      this.#clients.add(session);

      socket.on('pong', () => {
        session.lastPongUtcMs = this.#clock.nowUtcMs();
      });

      socket.on('message', (raw: Buffer | string) => {
        let parsedJson: unknown;
        try {
          const text = typeof raw === 'string' ? raw : raw.toString('utf8');
          parsedJson = JSON.parse(text) as unknown;
        } catch {
          this.#sendFrame(socket, {
            v: 1,
            kind: 'error',
            code: 'INVALID_FRAME',
            message: 'Malformed JSON WebSocket frame.',
          });
          return;
        }

        const parsedFrame = WsClientFrameSchema.safeParse(parsedJson);
        if (!parsedFrame.success) {
          this.#sendFrame(socket, {
            v: 1,
            kind: 'error',
            code: 'INVALID_FRAME',
            message: 'WebSocket frame failed contract validation.',
          });
          return;
        }

        const frame = parsedFrame.data;
        if (frame.op === 'pong') {
          session.lastPongUtcMs = this.#clock.nowUtcMs();
          return;
        }

        if (frame.op === 'subscribe') {
          const nowUtcMs = this.#clock.nowUtcMs();
          for (const topic of frame.topics) {
            session.topics.add(topic);
            const cursor = this.getTopicCursor(topic);
            this.#sendFrame(socket, {
              v: 1,
              kind: 'snapshot_ref',
              topic,
              seq: cursor.seq,
              snapshotVersion: cursor.snapshotVersion,
              sentAtUtcMs: nowUtcMs,
              data: { subscribed: true },
            });
          }
          return;
        }

        if (frame.op === 'unsubscribe') {
          for (const topic of frame.topics) {
            session.topics.delete(topic);
          }
        }
      });

      socket.on('close', () => {
        this.#clients.delete(session);
      });

      socket.on('error', () => {
        this.#clients.delete(session);
        this.#onClientDrop?.();
      });
    });
  }

  broadcastDelta(topic: WsTopic, data: unknown): number {
    const nextSeq = (this.#topicSeq.get(topic) ?? 0) + 1;
    const snapshotVersion = this.#topicSnapshotVersion.get(topic) ?? 1;
    this.#topicSeq.set(topic, nextSeq);
    this.#topicSnapshotVersion.set(topic, snapshotVersion);

    const frame: WsServerFrame = WsServerFrameSchema.parse({
      v: 1,
      kind: 'delta',
      topic,
      seq: nextSeq,
      snapshotVersion,
      sentAtUtcMs: this.#clock.nowUtcMs(),
      data,
    });

    const serialized = JSON.stringify(frame);
    for (const session of this.#clients) {
      if (session.topics.has(topic) && session.socket.readyState === 1) {
        session.socket.send(serialized);
      }
    }

    return nextSeq;
  }

  emitResyncRequired(topic: WsTopic, expectedSeq?: number): void {
    const nextSnapshotVersion = (this.#topicSnapshotVersion.get(topic) ?? 1) + 1;
    this.#topicSnapshotVersion.set(topic, nextSnapshotVersion);
    const currentSeq = expectedSeq ?? this.#topicSeq.get(topic) ?? 0;

    const frame = WsServerFrameSchema.parse({
      v: 1,
      kind: 'error',
      topic,
      code: 'RESYNC_REQUIRED',
      message: 'Topic sequence reset or overflow; pull REST snapshot.',
      expectedSeq: currentSeq,
    });

    const serialized = JSON.stringify(frame);
    for (const session of this.#clients) {
      if (session.topics.has(topic) && session.socket.readyState === 1) {
        session.socket.send(serialized);
      }
    }
  }

  closeAll(): void {
    this.stopHeartbeat();
    for (const session of this.#clients) {
      if (session.socket.readyState === 1 || session.socket.readyState === 0) {
        session.socket.close(1001, 'Server shutting down');
      }
    }
    this.#clients.clear();
  }

  #sendFrame(socket: WebSocket, rawFrame: WsServerFrame): void {
    if (socket.readyState !== 1) {
      return;
    }
    const validated = WsServerFrameSchema.parse(rawFrame);
    socket.send(JSON.stringify(validated));
  }
}
