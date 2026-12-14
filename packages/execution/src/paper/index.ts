import type { ExecutionAdapter, ExecutionAdapterStatus } from '../types.js';

/**
 * Isolated Paper Trading adapter (`PAPER_SIMULATED`, Phase 6).
 * Physically separate from `execution/live`; never imports live execution modules.
 */
export class PaperExecutionAdapter implements ExecutionAdapter {
  readonly scope = 'PAPER' as const;

  getStatus(): ExecutionAdapterStatus {
    return {
      adapterId: 'paper-simulated',
      scope: 'PAPER',
      enabled: true,
      reason: 'Isolated PAPER_SIMULATED execution adapter active (Phase 6).',
    };
  }
}
