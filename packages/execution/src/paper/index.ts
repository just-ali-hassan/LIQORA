import type { ExecutionAdapter, ExecutionAdapterStatus } from '../types.js';

/**
 * Isolated Paper Trading adapter stub (Phase 1A).
 * Physically separate from `execution/live`; never imports live execution modules.
 */
export class PaperExecutionAdapter implements ExecutionAdapter {
  readonly scope = 'PAPER' as const;

  getStatus(): ExecutionAdapterStatus {
    return {
      adapterId: 'paper-stub',
      scope: 'PAPER',
      enabled: false,
      reason: 'Paper Trading activates in Phase 6 (Planned — Phase 6).',
    };
  }
}
