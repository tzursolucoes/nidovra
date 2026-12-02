import type { CardPaymentBreakdown } from '../cards/settlement.ts';

export interface FinanceScope {
  householdId: string;
  actorId: string;
}

export type AccountKind = 'bank' | 'cash' | 'other';
export type CategoryKind = 'income' | 'expense';
export type Direction = 'in' | 'out';
export type MovementKind = CategoryKind | 'adjustment' | 'transfer' | 'fee';
export type MovementStatus = 'posted' | 'reversed';

export interface MovementInput {
  accountId: string;
  categoryId: string | null;
  direction: Direction;
  kind: CategoryKind | 'adjustment';
  amountCents: string;
  date: string;
  description: string;
  note: string | null;
}

export interface AnchorInput {
  date: string;
  amountCents: string;
}

export type FinanceCommand =
  | { type: 'createAccount'; name: string; institution: string | null; kind: AccountKind; opening?: AnchorInput }
  | { type: 'archiveAccount'; id: string; archived: boolean }
  | { type: 'createCategory'; name: string; kind: CategoryKind }
  | { type: 'updateCategory'; id: string; name?: string; active?: boolean }
  | { type: 'reconcileBalance'; id: string; anchor: AnchorInput; confirm: boolean; reviewedCents?: string | null }
  | { type: 'recordMovement'; movement: MovementInput }
  | { type: 'correctMovement'; id: string; version: number; movement: MovementInput }
  | { type: 'reverseMovement'; id: string; version: number; reason: string }
  | { type: 'transferFunds'; fromAccountId: string; toAccountId: string; date: string;
      amountCents: string; description: string; fee?: { amountCents: string; categoryId: string | null } };

export const movementPageSize = 50;

export interface MovementFilters {
  from?: string;
  to?: string;
  accountId?: string;
  categoryId?: string;
  status?: MovementStatus;
  q?: string;
  cursor?: { date: string; id: string };
}

export interface AccountView {
  id: string;
  name: string;
  institution: string | null;
  kind: AccountKind;
  currency: 'BRL';
  archivedAt: string | null;
  balanceCents: string | null;
  anchorDate: string | null;
  coverage: 'partial' | 'unknown';
}

export interface CategoryView {
  id: string;
  name: string;
  kind: CategoryKind;
  active: boolean;
}

export interface MovementView {
  id: string;
  accountId: string;
  categoryId: string | null;
  cardInvoiceId: string | null;
  cardPayment: CardPaymentBreakdown | null;
  direction: Direction;
  kind: MovementKind;
  amountCents: string;
  date: string;
  description: string;
  note: string | null;
  status: MovementStatus;
  version: number;
}

export interface MovementPage {
  movements: MovementView[];
  nextCursor: string | null;
  totals: { incomeCents: string; expenseCents: string };
}

export interface FinanceResult {
  id: string;
  status?: 'pending' | 'confirmed';
  expectedCents?: string | null;
  version?: number;
}

export interface FinanceStore {
  accounts(scope: FinanceScope): Promise<AccountView[]>;
  categories(scope: FinanceScope): Promise<CategoryView[]>;
  movements(scope: FinanceScope, filters: MovementFilters): Promise<MovementPage>;
  execute(scope: FinanceScope, key: string, command: FinanceCommand): Promise<FinanceResult>;
}

export class FinanceError extends Error {
  constructor(readonly status: 404 | 409 | 422, readonly code: string, message: string) {
    super(message);
  }
}
