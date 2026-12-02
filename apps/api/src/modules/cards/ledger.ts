import type { PoolClient } from 'pg';
import type { InvoiceLedger } from './settlement.ts';

/** Lê todos os dados das faturas solicitadas no snapshot e no escopo da transação. */
export async function readInvoiceLedgers(db: PoolClient, familyId: string, invoiceIds: readonly string[]) {
  type InvoiceRow<T> = T & { invoiceId: string };
  const ledgers = new Map(invoiceIds.map((id) => [id, {
    lines: [] as InvoiceLedger['lines'][number][],
    settlements: [] as InvoiceLedger['settlements'][number][],
    allocations: [] as NonNullable<InvoiceLedger['allocations']>[number][],
  }]));
  if (!ledgers.size) return ledgers;
  const values = [familyId, [...ledgers.keys()]];
  const { rows: lines } = await db.query<InvoiceRow<InvoiceLedger['lines'][number]>>(`
    SELECT i.id,i.fatura_id AS "invoiceId",
      CASE i.tipo WHEN 'parcela' THEN 'installment' WHEN 'juros' THEN 'interest' WHEN 'tarifa' THEN 'fee' END AS kind,
      COALESCE(r.valor_novo_centavos,i.valor_centavos)::text AS "amountCents",COALESCE(r.versao,0) AS version
    FROM public.itens_fatura_cartao AS i
    LEFT JOIN LATERAL (
      SELECT valor_novo_centavos,versao FROM public.revisoes_encargo_fatura_cartao
      WHERE familia_id=i.familia_id AND item_id=i.id ORDER BY versao DESC LIMIT 1
    ) AS r ON true
    WHERE i.familia_id=$1 AND i.fatura_id=ANY($2::uuid[]) ORDER BY i.tipo,i.id`, values);
  // AC-11: a fatura e o extrato refletem o mesmo estado auditável da evidência.
  const { rows: settlements } = await db.query<InvoiceRow<InvoiceLedger['settlements'][number]>>(`
    SELECT l.fatura_id AS "invoiceId",l.movimento_id AS id,l.valor_centavos::text AS "amountCents",
      m.status='reversed' AS reversed
    FROM public.liquidacoes_fatura_cartao AS l
    JOIN public.cash_movements AS m ON m.household_id=l.familia_id AND m.id=l.movimento_id
    WHERE l.familia_id=$1 AND l.fatura_id=ANY($2::uuid[]) ORDER BY m.date,l.movimento_id`, values);
  const { rows: allocations } = await db.query<InvoiceRow<NonNullable<InvoiceLedger['allocations']>[number]>>(`
    SELECT fatura_id AS "invoiceId",movimento_id AS "movementId",item_id AS "itemId",valor_centavos::text AS "amountCents"
    FROM public.alocacoes_liquidacao_cartao WHERE familia_id=$1 AND fatura_id=ANY($2::uuid[])`, values);

  for (const { invoiceId, ...line } of lines) ledgers.get(invoiceId)!.lines.push(line);
  for (const { invoiceId, ...payment } of settlements) ledgers.get(invoiceId)!.settlements.push(payment);
  for (const { invoiceId, ...allocation } of allocations) ledgers.get(invoiceId)!.allocations.push(allocation);
  return ledgers;
}

export async function readLedger(db: PoolClient, familyId: string, invoiceId: string): Promise<InvoiceLedger> {
  return (await readInvoiceLedgers(db, familyId, [invoiceId])).get(invoiceId)!;
}
