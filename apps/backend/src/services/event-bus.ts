import { ulid } from 'ulid';
import {
  LiqoraEventEnvelopeSchema,
  type AuditEventType,
  type Clock,
  type LiqoraEventEnvelope,
} from '@liqora/contracts';

export type SyncEventListener = (event: LiqoraEventEnvelope) => void;
export type AsyncEventListener = (event: LiqoraEventEnvelope) => void | Promise<void>;

export interface EmitEventInput {
  type: AuditEventType;
  source: string;
  correlationId?: string | null;
  payload: Record<string, unknown>;
}

/**
 * Typed internal Event Bus (`ARCHITECTURE.md §5`).
 * Executes synchronous safety subscribers before returning, then fans out to async subscribers.
 */
export class LiqoraEventBus {
  readonly #clock: Clock;
  #seq = 0;
  readonly #syncListeners = new Set<SyncEventListener>();
  readonly #asyncListeners = new Set<AsyncEventListener>();

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  onSync(listener: SyncEventListener): () => void {
    this.#syncListeners.add(listener);
    return () => {
      this.#syncListeners.delete(listener);
    };
  }

  onAsync(listener: AsyncEventListener): () => void {
    this.#asyncListeners.add(listener);
    return () => {
      this.#asyncListeners.delete(listener);
    };
  }

  emit(input: EmitEventInput): LiqoraEventEnvelope {
    this.#seq += 1;
    const occurredAtUtc = this.#clock.nowUtcMs();
    const envelope = LiqoraEventEnvelopeSchema.parse({
      eventId: ulid(occurredAtUtc),
      type: input.type,
      seq: this.#seq,
      occurredAtUtc,
      source: input.source,
      correlationId: input.correlationId ?? null,
      payload: input.payload,
    });

    for (const listener of this.#syncListeners) {
      listener(envelope);
    }

    for (const listener of this.#asyncListeners) {
      queueMicrotask(() => {
        void Promise.resolve(listener(envelope)).catch(() => {
          // Async fan-out errors are isolated from synchronous deterministic pipelines
        });
      });
    }

    return envelope;
  }
}
