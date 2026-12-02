import type { Pool, PoolClient } from 'pg';
import { isCalendarDate, scheduleInstallments } from '../../domain/installments.ts';
import { isMoneyCents } from '../../domain/money.ts';
import { FinanceError, type FinanceScope } from '../finance/contracts.ts';
import { uuid } from '../finance/input.ts';
import { withCommandReceipt, withFinanceTransaction } from '../finance/postgres.ts';
import { projectInvoice, settleInvoice, SettlementConflict, validateAllocation } from './settlement.ts';
import { readInvoiceLedgers, readLedger } from './ledger.ts';
import { currentDueDate, currentRevisionJoin, parseInstallmentRevision, readInstallmentSchedule, revisionColumns,
  type InstallmentRevision, type InstallmentRevisionInput } from './schedule-revisions.ts';

const pageSize = 50;

function cursorPage<T extends { id: string }>(rows: T[]) {
  const items = rows.slice(0, pageSize);
  return { items, nextCursor: rows.length > pageSize ? items.at(-1)!.id : null };
}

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

export function createPostgresCardsStore(pool: Pool) {
  function write<T extends object>(scope: FinanceScope, key: string | undefined, type: string, payload: object,
    operation: (db: PoolClient) => Promise<T>) {
    return withFinanceTransaction(pool, scope, true, (db) => key === undefined
      ? operation(db)
      : withCommandReceipt(db, scope, key, { type, payload }, () => operation(db)));
  }

  return {
    cards(scope: FinanceScope, cursor?: string) {
      return withFinanceTransaction(pool, scope, false, async (db) => {
        const { rows } = await db.query<{ id: string; name: string; payerAccountId: string | null;
          closingDay: number; dueDay: number; limitCents: string | null }>(`
          SELECT id,nome AS name,conta_pagadora_id AS "payerAccountId",dia_fechamento AS "closingDay",
            dia_vencimento AS "dueDay",limite_centavos::text AS "limitCents"
          FROM public.cartoes WHERE familia_id=$1 AND ($2::uuid IS NULL OR id>$2)
          ORDER BY id LIMIT ${pageSize + 1}`, [scope.householdId, cursor ?? null]);
        const { items, nextCursor } = cursorPage(rows);
        return { cards: items, nextCursor };
      });
    },

    purchases(scope: FinanceScope, cursor?: string, cardId?: string) {
      return withFinanceTransaction(pool, scope, false, async (db) => {
        const familyId = scope.householdId;
        if (cardId) await requireCard(db, familyId, cardId);
        const { rows } = await db.query<{ id: string; cardId: string; description: string; date: string;
          amountCents: string; currentAmountCents: string; installments: {
            id: string; number: number; dueOn: string; amountCents: string; currentDueOn: string | null;
            currentAmountCents: string; version: number; scheduleStatus: 'scheduled' | 'cancelled'; invoiceId: string | null;
          }[] }>(`
          SELECT c.id,c.cartao_id AS "cardId",c.descricao AS description,to_char(c.data_compra,'YYYY-MM-DD') AS date,
            c.valor_centavos::text AS "amountCents",agenda."currentAmountCents",agenda.installments
          FROM public.compras_cartao AS c
          CROSS JOIN LATERAL (
            SELECT coalesce(sum(v.centavos),0)::text AS "currentAmountCents",
              jsonb_agg(jsonb_build_object('id',p.id,'number',p.numero,
                'dueOn',to_char(p.vencimento,'YYYY-MM-DD'),'amountCents',p.valor_centavos::text,
                'currentDueOn',to_char(${currentDueDate},'YYYY-MM-DD'),'currentAmountCents',v.centavos::text,
                'version',coalesce(r.versao,0),'scheduleStatus',v.estado,'invoiceId',item.fatura_id)
                ORDER BY p.numero) AS installments
            FROM public.parcelas_cartao AS p
            ${currentRevisionJoin}
            LEFT JOIN public.itens_fatura_cartao AS item ON item.familia_id=p.familia_id AND item.parcela_id=p.id
            CROSS JOIN LATERAL (SELECT
              CASE WHEN r.acao='cancelamento' THEN 0 ELSE p.valor_centavos END AS centavos,
              CASE WHEN r.acao='cancelamento' THEN 'cancelled' ELSE 'scheduled' END AS estado
            ) AS v
            WHERE p.familia_id=c.familia_id AND p.compra_id=c.id
          ) AS agenda
          WHERE c.familia_id=$1 AND ($2::uuid IS NULL OR c.id>$2) AND ($3::uuid IS NULL OR c.cartao_id=$3)
          ORDER BY c.id LIMIT ${pageSize + 1}`, [familyId, cursor ?? null, cardId ?? null]);
        const { items, nextCursor } = cursorPage(rows);
        return { purchases: items, nextCursor };
      });
    },

    installmentRevisions(scope: FinanceScope, purchaseId: string, installmentId: string, cursor = 0) {
      const purchaseKey = uuid(purchaseId, 'compra');
      const installmentKey = uuid(installmentId, 'parcela');
      return withFinanceTransaction(pool, scope, false, async (db) => {
        const familyId = scope.householdId;
        if (!await readInstallmentSchedule(db, familyId, purchaseKey, installmentKey)) missing('Parcela');
        const { rows } = await db.query<InstallmentRevision>(`
          SELECT ${revisionColumns} FROM public.revisoes_parcela_cartao
          WHERE familia_id=$1 AND compra_id=$2 AND parcela_id=$3 AND versao>$4
          ORDER BY versao LIMIT ${pageSize + 1}`, [familyId, purchaseKey, installmentKey, cursor]);
        const revisions = rows.slice(0, pageSize);
        return { revisions, nextCursor: rows.length > pageSize ? String(revisions.at(-1)!.version) : null };
      });
    },

    reviseInstallment(scope: FinanceScope, purchaseId: string, installmentId: string, input: InstallmentRevisionInput, key: string) {
      const purchaseKey = uuid(purchaseId, 'compra');
      const installmentKey = uuid(installmentId, 'parcela');
      const revision = parseInstallmentRevision(input);
      const receiptKey = uuid(key, 'chave de idempotência');
      return write(scope, receiptKey, 'reviseCardInstallment', { purchaseKey, installmentKey, revision }, async (db) => {
        const familyId = scope.householdId;
        const installment = await readInstallmentSchedule(db, familyId, purchaseKey, installmentKey);
        if (!installment) missing('Parcela');
        if (installment.version !== revision.expectedVersion) {
          throw new FinanceError(409, 'VERSION_CONFLICT', 'A agenda mudou. Consulte a versão vigente da parcela.');
        }
        if (installment.attached) conflict('A parcela já vinculada a uma fatura exige revisão da fatura.');
        if (installment.currentDueOn === null) conflict('A parcela já está cancelada.');
        const dueOn = revision.action === 'anticipate' ? revision.dueOn : null;
        if (dueOn !== null && (dueOn < installment.purchaseDate || dueOn >= installment.currentDueOn)) {
          invalid('Informe uma data de antecipação a partir da compra e anterior ao vencimento vigente.');
        }
        const { rows: [result] } = await db.query<InstallmentRevision>(`
          INSERT INTO public.revisoes_parcela_cartao
            (familia_id,compra_id,parcela_id,acao,versao,vencimento_anterior,vencimento_novo,motivo,referencia_evidencia,registrado_por)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING ${revisionColumns}`, [
          familyId, purchaseKey, installmentKey, dueOn === null ? 'cancelamento' : 'antecipacao', installment.version + 1,
          installment.currentDueOn, dueOn, revision.reason, revision.evidenceReference, scope.actorId,
        ]);
        return result!;
      });
    },

    invoices(scope: FinanceScope, cardId: string, cursor?: string) {
      return withFinanceTransaction(pool, scope, false, async (db) => {
        const familyId = scope.householdId;
        await requireCard(db, familyId, cardId);
        const { rows } = await db.query<{ id: string; opensOn: string; closesOn: string; dueOn: string }>(`
          SELECT id,to_char(abertura,'YYYY-MM-DD') AS "opensOn",to_char(fechamento,'YYYY-MM-DD') AS "closesOn",
            to_char(vencimento,'YYYY-MM-DD') AS "dueOn"
          FROM public.faturas_cartao
          WHERE familia_id=$1 AND cartao_id=$2 AND ($3::uuid IS NULL OR id>$3)
          ORDER BY id LIMIT ${pageSize + 1}`, [familyId, cardId, cursor ?? null]);
        const { items, nextCursor } = cursorPage(rows);
        const ledgers = await readInvoiceLedgers(db, familyId, items.map(({ id }) => id));
        const invoices = items.map((item) => {
          const { contractedCents, paidCents, unallocatedCents, outstandingCents } = projectInvoice(ledgers.get(item.id)!);
          return { ...item, contractedCents, paidCents, unallocatedCents, outstandingCents };
        });
        return { invoices, nextCursor };
      });
    },

    async createCard(scope: FinanceScope, input: {
      name: string; payerAccountId?: string; closingDay: number; dueDay: number; limitCents?: string;
    }, key?: string) {
      const cardName = name(input.name, 120, 'nome do cartão');
      const payerId = input.payerAccountId === undefined ? null : uuid(input.payerAccountId, 'conta pagadora');
      if (!cycleDay(input.closingDay) || !cycleDay(input.dueDay)) invalid('Informe dias de fechamento e vencimento válidos.');
      if (input.limitCents !== undefined && (!isMoneyCents(input.limitCents) || BigInt(input.limitCents) < 0n)) {
        invalid('Confira o limite informado.');
      }
      return write(scope, key, 'createCard', input, async (db) => {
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
    }, key?: string) {
      const cardId = uuid(input.cardId, 'cartão');
      if (!isCalendarDate(input.opensOn) || !isCalendarDate(input.closesOn) ||
          !isCalendarDate(input.dueOn) || input.opensOn > input.closesOn || input.closesOn > input.dueOn) {
        invalid('Informe datas válidas e ordenadas de abertura, fechamento e vencimento.');
      }
      return write(scope, key, 'createCardInvoice', input, async (db) => {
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
    }, key?: string) {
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
      return write(scope, key, 'createCardPurchase', input, async (db) => {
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

    async attachInstallment(scope: FinanceScope, invoiceId: string, installmentId: string, key?: string) {
      const invoiceKey = uuid(invoiceId, 'fatura');
      const installmentKey = uuid(installmentId, 'parcela');
      return write(scope, key, 'attachCardInstallment', { invoiceKey, installmentKey }, async (db) => {
        const familyId = scope.householdId;
        const invoice = await requireInvoice(db, familyId, invoiceKey);
        const { rows: [installment] } = await db.query<{ cartao_id: string; valor_centavos: string; cancelled: boolean }>(`
          SELECT p.cartao_id,p.valor_centavos::text,EXISTS (
            SELECT 1 FROM public.revisoes_parcela_cartao WHERE familia_id=p.familia_id AND parcela_id=p.id AND acao='cancelamento'
          ) AS cancelled FROM public.parcelas_cartao AS p WHERE p.familia_id=$1 AND p.id=$2`,
        [familyId, installmentKey]);
        if (!installment) missing('Parcela');
        if (installment.cartao_id !== invoice.cartao_id) conflict('A parcela pertence a outro cartão.');
        if (installment.cancelled) conflict('Uma parcela cancelada não pode ser vinculada à fatura.');
        await requireOpenRevision(db, familyId, invoiceKey);
        const { rows: [line] } = await db.query<{ id: string }>(`
          INSERT INTO public.itens_fatura_cartao (familia_id,cartao_id,fatura_id,parcela_id,tipo,valor_centavos)
          VALUES ($1,$2,$3,$4,'parcela',$5) RETURNING id`,
        [familyId, invoice.cartao_id, invoiceKey, installmentKey, installment.valor_centavos]);
        return line!;
      });
    },

    async addCharge(scope: FinanceScope, invoiceId: string, input: { kind: 'interest' | 'fee'; amountCents: string }, key?: string) {
      const invoiceKey = uuid(invoiceId, 'fatura');
      if (!isMoneyCents(input.amountCents, true) || (input.kind !== 'interest' && input.kind !== 'fee')) {
        invalid('Confira o tipo e o valor do encargo.');
      }
      return write(scope, key, 'addCardCharge', { invoiceKey, ...input }, async (db) => {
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

    async settle(scope: FinanceScope, invoiceId: string, movementId: string, key?: string) {
      const invoiceKey = uuid(invoiceId, 'fatura');
      const movementKey = uuid(movementId, 'movimento');
      return write(scope, key, 'settleCardInvoice', { invoiceKey, movementKey }, async (db) => {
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

    async allocateSettlement(scope: FinanceScope, invoiceId: string | undefined, input: {
      id: string; movementId: string; itemId: string; amountCents: string;
    }, key?: string) {
      const explicitInvoice = invoiceId === undefined ? undefined : uuid(invoiceId, 'fatura');
      const id = uuid(input.id, 'chave da alocação');
      const movementId = uuid(input.movementId, 'movimento');
      const itemId = uuid(input.itemId, 'item da fatura');
      const { amountCents } = input;
      if (!isMoneyCents(amountCents, true)) invalid('Confira o valor da alocação.');

      return write(scope, key, 'allocateCardSettlement', { explicitInvoice, id, movementId, itemId, amountCents }, async (db) => {
        const familyId = scope.householdId;
        let invoiceKey = explicitInvoice;
        if (invoiceKey === undefined) {
          const { rows: [settlement] } = await db.query<{ fatura_id: string }>(`
            SELECT fatura_id FROM public.liquidacoes_fatura_cartao WHERE familia_id=$1 AND movimento_id=$2`,
          [familyId, movementId]);
          if (!settlement) missing('Pagamento da fatura');
          invoiceKey = settlement.fatura_id;
        } else {
          await requireInvoice(db, familyId, invoiceKey);
        }
        const { rows: [previous] } = await db.query<{
          fatura_id: string; movimento_id: string; item_id: string; valor_centavos: string; registrado_por: string;
        }>(`
          SELECT fatura_id,movimento_id,item_id,valor_centavos::text,registrado_por
          FROM public.alocacoes_liquidacao_cartao WHERE familia_id=$1 AND id=$2`, [familyId, id]);
        if (previous) {
          if (previous.fatura_id !== invoiceKey || previous.movimento_id !== movementId ||
              previous.item_id !== itemId || previous.valor_centavos !== amountCents || previous.registrado_por !== scope.actorId) {
            conflict('A chave já identifica outra alocação.');
          }
          return { id };
        }

        const ledger = await readLedger(db, familyId, invoiceKey);
        if (!ledger.settlements.some((payment) => payment.id === movementId)) missing('Pagamento da fatura');
        if (!ledger.lines.some((item) => item.id === itemId)) missing('Item da fatura');
        try {
          validateAllocation(ledger, { movementId, itemId, amountCents });
        } catch (error) {
          if (error instanceof SettlementConflict) conflict(error.message);
          throw error;
        }
        // CAR-03: classifica o caixa existente, usando a mesma trava familiar da liquidação.
        await db.query(`
          INSERT INTO public.alocacoes_liquidacao_cartao
            (familia_id,id,fatura_id,movimento_id,item_id,valor_centavos,registrado_por)
          VALUES ($1,$2,$3,$4,$5,$6,$7)`, [familyId, id, invoiceKey, movementId, itemId, amountCents, scope.actorId]);
        return { id };
      });
    },

    async reviseCharge(scope: FinanceScope, invoiceId: string, input: {
      id: string; itemId: string; amountCents: string; reason: string; expectedVersion?: number;
    }, key?: string) {
      const invoiceKey = uuid(invoiceId, 'fatura');
      const id = uuid(input.id, 'chave da revisão');
      const itemId = uuid(input.itemId, 'item da fatura');
      const reason = name(input.reason, 300, 'motivo da revisão');
      const { amountCents, expectedVersion } = input;
      if (!isMoneyCents(amountCents, true)) invalid('Confira o novo valor do encargo.');

      return write(scope, key, 'reviseCardCharge', { invoiceKey, id, itemId, amountCents, reason, expectedVersion }, async (db) => {
        const familyId = scope.householdId;
        await requireInvoice(db, familyId, invoiceKey);
        const { rows: [previous] } = await db.query<{
          fatura_id: string; item_id: string; valor_novo_centavos: string; motivo: string; registrado_por: string; versao: number;
        }>(`
          SELECT fatura_id,item_id,valor_novo_centavos::text,motivo,registrado_por,versao
          FROM public.revisoes_encargo_fatura_cartao WHERE familia_id=$1 AND id=$2`, [familyId, id]);
        if (previous) {
          if (previous.fatura_id !== invoiceKey || previous.item_id !== itemId || previous.valor_novo_centavos !== amountCents ||
              previous.motivo !== reason || previous.registrado_por !== scope.actorId ||
              (expectedVersion !== undefined && expectedVersion !== previous.versao - 1)) {
            conflict('A chave já identifica outra revisão.');
          }
          return { id };
        }

        const { rows: [line] } = await db.query<{
          tipo: string; valor_centavos: string; versao: number; pagamento_ativo: boolean;
        }>(`
          SELECT i.tipo,COALESCE(r.valor_novo_centavos,i.valor_centavos)::text AS valor_centavos,
            COALESCE(r.versao,0) AS versao,
            EXISTS (
              SELECT 1 FROM public.liquidacoes_fatura_cartao AS l
              JOIN public.cash_movements AS m ON m.household_id=l.familia_id AND m.id=l.movimento_id
              WHERE l.familia_id=i.familia_id AND l.fatura_id=i.fatura_id AND m.status='posted'
            ) AS pagamento_ativo
          FROM public.itens_fatura_cartao AS i
          LEFT JOIN LATERAL (
            SELECT valor_novo_centavos,versao FROM public.revisoes_encargo_fatura_cartao
            WHERE familia_id=i.familia_id AND item_id=i.id ORDER BY versao DESC LIMIT 1
          ) AS r ON true
          WHERE i.familia_id=$1 AND i.fatura_id=$2 AND i.id=$3`, [familyId, invoiceKey, itemId]);
        if (!line) missing('Item da fatura');
        if (line.tipo === 'parcela') conflict('A revisão de encargos aceita somente juros ou tarifas.');
        if (expectedVersion !== undefined && expectedVersion !== line.versao) {
          throw new FinanceError(409, 'VERSION_CONFLICT', 'O encargo mudou. Consulte a fatura para revisar o valor vigente.');
        }
        if (line.pagamento_ativo) conflict('Estorne os pagamentos ativos antes de revisar o encargo.');
        if (line.valor_centavos === amountCents) conflict('O novo valor é igual ao valor vigente do encargo.');

        // CAR-04: conserva o item original e a ordem auditável das correções.
        await db.query(`
          INSERT INTO public.revisoes_encargo_fatura_cartao
            (familia_id,id,fatura_id,item_id,valor_anterior_centavos,valor_novo_centavos,motivo,registrado_por,versao)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [familyId, id, invoiceKey, itemId, line.valor_centavos, amountCents, reason, scope.actorId, line.versao + 1]);
        return { id };
      });
    },

    async invoice(scope: FinanceScope, invoiceId: string) {
      const invoiceKey = uuid(invoiceId, 'fatura');
      return withFinanceTransaction(pool, scope, false, async (db) => {
        const familyId = scope.householdId;
        await requireInvoice(db, familyId, invoiceKey);
        const ledger = await readLedger(db, familyId, invoiceKey);
        const invoice = projectInvoice(ledger);
        // Identifica o compromisso na tela de alocação, inclusive entre parcelas de mesmo valor.
        const { rows } = await db.query<{ itemId: string; id: string; purchaseId: string; description: string; number: number }>(`
          SELECT i.id AS "itemId",p.id,c.id AS "purchaseId",c.descricao AS description,p.numero AS number
          FROM public.itens_fatura_cartao AS i
          JOIN public.parcelas_cartao AS p ON p.familia_id=i.familia_id AND p.cartao_id=i.cartao_id AND p.id=i.parcela_id
          JOIN public.compras_cartao AS c ON c.familia_id=p.familia_id AND c.cartao_id=p.cartao_id AND c.id=p.compra_id
          WHERE i.familia_id=$1 AND i.fatura_id=$2`, [familyId, invoiceKey]);
        const installments = new Map(rows.map(({ itemId, ...installment }) => [itemId, installment]));
        return {
          ...invoice,
          hasSettlementHistory: ledger.settlements.length > 0,
          lines: invoice.lines.map((line) => {
            const installment = installments.get(line.id);
            return installment ? { ...line, installment } : line;
          }),
        };
      });
    },
  };
}
