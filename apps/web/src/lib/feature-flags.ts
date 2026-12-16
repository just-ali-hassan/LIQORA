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

/**
 * Pure selector for the Phase 9 Turbo Execution feature flag.
 * Defaults to `FEATURE_FLAGS.TURBO_EXECUTION.enabled` unless explicitly overridden.
 */
export function selectTurboExecutionEnabled(override?: boolean): boolean {
  return override !== undefined ? override : FEATURE_FLAGS.TURBO_EXECUTION.enabled;
}

/**
 * Pure selector for the Phase 10 Mobile PWA & VPS Hardening feature flag.
 * Defaults to `FEATURE_FLAGS.MOBILE_VPS_HARDENING.enabled` unless explicitly overridden.
 */
export function selectMobileVpsHardeningEnabled(override?: boolean): boolean {
  return override !== undefined ? override : FEATURE_FLAGS.MOBILE_VPS_HARDENING.enabled;
}

export const FeatureFlagsContext = createContext<boolean | undefined>(undefined);
export const ApprovalExecutionFlagContext = createContext<boolean | undefined>(undefined);
export const TurboExecutionFlagContext = createContext<boolean | undefined>(undefined);
export const MobileVpsHardeningFlagContext = createContext<boolean | undefined>(undefined);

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

/**
 * Centralized hook for checking whether Phase 9 Turbo Execution UI and APIs are enabled.
 */
export function useTurboExecutionEnabled(): boolean {
  const override = useContext(TurboExecutionFlagContext);
  return selectTurboExecutionEnabled(override);
}

/**
 * Centralized hook for checking whether Phase 10 Mobile PWA & VPS Hardening UI and Ops are enabled.
 */
export function useMobileVpsHardeningEnabled(): boolean {
  const override = useContext(MobileVpsHardeningFlagContext);
  return selectMobileVpsHardeningEnabled(override);
}
