import { useCallback, useMemo, useRef, useState } from 'react';
import {
  ApprovalTicketSchema,
  ExecutionFillSchema,
  ExecutionOrderSchema,
  z,
  type ApprovalTicket,
  type ClientOrderId,
  type CreateApprovalRequest,
  type ExecutionAccount,
  type ExecutionBrokerStatus,
  type ExecutionFill,
  type ExecutionOrder,
  type ExecutionPosition,
  type ExecutionTarget,
  type RiskEvaluationVerdict,
  type RiskState,
} from '@liqora/contracts';
import {
  ApiClientError,
  approveApprovalTicket,
  cancelExecutionOrder,
  createApprovalTicket,
  emergencyCloseExecution,
  fetchApprovalTickets,
  fetchExecutionAccount,
  fetchExecutionFills,
  fetchExecutionOrders,
  fetchExecutionPositions,
  fetchExecutionStatus,
  previewExecutionRisk,
  reconcileExecutionOrder,
  rejectApprovalTicket,
  syncExecutionAccount,
  type ApproveTicketResponse,
  type CreateApprovalResponse,
  type EmergencyCloseExecutionResponse,
  type ExecutionOrderActionResponse,
} from '../lib/api.js';

const ExecutionWsDeltaSchema = z.object({
  kind: z.string().min(1),
  ticket: ApprovalTicketSchema.optional(),
  order: ExecutionOrderSchema.optional(),
  fills: z.array(ExecutionFillSchema).optional(),
  reason: z.string().optional(),
  cancelledApprovalsCount: z.number().int().nonnegative().optional(),
  cancelledOrdersCount: z.number().int().nonnegative().optional(),
});

const ModeStateWsDeltaSchema = z.object({
  mode: z.enum(['SIGNAL', 'APPROVAL', 'TURBO']).optional(),
  liveTradingEnabled: z.boolean().optional(),
  autoTradingGate: z.boolean().optional(),
  emergencyStopEngaged: z.boolean().optional(),
  pendingApprovalsCount: z.number().int().nonnegative().optional(),
});

function upsertTicket(
  existing: readonly ApprovalTicket[],
  incoming: ApprovalTicket,
): ApprovalTicket[] {
  const next = existing.filter((t) => t.id !== incoming.id);
  return [incoming, ...next].sort((a, b) => b.createdAtUtc - a.createdAtUtc).slice(0, 100);
}

function upsertOrder(
  existing: readonly ExecutionOrder[],
  incoming: ExecutionOrder,
): ExecutionOrder[] {
  const next = existing.filter((o) => o.id !== incoming.id);
  return [incoming, ...next].sort((a, b) => b.createdUtcMs - a.createdUtcMs).slice(0, 100);
}

function mergeFills(
  existing: readonly ExecutionFill[],
  incoming: readonly ExecutionFill[],
): ExecutionFill[] {
  if (incoming.length === 0) {
    return [...existing];
  }
  const incomingIds = new Set(incoming.map((f) => f.id));
  return [...incoming, ...existing.filter((f) => !incomingIds.has(f.id))]
    .sort((a, b) => b.filledUtcMs - a.filledUtcMs)
    .slice(0, 100);
}

