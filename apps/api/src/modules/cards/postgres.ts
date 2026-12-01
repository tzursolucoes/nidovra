import type { Pool, PoolClient } from 'pg';
import { isCalendarDate, scheduleInstallments } from '../../domain/installments.ts';
import { isMoneyCents } from '../../domain/money.ts';
import { FinanceError, type FinanceScope } from '../finance/contracts.ts';
import { uuid } from '../finance/input.ts';
import { withFinanceTransaction } from '../finance/postgres.ts';
import { projectInvoice, settleInvoice, SettlementConflict, type InvoiceLedger } from './settlement.ts';

function missing(resource: string): never {
  throw new FinanceError(404, 'RESOURCE_NOT_FOUND', `${resource} indisponível nesta família.`);
}

function invalid(message: string): never {
  throw new FinanceError(422, 'INVALID_INPUT', message);
}

function conflict(message: string): never {
  throw new FinanceError(409, 'CARD_CONFLICT', message);
}

function name(value: string, limit: number, label: string) {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed || [...trimmed].length > limit || trimmed.includes('\0')) invalid(`Confira o campo ${label}.`);
  return trimmed;
}

function cycleDay(value: number) {
  return Number.isInteger(value) && value >= 1 && value <= 31;
}

async function requireCard(db: PoolClient, familyId: string, cardId: string) {
  const { rowCount } = await db.query(
    'SELECT 1 FROM public.cartoes WHERE familia_id=$1 AND id=$2', [familyId, cardId],
  );
  if (!rowCount) missing('Cartão');
}

async function requireInvoice(db: PoolClient, familyId: string, invoiceId: string) {
  const { rows: [invoice] } = await db.query<{ cartao_id: string }>(
    'SELECT cartao_id FROM public.faturas_cartao WHERE familia_id=$1 AND id=$2', [familyId, invoiceId],
  );
  if (!invoice) missing('Fatura');
  return invoice;
}

async function requireOpenRevision(db: PoolClient, familyId: string, invoiceId: string) {
  const { rowCount } = await db.query(
    'SELECT 1 FROM public.liquidacoes_fatura_cartao WHERE familia_id=$1 AND fatura_id=$2 LIMIT 1',
    [familyId, invoiceId],
  );
  if (rowCount) conflict('A fatura já tem pagamento registrado. A inclusão de itens exige revisão auditável.');
}

async function readLedger(db: PoolClient, familyId: string, invoiceId: string): Promise<InvoiceLedger> {
  const values = [familyId, invoiceId];
  const { rows: lines } = await db.query<InvoiceLedger['lines'][number]>(`
    SELECT id,
      CASE tipo WHEN 'parcela' THEN 'installment' WHEN 'juros' THEN 'interest' WHEN 'tarifa' THEN 'fee' END AS kind,
      valor_centavos::text AS "amountCents"
    FROM public.itens_fatura_cartao
    WHERE familia_id=$1 AND fatura_id=$2 ORDER BY tipo,id`, values);
  // AC-11: o extrato conserva o estorno auditável. A fatura reflete esse fato na mesma leitura.
  const { rows: settlements } = await db.query<InvoiceLedger['settlements'][number]>(`
    SELECT l.movimento_id AS id,l.valor_centavos::text AS "amountCents",m.status='reversed' AS reversed
    FROM public.liquidacoes_fatura_cartao AS l
    JOIN public.cash_movements AS m ON m.household_id=l.familia_id AND m.id=l.movimento_id
    WHERE l.familia_id=$1 AND l.fatura_id=$2`, values);
  return { lines, settlements };
}

