import { createContext, useContext } from 'react';
import { FEATURE_FLAGS } from '@liqora/contracts';

/**
 * Pure selector for the Phase 7 Journal & Alerts feature flag.
 * Defaults to `FEATURE_FLAGS.JOURNAL_AND_ALERTS.enabled` unless explicitly overridden.
 */
export function selectJournalAndAlertsEnabled(override?: boolean): boolean {
  return override !== undefined ? override : FEATURE_FLAGS.JOURNAL_AND_ALERTS.enabled;
}

/**
 * Pure selector for the Phase 8 Approval & Execution feature flag.
 * Defaults to `FEATURE_FLAGS.APPROVAL_EXECUTION.enabled` unless explicitly overridden.
 */
export function selectApprovalExecutionEnabled(override?: boolean): boolean {
  return override !== undefined ? override : FEATURE_FLAGS.APPROVAL_EXECUTION.enabled;
}

export const FeatureFlagsContext = createContext<boolean | undefined>(undefined);
export const ApprovalExecutionFlagContext = createContext<boolean | undefined>(undefined);

/**
 * Centralized hook for checking whether Phase 7 Journal & Alerts UI and APIs are enabled.
 */
export function useJournalAndAlertsEnabled(): boolean {
  const override = useContext(FeatureFlagsContext);
  return selectJournalAndAlertsEnabled(override);
}

/**
 * Centralized hook for checking whether Phase 8 Approval & Execution UI and APIs are enabled.
 */
export function useApprovalExecutionEnabled(): boolean {
  const override = useContext(ApprovalExecutionFlagContext);
  return selectApprovalExecutionEnabled(override);
}
