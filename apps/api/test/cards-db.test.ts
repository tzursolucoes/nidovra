import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createPostgresCardsStore } from '../src/modules/cards/postgres.ts';
import type { FinanceScope } from '../src/modules/finance/contracts.ts';
import { createPostgresFinanceStore } from '../src/modules/finance/postgres.ts';
import { createPostgresIdentityStore } from '../src/modules/identity/postgres.ts';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';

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

  async function scheduledPurchase(scope: FinanceScope, cardId: string) {
    return cards.createPurchase(scope, {
      cardId, description: 'Compra para revisão de agenda', date: '2026-01-22', amountCents: '7501',
      dueDates: ['2026-03-15', '2026-04-15'], installmentAmounts: ['4001', '3500'],
    });
  }

  const confirmation = {
    confirmed: true as const, reason: 'Confirmado pela emissora', evidenceReference: 'Protocolo 10',
  };

  it('mantém agenda original e histórico, antecipa e cancela sem criar caixa ou quitação', async () => {
    const scope = await family();
    const outsider = await family();
    const { cardId, invoiceId } = await fixture(scope);
    const purchase = await scheduledPurchase(scope, cardId);
    const otherPurchase = await scheduledPurchase(scope, cardId);
    const [first, second] = purchase.installmentIds;
    const anticipation = { ...confirmation, expectedVersion: 0, action: 'anticipate' as const, dueOn: '2026-02-15' };
    const cancellation = { ...confirmation, expectedVersion: 1, action: 'cancel' as const };
    const key = randomUUID();
    await expect(cards.reviseInstallment(outsider, purchase.id, first!, anticipation, randomUUID()))
      .rejects.toMatchObject({ status: 404 });
    await expect(cards.reviseInstallment(scope, otherPurchase.id, first!, anticipation, randomUUID()))
      .rejects.toMatchObject({ status: 404 });
    await expect(cards.reviseInstallment(scope, purchase.id, first!, { ...anticipation, dueOn: '2026-01-21' }, randomUUID()))
      .rejects.toMatchObject({ status: 422 });
    const revised = await cards.reviseInstallment(scope, purchase.id, first!, anticipation, key);
    expect(revised).toMatchObject({ action: 'anticipate', version: 1, previousDueOn: '2026-03-15', dueOn: '2026-02-15' });
    const anticipatedPurchase = (await cards.purchases(scope)).purchases.find(({ id }) => id === purchase.id);
    expect(anticipatedPurchase).toMatchObject({ amountCents: '7501', currentAmountCents: '7501', installments: [
      { id: first, amountCents: '4001', currentAmountCents: '4001', currentDueOn: '2026-02-15',
        version: 1, scheduleStatus: 'scheduled' },
      { id: second },
    ] });
    await expect(cards.reviseInstallment(scope, purchase.id, first!, anticipation, randomUUID()))
      .rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    await expect(cards.reviseInstallment(scope, purchase.id, first!, cancellation, key))
      .rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    const cancelled = await cards.reviseInstallment(scope, purchase.id, first!, cancellation, randomUUID());
    expect(cancelled).toMatchObject({ action: 'cancel', version: 2, previousDueOn: '2026-02-15', dueOn: null });
    await expect(cards.reviseInstallment(scope, purchase.id, first!, anticipation, key)).resolves.toEqual(revised);
    await expect(cards.reviseInstallment(scope, purchase.id, first!, { ...cancellation, expectedVersion: 2 }, randomUUID()))
      .rejects.toMatchObject({ code: 'CARD_CONFLICT' });
    await expect(cards.attachInstallment(scope, invoiceId, first!)).rejects.toMatchObject({ code: 'CARD_CONFLICT' });
    await expect(cards.installmentRevisions(outsider, purchase.id, first!)).rejects.toMatchObject({ status: 404 });
    expect(await cards.installmentRevisions(scope, purchase.id, first!)).toEqual({
      revisions: [revised, cancelled], nextCursor: null,
    });
    expect(await cards.purchases(scope)).toMatchObject({ purchases: expect.arrayContaining([expect.objectContaining({
      id: purchase.id, amountCents: '7501', currentAmountCents: '3500',
      installments: [
        { id: first, number: 1, dueOn: '2026-03-15', amountCents: '4001', currentDueOn: null, currentAmountCents: '0',
          version: 2, scheduleStatus: 'cancelled', invoiceId: null },
        { id: second, number: 2, dueOn: '2026-04-15', amountCents: '3500', currentDueOn: '2026-04-15', currentAmountCents: '3500',
          version: 0, scheduleStatus: 'scheduled', invoiceId: null },
      ],
    })]) });
    expect((await finance.movements(scope, {})).movements).toEqual([]);
    expect(await cards.invoice(scope, invoiceId)).toMatchObject({ contractedCents: '40000', paidCents: '0' });
  });

  it('serializa cancelamento, reenvio e vínculo da mesma parcela à fatura', async () => {
    const scope = await family();
    const { cardId, invoiceId, purchase: billed } = await fixture(scope);
    const purchase = await scheduledPurchase(scope, cardId);
    const installmentId = purchase.installmentIds[0]!;
    const cancellation = { ...confirmation, expectedVersion: 0, action: 'cancel' as const };
    const key = randomUUID();
    await expect(cards.reviseInstallment(scope, billed.id, billed.installmentIds[0]!, cancellation, randomUUID()))
      .rejects.toMatchObject({ code: 'CARD_CONFLICT' });
    const [first, replay, attachment] = await Promise.allSettled([
      cards.reviseInstallment(scope, purchase.id, installmentId, cancellation, key),
      cards.reviseInstallment(scope, purchase.id, installmentId, cancellation, key),
      cards.attachInstallment(scope, invoiceId, installmentId),
    ]);
    if (attachment.status === 'fulfilled') {
      expect(first.status).toBe('rejected');
      expect(replay.status).toBe('rejected');
      expect((await cards.installmentRevisions(scope, purchase.id, installmentId)).revisions).toEqual([]);
    } else {
      expect(attachment.reason).toMatchObject({ code: 'CARD_CONFLICT' });
      expect(first.status).toBe('fulfilled');
      expect(replay).toEqual(first);
      expect((await cards.installmentRevisions(scope, purchase.id, installmentId)).revisions).toHaveLength(1);
    }
  });

  it('classifica o pagamento na própria linha HTTP do extrato e exclui seu valor após estorno', async () => {
    const scope = await family();
    const outsider = await family();
    const { accountId, cardId, invoiceId, purchase } = await fixture(scope);
    const interest = await cards.addCharge(scope, invoiceId, { kind: 'interest', amountCents: '100' });
    await cards.addCharge(scope, invoiceId, { kind: 'fee', amountCents: '50' });
    const payment = await cash(scope, accountId, '10000');
    const expense = await cash(scope, accountId, '250');
    const origin = 'https://nidovra.example.test';
    const app = createApp(loadConfig({ APP_ENV: 'production', ALLOWED_ORIGINS: origin }), {
      identityStore: identity,
      resolveSession: async () => ({ id: scope.actorId, email: 'teste@example.test', emailVerified: true }),
    }, finance, cards);
    const headers = { Origin: origin, 'X-Household-Id': scope.householdId };
    const invoiceUrl = '/api/v1/invoices/' + invoiceId;
    const list = async (path: string) => {
      const response = await app.request('/api/v1' + path, { headers });
      expect(response.status).toBe(200);
      return response.json();
    };
    expect(await list('/cards')).toMatchObject({ cards: [{ id: cardId, payerAccountId: accountId }], nextCursor: null });
    expect(await list('/cards?cursor=' + cardId)).toEqual({ cards: [], nextCursor: null });
    expect(await list('/purchases?cardId=' + cardId)).toMatchObject({
      purchases: [{ id: purchase.id, installments: [{ id: purchase.installmentIds[0], amountCents: '40000', invoiceId }] }],
    });
    expect(await list('/cards/' + cardId + '/invoices')).toMatchObject({
      invoices: [{ id: invoiceId, outstandingCents: '40150', dueOn: '2026-02-15' }],
    });
    expect(await list('/invoices/' + invoiceId)).toMatchObject({
      hasSettlementHistory: false,
      lines: expect.arrayContaining([expect.objectContaining({
        kind: 'installment',
        installment: { id: purchase.installmentIds[0], purchaseId: purchase.id, description: 'Compra de teste', number: 1 },
      })]),
    });
    const statement = async (query = '') => {
      const response = await app.request('/api/v1/movements' + query, { headers });
      expect(response.status).toBe(200);
      return response.json();
    };

    const post = {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({ movementId: payment.id }),
    };
    expect((await app.request(invoiceUrl + '/settlements', { ...post, headers: {
      ...post.headers, 'X-Household-Id': outsider.householdId,
    } })).status).toBe(404);
    for (const response of await Promise.all([
      app.request(invoiceUrl + '/settlements', post), app.request(invoiceUrl + '/settlements', post),
    ])) {
      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({ id: payment.id, amountCents: '10000', reversed: false });
    }
    expect(await (await app.request(invoiceUrl, { headers })).json()).toMatchObject({ unallocatedCents: '10000' });
    expect(await statement()).toMatchObject({
      totals: { expenseCents: '10250', incomeCents: '0' },
      movements: expect.arrayContaining([
        expect.objectContaining({ id: payment.id, cardInvoiceId: invoiceId, amountCents: '10000',
          cardPayment: { installmentCents: '0', interestCents: '0', feeCents: '0', unallocatedCents: '10000' } }),
        expect.objectContaining({ id: expense.id, cardInvoiceId: null, cardPayment: null }),
      ]),
    });
    expect((await statement()).movements).toHaveLength(2);

    const allocationUrl = '/api/v1/settlements/' + payment.id + '/allocations';
    const allocation = {
      ...post, headers: { ...post.headers, 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({ itemId: interest.id, amountCents: '20' }),
    };
    expect((await app.request(allocationUrl, allocation)).status).toBe(201);
    expect(await statement()).toMatchObject({
      totals: { expenseCents: '10250' },
      movements: expect.arrayContaining([expect.objectContaining({ id: payment.id,
        cardPayment: { installmentCents: '0', interestCents: '20', feeCents: '0', unallocatedCents: '9980' } })]),
    });

    const rest = await cash(scope, accountId, '30150');
    await cards.settle(scope, invoiceId, rest.id);
    const full = await statement();
    expect(full.totals.expenseCents).toBe('40400');
    expect(full.movements).toHaveLength(3);
    const breakdownTotals = { installmentCents: 0n, interestCents: 0n, feeCents: 0n, unallocatedCents: 0n };
    for (const movement of full.movements.filter((entry: { cardInvoiceId: string | null }) => entry.cardInvoiceId)) {
      let rowTotal = 0n;
      for (const kind of Object.keys(breakdownTotals) as (keyof typeof breakdownTotals)[]) {
        const amount = BigInt(movement.cardPayment[kind]);
        rowTotal += amount;
        breakdownTotals[kind] += amount;
      }
      expect(rowTotal.toString()).toBe(movement.amountCents);
    }
    expect(breakdownTotals).toEqual({ installmentCents: 40000n, interestCents: 100n, feeCents: 50n, unallocatedCents: 0n });

    await finance.execute(scope, randomUUID(), {
      type: 'reverseMovement', id: payment.id, version: 1, reason: 'Estorno confirmado no banco',
    });
    expect(await statement('?status=posted')).toMatchObject({
      totals: { expenseCents: '30400' },
      movements: expect.arrayContaining([expect.objectContaining({ id: rest.id,
        cardPayment: { installmentCents: '0', interestCents: '0', feeCents: '0', unallocatedCents: '30150' } })]),
    });
    expect(await statement('?status=reversed')).toMatchObject({
      totals: { expenseCents: '0' },
      movements: [{ id: payment.id, cardInvoiceId: invoiceId, cardPayment: null, status: 'reversed' }],
    });
    expect(await (await app.request(invoiceUrl, { headers })).json()).toMatchObject({
      paidCents: '30150', outstandingCents: '10000', hasSettlementHistory: true,
    });
    await finance.execute(scope, randomUUID(), {
      type: 'reverseMovement', id: rest.id, version: 1, reason: 'Segundo estorno confirmado no banco',
    });
    expect(await list('/invoices/' + invoiceId)).toMatchObject({
      paidCents: '0', outstandingCents: '40150', hasSettlementHistory: true,
    });
  });

  it('rejeita revisão concorrente de um encargo lido na mesma versão', async () => {
    const scope = await family();
    const { invoiceId } = await fixture(scope);
    const { id: itemId } = await cards.addCharge(scope, invoiceId, { kind: 'fee', amountCents: '100' });
    const first = { id: randomUUID(), itemId, amountCents: '200', reason: 'Tarifa atualizada', expectedVersion: 0 };
    const second = { ...first, id: randomUUID(), amountCents: '300' };
    const results = await Promise.allSettled([
      cards.reviseCharge(scope, invoiceId, first, first.id),
      cards.reviseCharge(scope, invoiceId, second, second.id),
    ]);
    const rejected = results.find((result) => result.status === 'rejected');
    expect(rejected?.reason).toMatchObject({ code: 'VERSION_CONFLICT' });
    const winner = results[0]?.status === 'fulfilled' ? first : second;
    await expect(cards.reviseCharge(scope, invoiceId, winner, winner.id)).resolves.toEqual({ id: winner.id });
    expect((await cards.invoice(scope, invoiceId)).lines).toContainEqual({
      id: itemId, kind: 'fee', amountCents: winner.amountCents, paidCents: '0', version: 1,
    });
  });

  it('grava o recibo de criação de cartões atomicamente e rejeita a mesma chave para outro pedido', async () => {
    const scope = await family();
    const key = randomUUID();
    const input = { name: 'Cartão principal', closingDay: 8, dueDay: 15 };
    const [first, replay] = await Promise.all([cards.createCard(scope, input, key), cards.createCard(scope, input, key)]);
    expect(first).toEqual(replay);
    await expect(cards.createCard(scope, { ...input, name: 'Outro cartão' }, key))
      .rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    const { rows: [result] } = await pool.query('SELECT count(*)::integer AS total FROM public.cartoes WHERE familia_id=$1',
      [scope.householdId]);
    expect(result.total).toBe(1);
  });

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
