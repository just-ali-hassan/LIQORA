import {
  DisarmEmergencyStopCommandSchema,
  EmergencyStopStateSchema,
  EmergencyStopTransitionEventSchema,
  EngageEmergencyStopCommandSchema,
  type DisarmEmergencyStopCommand,
  type EmergencyStopSource,
  type EmergencyStopState,
  type EmergencyStopTransitionEvent,
  type EngageEmergencyStopCommand,
} from '@liqora/contracts';

export type EmergencyStopTransitionResult =
  | {
      readonly ok: true;
      readonly state: EmergencyStopState;
      readonly event: EmergencyStopTransitionEvent;
    }
  | {
      readonly ok: false;
      readonly errorCode: 'VALIDATION_ERROR' | 'CONFIRMATION_REQUIRED' | 'INVALID_TRANSITION';
      readonly message: string;
      readonly state: EmergencyStopState;
    };

export function createInitialEmergencyStopState(overrides?: {
  readonly engaged?: boolean;
  readonly reason?: string | null;
  readonly source?: EmergencyStopSource | null;
  readonly engagedAtUtc?: number | null;
  readonly closeOpenPositionsOnStop?: boolean;
  readonly sequence?: number;
}): EmergencyStopState {
  const engaged = overrides?.engaged ?? false;
  return EmergencyStopStateSchema.parse({
    status: engaged ? 'ENGAGED' : 'DISARMED',
    engaged,
    reason: engaged ? (overrides?.reason ?? 'Restored engaged Emergency Stop') : null,
    source: engaged ? (overrides?.source ?? 'SYSTEM_BOOT') : null,
    engagedAtUtc: engaged ? (overrides?.engagedAtUtc ?? 0) : null,
    disarmedAtUtc: null,
    closeOpenPositionsOnStop: overrides?.closeOpenPositionsOnStop ?? false,
    sequence: overrides?.sequence ?? 0,
  });
}

/**
 * Pure 1-tap Emergency Stop engagement: zero confirmation friction, always succeeds on valid payload.
 * Never implicitly closes open positions unless explicitly configured.
 */
export function engageEmergencyStop(
  currentState: EmergencyStopState,
  command: EngageEmergencyStopCommand,
): EmergencyStopTransitionResult {
  const parsed = EngageEmergencyStopCommandSchema.safeParse(command);
  if (!parsed.success) {
    return {
      ok: false,
      errorCode: 'VALIDATION_ERROR',
      message: 'Invalid Emergency Stop engage command.',
      state: currentState,
    };
  }

  const closeOpenPositionsOnStop =
    parsed.data.closeOpenPositionsOnStop ?? currentState.closeOpenPositionsOnStop;
  const nextSeq = currentState.sequence + 1;

  const nextState = EmergencyStopStateSchema.parse({
    status: 'ENGAGED',
    engaged: true,
    reason: parsed.data.reason,
    source: parsed.data.source,
    engagedAtUtc: parsed.data.occurredAtUtc,
    disarmedAtUtc: null,
    closeOpenPositionsOnStop,
    sequence: nextSeq,
  });

  const event = EmergencyStopTransitionEventSchema.parse({
    action: 'ENGAGE',
    fromStatus: currentState.status,
    toStatus: 'ENGAGED',
    reason: parsed.data.reason,
    source: parsed.data.source,
    occurredAtUtc: parsed.data.occurredAtUtc,
    closeOpenPositionsOnStop,
    sequence: nextSeq,
  });

  return { ok: true, state: nextState, event };
}

/**
 * Pure asymmetric Emergency Stop disarm transition.
 * Requires exact `confirmationPhrase: "DISARM"` and a non-trivial reason (`>= 3` chars).
 */
export function disarmEmergencyStop(
  currentState: EmergencyStopState,
  command: DisarmEmergencyStopCommand | Record<string, unknown>,
): EmergencyStopTransitionResult {
  const raw = command as Record<string, unknown>;
  if (raw['confirmationPhrase'] !== 'DISARM') {
    return {
      ok: false,
      errorCode: 'CONFIRMATION_REQUIRED',
      message: "Disarming Emergency Stop requires exact confirmationPhrase 'DISARM'.",
      state: currentState,
    };
  }

  const parsed = DisarmEmergencyStopCommandSchema.safeParse(command);
  if (!parsed.success) {
    return {
      ok: false,
      errorCode: 'VALIDATION_ERROR',
      message: 'Invalid Emergency Stop disarm command (reason must be 3..500 chars).',
      state: currentState,
    };
  }

  if (currentState.status !== 'ENGAGED' || !currentState.engaged) {
    return {
      ok: false,
      errorCode: 'INVALID_TRANSITION',
      message: 'Emergency Stop is already DISARMED.',
      state: currentState,
    };
  }

  const nextSeq = currentState.sequence + 1;
  const nextState = EmergencyStopStateSchema.parse({
    status: 'DISARMED',
    engaged: false,
    reason: parsed.data.reason,
    source: parsed.data.source,
    engagedAtUtc: currentState.engagedAtUtc,
    disarmedAtUtc: parsed.data.occurredAtUtc,
    closeOpenPositionsOnStop: currentState.closeOpenPositionsOnStop,
    sequence: nextSeq,
  });

  const event = EmergencyStopTransitionEventSchema.parse({
    action: 'DISARM',
    fromStatus: currentState.status,
    toStatus: 'DISARMED',
    reason: parsed.data.reason,
    source: parsed.data.source,
    occurredAtUtc: parsed.data.occurredAtUtc,
    closeOpenPositionsOnStop: currentState.closeOpenPositionsOnStop,
    sequence: nextSeq,
  });

  return { ok: true, state: nextState, event };
}

export function isEmergencyStopEngaged(state: EmergencyStopState): boolean {
  return state.engaged || state.status === 'ENGAGED';
}
