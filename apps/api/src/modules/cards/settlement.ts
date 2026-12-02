import { isMoneyCents } from '../../domain/money.ts';

interface InvoiceLine {
  id: string;
  kind: 'installment' | 'interest' | 'fee';
  amountCents: string;
  version?: number;
}

interface ConfirmedPayment {
  id: string;
  amountCents: string;
}

interface InvoiceSettlement extends ConfirmedPayment {
  reversed: boolean;
}

interface InvoiceAllocation {
  movementId: string;
  itemId: string;
  amountCents: string;
}

export class SettlementConflict extends Error {}

export interface InvoiceLedger {
  /** Itens da revisão da fatura. Após liquidação, corrigir somente por revisão auditável. */
  lines: readonly InvoiceLine[];
  settlements: readonly InvoiceSettlement[];
  allocations?: readonly InvoiceAllocation[];
}

/**
 * CAR-03 e AC-10. Porta vinculada a uma fatura da família autorizada.
 * O adaptador lê o estado sob bloqueio e grava na mesma transação. A promessa
 * só deve resolver após o commit. A evidência bancária confirmada precisa ser
 * validada e vinculada uma única vez por família, inclusive entre faturas.
 * As linhas de uma fatura liquidada devem conservar a revisão original sob esse
 * bloqueio. Encargos posteriores exigem nova revisão ou outro ciclo.
 */
export interface InvoiceLock {
  <T>(operation: (
    ledger: InvoiceLedger,
    record: (settlement: InvoiceSettlement) => Promise<void>,
  ) => Promise<T>): Promise<T>;
}

function sumCents(items: readonly ConfirmedPayment[]) {
  return items.reduce((total, item) => {
    if (!isMoneyCents(item.amountCents, true)) throw new Error('Valor de fatura inválido.');
    return total + BigInt(item.amountCents);
  }, 0n);
}

function allocationTotals(ledger: InvoiceLedger) {
  const lines = new Map(ledger.lines.map((line) => [line.id, line]));
  const settlements = new Map(ledger.settlements.map((settlement) => [settlement.id, settlement]));
  const byItem = new Map<string, bigint>();
  const byMovement = new Map<string, bigint>();
  let total = 0n;

  for (const allocation of ledger.allocations ?? []) {
    const payment = settlements.get(allocation.movementId);
    const item = lines.get(allocation.itemId);
    if (!payment || !item || !isMoneyCents(allocation.amountCents, true)) {
      throw new Error('Alocação da fatura inválida.');
    }
    if (payment.reversed) continue;

    const amount = BigInt(allocation.amountCents);
    const itemTotal = (byItem.get(item.id) ?? 0n) + amount;
    const movementTotal = (byMovement.get(payment.id) ?? 0n) + amount;
    if (itemTotal > BigInt(item.amountCents)) throw new SettlementConflict('A alocação excede o valor do item.');
    if (movementTotal > BigInt(payment.amountCents)) throw new SettlementConflict('A alocação excede o crédito do pagamento.');
    byItem.set(item.id, itemTotal);
    byMovement.set(payment.id, movementTotal);
    total += amount;
  }
  return { byItem, total };
}

/** CAR-03: verifica o crédito e o valor do item no mesmo estado bloqueado da fatura. */
export function validateAllocation(ledger: InvoiceLedger, allocation: InvoiceAllocation) {
  if (ledger.settlements.find((settlement) => settlement.id === allocation.movementId)?.reversed) {
    throw new SettlementConflict('O pagamento foi estornado.');
  }
  allocationTotals({ ...ledger, allocations: [...(ledger.allocations ?? []), allocation] });
}

/**
 * AC-10/11. Projeta a quitação pelas evidências ativas. No pagamento parcial,
 * só classifica alocações explícitas. O estorno retira a evidência de caixa e suas
 * alocações da projeção, preservando a trilha registrada.
 */
export function projectInvoice(ledger: InvoiceLedger) {
  const contracted = sumCents(ledger.lines);
  const paid = sumCents(ledger.settlements.filter((settlement) => !settlement.reversed));
  if (paid > contracted) throw new Error('Liquidações excedem o valor da fatura.');
  const settled = paid === contracted;
  const allocations = allocationTotals(ledger);

  return {
    contractedCents: contracted.toString(),
    paidCents: paid.toString(),
    unallocatedCents: settled ? '0' : (paid - allocations.total).toString(),
    outstandingCents: (contracted - paid).toString(),
    lines: ledger.lines.map((line) => ({
      ...line, paidCents: settled ? line.amountCents : (allocations.byItem.get(line.id) ?? 0n).toString(),
    })),
  };
}

export interface CardPaymentBreakdown {
  installmentCents: string;
  interestCents: string;
  feeCents: string;
  unallocatedCents: string;
}

/** AC-10/11. Classifica evidências ativas sem criar novas linhas de caixa. */
export function projectPaymentBreakdowns(ledger: InvoiceLedger) {
  const invoice = projectInvoice(ledger);
  const kinds = ['installment', 'interest', 'fee'] as const;
  const lines = new Map(ledger.lines.map((line) => [line.id, line]));
  const remaining = { installment: 0n, interest: 0n, fee: 0n };
  for (const line of ledger.lines) remaining[line.kind] += BigInt(line.amountCents);

  const active = new Map(ledger.settlements.filter((payment) => !payment.reversed).map((payment) =>
    [payment.id, { installment: 0n, interest: 0n, fee: 0n, unallocated: BigInt(payment.amountCents) }]));
  for (const allocation of ledger.allocations ?? []) {
    const payment = active.get(allocation.movementId);
    if (!payment) continue;
    const { kind } = lines.get(allocation.itemId)!;
    const amount = BigInt(allocation.amountCents);
    payment[kind] += amount;
    payment.unallocated -= amount;
    remaining[kind] -= amount;
  }

  if (invoice.outstandingCents === '0') {
    // Na quitação, distribui o restante na ordem estável das evidências do extrato.
    // O rateio é uma classificação de caixa, sem gravar uma nova alocação por item.
    for (const payment of active.values()) {
      for (const kind of kinds) {
        const amount = payment.unallocated < remaining[kind] ? payment.unallocated : remaining[kind];
        payment[kind] += amount;
        payment.unallocated -= amount;
        remaining[kind] -= amount;
      }
    }
  }

  const breakdowns = new Map<string, CardPaymentBreakdown>();
  for (const [id, payment] of active) {
    breakdowns.set(id, {
      installmentCents: payment.installment.toString(), interestCents: payment.interest.toString(),
      feeCents: payment.fee.toString(), unallocatedCents: payment.unallocated.toString(),
    });
  }
  return breakdowns;
}

/** Registra a evidência de pagamento sem criar outro movimento de caixa. */
export async function settleInvoice(lock: InvoiceLock, payment: ConfirmedPayment) {
  if (!payment.id.trim() || !isMoneyCents(payment.amountCents, true)) {
    throw new Error('Movimento confirmado ou valor de liquidação inválido.');
  }
  return lock(async (ledger, record) => {
    const existing = ledger.settlements.find((settlement) => settlement.id === payment.id);
    if (existing) {
      if (existing.amountCents !== payment.amountCents) throw new SettlementConflict('Movimento já registrado com outro valor.');
      return existing;
    }
    const balance = projectInvoice(ledger).outstandingCents;
    if (BigInt(payment.amountCents) > BigInt(balance)) {
      throw new SettlementConflict('Pagamento excede o saldo a liquidar da fatura.');
    }
    const settlement = { id: payment.id, amountCents: payment.amountCents, reversed: false };
    await record(settlement);
    return settlement;
  });
}
