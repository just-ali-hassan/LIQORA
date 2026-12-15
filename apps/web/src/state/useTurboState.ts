import { useCallback, useRef, useState } from 'react';
import {
  Sha256HexSchema,
  TurboArmingStateSchema,
  TurboBlockReasonSchema,
  TurboDisarmReasonSchema,
  TurboEvaluationRecordSchema,
  TurboSoakGateProgressSchema,
  z,
  type ArmTurboRequest,
  type PatchTurboPolicyRequest,
  type TurboEvaluationOutcome,
  type TurboEvaluationRecord,
  type TurboStatusResponse,
  type UpdateTurboPolicyRequest,
} from '@liqora/contracts';
import {
  ApiClientError,
  armTurboMode,
  disarmTurboMode,
  fetchTurboEvaluations,
  fetchTurboStatus,
  patchTurboPolicy,
  updateTurboPolicy,
  type UpdateTurboPolicyResponse,
} from '../lib/api.js';

const TurboWsDeltaSchema = z
  .object({
    kind: z.string().min(1),
    state: TurboArmingStateSchema.optional(),
    policyHash: Sha256HexSchema.optional(),
    soakGate: TurboSoakGateProgressSchema.optional(),
    disarmReason: TurboDisarmReasonSchema.nullable().optional(),
    detail: z.string().optional(),
    blockReasons: z.array(TurboBlockReasonSchema).optional(),
    evaluation: TurboEvaluationRecordSchema.optional(),
    disarmedOnEdit: z.boolean().optional(),
  })
  .passthrough();

function upsertEvaluation(
  existing: readonly TurboEvaluationRecord[],
  incoming: TurboEvaluationRecord,
): TurboEvaluationRecord[] {
  const next = existing.filter((item) => item.id !== incoming.id);
  return [incoming, ...next].sort((a, b) => b.evaluatedAtUtc - a.evaluatedAtUtc).slice(0, 100);
}

