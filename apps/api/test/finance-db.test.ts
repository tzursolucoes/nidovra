import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import type { FinanceCommand, FinanceScope, MovementInput } from '../src/modules/finance/contracts.ts';
import { createPostgresFinanceStore } from '../src/modules/finance/postgres.ts';
import { createPostgresIdentityStore } from '../src/modules/identity/postgres.ts';

const port = Number(process.env.NIDOVRA_DB_TEST_PORT ?? 0);
const openingDate = '2026-01-10';
const movementDate = '2026-01-15';
const laterDate = '2026-01-20';

describe.skipIf(!port)('núcleo financeiro no PostgreSQL isolado', () => {
  // O teste só aceita loopback e a base descartável usada pelo CI.
  const pool = new Pool({
    host: '127.0.0.1', port, database: 'nidovra_test', user: process.env.NIDOVRA_DB_TEST_USER ?? 'postgres',
    password: process.env.POSTGRES_PASSWORD,
  });
  const identity = createPostgresIdentityStore(pool);
  const store = createPostgresFinanceStore(pool);
  afterAll(() => pool.end());

  async function family() {
    const actorId = 'finance-' + randomUUID();
    const { id: householdId } = await identity.createHousehold({ actorId, key: randomUUID(), name: 'Casa de teste' });
    return { householdId, actorId };
  }

  function execute(scope: FinanceScope, command: FinanceCommand, key = randomUUID()) {
    return store.execute(scope, key, command);
  }

  async function account(scope: FinanceScope, name: string, amountCents?: string) {
    const opening = amountCents === undefined ? undefined : { date: openingDate, amountCents };
    return (await execute(scope, { type: 'createAccount', name, kind: 'bank', institution: null, opening })).id;
  }

  function credit(accountId: string, amountCents: string, date = movementDate): MovementInput {
    return { accountId, amountCents, date, direction: 'in', kind: 'income', categoryId: null, description: 'Receita', note: null };
  }

  it('mantém saldo inicial fora das receitas e preserva valores acima da precisão do Number', async () => {
    const scope = await family();
    const bank = await account(scope, 'Inter', '9007199254740993');
    const unknown = await account(scope, 'Outra conta');
    await execute(scope, { type: 'recordMovement', movement: credit(bank, '7') });
    await execute(scope, { type: 'recordMovement', movement: credit(bank, '23', '2026-01-01') });
    const accounts = await store.accounts(scope);
    expect(accounts.find((row) => row.id === bank)).toMatchObject({ balanceCents: '9007199254741000', coverage: 'partial' });
    expect(accounts.find((row) => row.id === unknown)).toMatchObject({ balanceCents: null, coverage: 'unknown' });
    expect(await store.movements(scope, {})).toMatchObject({ totals: { incomeCents: '30', expenseCents: '0' } });
  });

  it('transfere em duas pernas, registra tarifa separada e estorna em conjunto', async () => {
    const scope = await family();
    const from = await account(scope, 'Inter', '60000');
    const to = await account(scope, 'Nubank', '20000');
    const command = { type: 'transferFunds', fromAccountId: from, toAccountId: to, date: movementDate,
      amountCents: '50000', description: 'Interna', fee: { amountCents: '25', categoryId: null } } as const;
    const key = randomUUID();
    const [first, second] = await Promise.all([execute(scope, command, key), execute(scope, command, key)]);
    expect(first).toEqual(second);
    await expect(execute(scope, { ...command, amountCents: '11' }, key)).rejects.toMatchObject({ status: 409 });
    const list = await store.movements(scope, {});
    expect(list.movements).toHaveLength(3);
    expect(list.totals).toEqual({ incomeCents: '0', expenseCents: '25' });
    const balances = await store.accounts(scope);
    expect(balances.find((row) => row.id === from)?.balanceCents).toBe('9975');
    expect(balances.find((row) => row.id === to)?.balanceCents).toBe('70000');
    const movement = list.movements.find((row) => row.kind === 'fee')!;
    await execute(scope, { type: 'reverseMovement', id: movement.id, version: movement.version, reason: 'Operação cancelada' });
    const reversed = await store.movements(scope, {});
    expect(reversed.movements.every((row) => row.status === 'reversed' && row.version === 2)).toBe(true);
    expect(reversed.totals).toEqual({ incomeCents: '0', expenseCents: '0' });
    const audits = await pool.query('SELECT COUNT(*)::int AS total FROM public.cash_movement_revisions WHERE household_id=$1', [scope.householdId]);
    expect(audits.rows[0].total).toBe(3);
  });

  it('reverte a primeira perna quando a segunda falha', async () => {
    const scope = await family();
    const from = await account(scope, 'Origem');
    const to = await account(scope, 'Destino');
    await pool.query(`
      CREATE FUNCTION public.nidovra_test_reject_transfer_in() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.description='Falha sintética na segunda perna' AND NEW.direction='in' THEN
          RAISE EXCEPTION 'falha sintética';
        END IF;
        RETURN NEW;
      END; $$;
      CREATE TRIGGER nidovra_test_reject_transfer_in BEFORE INSERT ON public.cash_movements
      FOR EACH ROW EXECUTE FUNCTION public.nidovra_test_reject_transfer_in()`);
    const key = randomUUID();
    try {
      await expect(execute(scope, { type: 'transferFunds', fromAccountId: from, toAccountId: to, date: movementDate,
        amountCents: '50000', description: 'Falha sintética na segunda perna' }, key)).rejects.toThrow('falha sintética');
    } finally {
      await pool.query('DROP TRIGGER nidovra_test_reject_transfer_in ON public.cash_movements; DROP FUNCTION public.nidovra_test_reject_transfer_in()');
    }
    expect((await store.movements(scope, {})).movements).toHaveLength(0);
    const reserved = await pool.query('SELECT 1 FROM public.finance_commands WHERE command_key=$1', [key]);
    expect(reserved.rowCount).toBe(0);
  });

  it('exige revisão para âncora divergente e não soma retroativos na referência confirmada', async () => {
    const scope = await family();
    const bank = await account(scope, 'Conta corrente', '10000');
    await execute(scope, { type: 'recordMovement', movement: credit(bank, '1000') });
    const anchor = { date: laterDate, amountCents: '12500' };
    const reconcile = { type: 'reconcileBalance', id: bank, anchor, confirm: false } as const;
    await expect(execute(scope, { ...reconcile, confirm: true })).rejects.toMatchObject({ code: 'ANCHOR_REVIEW_REQUIRED' });
    const pending = await execute(scope, reconcile);
    expect(pending).toMatchObject({ status: 'pending', expectedCents: '11000' });
    expect((await store.accounts(scope))[0]?.balanceCents).toBe('11000');
    await execute(scope, { type: 'recordMovement', movement: credit(bank, '50') });
    await expect(execute(scope, { ...reconcile, confirm: true, reviewedCents: '11000' }))
      .rejects.toMatchObject({ code: 'ANCHOR_CHANGED' });
    expect(await execute(scope, reconcile)).toMatchObject({ id: pending.id, status: 'pending', expectedCents: '11050' });
    expect(await execute(scope, { ...reconcile, confirm: true, reviewedCents: '11050' }))
      .toMatchObject({ id: pending.id, status: 'confirmed' });
    await execute(scope, { type: 'recordMovement', movement: credit(bank, '423') });
    expect((await store.accounts(scope))[0]?.balanceCents).toBe('12500');
  });

  it('bloqueia conta de outra família e concorrência de versão', async () => {
    const scope = await family();
    const stranger = await family();
    const bank = await account(scope, 'Privada');
    const foreign = await account(stranger, 'Outra família');
    await expect(execute(scope, { type: 'recordMovement', movement: credit(foreign, '1') })).rejects.toMatchObject({ status: 404 });
    await expect(store.accounts({ ...scope, actorId: stranger.actorId })).rejects.toMatchObject({ status: 404 });
    expect(await store.categories(scope)).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Salário', kind: 'income' })]));
    const { id } = await execute(scope, { type: 'recordMovement', movement: credit(bank, '2') });
    const command = { type: 'correctMovement', id, version: 1, movement: credit(bank, '3') } as const;
    const edits = await Promise.allSettled([execute(scope, command), execute(scope, command)]);
    expect(edits.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(edits).toContainEqual({ status: 'rejected', reason: expect.objectContaining({ code: 'MOVEMENT_CHANGED' }) });
    expect(await store.movements(scope, { accountId: bank, from: movementDate, to: laterDate })).toMatchObject({
      movements: [expect.objectContaining({ id, version: 2 })], totals: { incomeCents: '3', expenseCents: '0' },
    });
  });

  it('integra HTTP e PostgreSQL para dois integrantes e aplica a revogação', async () => {
    const scope = await family();
    const stranger = await family();
    const member = 'finance-' + randomUUID();
    const email = 'integrante@example.test';
    const tokenHash = randomBytes(32).toString('hex');
    const origin = 'https://nidovra.example.test';
    await identity.createInvitation({
      actorId: scope.actorId, householdId: scope.householdId, key: randomUUID(), email, tokenHash,
    });
    await identity.acceptInvitation({ actorId: member, email, tokenHash });
    const app = createApp(loadConfig({ APP_ENV: 'production', ALLOWED_ORIGINS: origin }), {
      identityStore: identity,
      resolveSession: async (request) => {
        const actor = request.headers.get('Cookie')?.replace(/^test-actor=/, '');
        return actor ? { id: actor, email, emailVerified: true } : null;
      },
    }, store);
    function req(path: string, actor: string, body?: unknown) {
      const headers = { Cookie: `test-actor=${actor}`, 'X-Household-Id': scope.householdId };
      return app.request(`/api/v1/${path}`, body === undefined ? { headers } : {
        method: 'POST', headers: { ...headers, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
        body: JSON.stringify(body),
      });
    }
    const bank = await account(scope, 'Conta compartilhada', '0');
    expect((await req('movements', member, credit(bank, '145'))).status).toBe(201);
    const response = await req('movements', scope.actorId);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ totals: { incomeCents: '145', expenseCents: '0' } });
    expect((await req('accounts', stranger.actorId)).status).toBe(404);
    const membership = await identity.getMembership(scope.householdId, member);
    expect(await identity.revokeMembership(scope.householdId, scope.actorId, membership!.id)).toBe('revoked');
    expect((await req('movements', member)).status).toBe(404);
  });

  it('corrige o histórico preservando conta arquivada e categoria desativada', async () => {
    const scope = await family();
    const bank = await account(scope, 'Conta arquivada');
    const { id: categoryId } = await execute(scope, { type: 'createCategory', name: 'Receita extra', kind: 'income' });
    const movement = { ...credit(bank, '25'), categoryId };
    const { id } = await execute(scope, { type: 'recordMovement', movement });
    await execute(scope, { type: 'archiveAccount', id: bank, archived: true });
    await execute(scope, { type: 'updateCategory', id: categoryId, active: false });
    await expect(execute(scope, { type: 'recordMovement', movement })).rejects.toMatchObject({ code: 'ACCOUNT_ARCHIVED' });
    await expect(execute(scope, { type: 'correctMovement', id, version: 1, movement: { ...movement, note: 'Complemento' } }))
      .resolves.toEqual({ id, version: 2 });
  });
});
