import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createPostgresCardsStore } from '../src/modules/cards/postgres.ts';
import type { FinanceScope } from '../src/modules/finance/contracts.ts';
import { createPostgresFinanceStore } from '../src/modules/finance/postgres.ts';
import { createPostgresIdentityStore } from '../src/modules/identity/postgres.ts';

const port = Number(process.env.NIDOVRA_DB_TEST_PORT ?? 0);

describe.skipIf(!port)('cartões no PostgreSQL isolado', () => {
  const connection = {
    host: '127.0.0.1', port, database: 'nidovra_test', user: process.env.NIDOVRA_DB_TEST_USER ?? 'postgres',
    password: process.env.POSTGRES_PASSWORD,
  };
  const pool = new Pool(connection);
  // A conexão de administração cria fixtures. As operações testadas usam a role restrita aplicada pelas migrations.
  const runtime = new Pool({ ...connection, options: '-c role=nidovra_app' });
  const identity = createPostgresIdentityStore(pool);
  const finance = createPostgresFinanceStore(runtime);
  const cards = createPostgresCardsStore(runtime);
  afterAll(() => Promise.all([pool.end(), runtime.end()]));

  async function family() {
    const actorId = 'cartoes-' + randomUUID();
    const { id: householdId } = await identity.createHousehold({ actorId, key: randomUUID(), name: 'Família de teste' });
    return { actorId, householdId };
  }

  async function fixture(scope: FinanceScope, amountCents = '40000') {
    const { id: accountId } = await finance.execute(scope, randomUUID(), {
      type: 'createAccount', kind: 'bank', name: 'Conta de teste', institution: null,
      opening: { date: '2026-01-01', amountCents: '200000' },
    });
    const { id: cardId } = await cards.createCard(scope, {
      name: 'Cartão de teste', payerAccountId: accountId, closingDay: 8, dueDay: 15,
    });
    const { id: invoiceId } = await cards.createInvoice(scope, {
      cardId, opensOn: '2026-01-09', closesOn: '2026-02-08', dueOn: '2026-02-15',
    });
    const purchase = await cards.createPurchase(scope, {
      cardId, description: 'Compra de teste', date: '2026-01-22', amountCents, dueDates: ['2026-02-15'],
    });
    await cards.attachInstallment(scope, invoiceId, purchase.installmentIds[0]!);
    return { cardId, accountId, invoiceId, purchase };
  }

  async function cash(scope: FinanceScope, accountId: string, amountCents: string, kind: 'expense' | 'income' = 'expense') {
    return finance.execute(scope, randomUUID(), { type: 'recordMovement', movement: {
      accountId, amountCents, date: '2026-02-10', direction: kind === 'expense' ? 'out' : 'in',
      kind, categoryId: null, description: 'Movimento de teste', note: null,
    } });
  }

  it('exerce concorrência real e usa a mesma evidência de caixa uma vez por família', async () => {
    const scope = await family();
    const first = await fixture(scope);
    const second = await fixture(scope);
    const payment = await cash(scope, first.accountId, '40000');
    const [a, replay, otherInvoice] = await Promise.allSettled([
      cards.settle(scope, first.invoiceId, payment.id),
      cards.settle(scope, first.invoiceId, payment.id),
      cards.settle(scope, second.invoiceId, payment.id),
    ]);
    // A ordem de aquisição do lock no PostgreSQL não faz parte do contrato.
    if (otherInvoice.status === 'fulfilled') {
      expect([a.status, replay.status]).toEqual(['rejected', 'rejected']);
    } else {
      expect([a.status, replay.status]).toEqual(['fulfilled', 'fulfilled']);
      expect(a).toEqual(replay);
    }
    const invoices = await Promise.all([cards.invoice(scope, first.invoiceId), cards.invoice(scope, second.invoiceId)]);
    expect(invoices.map((item) => item.paidCents).sort()).toEqual(['0', '40000']);
    expect((await finance.movements(scope, {})).movements).toHaveLength(1);
  });

  it('rejeita concorrência de dois pagamentos integrais distintos para a mesma fatura', async () => {
    const scope = await family();
    const { accountId, invoiceId } = await fixture(scope);
    const a = await cash(scope, accountId, '40000');
    const b = await cash(scope, accountId, '40000');
    const results = await Promise.allSettled([cards.settle(scope, invoiceId, a.id), cards.settle(scope, invoiceId, b.id)]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await cards.invoice(scope, invoiceId)).toMatchObject({ paidCents: '40000', outstandingCents: '0' });
  });

  it('mantém parcial sem alocação, bloqueia mutação econômica e reflete estorno auditável do caixa', async () => {
    const scope = await family();
    const { accountId, invoiceId } = await fixture(scope);
    await cards.addCharge(scope, invoiceId, { kind: 'interest', amountCents: '100' });
    const partial = await cash(scope, accountId, '10000');
    await cards.settle(scope, invoiceId, partial.id);
    expect(await cards.invoice(scope, invoiceId)).toMatchObject({ unallocatedCents: '10000', outstandingCents: '30100' });
    await expect(cards.addCharge(scope, invoiceId, { kind: 'fee', amountCents: '25' })).rejects.toThrow();
    const rest = await cash(scope, accountId, '30100');
    await cards.settle(scope, invoiceId, rest.id);
    expect(await cards.invoice(scope, invoiceId)).toMatchObject({ unallocatedCents: '0', outstandingCents: '0' });
    await expect(finance.execute(scope, randomUUID(), {
      type: 'correctMovement', id: rest.id, version: 1, movement: {
        accountId, amountCents: '30101', date: '2026-02-10', direction: 'out',
        kind: 'expense', categoryId: null, description: 'Movimento de teste', note: null,
      },
    })).rejects.toMatchObject({ status: 409, code: 'CARD_PAYMENT_LINKED' });
    await finance.execute(scope, randomUUID(), {
      type: 'reverseMovement', id: rest.id, version: 1, reason: 'Pagamento cancelado no banco',
    });
    expect(await cards.invoice(scope, invoiceId)).toMatchObject({
      paidCents: '10000', unallocatedCents: '10000', outstandingCents: '30100',
    });
    await expect(cards.settle(scope, invoiceId, rest.id)).resolves.toMatchObject({ reversed: true });
  });

  it('impede acesso cruzado, reaproveitamento da parcela e pagamento com receita', async () => {
    const scope = await family();
    const outsider = await family();
    const { cardId, accountId, invoiceId, purchase } = await fixture(scope);
    await expect(cards.invoice(outsider, invoiceId)).rejects.toMatchObject({ status: 404 });
    await expect(cards.invoice({ householdId: scope.householdId, actorId: outsider.actorId }, invoiceId))
      .rejects.toMatchObject({ status: 404 });
    const ownInvoice = await cards.createInvoice(scope, {
      cardId, opensOn: '2026-02-09', closesOn: '2026-03-08', dueOn: '2026-03-15',
    });
    await expect(cards.attachInstallment(scope, ownInvoice.id, purchase.installmentIds[0]!)).rejects.toThrow();
    const foreign = await fixture(outsider);
    const foreignPayment = await cash(outsider, foreign.accountId, '40000');
    await expect(cards.settle(scope, invoiceId, foreignPayment.id)).rejects.toThrow();
    const income = await cash(scope, accountId, '40000', 'income');
    await expect(cards.settle(scope, invoiceId, income.id)).rejects.toThrow();
    expect((await cards.invoice(scope, invoiceId)).paidCents).toBe('0');
  });

  it('aloca somente crédito confirmado, serializa a disputa e preserva o histórico após estorno', async () => {
    const scope = await family();
    const { accountId, invoiceId } = await fixture(scope);
    const { id: charge } = await cards.addCharge(scope, invoiceId, { kind: 'fee', amountCents: '200' });
    const snapshot = await cards.invoice(scope, invoiceId);
    const installment = snapshot.lines.find((line) => line.kind === 'installment')!.id;
    const payment = await cash(scope, accountId, '10000');
    await cards.settle(scope, invoiceId, payment.id);
    const feeInput = { id: randomUUID(), movementId: payment.id, itemId: charge, amountCents: '200' };
    const result = await cards.allocateSettlement(scope, invoiceId, feeInput);
    await expect(cards.allocateSettlement(scope, invoiceId, feeInput)).resolves.toEqual(result);
    await expect(cards.allocateSettlement(scope, invoiceId, { ...feeInput, amountCents: '199' })).rejects.toMatchObject({ status: 409 });
    await expect(cards.allocateSettlement(scope, invoiceId, { ...feeInput, id: randomUUID(), amountCents: '1' })).rejects.toMatchObject({ status: 409 });
    const allocate = () => cards.allocateSettlement(scope, invoiceId, {
      id: randomUUID(), movementId: payment.id, itemId: installment, amountCents: '9800',
    });
    expect((await Promise.allSettled([allocate(), allocate()])).map((item) => item.status).sort())
      .toEqual(['fulfilled', 'rejected']);
    const projected = await cards.invoice(scope, invoiceId);
    expect(projected).toMatchObject({ paidCents: '10000', unallocatedCents: '0', outstandingCents: '30200' });
    expect(projected.lines.find((line) => line.id === charge)?.paidCents).toBe('200');
    expect(projected.lines.find((line) => line.id === installment)?.paidCents).toBe('9800');
    expect((await finance.movements(scope, {})).movements).toHaveLength(1);
    const second = await cash(scope, accountId, '30200');
    await cards.settle(scope, invoiceId, second.id);
    expect((await cards.invoice(scope, invoiceId)).lines.find((line) => line.id === installment)?.paidCents).toBe('40000');
    await finance.execute(scope, randomUUID(), { type: 'reverseMovement', id: second.id, version: 1, reason: 'Complemento estornado' });
    expect((await cards.invoice(scope, invoiceId)).lines.find((line) => line.id === installment)?.paidCents).toBe('9800');
    await finance.execute(scope, randomUUID(), { type: 'reverseMovement', id: payment.id, version: 1, reason: 'Pagamento cancelado' });
    const reversed = await cards.invoice(scope, invoiceId);
    expect(reversed).toMatchObject({ paidCents: '0', unallocatedCents: '0', outstandingCents: '40200' });
    expect(reversed.lines.every((line) => line.paidCents === '0')).toBe(true);
    await expect(cards.allocateSettlement(scope, invoiceId, feeInput)).resolves.toEqual(result);
    await expect(cards.allocateSettlement(scope, invoiceId, { ...feeInput, id: randomUUID() })).rejects.toMatchObject({ status: 409 });
  });

  it('audita a correção do encargo e usa o valor vigente nas próximas liquidações', async () => {
    const scope = await family();
    const { accountId, invoiceId } = await fixture(scope);
    const { id: charge } = await cards.addCharge(scope, invoiceId, { kind: 'interest', amountCents: '200' });
    const installment = (await cards.invoice(scope, invoiceId)).lines.find((line) => line.kind === 'installment')!.id;
    await expect(cards.reviseCharge(scope, invoiceId, {
      id: randomUUID(), itemId: installment, amountCents: '100', reason: 'Tentativa fora de escopo',
    })).rejects.toMatchObject({ status: 409 });
    const original = await cash(scope, accountId, '40200');
    await cards.settle(scope, invoiceId, original.id);
    const correction = { id: randomUUID(), itemId: charge, amountCents: '100', reason: 'Juros corrigidos no demonstrativo' };
    await expect(cards.reviseCharge(scope, invoiceId, correction)).rejects.toMatchObject({ status: 409 });
    await finance.execute(scope, randomUUID(), { type: 'reverseMovement', id: original.id, version: 1, reason: 'Pagamento cancelado' });
    const revision = await cards.reviseCharge(scope, invoiceId, correction);
    await expect(cards.reviseCharge(scope, invoiceId, correction)).resolves.toEqual(revision);
    await expect(cards.reviseCharge(scope, invoiceId, { ...correction, amountCents: '101' })).rejects.toMatchObject({ status: 409 });
    await expect(cards.invoice(scope, invoiceId)).resolves.toMatchObject({ contractedCents: '40100', paidCents: '0' });
    const { rows: [audit] } = await pool.query(`
      SELECT valor_anterior_centavos,valor_novo_centavos,motivo,registrado_por,versao
      FROM public.revisoes_encargo_fatura_cartao WHERE familia_id=$1 AND id=$2`, [scope.householdId, revision.id]);
    expect(audit).toEqual({ valor_anterior_centavos: '200', valor_novo_centavos: '100', motivo: correction.reason,
      registrado_por: scope.actorId, versao: 1 });
    const correctedPayment = await cash(scope, accountId, '40100');
    await cards.settle(scope, invoiceId, correctedPayment.id);
    await expect(cards.invoice(scope, invoiceId)).resolves.toMatchObject({ paidCents: '40100', outstandingCents: '0' });
  });

  it('faz rollback integral da compra se uma parcela falhar após a primeira inserção', async () => {
    const scope = await family();
    const { cardId } = await fixture(scope);
    await pool.query(`
      CREATE FUNCTION public.teste_cartoes_rejeitar_segunda() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.numero = 2 THEN RAISE EXCEPTION 'Falha sintética na segunda parcela'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER teste_cartoes_rollback BEFORE INSERT ON public.parcelas_cartao
      FOR EACH ROW EXECUTE FUNCTION public.teste_cartoes_rejeitar_segunda();
    `);
    try {
      await expect(cards.createPurchase(scope, {
        cardId, description: 'Compra para rollback', date: '2026-01-22', amountCents: '80000',
        dueDates: ['2026-02-15', '2026-03-15'],
      })).rejects.toThrow('Falha sintética na segunda parcela');
      const { rows: [row] } = await pool.query(
        `SELECT count(*)::int AS compras,
           (SELECT count(*)::int FROM public.parcelas_cartao WHERE familia_id=$1) AS parcelas
         FROM public.compras_cartao WHERE familia_id=$1`, [scope.householdId],
      );
      expect(row).toEqual({ compras: 1, parcelas: 1 });
    } finally {
      await pool.query('DROP TRIGGER teste_cartoes_rollback ON public.parcelas_cartao; DROP FUNCTION public.teste_cartoes_rejeitar_segunda()');
    }
  });
});
