import type { ClientOrderId, RiskScope } from '@liqora/contracts';

export interface ExecutionOrderIntent {
  readonly scope: RiskScope;
  readonly clientOrderId: ClientOrderId;
  readonly symbol: string;
  readonly side: 'BUY' | 'SELL';
  readonly orderType: 'MARKET' | 'LIMIT' | 'STOP';
  readonly qty: string;
  readonly entryPrice: string;
  readonly slPrice: string;
  readonly tpPrice: string;
}

export interface ExecutionAdapterStatus {
  readonly adapterId: string;
  readonly scope: RiskScope;
  readonly enabled: boolean;
  readonly reason: string;
}

export interface ExecutionAdapter {
  readonly scope: RiskScope;
  getStatus(): ExecutionAdapterStatus;
}