export function formatTurboApiError(error: unknown, fallback: string): string {
  if (error instanceof ApiClientError) {
    if (error.status === 429 && error.retryAfterSec !== undefined) {
      return `429 RATE_LIMITED: ${error.message} (Retry after ${error.retryAfterSec}s)`;
    }
    if (error.code === 'LIVE_LOCKED') {
      return `403 LIVE_LOCKED: ${error.message}`;
    }
    if (error.code === 'EMERGENCY_STOP_ACTIVE') {
      return `E_STOP_ACTIVE: ${error.message}`;
    }
    if (error.code === 'UNKNOWN_ORDER_LOCK') {
      return `UNKNOWN_ORDER_LOCK: ${error.message}`;
    }
    if (error.code === 'CONFIRMATION_REQUIRED') {
      return `CONFIRMATION_REQUIRED: ${error.message}`;
    }
    const reasonCode = error.details?.['reasonCode'];
    if (typeof reasonCode === 'string' && reasonCode.length > 0) {
      return `${reasonCode}: ${error.message}`;
    }
    return `${error.code}: ${error.message}`;
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallback;
}

export interface UseTurboStateOptions {
  readonly enabled: boolean;
  readonly disableNetworkBootstrap: boolean;
  readonly initialTurboStatus?: TurboStatusResponse | null;
  readonly initialTurboEvaluations?: readonly TurboEvaluationRecord[];
  readonly pushToast: (severity: 'info' | 'warn' | 'critical', message: string) => void;
}

export interface TurboStateSlice {
  readonly turboStatus: TurboStatusResponse | null;
  readonly turboEvaluations: readonly TurboEvaluationRecord[];
  readonly turboEvaluationsNextCursor: string | null;
  readonly turboLoading: boolean;
  readonly turboMutating: boolean;
  readonly turboError: string | null;
  readonly refreshTurboState: (filters?: {
    readonly outcome?: TurboEvaluationOutcome;
    readonly symbol?: string;
  }) => Promise<void>;
  readonly loadMoreTurboEvaluations: (filters?: {
    readonly outcome?: TurboEvaluationOutcome;
    readonly symbol?: string;
  }) => Promise<void>;
  readonly saveTurboPolicyAction: (
    payload: UpdateTurboPolicyRequest,
  ) => Promise<UpdateTurboPolicyResponse>;
  readonly patchTurboPolicyAction: (
    payload: PatchTurboPolicyRequest,
  ) => Promise<UpdateTurboPolicyResponse>;
  readonly armTurboAction: (payload: ArmTurboRequest) => Promise<TurboStatusResponse>;
  readonly disarmTurboAction: (reason?: string) => Promise<TurboStatusResponse>;
}

export function useTurboState(options: UseTurboStateOptions): TurboStateSlice & {
  readonly handleTurboWsDelta: (data: unknown) => void;
  readonly handleTurboEStopPreemption: () => void;
} {
  const { enabled, disableNetworkBootstrap, pushToast } = options;

  const [turboStatus, setTurboStatus] = useState<TurboStatusResponse | null>(
    options.initialTurboStatus ?? null,
  );
  const [turboEvaluations, setTurboEvaluations] = useState<readonly TurboEvaluationRecord[]>(
    options.initialTurboEvaluations ?? options.initialTurboStatus?.recentEvaluations ?? [],
  );
  const [turboEvaluationsNextCursor, setTurboEvaluationsNextCursor] = useState<string | null>(null);
  const [turboLoading, setTurboLoading] = useState<boolean>(false);
  const [turboMutating, setTurboMutating] = useState<boolean>(false);
  const [turboError, setTurboError] = useState<string | null>(null);

  const refreshInFlightRef = useRef<Promise<void> | null>(null);

  const refreshTurboState = useCallback(
    async (
      filters: {
        readonly outcome?: TurboEvaluationOutcome;
        readonly symbol?: string;
      } = {},
    ) => {
      if (!enabled || disableNetworkBootstrap) {
        return;
      }
      if (refreshInFlightRef.current) {
        return refreshInFlightRef.current;
      }

      const task = (async () => {
        setTurboLoading(true);
        setTurboError(null);
        try {
          const [statusRes, evalsRes] = await Promise.all([
            fetchTurboStatus(),
            fetchTurboEvaluations({
              limit: 50,
              ...(filters.outcome !== undefined ? { outcome: filters.outcome } : {}),
              ...(filters.symbol !== undefined ? { symbol: filters.symbol } : {}),
            }),
          ]);
          setTurboStatus(statusRes);
          setTurboEvaluations(
            evalsRes.items.length > 0 ? evalsRes.items : statusRes.recentEvaluations,
          );
          setTurboEvaluationsNextCursor(evalsRes.nextCursor);
        } catch (err) {
          setTurboError(formatTurboApiError(err, 'Failed to load Turbo execution state.'));
        } finally {
          setTurboLoading(false);
          refreshInFlightRef.current = null;
        }
      })();

      refreshInFlightRef.current = task;
      return task;
    },
    [disableNetworkBootstrap, enabled],
  );

  const loadMoreTurboEvaluations = useCallback(
    async (
      filters: {
        readonly outcome?: TurboEvaluationOutcome;
        readonly symbol?: string;
      } = {},
    ) => {
      if (!enabled || disableNetworkBootstrap || !turboEvaluationsNextCursor) {
        return;
      }
      setTurboLoading(true);
      try {
        const res = await fetchTurboEvaluations({
          cursor: turboEvaluationsNextCursor,
          limit: 50,
          ...(filters.outcome !== undefined ? { outcome: filters.outcome } : {}),
          ...(filters.symbol !== undefined ? { symbol: filters.symbol } : {}),
        });
        setTurboEvaluations((prev) => {
          const ids = new Set(prev.map((item) => item.id));
          return [...prev, ...res.items.filter((item) => !ids.has(item.id))];
        });
        setTurboEvaluationsNextCursor(res.nextCursor);
      } catch (err) {
        setTurboError(formatTurboApiError(err, 'Failed to load more Turbo evaluations.'));
      } finally {
        setTurboLoading(false);
      }
    },
    [disableNetworkBootstrap, enabled, turboEvaluationsNextCursor],
  );

  const saveTurboPolicyAction = useCallback(
    async (payload: UpdateTurboPolicyRequest): Promise<UpdateTurboPolicyResponse> => {
      setTurboMutating(true);
      setTurboError(null);
      try {
        const res = await updateTurboPolicy(payload);
        setTurboStatus(res.status);
        if (res.status.recentEvaluations.length > 0) {
          setTurboEvaluations((prev) => {
            let next = [...prev];
            for (const ev of res.status.recentEvaluations) {
              next = upsertEvaluation(next, ev);
            }
            return next;
          });
        }
        pushToast(
          res.disarmedOnEdit ? 'warn' : 'info',
          res.disarmedOnEdit
            ? 'Turbo policy saved — active ARMED state was automatically disarmed.'
            : 'Turbo policy saved.',
        );
        return res;
      } finally {
        setTurboMutating(false);
      }
    },
    [pushToast],
  );

  const patchTurboPolicyAction = useCallback(
    async (payload: PatchTurboPolicyRequest): Promise<UpdateTurboPolicyResponse> => {
      setTurboMutating(true);
      setTurboError(null);
      try {
        const res = await patchTurboPolicy(payload);
        setTurboStatus(res.status);
        pushToast(
          res.disarmedOnEdit ? 'warn' : 'info',
          res.disarmedOnEdit
            ? 'Turbo policy updated — active ARMED state was automatically disarmed.'
            : 'Turbo policy updated.',
        );
        return res;
      } finally {
        setTurboMutating(false);
      }
    },
    [pushToast],
  );

  const armTurboAction = useCallback(
    async (payload: ArmTurboRequest): Promise<TurboStatusResponse> => {
      setTurboMutating(true);
      setTurboError(null);
      try {
        const status = await armTurboMode(payload);
        setTurboStatus(status);
        pushToast('info', 'Turbo execution ARMED for Testnet/Sandbox within bounded policy caps.');
        return status;
      } finally {
        setTurboMutating(false);
      }
    },
    [pushToast],
  );

  const disarmTurboAction = useCallback(
    async (reason = 'Owner manual disarm'): Promise<TurboStatusResponse> => {
      setTurboMutating(true);
      setTurboError(null);
      try {
        const status = await disarmTurboMode(reason);
        setTurboStatus(status);
        pushToast('info', 'Turbo execution DISARMED.');
        return status;
      } finally {
        setTurboMutating(false);
      }
    },
    [pushToast],
  );

  const handleTurboEStopPreemption = useCallback(() => {
    setTurboStatus((prev) => {
      if (!prev || prev.state.status !== 'ARMED') {
        return prev;
      }
      return {
        ...prev,
        state: {
          ...prev.state,
          status: 'AUTO_DISARMED',
          disarmReason: 'E_STOP_ACTIVE',
          disarmedAtUtc: Date.now(),
        },
      };
    });
    if (enabled && !disableNetworkBootstrap) {
      void refreshTurboState();
    }
  }, [disableNetworkBootstrap, enabled, refreshTurboState]);

  const handleTurboWsDelta = useCallback(
    (data: unknown) => {
      if (!enabled) {
        return;
      }
      const parsed = TurboWsDeltaSchema.safeParse(data);
      if (!parsed.success) {
        return;
      }
      const delta = parsed.data;

      if (delta.evaluation) {
        const evaluation = delta.evaluation;
        setTurboEvaluations((prev) => upsertEvaluation(prev, evaluation));
      }

      setTurboStatus((prev) => {
        if (!prev) {
          return prev;
        }
        const nextRecent = delta.evaluation
          ? upsertEvaluation(prev.recentEvaluations, delta.evaluation).slice(0, 25)
          : prev.recentEvaluations;
        return {
          ...prev,
          ...(delta.state !== undefined ? { state: delta.state } : {}),
          ...(delta.policyHash !== undefined ? { policyHash: delta.policyHash } : {}),
          ...(delta.soakGate !== undefined ? { soakGate: delta.soakGate } : {}),
          recentEvaluations: nextRecent,
        };
      });

      if (delta.kind === 'TURBO_AUTO_DISARMED') {
        pushToast(
          'critical',
          `Turbo AUTO-DISARMED (${delta.disarmReason ?? 'SAFETY_TRIGGER'}): ${delta.detail ?? 'Safety invariant triggered.'}`,
        );
      } else if (delta.kind === 'TURBO_DISPATCHED' && delta.evaluation) {
        pushToast(
          'info',
          `Turbo dispatched ${delta.evaluation.symbol} (${delta.evaluation.idempotencyKey})`,
        );
      }

      if (
        !disableNetworkBootstrap &&
        (delta.kind === 'TURBO_POLICY_UPDATED' ||
          delta.kind === 'TURBO_ARMED' ||
          delta.kind === 'TURBO_AUTO_DISARMED' ||
          delta.kind === 'TURBO_DISARMED')
      ) {
        void refreshTurboState();
      }
    },
    [disableNetworkBootstrap, enabled, pushToast, refreshTurboState],
  );

  return {
    turboStatus,
    turboEvaluations,
    turboEvaluationsNextCursor,
    turboLoading,
    turboMutating,
    turboError,
    refreshTurboState,
    loadMoreTurboEvaluations,
    saveTurboPolicyAction,
    patchTurboPolicyAction,
    armTurboAction,
    disarmTurboAction,
    handleTurboWsDelta,
    handleTurboEStopPreemption,
  };
}
