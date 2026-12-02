import type { Movement } from '../transactions/finance-client';
import { parseCents } from '../transactions/money';
import type { InvoiceLine, ScheduleInput } from './cards-client';

export function positiveCents(value: string) {
  const cents = parseCents(value);
  return cents !== null && BigInt(cents) > 0n ? cents : null;
}

export function formatDate(value: string) {
  return value.split('-').reverse().join('/');
}

const names = { installment: 'Parcela', interest: 'Juros', fee: 'Tarifa' };

export function invoiceItemName(line: InvoiceLine, index: number) {
  return line.installment ? `${line.installment.description} · parcela ${line.installment.number}` : `${names[line.kind]} · item ${index + 1}`;
}

function calendarDate(value: string) {
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** AC-08: datas explícitas e soma exata de centavos. O servidor decide como ratear valores iguais. */
export function purchaseSchedule(
  amount: string, rows: { dueOn: string; amount: string }[], mode: '' | 'equal' | 'explicit', purchaseDate: string,
): ScheduleInput | null {
  const amountCents = positiveCents(amount);
  const dueDates = rows.map(({ dueOn }) => dueOn);
  if (!amountCents || !calendarDate(purchaseDate) || !rows.length ||
    dueDates.some((due, index) => !calendarDate(due) || due < purchaseDate || due < (dueDates[index - 1] ?? due))) return null;
  if (rows.length === 1) return { amountCents, dueDates };
  if (mode === 'equal' && BigInt(amountCents) >= BigInt(rows.length)) return { amountCents, dueDates, equalInstallments: true };
  if (mode !== 'explicit') return null;
  const installmentAmounts = rows.map(({ amount }) => positiveCents(amount));
  if (!installmentAmounts.every((value): value is string => value !== null)) return null;
  if (installmentAmounts.reduce((sum, value) => sum + BigInt(value), 0n) !== BigInt(amountCents)) return null;
  return { amountCents, dueDates, installmentAmounts };
}

export type CardMovement = Movement & {
  cardInvoiceId?: string | null;
  cardPayment?: { unallocatedCents: string } | null;
};

/** CAR-03: aproveita a evidência do caixa. Regras de vínculo e limite vigentes são revalidadas pela API. */
export function eligibleCardMovements(movements: CardMovement[], invoiceId: string, outstanding: string, mode: 'settle' | 'allocate') {
  return movements.filter((movement) => {
    if (movement.status !== 'posted' || movement.kind !== 'expense' || movement.direction !== 'out') return false;
    if (mode === 'allocate') {
      return movement.cardInvoiceId === invoiceId && BigInt(movement.cardPayment?.unallocatedCents ?? '0') > 0n;
    }
    return !movement.cardInvoiceId && BigInt(movement.amountCents) <= BigInt(outstanding);
  });
}
