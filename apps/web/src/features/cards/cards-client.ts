import { FinanceError } from '../transactions/finance-client';

export interface Card {
  id: string;
  name: string;
  payerAccountId: string | null;
  closingDay: number;
  dueDay: number;
  limitCents: string | null;
}
export interface Installment {
  id: string;
  number: number;
  dueOn: string;
  amountCents: string;
  currentDueOn: string | null;
  currentAmountCents: string;
  version: number;
  scheduleStatus: 'scheduled' | 'cancelled';
  invoiceId?: string | null;
}
export interface Purchase {
  id: string;
  cardId: string;
  description: string;
  date: string;
  amountCents: string;
  currentAmountCents: string;
  installments: Installment[];
}
export interface InvoiceTotals {
  contractedCents: string;
  paidCents: string;
  unallocatedCents: string;
  outstandingCents: string;
}
export interface InvoiceSummary extends InvoiceTotals {
  id: string;
  opensOn: string;
  closesOn: string;
  dueOn: string;
}
export interface InvoiceLine {
  id: string;
  kind: 'installment' | 'interest' | 'fee';
  amountCents: string;
  paidCents: string;
  version: number;
  installment?: { id: string; purchaseId: string; description: string; number: number };
}
export interface Invoice extends InvoiceTotals { lines: InvoiceLine[]; hasSettlementHistory?: boolean }

interface RevisionFields {
  confirmed: true;
  expectedVersion: number;
  reason: string;
  evidenceReference: string;
}
export type RevisionInput = RevisionFields & ({ action: 'cancel' } | { action: 'anticipate'; dueOn: string });
export interface Revision {
  id: string;
  action: RevisionInput['action'];
  version: number;
  previousDueOn: string;
  dueOn: string | null;
  reason: string;
  evidenceReference: string;
  actorId: string;
  recordedAt: string;
}
export interface ScheduleInput {
  amountCents: string;
  dueDates: string[];
  equalInstallments?: true;
  installmentAmounts?: string[];
}
export interface Page<T> { items: T[]; nextCursor: string | null }
type ChargeKind = Exclude<InvoiceLine['kind'], 'installment'>;
type Id = { id: string };

export class CardsError extends FinanceError {
  constructor(status: number, readonly code: string) { super(status); }
}

const segment = encodeURIComponent;
const revisionPath = (purchase: string, installment: string) =>
  `/purchases/${segment(purchase)}/installments/${segment(installment)}/revisions`;
const invoicePath = (invoice: string) => `/invoices/${segment(invoice)}`;

function query(values: Record<string, string | undefined>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value) params.set(key, value);
  return params.size ? `?${params}` : '';
}

export function createCardsClient(householdId: string, fetcher: typeof fetch = fetch, configuredOrigin = '') {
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
    if (!response.ok) {
      const problem = await response.json().catch(() => null) as { code?: unknown } | null;
      throw new CardsError(response.status, typeof problem?.code === 'string' ? problem.code : '');
    }
    return await response.json() as T;
  }
  async function post<T = Id>(path: string, input: object) {
    const body = JSON.stringify(input);
    const operation = `${path}:${body}`;
    const key = keys.get(operation) ?? crypto.randomUUID();
    keys.set(operation, key);
    try {
      const result = await request<T>(path, { method: 'POST', body,
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key } });
      keys.delete(operation);
      return result;
    } catch (error) {
      // AC-10: um erro ambíguo pode ocorrer depois do commit. O mesmo comando conserva a chave.
      if (error instanceof FinanceError && [400, 401, 403, 404, 409, 413, 415, 422].includes(error.status)) keys.delete(operation);
      throw error;
    }
  }
  async function page<T>(path: string, resultKey: string, signal?: AbortSignal): Promise<Page<T>> {
    const result = await request<Record<string, unknown>>(path, { signal });
    return { items: result[resultKey] as T[], nextCursor: result.nextCursor as string | null };
  }
  return {
    cards: (cursor?: string, signal?: AbortSignal) => page<Card>(`/cards${query({ cursor })}`, 'cards', signal),
    createCard: (input: Pick<Card, 'name' | 'closingDay' | 'dueDay'> & { payerAccountId?: string; limitCents?: string }) =>
      post('/cards', input),
    purchases: (cardId: string, cursor?: string, signal?: AbortSignal) =>
      page<Purchase>(`/purchases${query({ cardId, cursor })}`, 'purchases', signal),
    createPurchase: (input: ScheduleInput & Pick<Purchase, 'cardId' | 'date' | 'description'>) =>
      post<Id & { installmentIds: string[] }>('/purchases', input),
    revisions: (purchase: string, installment: string, cursor?: string, signal?: AbortSignal) =>
      page<Revision>(`${revisionPath(purchase, installment)}${query({ cursor })}`, 'revisions', signal),
    reviseInstallment: (purchase: string, installment: string, input: RevisionInput) =>
      post<Revision>(revisionPath(purchase, installment), input),
    invoices: (cardId: string, cursor?: string, signal?: AbortSignal) =>
      page<InvoiceSummary>(`/cards/${segment(cardId)}/invoices${query({ cursor })}`, 'invoices', signal),
    invoice: (id: string, signal?: AbortSignal) => request<Invoice>(invoicePath(id), { signal }),
    createInvoice: (input: { cardId: string; opensOn: string; closesOn: string; dueOn: string }) => post('/invoices', input),
    attachInstallment: (invoice: string, installmentId: string) => post(`${invoicePath(invoice)}/installments`, { installmentId }),
    addCharge: (invoice: string, kind: ChargeKind, amountCents: string) =>
      post(`${invoicePath(invoice)}/charges`, { kind, amountCents }),
    reviseCharge: (invoice: string, input: { itemId: string; amountCents: string; reason: string; expectedVersion: number }) =>
      post(`${invoicePath(invoice)}/charge-revisions`, input),
    settle: (invoice: string, movementId: string) => post<Id & { amountCents: string; reversed: boolean }>(
      `${invoicePath(invoice)}/settlements`, { movementId }),
    allocate: (movement: string, itemId: string, amountCents: string) =>
      post(`/settlements/${segment(movement)}/allocations`, { itemId, amountCents }),
    clear: () => keys.clear(),
  };
}

export type CardsClient = ReturnType<typeof createCardsClient>;
