import { isMoneyCents } from '../../domain/money.ts';

interface InvoiceLine {
  id: string;
  kind: 'installment' | 'interest' | 'fee';
  amountCents: string;
}

interface ConfirmedPayment {
  id: string;
  amountCents: string;
}

interface InvoiceSettlement extends ConfirmedPayment {
  reversed: boolean;
}

export class SettlementConflict extends Error {}

export interface InvoiceLedger {
  /** Itens da revisão da fatura. Após liquidação, corrigir somente por revisão auditável. */
  lines: readonly InvoiceLine[];
  settlements: readonly InvoiceSettlement[];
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

/**
 * AC-10/11. Projeta a quitação pelas evidências ativas. A classificação por
 * item só ocorre quando o caixa confirmado cobre o total da fatura. Um
 * estorno retira a evidência do cálculo e reabre o saldo se houver diferença.
 */
export function projectInvoice(ledger: InvoiceLedger) {
  const contracted = sumCents(ledger.lines);
  const paid = sumCents(ledger.settlements.filter((settlement) => !settlement.reversed));
  if (paid > contracted) throw new Error('Liquidações excedem o valor da fatura.');
  const settled = paid === contracted;

  return {
    contractedCents: contracted.toString(),
    paidCents: paid.toString(),
    unallocatedCents: settled ? '0' : paid.toString(),
    outstandingCents: (contracted - paid).toString(),
    lines: ledger.lines.map((line) => ({ ...line, paidCents: settled ? line.amountCents : '0' })),
  };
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
