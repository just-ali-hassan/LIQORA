import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertEventSchema,
  AlertRuleSchema,
  JournalEntrySchema,
  WsAlertsDeltaSchema,
  z,
  type AlertEvent,
  type AlertRule,
  type CreateAlertRuleRequest,
  type CreateJournalEntryRequest,
  type DeleteJournalEntryResponse,
  type JournalAiReviewResult,
  type JournalAttachmentDescriptor,
  type JournalEntry,
  type TelegramStatusResponse,
  type TestAlertRequest,
  type TestAlertResponse,
  type UpdateAlertRuleRequest,
  type UpdateJournalEntryRequest,
} from '@liqora/contracts';
import {
  ApiClientError,
  acknowledgeAlert,
  createAlertRule,
  createJournalEntry,
  deleteAlertRule,
  deleteJournalAttachment,
  deleteJournalEntry,
  dismissAlert,
  dispatchTestAlert,
  fetchAlertRules,
  fetchAlerts,
  fetchJournalEntries,
  fetchTelegramStatus,
  requestJournalAiReview,
  updateAlertRule,
  updateJournalEntry,
  uploadJournalAttachment,
  type FetchAlertsParams,
  type FetchJournalParams,
} from '../lib/api.js';

const JOURNAL_CACHE_KEY = 'liqora.cache.journal.v1';
const ALERTS_CACHE_KEY = 'liqora.cache.alerts.v1';
const ALERT_RULES_CACHE_KEY = 'liqora.cache.alert-rules.v1';

function readCachedArray<T>(key: string, schema: z.ZodType<T>): T[] {
  if (typeof window === 'undefined') {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) {
      return [];
    }
    const parsed = z.array(schema).safeParse(JSON.parse(raw) as unknown);
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function writeCachedArray<T>(key: string, items: readonly T[]): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(key, JSON.stringify(items.slice(0, 100)));
  } catch {
    // Ignore quota errors in restricted browser modes
  }
}

function sortJournalChronological(entries: readonly JournalEntry[]): JournalEntry[] {
  return [...entries].sort((a, b) => {
    if (b.openedUtcMs !== a.openedUtcMs) {
      return b.openedUtcMs - a.openedUtcMs;
    }
    return b.createdUtcMs - a.createdUtcMs;
  });
}

function sortAlertsChronological(items: readonly AlertEvent[]): AlertEvent[] {
  return [...items].sort((a, b) => {
    if (b.occurredUtcMs !== a.occurredUtcMs) {
      return b.occurredUtcMs - a.occurredUtcMs;
    }
    return b.createdUtcMs - a.createdUtcMs;
  });
}

