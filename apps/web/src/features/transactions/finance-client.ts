type Fetcher = typeof fetch;

export type AccountKind = 'bank' | 'cash' | 'other';
export type CategoryKind = 'income' | 'expense';
export type Direction = 'in' | 'out';
export type ManualKind = CategoryKind | 'adjustment';
export type MovementStatus = 'posted' | 'reversed';

export interface Account {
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

export interface Category { id: string; name: string; kind: CategoryKind; active: boolean }

export interface MovementFields {
  accountId: string;
  categoryId?: string;
  direction: Direction;
  kind: ManualKind;
  amountCents: string;
  date: string;
  description: string;
  note?: string;
}

export interface CardPaymentBreakdown {
  installmentCents: string;
  interestCents: string;
  feeCents: string;
  unallocatedCents: string;
}

export interface Movement extends Omit<MovementFields, 'kind' | 'categoryId' | 'note'> {
  id: string;
  categoryId: string | null;
  kind: ManualKind | 'transfer' | 'fee';
  note: string | null;
  status: MovementStatus;
  version: number;
  cardInvoiceId?: string | null;
  cardPayment?: CardPaymentBreakdown | null;
}

export interface MovementFilters {
  from?: string;
  to?: string;
  accountId?: string;
  categoryId?: string;
  status?: string;
  q?: string;
  cursor?: string;
}

export interface MovementPage {
  movements: Movement[];
  nextCursor: string | null;
  totals: { incomeCents: string; expenseCents: string };
}

interface BalanceInput { date: string; amountCents: string }
interface AccountInput { name: string; institution?: string; kind: AccountKind; currency?: 'BRL'; opening?: BalanceInput }
interface TransferInput {
  fromAccountId: string;
  toAccountId: string;
  date: string;
  amountCents: string;
  description: string;
  fee?: { amountCents: string; categoryId?: string };
}

export class FinanceError extends Error {
  constructor(readonly status: number) { super('Falha na operação financeira.'); }
}

export function createFinanceClient(householdId: string, fetcher: Fetcher = fetch, configuredOrigin = '') {
  const value = configuredOrigin.trim();
  const origin = value ? URL.parse(value) : null;
  if (value && (!origin || origin.protocol !== 'https:' || origin.username || origin.password || origin.href !== `${origin.origin}/`)) {
    throw new Error('VITE_API_BASE_URL deve ser uma origem HTTPS.');
  }
  const keys = new Map<string, string>();

  async function request<T>(path: string, init?: RequestInit) {
    const headers = new Headers(init?.headers);
    headers.set('X-Household-Id', householdId);
    const response = await fetcher(`${origin?.origin ?? ''}/api/v1${path}`, {
      ...init, headers, credentials: 'include', cache: 'no-store', redirect: 'error',
    });
    if (!response.ok) throw new FinanceError(response.status);
    return await response.json() as T;
  }

  async function mutate<T>(method: 'POST' | 'PATCH', path: string, payload: object) {
    const body = JSON.stringify(payload);
    const operation = `${method}:${path}:${body}`;
    const key = keys.get(operation) ?? crypto.randomUUID();
    keys.set(operation, key);
    // Um erro de rede pode ocorrer depois do commit. A repetição do mesmo comando conserva a chave.
    try {
      const result = await request<T>(path, {
        method, body, headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      });
      keys.delete(operation);
      return result;
    } catch (failure) {
      if (failure instanceof FinanceError && [400, 401, 403, 404, 409, 413, 422].includes(failure.status)) keys.delete(operation);
      throw failure;
    }
  }

  return {
    accounts: () => request<{ accounts: Account[] }>('/accounts'),
    createAccount: (input: AccountInput) => mutate<{ id: string }>('POST', '/accounts', input),
    archiveAccount: (id: string, archived: boolean) =>
      mutate<{ id: string }>('PATCH', `/accounts/${encodeURIComponent(id)}`, { archived }),
    reconcile: (id: string, input: BalanceInput & { confirm?: boolean; reviewedCents?: string | null }) =>
      mutate<{ id: string; status: 'pending' | 'confirmed'; expectedCents: string | null }>(
        'POST', `/accounts/${encodeURIComponent(id)}/anchors`, input,
      ),
    categories: () => request<{ categories: Category[] }>('/categories'),
    createCategory: (name: string, kind: CategoryKind) => mutate<{ id: string }>('POST', '/categories', { name, kind }),
    updateCategory: (id: string, input: { name?: string; active?: boolean }) =>
      mutate<{ id: string }>('PATCH', `/categories/${encodeURIComponent(id)}`, input),
    movements(filters: MovementFilters = {}, signal?: AbortSignal) {
      const query = new URLSearchParams();
      for (const [name, value] of Object.entries(filters)) if (value) query.set(name, value);
      return request<MovementPage>(`/movements${query.size ? `?${query}` : ''}`, signal ? { signal } : undefined);
    },
    createMovement: (input: MovementFields) => mutate<{ id: string; version: number }>('POST', '/movements', input),
    correctMovement: (id: string, input: MovementFields & { version: number }) =>
      mutate<{ id: string; version: number }>('PATCH', `/movements/${encodeURIComponent(id)}`, input),
    reverseMovement: (id: string, version: number, reason: string) =>
      mutate<{ id: string; version: number }>('POST', `/movements/${encodeURIComponent(id)}/reverse`, { version, reason }),
    transfer: (input: TransferInput) => mutate<{ id: string }>('POST', '/transfers', input),
    clear: () => keys.clear(),
  };
}
