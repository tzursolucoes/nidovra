import type { Account, CardPaymentBreakdown, Movement, MovementFilters, MovementPage } from './finance-client';

interface MonthRange { from: string; to: string; days: number }

export interface StudioHistoryMonth {
  period: string;
  incomeCents: string | null;
  expenseCents: string | null;
}

export interface StudioCardSummary {
  name: string;
  invoiceCents: string | null;
  suffix?: string | null;
}

export const cardPaymentParts = [
  { field: 'installmentCents', label: 'Parcelas' },
  { field: 'interestCents', label: 'Juros' },
  { field: 'feeCents', label: 'Tarifas' },
  { field: 'unallocatedCents', label: 'Crédito sem alocação' },
] as const satisfies readonly { field: keyof CardPaymentBreakdown; label: string }[];

export function monthRange(month: string): MonthRange | null {
  if (!/^(?!0000)\d{4}-(?:0[1-9]|1[0-2])$/.test(month)) return null;
  const end = new Date(month + '-01T00:00:00Z');
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  const days = end.getUTCDate();
  return { from: month + '-01', to: month + '-' + days, days };
}

export function currentMonth() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' })
    .format(new Date());
}

export function summarizeBalances(accounts: Account[]) {
  const active = accounts.filter((account) => !account.archivedAt);
  const known = active.filter((account) => account.balanceCents !== null);
  return {
    accounts: active,
    active: active.length,
    known: known.length,
    total: known.length ? known.reduce((sum, account) => sum + BigInt(account.balanceCents!), 0n).toString() : null,
  };
}

/** MOV-03/04. O valor exato permanece em centavos. Só a geometria dos gráficos é aproximada. */
export function buildOverview(range: MonthRange, movements: Movement[]) {
  const bands = Array.from({ length: 6 }, (_, index) => ({
    label: `${String(index * 5 + 1).padStart(2, '0')}–${index === 5 ? range.days : String(Math.min(range.days, (index + 1) * 5)).padStart(2, '0')}`,
    start: index * 5 + 1,
    income: 0n, expense: 0n,
  })).filter((band) => band.start <= range.days);
  const expenses = new Map<string | null, bigint>();
  const calendar = new Map<number, { income: bigint; expense: bigint }>();
  let cardPaymentTotal = 0n;
  let hasFullBreakdown = true;
  const cardBreakdown = { installmentCents: 0n, interestCents: 0n, feeCents: 0n, unallocatedCents: 0n };
  const posted = movements.filter((item) => item.status === 'posted' && item.date >= range.from && item.date <= range.to);
  for (const item of posted) {
    const day = Number(item.date.slice(-2));
    const band = bands[Math.min(5, Math.floor((day - 1) / 5))];
    if (!band) continue;
    if (item.kind !== 'income' && item.kind !== 'expense' && item.kind !== 'fee') continue;
    const cents = BigInt(item.amountCents);
    const daily = calendar.get(day) ?? { income: 0n, expense: 0n };
    if (item.kind === 'income') {
      band.income += cents;
      daily.income += cents;
    } else {
      band.expense += cents;
      daily.expense += cents;
      expenses.set(item.categoryId, (expenses.get(item.categoryId) ?? 0n) + cents);
      if (item.cardInvoiceId) {
        // AC-10/11: resume a classificação da API sobre o caixa já somado, sem ratear nem criar despesa.
        cardPaymentTotal += cents;
        if (item.cardPayment) {
          for (const { field } of cardPaymentParts) cardBreakdown[field] += BigInt(item.cardPayment[field]);
        } else {
          hasFullBreakdown = false;
        }
      }
    }
    calendar.set(day, daily);
  }
  return {
    period: range.from.slice(0, 7),
    days: [...calendar.entries()].sort(([a], [b]) => a - b).map(([day, value]) => ({
      day, incomeCents: value.income.toString(), expenseCents: value.expense.toString(),
    })),
    totals: {
      incomeCents: bands.reduce((sum, band) => sum + band.income, 0n).toString(),
      expenseCents: bands.reduce((sum, band) => sum + band.expense, 0n).toString(),
    },
    bands: bands.map(({ label, income, expense }) => ({
      label, incomeCents: income.toString(), expenseCents: expense.toString(),
    })),
    expenses: [...expenses.entries()]
      .sort(([, a], [, b]) => a > b ? -1 : a < b ? 1 : 0)
      .map(([id, amount]) => ({ id, amountCents: amount.toString() })),
    cardPayments: cardPaymentTotal > 0n ? {
      totalCents: cardPaymentTotal.toString(),
      breakdown: hasFullBreakdown ? {
        installmentCents: cardBreakdown.installmentCents.toString(),
        interestCents: cardBreakdown.interestCents.toString(),
        feeCents: cardBreakdown.feeCents.toString(),
        unallocatedCents: cardBreakdown.unallocatedCents.toString(),
      } : null,
    } : null,
    recent: posted.slice(0, 4),
  };
}

export type MonthOverview = ReturnType<typeof buildOverview>;

/** Lê todas as páginas e só mostra a distribuição quando os centavos reconciliam com o total da API. */
export async function loadMonthlyMovements(
  request: (filters: MovementFilters) => Promise<MovementPage>, range: MonthRange,
) {
  const filters = { from: range.from, to: range.to, status: 'posted' };
  const first = await request(filters);
  const movements = [...first.movements];
  const cursors = new Set<string>();
  let cursor = first.nextCursor;
  const changed = () => new Error('As movimentações mudaram durante a consulta. Atualize e tente novamente.');
  while (cursor) {
    if (cursors.has(cursor)) throw changed();
    cursors.add(cursor);
    const page = await request({ ...filters, cursor });
    if (page.totals.incomeCents !== first.totals.incomeCents || page.totals.expenseCents !== first.totals.expenseCents) {
      throw changed();
    }
    movements.push(...page.movements);
    cursor = page.nextCursor;
  }
  const overview = buildOverview(range, movements);
  if (new Set(movements.map((movement) => movement.id)).size !== movements.length ||
      overview.totals.incomeCents !== first.totals.incomeCents || overview.totals.expenseCents !== first.totals.expenseCents) {
    throw changed();
  }
  return overview;
}

export function graphPortion(value: bigint, scale: bigint) {
  return scale > 0n ? Number(value * 100_000n / scale) / 1_000 : 0;
}

const shareFormat = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 1 });

/** Calcula a participação com centavos exatos e arredonda apenas o percentual exibido. */
export function describeShare(amount: string, total: string) {
  const cents = BigInt(amount);
  const scale = BigInt(total);
  if (scale <= 0n) return shareFormat.format(0);
  if (cents > 0n && cents * 1000n < scale) return 'Menos de 0,1%';
  return shareFormat.format(Number((cents * 2000n + scale) / (scale * 2n)) / 1000);
}
