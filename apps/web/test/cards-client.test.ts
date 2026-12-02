import { describe, expect, it, vi } from 'vitest';
import { createCardsClient } from '../src/features/cards/cards-client';
import { purchaseSchedule, eligibleCardMovements } from '../src/features/cards/card-forms';
import type { Movement } from '../src/features/transactions/finance-client';

describe('cliente e regras de entrada de cartões', () => {
  it('envia histórico e revisão no escopo familiar sem perder a chave após falha ambígua', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ revisions: [], nextCursor: null }))
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ id: 'revisão' }));
    const api = createCardsClient('família', fetcher);
    await api.revisions('compra', 'parcela', '50');
    const input = { action: 'cancel', confirmed: true, expectedVersion: 0, reason: 'Acordo', evidenceReference: 'P-100' } as const;
    await expect(api.reviseInstallment('compra', 'parcela', input)).rejects.toMatchObject({ status: 503 });
    await api.reviseInstallment('compra', 'parcela', input);
    expect(fetcher.mock.calls[0]?.[0]).toBe('/api/v1/purchases/compra/installments/parcela/revisions?cursor=50');
    const headers = fetcher.mock.calls.map(([, init]) => new Headers(init?.headers));
    expect(headers[0]?.get('X-Household-Id')).toBe('família');
    expect(headers[1]?.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
    expect(headers[2]?.get('Idempotency-Key')).toBe(headers[1]?.get('Idempotency-Key'));
    expect(fetcher.mock.calls[2]?.[1]?.body).toBe(JSON.stringify(input));
  });

  it('exige confirmação de parcelas iguais ou valores desiguais que fechem o total de centavos', () => {
    const installments = [{ dueOn: '2026-12-20', amount: '4,01' }, { dueOn: '2027-01-20', amount: '6,00' }];
    expect(purchaseSchedule('10,01', installments, 'explicit', '2026-12-01')).toEqual({
      amountCents: '1001', dueDates: ['2026-12-20', '2027-01-20'], installmentAmounts: ['401', '600'],
    });
    expect(purchaseSchedule('10,02', installments, 'explicit', '2026-12-01')).toBeNull();
    expect(purchaseSchedule('10,01', installments, '', '2026-12-01')).toBeNull();
    expect(purchaseSchedule('10,01', installments, 'equal', '2026-12-01')).toMatchObject({ equalInstallments: true });
    expect(purchaseSchedule('10,01', installments.toReversed(), 'equal', '2026-12-01')).toBeNull();
  });

  it('oferece apenas saídas efetivadas e diferencia novo pagamento de crédito já vinculado', () => {
    const base: Movement = { id: 'novo', accountId: 'conta', categoryId: null, direction: 'out', kind: 'expense',
      amountCents: '100', date: '2026-12-02', description: 'Pagamento', note: null, status: 'posted', version: 1 };
    const movements = [base,
      { ...base, id: 'estornado', status: 'reversed' as const },
      { ...base, id: 'tarifa', kind: 'fee' as const },
      { ...base, id: 'outra', cardInvoiceId: 'outra' },
      { ...base, id: 'alocável', cardInvoiceId: 'fatura', cardPayment: { installmentCents: '0', interestCents: '0', feeCents: '0', unallocatedCents: '100' } },
    ];
    expect(eligibleCardMovements(movements, 'fatura', '100', 'settle').map(item => item.id)).toEqual(['novo']);
    expect(eligibleCardMovements(movements, 'fatura', '99', 'settle')).toEqual([]);
    expect(eligibleCardMovements(movements, 'fatura', '0', 'allocate').map(item => item.id)).toEqual(['alocável']);
  });
});