export function formatExecutionApiError(error: unknown, fallback: string): string {
  if (error instanceof ApiClientError) {
    if (error.status === 429 && error.retryAfterSec !== undefined) {
      return `${error.message} (Retry after ${error.retryAfterSec}s)`;
    }
    if (error.code === 'RISK_REJECTED') {
      const reasons = error.details?.['vetoReasons'];
      if (Array.isArray(reasons) && reasons.length > 0) {
        return `${error.message} [${reasons.map((r) => String(r)).join(', ')}]`;
      }
    }
    return error.message;
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallback;
}

export interface UseExecutionStateOptions {
  readonly enabled: boolean;
  readonly disableNetworkBootstrap: boolean;
  readonly initialExecutionStatus?: ExecutionBrokerStatus | null;
  readonly initialExecutionAccount?: ExecutionAccount | null;
  readonly initialExecutionRiskState?: RiskState | null;
  readonly initialApprovalTickets?: readonly ApprovalTicket[];
  readonly initialExecutionOrders?: readonly ExecutionOrder[];
  readonly initialExecutionFills?: readonly ExecutionFill[];
  readonly initialExecutionPositions?: readonly ExecutionPosition[];
  readonly pushToast: (severity: 'info' | 'warn' | 'critical', message: string) => void;
}

export interface ExecutionStateSlice {
  readonly executionStatus: ExecutionBrokerStatus | null;
  readonly executionAccount: ExecutionAccount | null;
  readonly executionRiskState: RiskState | null;
  readonly approvalTickets: readonly ApprovalTicket[];
  readonly pendingApprovalsCount: number;
  readonly executionOrders: readonly ExecutionOrder[];
  readonly executionFills: readonly ExecutionFill[];
  readonly executionPositions: readonly ExecutionPosition[];
  readonly executionLoading: boolean;
  readonly executionError: string | null;
  readonly executionLockedReason: string | null;
  readonly executionMutatingIds: Readonly<Record<string, boolean>>;
  readonly refreshExecutionState: (target?: ExecutionTarget) => Promise<void>;
  readonly syncExecutionAccountAction: (target?: ExecutionTarget) => Promise<ExecutionAccount>;
  readonly previewExecutionRiskAction: (
    payload: CreateApprovalRequest,
  ) => Promise<RiskEvaluationVerdict>;
  readonly createApprovalTicketAction: (
    payload: CreateApprovalRequest,
    idempotencyKey?: ClientOrderId,
  ) => Promise<CreateApprovalResponse>;
  readonly approveTicketAction: (
    id: string,
    approvalHash: string,
    idempotencyKey: ClientOrderId,
  ) => Promise<ApproveTicketResponse>;
  readonly rejectTicketAction: (id: string, reason?: string) => Promise<ApprovalTicket>;
  readonly cancelExecutionOrderAction: (
    id: string,
    reason?: string,
  ) => Promise<ExecutionOrderActionResponse>;
  readonly reconcileExecutionOrderAction: (id: string) => Promise<ExecutionOrderActionResponse>;
  readonly emergencyCloseExecutionAction: (
    confirmationPhrase: string,
    reason: string,
    target?: ExecutionTarget,
  ) => Promise<EmergencyCloseExecutionResponse>;
}

export function useExecutionState(options: UseExecutionStateOptions): ExecutionStateSlice & {
  readonly handleExecutionWsDelta: (data: unknown) => void;
  readonly handleModeStateWsDelta: (data: unknown) => void;
  readonly handleEStopPreemption: () => void;
} {
  const { enabled, disableNetworkBootstrap, pushToast } = options;

  const [executionStatus, setExecutionStatus] = useState<ExecutionBrokerStatus | null>(
    options.initialExecutionStatus ?? null,
  );
  const [executionAccount, setExecutionAccount] = useState<ExecutionAccount | null>(
    options.initialExecutionAccount ?? null,
  );
  const [executionRiskState, setExecutionRiskState] = useState<RiskState | null>(
    options.initialExecutionRiskState ?? null,
  );
  const [approvalTickets, setApprovalTickets] = useState<readonly ApprovalTicket[]>(
    options.initialApprovalTickets ?? [],
  );
  const [executionOrders, setExecutionOrders] = useState<readonly ExecutionOrder[]>(
    options.initialExecutionOrders ?? [],
  );
  const [executionFills, setExecutionFills] = useState<readonly ExecutionFill[]>(
    options.initialExecutionFills ?? [],
  );
  const [executionPositions, setExecutionPositions] = useState<readonly ExecutionPosition[]>(
    options.initialExecutionPositions ?? [],
  );
  const [executionLoading, setExecutionLoading] = useState<boolean>(false);
  const [executionError, setExecutionError] = useState<string | null>(null);
  const [executionLockedReason, setExecutionLockedReason] = useState<string | null>(null);
  const [executionMutatingIds, setExecutionMutatingIds] = useState<
    Readonly<Record<string, boolean>>
  >({});

  const refreshInFlightRef = useRef<Promise<void> | null>(null);

  const setIdMutating = useCallback((id: string, busy: boolean) => {
    setExecutionMutatingIds((prev) => {
      if (busy) {
        return { ...prev, [id]: true };
      }
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const refreshExecutionState = useCallback(
    async (target: ExecutionTarget = 'testnet') => {
      if (!enabled || disableNetworkBootstrap) {
        return;
      }
      if (refreshInFlightRef.current) {
        return refreshInFlightRef.current;
      }

      const task = (async () => {
        setExecutionLoading(true);
        setExecutionError(null);
        try {
          const status = await fetchExecutionStatus();
          setExecutionStatus(status);

          if (!status.binanceTestnetEnabled && !status.liveTradingEnabled) {
            setExecutionLockedReason(
              'Execution approval routes are disabled (LIVE_TRADING_ENABLED=false, BINANCE_TESTNET_ENABLED=false).',
            );
            setApprovalTickets([]);
            setExecutionOrders([]);
            setExecutionFills([]);
            setExecutionPositions([]);
            return;
          }

          setExecutionLockedReason(null);
          const [accountRes, approvalsRes, ordersRes, fillsRes, positionsRes] = await Promise.all([
            fetchExecutionAccount(target),
            fetchApprovalTickets({ executionTarget: target, limit: 100 }),
            fetchExecutionOrders({ executionTarget: target, limit: 100 }),
            fetchExecutionFills({ executionTarget: target, limit: 100 }),
            fetchExecutionPositions({ executionTarget: target }),
          ]);
          setExecutionAccount(accountRes.account);
          setExecutionRiskState(accountRes.riskState);
          setApprovalTickets(approvalsRes.items);
          setExecutionOrders(ordersRes.items);
          setExecutionFills(fillsRes.items);
          setExecutionPositions(positionsRes);
        } catch (err) {
          if (err instanceof ApiClientError && err.code === 'LIVE_LOCKED') {
            setExecutionLockedReason(err.message);
          } else {
            setExecutionError(formatExecutionApiError(err, 'Failed to load execution state.'));
          }
        } finally {
          setExecutionLoading(false);
          refreshInFlightRef.current = null;
        }
      })();

      refreshInFlightRef.current = task;
      return task;
    },
    [disableNetworkBootstrap, enabled],
  );

  const syncExecutionAccountAction = useCallback(
    async (target: ExecutionTarget = 'testnet'): Promise<ExecutionAccount> => {
      const account = await syncExecutionAccount(target);
      setExecutionAccount(account);
      pushToast(
        'info',
        `Synced ${target.toUpperCase()} account balance: $${account.lastSyncedBalance}`,
      );
      return account;
    },
    [pushToast],
  );

  const previewExecutionRiskAction = useCallback(
    async (payload: CreateApprovalRequest): Promise<RiskEvaluationVerdict> => {
      return previewExecutionRisk(payload);
    },
    [],
  );

  const createApprovalTicketAction = useCallback(
    async (
      payload: CreateApprovalRequest,
      idempotencyKey?: ClientOrderId,
    ): Promise<CreateApprovalResponse> => {
      const res = await createApprovalTicket(payload, idempotencyKey);
      setApprovalTickets((prev) => upsertTicket(prev, res.ticket));
      setExecutionStatus((prev) =>
        prev
          ? {
              ...prev,
              pendingApprovalsCount: prev.pendingApprovalsCount + (res.idempotentReplay ? 0 : 1),
            }
          : prev,
      );
      if (!disableNetworkBootstrap) {
        void refreshExecutionState(payload.executionTarget);
      }
      return res;
    },
    [disableNetworkBootstrap, refreshExecutionState],
  );

  const approveTicketAction = useCallback(
    async (
      id: string,
      approvalHash: string,
      idempotencyKey: ClientOrderId,
    ): Promise<ApproveTicketResponse> => {
      setIdMutating(id, true);
      try {
        const res = await approveApprovalTicket(id, approvalHash, idempotencyKey);
        setApprovalTickets((prev) => upsertTicket(prev, res.ticket));
        setExecutionOrders((prev) => upsertOrder(prev, res.order));
        setExecutionFills((prev) => mergeFills(prev, res.fills));
        setExecutionStatus((prev) =>
          prev
            ? {
                ...prev,
                pendingApprovalsCount: Math.max(0, prev.pendingApprovalsCount - 1),
              }
            : prev,
        );
        return res;
      } catch (err) {
        if (err instanceof ApiClientError && err.code === 'TOKEN_EXPIRED') {
          const expiredTicket = err.details?.['ticket'];
          const parsedTicket = ApprovalTicketSchema.safeParse(expiredTicket);
          if (parsedTicket.success) {
            setApprovalTickets((prev) => upsertTicket(prev, parsedTicket.data));
          } else {
            setApprovalTickets((prev) =>
              prev.map((t) => (t.id === id ? { ...t, status: 'EXPIRED' } : t)),
            );
          }
        }
        throw err;
      } finally {
        setIdMutating(id, false);
      }
    },
    [disableNetworkBootstrap, refreshExecutionState, setIdMutating],
  );

  const rejectTicketAction = useCallback(
    async (id: string, reason = 'Rejected by owner'): Promise<ApprovalTicket> => {
      setIdMutating(id, true);
      try {
        const ticket = await rejectApprovalTicket(id, reason);
        setApprovalTickets((prev) => upsertTicket(prev, ticket));
        setExecutionStatus((prev) =>
          prev
            ? {
                ...prev,
                pendingApprovalsCount: Math.max(0, prev.pendingApprovalsCount - 1),
              }
            : prev,
        );
        return ticket;
      } finally {
        setIdMutating(id, false);
      }
    },
    [disableNetworkBootstrap, refreshExecutionState, setIdMutating],
  );

  const cancelExecutionOrderAction = useCallback(
    async (id: string, reason = 'Cancelled by owner'): Promise<ExecutionOrderActionResponse> => {
      setIdMutating(id, true);
      try {
        const res = await cancelExecutionOrder(id, reason);
        setExecutionOrders((prev) => upsertOrder(prev, res.order));
        if (res.ticket) {
          setApprovalTickets((prev) => upsertTicket(prev, res.ticket!));
        }
        if (!disableNetworkBootstrap) {
          void refreshExecutionState(res.order.executionTarget);
        }
        return res;
      } finally {
        setIdMutating(id, false);
      }
    },
    [disableNetworkBootstrap, refreshExecutionState, setIdMutating],
  );

  const reconcileExecutionOrderAction = useCallback(
    async (id: string): Promise<ExecutionOrderActionResponse> => {
      setIdMutating(id, true);
      try {
        const res = await reconcileExecutionOrder(id);
        setExecutionOrders((prev) => upsertOrder(prev, res.order));
        if (res.ticket) {
          setApprovalTickets((prev) => upsertTicket(prev, res.ticket!));
        }
        if (!disableNetworkBootstrap) {
          void refreshExecutionState(res.order.executionTarget);
        }
        return res;
      } finally {
        setIdMutating(id, false);
      }
    },
    [disableNetworkBootstrap, refreshExecutionState, setIdMutating],
  );

  const emergencyCloseExecutionAction = useCallback(
    async (
      confirmationPhrase: string,
      reason: string,
      target: ExecutionTarget = 'testnet',
    ): Promise<EmergencyCloseExecutionResponse> => {
      const res = await emergencyCloseExecution(confirmationPhrase, reason, target);
      if (!disableNetworkBootstrap) {
        await refreshExecutionState(target);
      }
      return res;
    },
    [disableNetworkBootstrap, refreshExecutionState],
  );

  const handleEStopPreemption = useCallback(() => {
    setApprovalTickets((prev) =>
      prev.map((t) =>
        t.status === 'PENDING'
          ? {
              ...t,
              status: 'CANCELLED',
              decisionReason: 'Cancelled by Emergency Stop',
            }
          : t,
      ),
    );
    setExecutionOrders((prev) =>
      prev.map((o) =>
        o.status === 'SUBMITTING' || o.status === 'ACKNOWLEDGED' || o.status === 'PARTIALLY_FILLED'
          ? {
              ...o,
              status: 'CANCELLED',
              rejectReason: 'Cancelled by Emergency Stop',
            }
          : o,
      ),
    );
    setExecutionStatus((prev) =>
      prev
        ? {
            ...prev,
            emergencyStopEngaged: true,
            pendingApprovalsCount: 0,
          }
        : prev,
    );
    if (!disableNetworkBootstrap) {
      void refreshExecutionState('testnet');
    }
  }, [disableNetworkBootstrap, refreshExecutionState]);

  const handleExecutionWsDelta = useCallback(
    (data: unknown) => {
      const parsed = ExecutionWsDeltaSchema.safeParse(data);
      if (!parsed.success) {
        return;
      }
      const delta = parsed.data;
      if (delta.ticket) {
        setApprovalTickets((prev) => upsertTicket(prev, delta.ticket!));
      }
      if (delta.order) {
        setExecutionOrders((prev) => upsertOrder(prev, delta.order!));
      }
      if (delta.fills && delta.fills.length > 0) {
        setExecutionFills((prev) => mergeFills(prev, delta.fills!));
      }
      if (delta.kind === 'E_STOP_CANCEL_ALL') {
        handleEStopPreemption();
      } else if (
        !disableNetworkBootstrap &&
        (delta.kind === 'ORDER_UPDATED' ||
          delta.kind === 'ORDER_CANCELLED' ||
          delta.kind === 'ORDER_RECONCILED' ||
          delta.kind === 'ORDER_UNKNOWN' ||
          delta.kind === 'ORDER_FAILED' ||
          delta.kind === 'ORDER_REJECTED')
      ) {
        void refreshExecutionState('testnet');
      }
    },
    [disableNetworkBootstrap, handleEStopPreemption, refreshExecutionState],
  );

  const handleModeStateWsDelta = useCallback((data: unknown) => {
    const parsed = ModeStateWsDeltaSchema.safeParse(data);
    if (!parsed.success) {
      return;
    }
    const delta = parsed.data;
    setExecutionStatus((prev) =>
      prev
        ? {
            ...prev,
            ...(delta.mode !== undefined ? { mode: delta.mode } : {}),
            ...(delta.liveTradingEnabled !== undefined
              ? { liveTradingEnabled: delta.liveTradingEnabled }
              : {}),
            ...(delta.autoTradingGate !== undefined
              ? { autoTradingGate: delta.autoTradingGate }
              : {}),
            ...(delta.emergencyStopEngaged !== undefined
              ? { emergencyStopEngaged: delta.emergencyStopEngaged }
              : {}),
            ...(delta.pendingApprovalsCount !== undefined
              ? { pendingApprovalsCount: delta.pendingApprovalsCount }
              : {}),
          }
        : prev,
    );
  }, []);

  const pendingApprovalsCount = useMemo(() => {
    const localPending = approvalTickets.filter((t) => t.status === 'PENDING').length;
    return localPending > 0 ? localPending : (executionStatus?.pendingApprovalsCount ?? 0);
  }, [approvalTickets, executionStatus?.pendingApprovalsCount]);

  return {
    executionStatus,
    executionAccount,
    executionRiskState,
    approvalTickets,
    pendingApprovalsCount,
    executionOrders,
    executionFills,
    executionPositions,
    executionLoading,
    executionError,
    executionLockedReason,
    executionMutatingIds,
    refreshExecutionState,
    syncExecutionAccountAction,
    previewExecutionRiskAction,
    createApprovalTicketAction,
    approveTicketAction,
    rejectTicketAction,
    cancelExecutionOrderAction,
    reconcileExecutionOrderAction,
    emergencyCloseExecutionAction,
    handleExecutionWsDelta,
    handleModeStateWsDelta,
    handleEStopPreemption,
  };
}
