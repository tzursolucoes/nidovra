import { describe, expect, it } from 'vitest';
import { scheduleInstallments, firstEligibleCycle } from '../src/domain/installments.ts';
import { projectInvoice, settleInvoice, type InvoiceLedger, type InvoiceLock } from '../src/modules/cards/settlement.ts';

const cycles = [
  { id: 'dezembro', opensOn: '2026-11-09', closesOn: '2026-12-08', dueOn: '2026-12-15' },
  { id: 'janeiro', opensOn: '2026-12-09', closesOn: '2027-01-08', dueOn: '2027-01-15' },
];
const firstDueDates = ['2026-12-15', '2027-01-15', '2027-02-15', '2027-03-15', '2027-04-15', '2027-05-15'];

function fixture(): { lock: InvoiceLock; read: () => InvoiceLedger; reverse: (id: string) => void } {
  const settlements: InvoiceLedger['settlements'][number][] = [];
  const ledger: InvoiceLedger = {
    lines: [
      { id: 'parcela-1', kind: 'installment', amountCents: '40000' },
      { id: 'juros', kind: 'interest', amountCents: '125' },
      { id: 'tarifa', kind: 'fee', amountCents: '75' },
    ],
    settlements,
  };
  let tail: Promise<unknown> = Promise.resolve();
  const lock: InvoiceLock = (operation) => {
    const transaction = tail.then(() => operation(structuredClone(ledger), async (payment) => {
      settlements.push(payment);
    }));
    tail = transaction.catch(() => undefined);
    return transaction;
  };
  return {
    lock,
    read: () => structuredClone(ledger),
    reverse: (id) => {
      const payment = ledger.settlements.find((item) => item.id === id);
      if (payment) payment.reversed = true;
    },
  };
}

describe('agenda contratada do cartão', () => {
  it('representa uma compra de R$ 2.400 em seis parcelas de R$ 400 com vencimentos informados', () => {
    expect(scheduleInstallments('240000', firstDueDates)).toEqual(firstDueDates.map((dueOn, index) => ({
      number: index + 1, dueOn, amountCents: '40000',
    })));
  });

  it('preserva parcelas desiguais e rejeita divergência de um centavo e agenda sem evidência', () => {
    const dueDates = firstDueDates.slice(0, 2);
    expect(scheduleInstallments('10001', dueDates, ['2500', '7501']).map((item) => item.amountCents))
      .toEqual(['2500', '7501']);
    expect(() => scheduleInstallments('10001', dueDates, ['2500', '7500'])).toThrow();
    expect(() => scheduleInstallments('10001', [])).toThrow();
    expect(() => scheduleInstallments('10001', ['2027-02-30'])).toThrow();
    expect(() => scheduleInstallments('10001', [...dueDates].reverse())).toThrow();
    expect(scheduleInstallments('10001', dueDates).map((item) => item.amountCents)).toEqual(['5001', '5000']);
  });

  it('usa a data de fechamento informada, incluindo a própria data, e deixa sem ciclo quando faltar calendário', () => {
    expect(firstEligibleCycle('2026-12-08', cycles)?.id).toBe('dezembro');
    expect(firstEligibleCycle('2026-12-09', cycles)?.id).toBe('janeiro');
    expect(firstEligibleCycle('2026-11-08', cycles)).toBeNull();
    expect(firstEligibleCycle('2027-01-09', cycles)).toBeNull();
    expect(() => firstEligibleCycle('2026-12-08', [cycles[0]!, { ...cycles[1]!, opensOn: '2026-12-08' }]))
      .toThrow('Ciclos de fatura sobrepostos');
  });
});

describe('liquidação canônica de faturas', () => {
  it('mantém parcial como crédito não alocado e separa juros e tarifas da parcela', async () => {
    const { lock, read } = fixture();
    await settleInvoice(lock, { id: 'movimento-1', amountCents: '10000' });
    expect(projectInvoice(read())).toMatchObject({
      contractedCents: '40200', paidCents: '10000', unallocatedCents: '10000', outstandingCents: '30200',
      lines: [{ kind: 'installment', paidCents: '0' }, { kind: 'interest', paidCents: '0' }, { kind: 'fee', paidCents: '0' }],
    });
    await settleInvoice(lock, { id: 'movimento-2', amountCents: '30200' });
    expect(projectInvoice(read())).toMatchObject({
      paidCents: '40200', unallocatedCents: '0', outstandingCents: '0',
      lines: [{ paidCents: '40000' }, { paidCents: '125' }, { paidCents: '75' }],
    });
  });

  it('reabre os valores após estorno do pagamento que completava a fatura', async () => {
    const { lock, read, reverse } = fixture();
    await settleInvoice(lock, { id: 'movimento-1', amountCents: '10000' });
    await settleInvoice(lock, { id: 'movimento-2', amountCents: '30200' });
    reverse('movimento-2');
    expect(projectInvoice(read())).toMatchObject({
      paidCents: '10000', unallocatedCents: '10000', outstandingCents: '30200',
      lines: [{ paidCents: '0' }, { paidCents: '0' }, { paidCents: '0' }],
    });
    await expect(settleInvoice(lock, { id: 'movimento-2', amountCents: '30200' }))
      .resolves.toMatchObject({ reversed: true });
    expect(projectInvoice(read()).outstandingCents).toBe('30200');
  });

  it('tem uma única liquidação sob concorrência e aceita apenas a repetição do mesmo fato', async () => {
    const { lock, read } = fixture();
    const first = { id: 'movimento-1', amountCents: '40200' };
    const results = await Promise.allSettled([
      settleInvoice(lock, first),
      settleInvoice(lock, first),
      settleInvoice(lock, { id: 'movimento-2', amountCents: '40200' }),
    ]);
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled', 'rejected']);
    expect(read().settlements).toHaveLength(1);
    expect(projectInvoice(read()).paidCents).toBe('40200');
    await expect(settleInvoice(lock, { ...first, amountCents: '40000' })).rejects.toThrow();
  });
});
