import { createHash } from 'node:crypto';

export const GENESIS_HASH = 'GENESIS';

export interface AuditHashInput {
  prevHash: string;
  seq: number;
  eventId: string;
  eventType: string;
  occurredUtcMs: number;
  payloadJson: string;
}

/**
 * Computes canonical SHA-256 tamper-evidence hash (`DATABASE.md §7`):
 * `SHA256(prev_hash + "|" + seq + "|" + event_id + "|" + event_type + "|" + occurred_utc_ms + "|" + payload_json)`
 */
export function computeAuditEventHash(input: AuditHashInput): string {
  const preimage = [
    input.prevHash,
    String(input.seq),
    input.eventId,
    input.eventType,
    String(input.occurredUtcMs),
    input.payloadJson,
  ].join('|');

  return createHash('sha256').update(preimage, 'utf8').digest('hex');
}
