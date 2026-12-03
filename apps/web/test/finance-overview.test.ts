import { describe, expect, it } from 'vitest';
import { buildOverview, monthRange, summarizeBalances, loadMonthlyMovements, describeShare } from '../src/features/transactions/overview';
import type { Account, Movement, MovementPage } from '../src/features/transactions/finance-client';

const account = (id: string, balanceCents: string | null, archivedAt: string | null = null): Account => ({
  id, name: id, balanceCents, archivedAt, institution: null, kind: 'bank',
  currency: 'BRL', anchorDate: null, coverage: balanceCents === null ? 'unknown' : 'partial',
});
const movement = (id: string, kind: Movement['kind'], amountCents: string, date: string, categoryId: string | null = null): Movement => ({
  id, kind, amountCents, date, categoryId, accountId: 'a', status: 'posted',
  direction: kind === 'income' ? 'in' : 'out', description: id, note: null, version: 1,
});
const revenue = movement('1', 'income', '9007199254740995', '2026-11-03');
const expense = movement('2', 'expense', '12000', '2026-11-11', 'x');
const fee = movement('3', 'fee', '25', '2026-11-19', 'x');
const totals = { incomeCents: revenue.amountCents, expenseCents: '12025' };

describe('projeções da visão geral', () => {
  it('apresenta a participação sem arredondar centavos nem ocultar despesas pequenas', () => {
    expect(describeShare('33', '100')).toBe('33%');
    expect(describeShare('1', '9007199254740995')).toBe('Menos de 0,1%');
    expect(describeShare('9007199254740995', '9007199254740995')).toBe('100%');
    expect(describeShare('2', '3')).toBe('66,7%');
  });
  it('distingue ausência de saldo, cobertura parcial e faltas de referência sem usar floats', () => {
    expect(summarizeBalances([])).toMatchObject({ total: null, known: 0, active: 0 });
    expect(summarizeBalances([account('a', null)])).toMatchObject({ total: null, known: 0, active: 1 });
    expect(summarizeBalances([
      account('a', '9007199254740995'), account('b', null), account('c', '400', '2026-11-10'),
    ])).toMatchObject({ total: '9007199254740995', known: 1, active: 2 });
  });

  it('usa o calendário do mês, agrupa taxas e exclui transferências e ajustes dos indicadores', () => {
    expect(monthRange('2028-02')).toMatchObject({ from: '2028-02-01', to: '2028-02-29' });
    const overview = buildOverview(monthRange('2026-11')!, [revenue, expense, fee,
      movement('4', 'transfer', '300', '2026-11-21'), movement('5', 'adjustment', '40', '2026-11-23'),
      { ...movement('6', 'expense', '9999', '2026-11-30'), status: 'reversed' },
    ]);
    expect(overview.totals).toEqual(totals);
    expect(overview.bands[0]).toMatchObject({ label: '01–05', incomeCents: revenue.amountCents });
    expect(overview.expenses).toEqual([{ id: 'x', amountCents: '12025' }]);
    expect(overview.days).toEqual([
      { day: 3, incomeCents: revenue.amountCents, expenseCents: '0' },
      { day: 11, incomeCents: '0', expenseCents: '12000' },
      { day: 19, incomeCents: '0', expenseCents: '25' },
    ]);
  });

  it('discrimina os pagamentos das faturas sem somá-los novamente às despesas ou categorias', () => {
    const partial = {
      ...movement('fatura-parcial', 'expense', '9007199254740995', '2026-11-15', 'x'),
      cardInvoiceId: 'fatura-1',
      cardPayment: { installmentCents: '0', interestCents: '25', feeCents: '0', unallocatedCents: '9007199254740970' },
    };
    const paid = {
      ...movement('fatura-quitada', 'expense', '900', '2026-11-18', 'y'),
      cardInvoiceId: 'fatura-2',
      cardPayment: { installmentCents: '800', interestCents: '60', feeCents: '40', unallocatedCents: '0' },
    };
    const reversed = { ...partial, id: 'estornado', cardPayment: null, status: 'reversed' as const };
    const outside = { ...paid, id: 'outro-mês', date: '2026-12-01' };
    const overview = buildOverview(monthRange('2026-11')!, [partial, paid, reversed, outside, expense]);
    expect(overview.totals.expenseCents).toBe('9007199254753895');
    expect(overview.expenses).toEqual([{ id: 'x', amountCents: '9007199254752995' }, { id: 'y', amountCents: '900' }]);
    expect(overview.cardPayments).toEqual({
      totalCents: '9007199254741895',
      breakdown: { installmentCents: '800', interestCents: '85', feeCents: '40', unallocatedCents: '9007199254740970' },
    });
    expect(overview.recent.map((item) => item.id)).toEqual(['fatura-parcial', 'fatura-quitada', '2']);
  });

  it('omite a composição quando uma saída vinculada chega sem os valores da API', () => {
    const linked = { ...expense, cardInvoiceId: 'fatura', cardPayment: null };
    const overview = buildOverview(monthRange('2026-11')!, [linked]);
    expect(overview.cardPayments).toEqual({ totalCents: '12000', breakdown: null });
  });

  it('reúne páginas da família e recusa apresentar uma distribuição divergente', async () => {
    const pages: MovementPage[] = [
      { movements: [fee, expense], nextCursor: 'page-2', totals },
      { movements: [revenue], nextCursor: null, totals },
    ];
    const range = monthRange('2026-11')!;
    const seen: string[] = [];
    const overview = await loadMonthlyMovements(async (filters) => {
      seen.push(filters.cursor ?? 'first');
      expect(filters).toMatchObject({ from: range.from, to: range.to, status: 'posted' });
      return pages.shift()!;
    }, range);
    expect(seen).toEqual(['first', 'page-2']);
    expect(overview.totals).toEqual(totals);
    await expect(loadMonthlyMovements(async () => ({
      movements: [expense], nextCursor: null, totals,
    }), range)).rejects.toThrow('As movimentações mudaram');
  });
});
