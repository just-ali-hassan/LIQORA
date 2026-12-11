import type { ErrorCode } from '@liqora/contracts';
import { verifyApprovalToken } from '@liqora/risk-engine';
import type { ExecutionAdapter, ExecutionAdapterStatus } from '../types.js';

/**
 * Hard-locked Live Execution adapter stub (`LIVE_TRADING_ENABLED=false`).
 * Live broker integration is deferred to Phase 8 after Testnet & Security Gates pass.
 */
export class LiveExecutionAdapter implements ExecutionAdapter {
  readonly scope = 'LIVE' as const;
  readonly lockErrorCode: ErrorCode = 'LIVE_LOCKED';

  getStatus(): ExecutionAdapterStatus {
    return {
      adapterId: 'live-locked-stub',
      scope: 'LIVE',
      enabled: false,
      reason: 'Live execution is hard-locked (LIVE_TRADING_ENABLED=false).',
    };
  }

  verifyBeforeSubmit(token: string, payloadHash: string, nowUtcMs: number): boolean {
    const verification = verifyApprovalToken(token, payloadHash, nowUtcMs);
    return verification.valid;
  }
}