export function createPostgresCardsStore(pool: Pool) {
  return {
    async createCard(scope: FinanceScope, input: {
      name: string; payerAccountId?: string; closingDay: number; dueDay: number; limitCents?: string;
    }) {
      const cardName = name(input.name, 120, 'nome do cartão');
      const payerId = input.payerAccountId === undefined ? null : uuid(input.payerAccountId, 'conta pagadora');
      if (!cycleDay(input.closingDay) || !cycleDay(input.dueDay)) invalid('Informe dias de fechamento e vencimento válidos.');
      if (input.limitCents !== undefined && (!isMoneyCents(input.limitCents) || BigInt(input.limitCents) < 0n)) {
        invalid('Confira o limite informado.');
      }
      return withFinanceTransaction(pool, scope, true, async (db) => {
        const familyId = scope.householdId;
        if (payerId) {
          const { rows: [payer] } = await db.query<{ archived_at: Date | null }>(
            'SELECT archived_at FROM public.accounts WHERE household_id=$1 AND id=$2', [familyId, payerId],
          );
          if (!payer) missing('Conta pagadora');
          if (payer.archived_at) conflict('A conta pagadora está arquivada.');
        }
        const { rows: [card] } = await db.query<{ id: string }>(`
          INSERT INTO public.cartoes (familia_id,nome,conta_pagadora_id,dia_fechamento,dia_vencimento,limite_centavos)
          VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [familyId, cardName, payerId, input.closingDay, input.dueDay, input.limitCents ?? null]);
        return card!;
      });
    },

    async createInvoice(scope: FinanceScope, input: {
      cardId: string; opensOn: string; closesOn: string; dueOn: string;
    }) {
      const cardId = uuid(input.cardId, 'cartão');
      if (!isCalendarDate(input.opensOn) || !isCalendarDate(input.closesOn) ||
          !isCalendarDate(input.dueOn) || input.opensOn > input.closesOn || input.closesOn > input.dueOn) {
        invalid('Informe datas válidas e ordenadas de abertura, fechamento e vencimento.');
      }
      return withFinanceTransaction(pool, scope, true, async (db) => {
        const familyId = scope.householdId;
        await requireCard(db, familyId, cardId);
        const { rowCount } = await db.query(`
          SELECT 1 FROM public.faturas_cartao
          WHERE familia_id=$1 AND cartao_id=$2 AND fechamento >= $3::date AND abertura <= $4::date LIMIT 1`,
        [familyId, cardId, input.opensOn, input.closesOn]);
        if (rowCount) conflict('Já existe fatura do cartão neste ciclo.');
        const { rows: [invoice] } = await db.query<{ id: string }>(`
          INSERT INTO public.faturas_cartao (familia_id,cartao_id,abertura,fechamento,vencimento)
          VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [familyId, cardId, input.opensOn, input.closesOn, input.dueOn]);
        return invoice!;
      });
    },

    async createPurchase(scope: FinanceScope, input: {
      cardId: string; description: string; date: string; amountCents: string;
      dueDates: readonly string[]; installmentAmounts?: readonly string[];
    }) {
      const cardId = uuid(input.cardId, 'cartão');
      const description = name(input.description, 240, 'descrição da compra');
      if (!isCalendarDate(input.date)) invalid('Informe uma data de compra válida.');
      const schedule = (() => {
        try {
          return scheduleInstallments(input.amountCents, input.dueDates, input.installmentAmounts);
        } catch (error) {
          return invalid(error instanceof Error ? error.message : 'Confira a agenda da compra.');
        }
      })();
      return withFinanceTransaction(pool, scope, true, async (db) => {
        const familyId = scope.householdId;
        await requireCard(db, familyId, cardId);
        const { rows: [purchase] } = await db.query<{ id: string }>(`
          INSERT INTO public.compras_cartao (familia_id,cartao_id,descricao,data_compra,valor_centavos)
          VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [familyId, cardId, description, input.date, input.amountCents]);
        const { rows: installments } = await db.query<{ id: string; numero: number }>(`
          INSERT INTO public.parcelas_cartao (familia_id,cartao_id,compra_id,numero,vencimento,valor_centavos)
          SELECT $1::uuid,$2::uuid,$3::uuid,numero,vencimento,valor_centavos
          FROM unnest($4::integer[],$5::date[],$6::bigint[]) AS agenda(numero,vencimento,valor_centavos)
          RETURNING id,numero`,
        [familyId, cardId, purchase!.id, schedule.map(({ number }) => number),
          schedule.map(({ dueOn }) => dueOn), schedule.map(({ amountCents }) => amountCents)]);
        return { id: purchase!.id, installmentIds: installments.sort((a, b) => a.numero - b.numero).map(({ id }) => id) };
      });
    },

    async attachInstallment(scope: FinanceScope, invoiceId: string, installmentId: string) {
      const invoiceKey = uuid(invoiceId, 'fatura');
      const installmentKey = uuid(installmentId, 'parcela');
      return withFinanceTransaction(pool, scope, true, async (db) => {
        const familyId = scope.householdId;
        const invoice = await requireInvoice(db, familyId, invoiceKey);
        const { rows: [installment] } = await db.query<{ cartao_id: string; valor_centavos: string }>(`
          SELECT cartao_id,valor_centavos::text FROM public.parcelas_cartao WHERE familia_id=$1 AND id=$2`,
        [familyId, installmentKey]);
        if (!installment) missing('Parcela');
        if (installment.cartao_id !== invoice.cartao_id) conflict('A parcela pertence a outro cartão.');
        await requireOpenRevision(db, familyId, invoiceKey);
        const { rows: [line] } = await db.query<{ id: string }>(`
          INSERT INTO public.itens_fatura_cartao (familia_id,cartao_id,fatura_id,parcela_id,tipo,valor_centavos)
          VALUES ($1,$2,$3,$4,'parcela',$5) RETURNING id`,
        [familyId, invoice.cartao_id, invoiceKey, installmentKey, installment.valor_centavos]);
        return line!;
      });
    },

    async addCharge(scope: FinanceScope, invoiceId: string, input: { kind: 'interest' | 'fee'; amountCents: string }) {
      const invoiceKey = uuid(invoiceId, 'fatura');
      if (!isMoneyCents(input.amountCents, true) || (input.kind !== 'interest' && input.kind !== 'fee')) {
        invalid('Confira o tipo e o valor do encargo.');
      }
      return withFinanceTransaction(pool, scope, true, async (db) => {
        const familyId = scope.householdId;
        const invoice = await requireInvoice(db, familyId, invoiceKey);
        await requireOpenRevision(db, familyId, invoiceKey);
        const { rows: [line] } = await db.query<{ id: string }>(`
          INSERT INTO public.itens_fatura_cartao (familia_id,cartao_id,fatura_id,tipo,valor_centavos)
          VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [familyId, invoice.cartao_id, invoiceKey, input.kind === 'interest' ? 'juros' : 'tarifa', input.amountCents]);
        return line!;
      });
    },

    async settle(scope: FinanceScope, invoiceId: string, movementId: string) {
      const invoiceKey = uuid(invoiceId, 'fatura');
      const movementKey = uuid(movementId, 'movimento');
      return withFinanceTransaction(pool, scope, true, async (db) => {
        const familyId = scope.householdId;
        await requireInvoice(db, familyId, invoiceKey);
        const { rows: [movement] } = await db.query<{
          kind: string; direction: string; status: string; amountCents: string; linkedInvoice: string | null;
        }>(`
          SELECT m.kind,m.direction,m.status,m.amount_cents::text AS "amountCents",l.fatura_id AS "linkedInvoice"
          FROM public.cash_movements AS m
          LEFT JOIN public.liquidacoes_fatura_cartao AS l ON l.familia_id=m.household_id AND l.movimento_id=m.id
          WHERE m.household_id=$1 AND m.id=$2`, [familyId, movementKey]);
        if (!movement) missing('Movimento de caixa');
        if (movement.linkedInvoice && movement.linkedInvoice !== invoiceKey) {
          conflict('O movimento de caixa já está vinculado a outra fatura.');
        }
        if (movement.kind !== 'expense' || movement.direction !== 'out' ||
            (!movement.linkedInvoice && movement.status !== 'posted')) {
          conflict('O pagamento precisa ser comprovado por uma saída de caixa efetivada.');
        }
        const ledger = await readLedger(db, familyId, invoiceKey);
        try {
          // AC-10: a transação já tem a trava familiar. Vincular a evidência não cria outro caixa.
          return await settleInvoice((apply) => apply(ledger, async (settlement) => {
            await db.query(`
              INSERT INTO public.liquidacoes_fatura_cartao (familia_id,fatura_id,movimento_id,valor_centavos)
              VALUES ($1,$2,$3,$4)`, [familyId, invoiceKey, settlement.id, settlement.amountCents]);
          }), { id: movementKey, amountCents: movement.amountCents });
        } catch (error) {
          if (error instanceof SettlementConflict) conflict(error.message);
          throw error;
        }
      });
    },

    async invoice(scope: FinanceScope, invoiceId: string) {
      const invoiceKey = uuid(invoiceId, 'fatura');
      return withFinanceTransaction(pool, scope, false, async (db) => {
        await requireInvoice(db, scope.householdId, invoiceKey);
        return projectInvoice(await readLedger(db, scope.householdId, invoiceKey));
      });
    },
  };
}
