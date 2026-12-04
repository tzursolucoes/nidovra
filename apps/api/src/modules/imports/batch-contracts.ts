import type { FinanceScope, MovementInput } from '../finance/contracts.ts';

export const maximumBatchLines = 500;
export type BatchState = 'uploaded' | 'preview' | 'review' | 'confirmed' | 'reversed' | 'failed';
export type BatchLineStatus = 'new' | 'linked' | 'duplicate' | 'pending' | 'rejected';

export interface StageBatchInput {
  version: number;
  source: string;
  lines: { position: number; movement: MovementInput | null; externalId?: string; reason?: string; requiresReview?: boolean }[];
}

export interface ReviewBatchInput {
  version: number;
  decisions: { position: number; action: 'new' | 'link' | 'reject'; movementId?: string; categoryId?: string | null }[];
}

export interface BatchView {
  id: string;
  documentId: string;
  state: BatchState;
  version: number;
  lines: { position: number; status: BatchLineStatus; movement: MovementInput | null;
    externalId: string | null; reason: string | null; movementId: string | null }[];
  totals: Record<BatchLineStatus, number>;
}

export interface BatchHistoryEntry {
  version: number;
  state: BatchState;
  action: string;
  reason: string | null;
  actorId: string;
  createdAt: string;
}

export interface BatchStore {
  batch(scope: FinanceScope, id: string): Promise<BatchView>;
  history(scope: FinanceScope, id: string, after?: number): Promise<{ entries: BatchHistoryEntry[]; nextCursor: string | null }>;
  /** A normalização vem de um adaptador confiável, fora das rotas públicas de revisão. */
  stage(scope: FinanceScope, id: string, key: string, input: StageBatchInput): Promise<BatchView>;
  review(scope: FinanceScope, id: string, key: string, input: ReviewBatchInput): Promise<BatchView>;
  confirm(scope: FinanceScope, id: string, key: string, version: number): Promise<BatchView>;
  reverse(scope: FinanceScope, id: string, key: string, version: number, reason: string): Promise<BatchView>;
}