export function formatApiValidationError(error: unknown, fallbackMessage: string): string {
  if (error instanceof ApiClientError) {
    const rawIssues = error.details?.['issues'];
    if (Array.isArray(rawIssues) && rawIssues.length > 0) {
      const messages = rawIssues
        .map((issue) => {
          if (issue && typeof issue === 'object') {
            const path = Array.isArray((issue as { path?: unknown }).path)
              ? (issue as { path: unknown[] }).path.join('.') || 'field'
              : 'field';
            const msg =
              typeof (issue as { message?: unknown }).message === 'string'
                ? (issue as { message: string }).message
                : '';
            return msg ? `${path}: ${msg}` : '';
          }
          return '';
        })
        .filter((item) => item.length > 0);
      if (messages.length > 0) {
        return `${error.message} (${messages.join('; ')})`;
      }
    }
    return error.message;
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallbackMessage;
}

export interface UseJournalAlertsOptions {
  readonly enabled: boolean;
  readonly disableNetworkBootstrap: boolean;
  readonly isOffline: boolean;
  readonly initialJournalEntries?: readonly JournalEntry[];
  readonly initialAlerts?: readonly AlertEvent[];
  readonly initialAlertRules?: readonly AlertRule[];
  readonly pushToast: (severity: 'info' | 'warn' | 'critical', message: string) => void;
}

export interface JournalAlertsSlice {
  readonly journalEntries: readonly JournalEntry[];
  readonly journalNextCursor: string | null;
  readonly journalLoading: boolean;
  readonly journalError: string | null;
  readonly journalUsingCachedFallback: boolean;
  readonly journalSubmitting: boolean;
  readonly journalMutatingIds: Readonly<Record<string, boolean>>;
  readonly alerts: readonly AlertEvent[];
  readonly dismissedAlerts: readonly AlertEvent[];
  readonly unreadAlertsCount: number;
  readonly alertsLoading: boolean;
  readonly alertsError: string | null;
  readonly alertsUsingCachedFallback: boolean;
  readonly alertRules: readonly AlertRule[];
  readonly alertRulesLoading: boolean;
  readonly alertRulesError: string | null;
  readonly alertRuleSubmitting: boolean;
  readonly alertMutatingIds: Readonly<Record<string, boolean>>;
  readonly telegramStatus: TelegramStatusResponse | null;
  readonly refreshJournalEntries: (query?: FetchJournalParams) => Promise<void>;
  readonly createJournalEntryAction: (payload: CreateJournalEntryRequest) => Promise<JournalEntry>;
  readonly updateJournalEntryAction: (
    id: string,
    payload: UpdateJournalEntryRequest,
  ) => Promise<JournalEntry>;
  readonly deleteJournalEntryAction: (id: string) => Promise<DeleteJournalEntryResponse>;
  readonly requestJournalAiReviewAction: (
    id: string,
    forceRefresh?: boolean,
  ) => Promise<JournalAiReviewResult>;
  readonly uploadJournalAttachmentAction: (
    entryId: string,
    file: File,
    caption?: string,
  ) => Promise<JournalAttachmentDescriptor>;
  readonly deleteJournalAttachmentAction: (attachmentId: string, entryId: string) => Promise<void>;
  readonly refreshAlertsState: (query?: FetchAlertsParams) => Promise<void>;
  readonly acknowledgeAlertAction: (id: string) => Promise<AlertEvent>;
  readonly dismissAlertAction: (id: string) => Promise<void>;
  readonly createAlertRuleAction: (payload: CreateAlertRuleRequest) => Promise<AlertRule>;
  readonly toggleAlertRuleAction: (rule: AlertRule) => Promise<AlertRule>;
  readonly updateAlertRuleAction: (
    id: string,
    payload: UpdateAlertRuleRequest,
  ) => Promise<AlertRule>;
  readonly deleteAlertRuleAction: (id: string) => Promise<void>;
  readonly dispatchTestAlertAction: (payload?: TestAlertRequest) => Promise<TestAlertResponse>;
  readonly handleAlertWsDelta: (data: unknown) => void;
}

export function useJournalAlertsState({
  enabled,
  disableNetworkBootstrap,
  isOffline,
  initialJournalEntries = [],
  initialAlerts = [],
  initialAlertRules = [],
  pushToast,
}: UseJournalAlertsOptions): JournalAlertsSlice {
  const [journalEntries, setJournalEntries] = useState<readonly JournalEntry[]>(() => {
    if (!enabled) {
      return [];
    }
    if (initialJournalEntries.length > 0) {
      return sortJournalChronological(initialJournalEntries);
    }
    return sortJournalChronological(readCachedArray(JOURNAL_CACHE_KEY, JournalEntrySchema));
  });
  const [journalNextCursor, setJournalNextCursor] = useState<string | null>(null);
  const [journalLoading, setJournalLoading] = useState<boolean>(false);
  const [journalError, setJournalError] = useState<string | null>(null);
  const [journalUsingCachedFallback, setJournalUsingCachedFallback] = useState<boolean>(false);
  const [journalSubmitting, setJournalSubmitting] = useState<boolean>(false);
  const [journalMutatingIds, setJournalMutatingIds] = useState<Readonly<Record<string, boolean>>>(
    {},
  );

  const [alerts, setAlerts] = useState<readonly AlertEvent[]>(() => {
    if (!enabled) {
      return [];
    }
    if (initialAlerts.length > 0) {
      return sortAlertsChronological(initialAlerts);
    }
    return sortAlertsChronological(readCachedArray(ALERTS_CACHE_KEY, AlertEventSchema));
  });
  const [dismissedAlerts, setDismissedAlerts] = useState<readonly AlertEvent[]>([]);
  const [alertsLoading, setAlertsLoading] = useState<boolean>(false);
  const [alertsError, setAlertsError] = useState<string | null>(null);
  const [alertsUsingCachedFallback, setAlertsUsingCachedFallback] = useState<boolean>(false);

  const [alertRules, setAlertRules] = useState<readonly AlertRule[]>(() => {
    if (!enabled) {
      return [];
    }
    if (initialAlertRules.length > 0) {
      return initialAlertRules;
    }
    return readCachedArray(ALERT_RULES_CACHE_KEY, AlertRuleSchema);
  });
  const [alertRulesLoading, setAlertRulesLoading] = useState<boolean>(false);
  const [alertRulesError, setAlertRulesError] = useState<string | null>(null);
  const [alertRuleSubmitting, setAlertRuleSubmitting] = useState<boolean>(false);
  const [alertMutatingIds, setAlertMutatingIds] = useState<Readonly<Record<string, boolean>>>({});
  const [telegramStatus, setTelegramStatus] = useState<TelegramStatusResponse | null>(null);

  const inFlightKeysRef = useRef<Set<string>>(new Set());
  const journalEntriesRef = useRef(journalEntries);
  const alertsRef = useRef(alerts);
  const alertRulesRef = useRef(alertRules);

  useEffect(() => {
    journalEntriesRef.current = journalEntries;
  }, [journalEntries]);

  useEffect(() => {
    alertsRef.current = alerts;
  }, [alerts]);

  useEffect(() => {
    alertRulesRef.current = alertRules;
  }, [alertRules]);

  const assertEnabled = useCallback(() => {
    if (!enabled) {
      throw new ApiClientError(
        'FEATURE_DISABLED',
        'Journal and Alerts are disabled behind FEATURE_FLAGS.JOURNAL_AND_ALERTS.',
        403,
      );
    }
  }, [enabled]);

  const assertOnline = useCallback(() => {
    if (isOffline) {
      throw new ApiClientError(
        'OFFLINE_READ_ONLY',
        'Offline read-only mode — reconnect to save or modify records.',
        0,
      );
    }
  }, [isOffline]);

  const acquireLock = useCallback((key: string): boolean => {
    if (inFlightKeysRef.current.has(key)) {
      return false;
    }
    inFlightKeysRef.current.add(key);
    return true;
  }, []);

  const releaseLock = useCallback((key: string) => {
    inFlightKeysRef.current.delete(key);
  }, []);

  const refreshJournalEntries = useCallback(
    async (query: FetchJournalParams = {}) => {
      if (!enabled || disableNetworkBootstrap) {
        return;
      }
      if (isOffline) {
        const cached = readCachedArray(JOURNAL_CACHE_KEY, JournalEntrySchema);
        if (cached.length > 0) {
          setJournalEntries(sortJournalChronological(cached));
        }
        setJournalUsingCachedFallback(true);
        setJournalError('Offline mode — showing cached journal entries (read-only).');
        return;
      }

      setJournalLoading(true);
      setJournalError(null);
      try {
        const page = await fetchJournalEntries({ limit: 50, ...query });
        const sorted = sortJournalChronological(page.items);
        setJournalEntries(sorted);
        setJournalNextCursor(page.nextCursor);
        setJournalUsingCachedFallback(false);
        const hasFilters =
          query.symbol !== undefined ||
          query.environment !== undefined ||
          query.grade !== undefined ||
          query.tag !== undefined ||
          query.outcome !== undefined ||
          query.cursor !== undefined;
        if (!hasFilters) {
          writeCachedArray(JOURNAL_CACHE_KEY, sorted);
        }
      } catch (err) {
        const msg = formatApiValidationError(err, 'Failed to load trade journal entries.');
        setJournalError(msg);
        const cached =
          journalEntriesRef.current.length > 0
            ? journalEntriesRef.current
            : readCachedArray(JOURNAL_CACHE_KEY, JournalEntrySchema);
        if (cached.length > 0) {
          setJournalEntries(sortJournalChronological(cached));
          setJournalUsingCachedFallback(true);
        }
      } finally {
        setJournalLoading(false);
      }
    },
    [disableNetworkBootstrap, enabled, isOffline],
  );

  const createJournalEntryAction = useCallback(
    async (payload: CreateJournalEntryRequest): Promise<JournalEntry> => {
      assertEnabled();
      assertOnline();
      const lockKey = 'create-journal';
      if (!acquireLock(lockKey)) {
        throw new ApiClientError(
          'DUPLICATE_SUBMIT',
          'Journal entry submission already in progress.',
          409,
        );
      }
      setJournalSubmitting(true);
      try {
        const created = await createJournalEntry(payload);
        setJournalEntries((prev) => {
          const next = sortJournalChronological([
            created,
            ...prev.filter((item) => item.id !== created.id),
          ]);
          writeCachedArray(JOURNAL_CACHE_KEY, next);
          return next;
        });
        setJournalUsingCachedFallback(false);
        pushToast('info', `Journal entry created for ${created.symbol} (${created.tf}).`);
        return created;
      } finally {
        releaseLock(lockKey);
        setJournalSubmitting(false);
      }
    },
    [acquireLock, assertEnabled, assertOnline, pushToast, releaseLock],
  );

  const updateJournalEntryAction = useCallback(
    async (id: string, payload: UpdateJournalEntryRequest): Promise<JournalEntry> => {
      assertEnabled();
      assertOnline();
      const lockKey = `edit-journal:${id}`;
      if (!acquireLock(lockKey)) {
        throw new ApiClientError(
          'DUPLICATE_SUBMIT',
          'Journal entry update already in progress.',
          409,
        );
      }
      setJournalSubmitting(true);
      setJournalMutatingIds((prev) => ({ ...prev, [id]: true }));
      try {
        const updated = await updateJournalEntry(id, payload);
        setJournalEntries((prev) => {
          const next = sortJournalChronological(
            prev.map((item) => (item.id === updated.id ? updated : item)),
          );
          writeCachedArray(JOURNAL_CACHE_KEY, next);
          return next;
        });
        pushToast('info', `Journal entry updated for ${updated.symbol}.`);
        return updated;
      } finally {
        releaseLock(lockKey);
        setJournalSubmitting(false);
        setJournalMutatingIds((prev) => {
          const copy = { ...prev };
          delete copy[id];
          return copy;
        });
      }
    },
    [acquireLock, assertEnabled, assertOnline, pushToast, releaseLock],
  );

  const deleteJournalEntryAction = useCallback(
    async (id: string): Promise<DeleteJournalEntryResponse> => {
      assertEnabled();
      assertOnline();
      const lockKey = `delete-journal:${id}`;
      if (!acquireLock(lockKey)) {
        throw new ApiClientError(
          'DUPLICATE_SUBMIT',
          'Journal entry deletion already in progress.',
          409,
        );
      }
      setJournalMutatingIds((prev) => ({ ...prev, [id]: true }));
      try {
        const res = await deleteJournalEntry(id);
        setJournalEntries((prev) => {
          const next = prev.filter((item) => item.id !== id);
          writeCachedArray(JOURNAL_CACHE_KEY, next);
          return next;
        });
        pushToast('info', 'Journal entry deleted.');
        return res;
      } finally {
        releaseLock(lockKey);
        setJournalMutatingIds((prev) => {
          const copy = { ...prev };
          delete copy[id];
          return copy;
        });
      }
    },
    [acquireLock, assertEnabled, assertOnline, pushToast, releaseLock],
  );

  const requestJournalAiReviewAction = useCallback(
    async (id: string, forceRefresh = false): Promise<JournalAiReviewResult> => {
      assertEnabled();
      assertOnline();
      const lockKey = `review-journal:${id}`;
      if (!acquireLock(lockKey)) {
        throw new ApiClientError('DUPLICATE_SUBMIT', 'AI review request already in progress.', 409);
      }
      setJournalMutatingIds((prev) => ({ ...prev, [id]: true }));
      try {
        const review = await requestJournalAiReview(id, { forceRefresh });
        setJournalEntries((prev) => {
          const next = prev.map((item) => (item.id === id ? { ...item, aiReview: review } : item));
          writeCachedArray(JOURNAL_CACHE_KEY, next);
          return next;
        });
        return review;
      } finally {
        releaseLock(lockKey);
        setJournalMutatingIds((prev) => {
          const copy = { ...prev };
          delete copy[id];
          return copy;
        });
      }
    },
    [acquireLock, assertEnabled, assertOnline, releaseLock],
  );

  const uploadJournalAttachmentAction = useCallback(
    async (entryId: string, file: File, caption = ''): Promise<JournalAttachmentDescriptor> => {
      assertEnabled();
      assertOnline();
      const lockKey = `upload-att:${entryId}`;
      if (!acquireLock(lockKey)) {
        throw new ApiClientError('DUPLICATE_SUBMIT', 'Attachment upload already in progress.', 409);
      }
      setJournalMutatingIds((prev) => ({ ...prev, [entryId]: true }));
      try {
        const descriptor = await uploadJournalAttachment(entryId, file, caption);
        setJournalEntries((prev) => {
          const next = prev.map((item) =>
            item.id === entryId
              ? { ...item, attachments: [...item.attachments, descriptor] }
              : item,
          );
          writeCachedArray(JOURNAL_CACHE_KEY, next);
          return next;
        });
        pushToast('info', 'Screenshot attachment uploaded.');
        return descriptor;
      } finally {
        releaseLock(lockKey);
        setJournalMutatingIds((prev) => {
          const copy = { ...prev };
          delete copy[entryId];
          return copy;
        });
      }
    },
    [acquireLock, assertEnabled, assertOnline, pushToast, releaseLock],
  );

  const deleteJournalAttachmentAction = useCallback(
    async (attachmentId: string, entryId: string): Promise<void> => {
      assertEnabled();
      assertOnline();
      const lockKey = `delete-att:${attachmentId}`;
      if (!acquireLock(lockKey)) {
        throw new ApiClientError(
          'DUPLICATE_SUBMIT',
          'Attachment deletion already in progress.',
          409,
        );
      }
      setJournalMutatingIds((prev) => ({ ...prev, [entryId]: true }));
      try {
        await deleteJournalAttachment(attachmentId);
        setJournalEntries((prev) => {
          const next = prev.map((item) =>
            item.id === entryId
              ? {
                  ...item,
                  attachments: item.attachments.filter((att) => att.id !== attachmentId),
                }
              : item,
          );
          writeCachedArray(JOURNAL_CACHE_KEY, next);
          return next;
        });
        pushToast('info', 'Attachment removed.');
      } finally {
        releaseLock(lockKey);
        setJournalMutatingIds((prev) => {
          const copy = { ...prev };
          delete copy[entryId];
          return copy;
        });
      }
    },
    [acquireLock, assertEnabled, assertOnline, pushToast, releaseLock],
  );

  const refreshAlertsState = useCallback(
    async (query: FetchAlertsParams = {}) => {
      if (!enabled || disableNetworkBootstrap) {
        return;
      }
      if (isOffline) {
        const cachedAlerts = readCachedArray(ALERTS_CACHE_KEY, AlertEventSchema);
        const cachedRules = readCachedArray(ALERT_RULES_CACHE_KEY, AlertRuleSchema);
        if (cachedAlerts.length > 0) {
          setAlerts(sortAlertsChronological(cachedAlerts));
        }
        if (cachedRules.length > 0) {
          setAlertRules(cachedRules);
        }
        setAlertsUsingCachedFallback(true);
        setAlertsError('Offline mode — showing cached alerts and rules (read-only).');
        return;
      }

      setAlertsLoading(true);
      setAlertRulesLoading(true);
      setAlertsError(null);
      setAlertRulesError(null);

      const [alertsRes, rulesRes, tgRes] = await Promise.allSettled([
        fetchAlerts({ limit: 50, ...query }),
        fetchAlertRules(),
        fetchTelegramStatus(),
      ]);

      if (alertsRes.status === 'fulfilled') {
        const sorted = sortAlertsChronological(alertsRes.value.items);
        setAlerts(sorted);
        setAlertsUsingCachedFallback(false);
        const hasFilters =
          query.eventType !== undefined ||
          query.severity !== undefined ||
          query.acknowledged !== undefined ||
          query.cursor !== undefined;
        if (!hasFilters) {
          writeCachedArray(ALERTS_CACHE_KEY, sorted);
        }
      } else {
        setAlertsError(formatApiValidationError(alertsRes.reason, 'Failed to load alert feed.'));
        const cached =
          alertsRef.current.length > 0
            ? alertsRef.current
            : readCachedArray(ALERTS_CACHE_KEY, AlertEventSchema);
        if (cached.length > 0) {
          setAlerts(sortAlertsChronological(cached));
          setAlertsUsingCachedFallback(true);
        }
      }

      if (rulesRes.status === 'fulfilled') {
        setAlertRules(rulesRes.value);
        writeCachedArray(ALERT_RULES_CACHE_KEY, rulesRes.value);
      } else {
        setAlertRulesError(
          formatApiValidationError(rulesRes.reason, 'Failed to load alert routing rules.'),
        );
        const cached =
          alertRulesRef.current.length > 0
            ? alertRulesRef.current
            : readCachedArray(ALERT_RULES_CACHE_KEY, AlertRuleSchema);
        if (cached.length > 0) {
          setAlertRules(cached);
        }
      }

      if (tgRes.status === 'fulfilled') {
        setTelegramStatus(tgRes.value);
      }

      setAlertsLoading(false);
      setAlertRulesLoading(false);
    },
    [disableNetworkBootstrap, enabled, isOffline],
  );

  const acknowledgeAlertAction = useCallback(
    async (id: string): Promise<AlertEvent> => {
      assertEnabled();
      assertOnline();
      const lockKey = `ack-alert:${id}`;
      if (!acquireLock(lockKey)) {
        throw new ApiClientError('DUPLICATE_SUBMIT', 'Alert acknowledge already in progress.', 409);
      }
      setAlertMutatingIds((prev) => ({ ...prev, [id]: true }));
      try {
        const updated = await acknowledgeAlert(id);
        setAlerts((prev) => {
          const next = sortAlertsChronological(
            prev.map((item) => (item.id === updated.id ? updated : item)),
          );
          writeCachedArray(ALERTS_CACHE_KEY, next);
          return next;
        });
        return updated;
      } finally {
        releaseLock(lockKey);
        setAlertMutatingIds((prev) => {
          const copy = { ...prev };
          delete copy[id];
          return copy;
        });
      }
    },
    [acquireLock, assertEnabled, assertOnline, releaseLock],
  );

  const dismissAlertAction = useCallback(
    async (id: string): Promise<void> => {
      assertEnabled();
      assertOnline();
      const lockKey = `dismiss-alert:${id}`;
      if (!acquireLock(lockKey)) {
        throw new ApiClientError('DUPLICATE_SUBMIT', 'Alert dismiss already in progress.', 409);
      }
      setAlertMutatingIds((prev) => ({ ...prev, [id]: true }));
      try {
        await dismissAlert(id);
        const existing = alertsRef.current.find((item) => item.id === id);
        if (existing) {
          setDismissedAlerts((prev) => [existing, ...prev.filter((item) => item.id !== id)]);
        }
        setAlerts((prev) => {
          const next = prev.filter((item) => item.id !== id);
          writeCachedArray(ALERTS_CACHE_KEY, next);
          return next;
        });
      } finally {
        releaseLock(lockKey);
        setAlertMutatingIds((prev) => {
          const copy = { ...prev };
          delete copy[id];
          return copy;
        });
      }
    },
    [acquireLock, assertEnabled, assertOnline, releaseLock],
  );

  const createAlertRuleAction = useCallback(
    async (payload: CreateAlertRuleRequest): Promise<AlertRule> => {
      assertEnabled();
      assertOnline();
      const lockKey = 'create-rule';
      if (!acquireLock(lockKey)) {
        throw new ApiClientError(
          'DUPLICATE_SUBMIT',
          'Alert rule creation already in progress.',
          409,
        );
      }
      setAlertRuleSubmitting(true);
      try {
        const created = await createAlertRule(payload);
        setAlertRules((prev) => {
          const next = [created, ...prev.filter((r) => r.id !== created.id)];
          writeCachedArray(ALERT_RULES_CACHE_KEY, next);
          return next;
        });
        pushToast('info', `Alert rule '${created.name}' created.`);
        return created;
      } finally {
        releaseLock(lockKey);
        setAlertRuleSubmitting(false);
      }
    },
    [acquireLock, assertEnabled, assertOnline, pushToast, releaseLock],
  );

  const updateAlertRuleAction = useCallback(
    async (id: string, payload: UpdateAlertRuleRequest): Promise<AlertRule> => {
      assertEnabled();
      assertOnline();
      const lockKey = `update-rule:${id}`;
      if (!acquireLock(lockKey)) {
        throw new ApiClientError('DUPLICATE_SUBMIT', 'Alert rule update already in progress.', 409);
      }
      setAlertMutatingIds((prev) => ({ ...prev, [id]: true }));
      try {
        const updated = await updateAlertRule(id, payload);
        setAlertRules((prev) => {
          const next = prev.map((rule) => (rule.id === updated.id ? updated : rule));
          writeCachedArray(ALERT_RULES_CACHE_KEY, next);
          return next;
        });
        return updated;
      } finally {
        releaseLock(lockKey);
        setAlertMutatingIds((prev) => {
          const copy = { ...prev };
          delete copy[id];
          return copy;
        });
      }
    },
    [acquireLock, assertEnabled, assertOnline, releaseLock],
  );

  const toggleAlertRuleAction = useCallback(
    async (rule: AlertRule): Promise<AlertRule> => {
      return updateAlertRuleAction(rule.id, { isEnabled: !rule.isEnabled });
    },
    [updateAlertRuleAction],
  );

  const deleteAlertRuleAction = useCallback(
    async (id: string): Promise<void> => {
      assertEnabled();
      assertOnline();
      const lockKey = `delete-rule:${id}`;
      if (!acquireLock(lockKey)) {
        throw new ApiClientError(
          'DUPLICATE_SUBMIT',
          'Alert rule deletion already in progress.',
          409,
        );
      }
      setAlertMutatingIds((prev) => ({ ...prev, [id]: true }));
      try {
        await deleteAlertRule(id);
        setAlertRules((prev) => {
          const next = prev.filter((rule) => rule.id !== id);
          writeCachedArray(ALERT_RULES_CACHE_KEY, next);
          return next;
        });
        pushToast('info', 'Alert rule deleted.');
      } finally {
        releaseLock(lockKey);
        setAlertMutatingIds((prev) => {
          const copy = { ...prev };
          delete copy[id];
          return copy;
        });
      }
    },
    [acquireLock, assertEnabled, assertOnline, pushToast, releaseLock],
  );

  const dispatchTestAlertAction = useCallback(
    async (payload: TestAlertRequest = { severity: 'INFO' }): Promise<TestAlertResponse> => {
      assertEnabled();
      assertOnline();
      const lockKey = 'test-alert';
      if (!acquireLock(lockKey)) {
        throw new ApiClientError(
          'DUPLICATE_SUBMIT',
          'Test alert dispatch already in progress.',
          409,
        );
      }
      setAlertMutatingIds((prev) => ({ ...prev, 'test-alert': true }));
      try {
        const res = await dispatchTestAlert(payload);
        if (res.alert) {
          const incoming = res.alert;
          setAlerts((prev) => {
            const next = sortAlertsChronological([
              incoming,
              ...prev.filter((item) => item.id !== incoming.id),
            ]);
            writeCachedArray(ALERTS_CACHE_KEY, next);
            return next;
          });
        }
        return res;
      } finally {
        releaseLock(lockKey);
        setAlertMutatingIds((prev) => {
          const copy = { ...prev };
          delete copy['test-alert'];
          return copy;
        });
      }
    },
    [acquireLock, assertEnabled, assertOnline, releaseLock],
  );

  const handleAlertWsDelta = useCallback(
    (data: unknown) => {
      if (!enabled) {
        return;
      }
      const parsed = WsAlertsDeltaSchema.safeParse(data);
      if (!parsed.success) {
        return;
      }
      const incoming = parsed.data.alert;
      setAlerts((prev) => {
        const next = sortAlertsChronological([
          incoming,
          ...prev.filter((item) => item.id !== incoming.id),
        ]).slice(0, 100);
        writeCachedArray(ALERTS_CACHE_KEY, next);
        return next;
      });
      const toastSeverity =
        incoming.severity === 'CRITICAL'
          ? 'critical'
          : incoming.severity === 'WARNING'
            ? 'warn'
            : 'info';
      pushToast(toastSeverity, incoming.title);
    },
    [enabled, pushToast],
  );

  const unreadAlertsCount = useMemo(() => {
    if (!enabled) {
      return 0;
    }
    return alerts.reduce((count, alert) => count + (alert.acknowledged ? 0 : 1), 0);
  }, [alerts, enabled]);

  return useMemo(
    () => ({
      journalEntries,
      journalNextCursor,
      journalLoading,
      journalError,
      journalUsingCachedFallback,
      journalSubmitting,
      journalMutatingIds,
      alerts,
      dismissedAlerts,
      unreadAlertsCount,
      alertsLoading,
      alertsError,
      alertsUsingCachedFallback,
      alertRules,
      alertRulesLoading,
      alertRulesError,
      alertRuleSubmitting,
      alertMutatingIds,
      telegramStatus,
      refreshJournalEntries,
      createJournalEntryAction,
      updateJournalEntryAction,
      deleteJournalEntryAction,
      requestJournalAiReviewAction,
      uploadJournalAttachmentAction,
      deleteJournalAttachmentAction,
      refreshAlertsState,
      acknowledgeAlertAction,
      dismissAlertAction,
      createAlertRuleAction,
      toggleAlertRuleAction,
      updateAlertRuleAction,
      deleteAlertRuleAction,
      dispatchTestAlertAction,
      handleAlertWsDelta,
    }),
    [
      acknowledgeAlertAction,
      alertMutatingIds,
      alertRuleSubmitting,
      alertRules,
      alertRulesError,
      alertRulesLoading,
      alerts,
      alertsError,
      alertsLoading,
      alertsUsingCachedFallback,
      createAlertRuleAction,
      createJournalEntryAction,
      deleteAlertRuleAction,
      deleteJournalAttachmentAction,
      deleteJournalEntryAction,
      dismissAlertAction,
      dismissedAlerts,
      dispatchTestAlertAction,
      handleAlertWsDelta,
      journalEntries,
      journalError,
      journalLoading,
      journalMutatingIds,
      journalNextCursor,
      journalSubmitting,
      journalUsingCachedFallback,
      refreshAlertsState,
      refreshJournalEntries,
      requestJournalAiReviewAction,
      telegramStatus,
      toggleAlertRuleAction,
      unreadAlertsCount,
      updateAlertRuleAction,
      updateJournalEntryAction,
      uploadJournalAttachmentAction,
    ],
  );
}
