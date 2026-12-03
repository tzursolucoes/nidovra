import { createHash, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import type { FinanceScope, MovementInput } from '../src/modules/finance/contracts.ts';
import { createPostgresFinanceStore } from '../src/modules/finance/postgres.ts';
import { createPostgresIdentityStore } from '../src/modules/identity/postgres.ts';
import { createPostgresImportBatchStore } from '../src/modules/imports/batches.ts';
import { createPostgresImportStore } from '../src/modules/imports/postgres.ts';

const port = Number(process.env.NIDOVRA_DB_TEST_PORT ?? 0);

describe.skipIf(!port)('ciclo de lotes em PostgreSQL isolado', () => {
  const connection = {
    host: '127.0.0.1', port, database: 'nidovra_test', user: process.env.NIDOVRA_DB_TEST_USER ?? 'postgres',
    password: process.env.POSTGRES_PASSWORD,
  };
  const owner = new Pool(connection);
  const runtime = new Pool({ ...connection, options: '-c role=nidovra_app', max: 4 });
  const identity = createPostgresIdentityStore(owner);
  const finance = createPostgresFinanceStore(runtime);
  const batches = createPostgresImportBatchStore(runtime);
  const uploads = createPostgresImportStore(runtime, {
    async put() { return; },
    async get() { throw new Error('O lote usa a normalização já verificada pelo adaptador.'); },
  });
  afterAll(() => Promise.all([runtime.end(), owner.end()]));

  async function family() {
    const actorId = 'lotes-' + randomUUID();
    const { id: householdId } = await identity.createHousehold({ actorId, key: randomUUID(), name: 'Família de lotes' });
    const scope = { householdId, actorId };
    const { id: accountId } = await finance.execute(scope, randomUUID(), {
      type: 'createAccount', name: 'Conta teste', institution: null, kind: 'bank',
    });
    const movement: MovementInput = {
      accountId, categoryId: null, date: '2025-01-11', kind: 'expense', direction: 'out',
      description: 'Mercado', amountCents: '1201', note: null,
    };
    return { scope, movement };
  }

  async function batchId(scope: FinanceScope, format: 'ofx' | 'fiscal_xml' = 'ofx') {
    const bytes = new TextEncoder().encode(randomUUID());
    return (await uploads.upload(scope, { name: 'original.' + format, format, bytes, sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex') })).batchId;
  }

  it('confirma uma vez sob concorrência, preserva o histórico e recusa versão antiga', async () => {
    const { scope, movement } = await family();
    const id = await batchId(scope);
    const staged = await batches.stage(scope, id, randomUUID(), {
      version: 0, source: 'inter', lines: [{ position: 1, movement, externalId: 'F001' }],
    });
    expect(staged).toMatchObject({ state: 'preview', version: 1, totals: { new: 1 } });
    expect((await finance.movements(scope, {})).movements).toHaveLength(0);
    await expect(batches.confirm(scope, id, randomUUID(), 0)).rejects.toMatchObject({ status: 409 });
    const key = randomUUID();
    const [first, repeated] = await Promise.all([
      batches.confirm(scope, id, key, staged.version), batches.confirm(scope, id, key, staged.version),
    ]);
    expect(first).toEqual(repeated);
    expect(first).toMatchObject({ state: 'confirmed', version: 2, lines: [{ movementId: expect.any(String) }] });
    expect((await finance.movements(scope, {})).movements).toHaveLength(1);
    await expect(batches.confirm(scope, id, randomUUID(), staged.version)).rejects.toMatchObject({ status: 409 });
    expect(await batches.history(scope, id)).toMatchObject({ entries: [
      { version: 1, state: 'preview', actorId: scope.actorId }, { version: 2, state: 'confirmed', actorId: scope.actorId },
    ], nextCursor: null });
    const other = await family();
    await expect(batches.batch(other.scope, id)).rejects.toMatchObject({ status: 404 });
    await expect(batches.history(other.scope, id)).rejects.toMatchObject({ status: 404 });
  });

  it('reclassifica identidade forte em outro arquivo e mantém semelhança para revisão', async () => {
    const { scope, movement } = await family();
    const id = await batchId(scope);
    await batches.stage(scope, id, randomUUID(), {
      version: 0, source: 'inter', lines: [{ position: 1, movement, externalId: 'F001' }],
    });
    await batches.confirm(scope, id, randomUUID(), 1);
    const second = await batchId(scope);
    const preview = await batches.stage(scope, second, randomUUID(), {
      version: 0, source: 'inter', lines: [
        { position: 1, movement, externalId: 'F001' }, { position: 2, movement },
      ],
    });
    expect(preview.totals).toMatchObject({ duplicate: 1, pending: 1 });
    await expect(batches.confirm(scope, second, randomUUID(), 1)).rejects.toMatchObject({ status: 409 });
    await batches.review(scope, second, randomUUID(), { version: 1, decisions: [{ position: 2, action: 'new' }] });
    await batches.confirm(scope, second, randomUUID(), 2);
    expect((await finance.movements(scope, {})).movements).toHaveLength(2);
  });

  it('preserva registros manuais e bloqueia reversão com dependência ou revisão posterior', async () => {
    const { scope, movement } = await family();
    const manual = await finance.execute(scope, randomUUID(), { type: 'recordMovement', movement });
    const id = await batchId(scope);
    await batches.stage(scope, id, randomUUID(), {
      version: 0, source: 'inter', lines: [{ position: 1, movement }, { position: 2, movement: { ...movement, amountCents: '1520' } }],
    });
    await batches.review(scope, id, randomUUID(), {
      version: 1, decisions: [{ position: 1, action: 'link', movementId: manual.id }],
    });
    const first = await batches.confirm(scope, id, randomUUID(), 2);
    const newId = first.lines[1]!.movementId!;
    const second = await batchId(scope);
    await batches.stage(scope, second, randomUUID(), {
      version: 0, source: 'inter', lines: [{ position: 1, movement: { ...movement, amountCents: '1520' } }],
    });
    await batches.review(scope, second, randomUUID(), {
      version: 1, decisions: [{ position: 1, action: 'link', movementId: newId }],
    });
    await batches.confirm(scope, second, randomUUID(), 2);
    await expect(batches.reverse(scope, id, randomUUID(), 3, 'Importação indevida')).rejects.toMatchObject({ status: 409 });
    await batches.reverse(scope, second, randomUUID(), 3, 'Remover vínculo recebido');
    await finance.execute(scope, randomUUID(), { type: 'correctMovement', id: newId, version: 1,
      movement: { ...movement, amountCents: '1520', description: 'Alteração manual' } });
    await expect(batches.reverse(scope, id, randomUUID(), 3, 'Importação indevida')).rejects.toMatchObject({ status: 409 });
    expect((await finance.movements(scope, { status: 'posted' })).movements.map(({ id: movementId }) => movementId))
      .toEqual(expect.arrayContaining([newId, manual.id]));
    await finance.execute(scope, randomUUID(), { type: 'reverseMovement', id: newId, version: 2, reason: 'Estorno após correção' });
    await expect(batches.reverse(scope, id, randomUUID(), 3, 'Importação indevida'))
      .rejects.toMatchObject({ code: 'BATCH_REVERSE_DEPENDENCY' });
  });

  it('reverte somente o lançamento criado e deixa intacto o que foi vinculado', async () => {
    const { scope, movement } = await family();
    const manual = await finance.execute(scope, randomUUID(), { type: 'recordMovement', movement });
    const id = await batchId(scope);
    await batches.stage(scope, id, randomUUID(), {
      version: 0, source: 'inter', lines: [{ position: 1, movement }, { position: 2, movement: { ...movement, amountCents: '1520' } }],
    });
    await batches.review(scope, id, randomUUID(), { version: 1, decisions: [{ position: 1, action: 'link', movementId: manual.id }] });
    const first = await batches.confirm(scope, id, randomUUID(), 2);
    await batches.reverse(scope, id, randomUUID(), 3, 'Estorno de teste');
    expect((await finance.movements(scope, { status: 'posted' })).movements.map(({ id: movementId }) => movementId)).toEqual([manual.id]);
    expect((await finance.movements(scope, { status: 'reversed' })).movements.map(({ id: movementId }) => movementId))
      .toEqual([first.lines[1]!.movementId]);
  });

  it('exige nova prévia se o movimento classificado como duplicado sofreu alteração', async () => {
    const { scope, movement } = await family();
    const id = await batchId(scope);
    const second = await batchId(scope);
    const input = { version: 0, source: 'inter', lines: [{ position: 1, movement, externalId: 'F001' }] };
    await batches.stage(scope, id, randomUUID(), input);
    const original = await batches.confirm(scope, id, randomUUID(), 1);
    await expect(batches.stage(scope, second, randomUUID(), input)).resolves.toMatchObject({ totals: { duplicate: 1 } });
    await finance.execute(scope, randomUUID(), { type: 'correctMovement', id: original.lines[0]!.movementId!, version: 1,
      movement: { ...movement, description: 'Alteração manual' } });
    await expect(batches.confirm(scope, second, randomUUID(), 1)).rejects.toMatchObject({ code: 'BATCH_PREVIEW_STALE' });
    await expect(batches.stage(scope, second, randomUUID(), { ...input, version: 1 }))
      .resolves.toMatchObject({ totals: { pending: 1 } });
  });

  it('preserva a origem de duplicidade validada até a reversão do lote dependente', async () => {
    const { scope, movement } = await family();
    const id = await batchId(scope);
    const second = await batchId(scope);
    const input = { version: 0, source: 'inter', lines: [{ position: 1, movement, externalId: 'F001' }] };
    await batches.stage(scope, id, randomUUID(), input);
    await batches.confirm(scope, id, randomUUID(), 1);
    await batches.stage(scope, second, randomUUID(), input);
    await expect(batches.confirm(scope, second, randomUUID(), 1)).resolves.toMatchObject({ totals: { duplicate: 1 } });
    await expect(batches.reverse(scope, id, randomUUID(), 2, 'Reverter origem')).rejects.toMatchObject({ code: 'BATCH_REVERSE_DEPENDENCY' });
    await batches.reverse(scope, second, randomUUID(), 2, 'Reverter lote dependente');
    await expect(batches.reverse(scope, id, randomUUID(), 2, 'Reverter origem')).resolves.toMatchObject({ state: 'reversed' });
  });

  it('fecha o lote após estorno manual simples e libera a identidade para nova importação', async () => {
    const { scope, movement } = await family();
    const original = await batchId(scope);
    const next = await batchId(scope);
    const input = { version: 0, source: 'inter', lines: [{ position: 1, movement, externalId: 'F001' }] };
    await batches.stage(scope, original, randomUUID(), input);
    const confirmed = await batches.confirm(scope, original, randomUUID(), 1);
    const { movementId } = confirmed.lines[0]!;
    await finance.execute(scope, randomUUID(), { type: 'reverseMovement', id: movementId!, version: 1, reason: 'Estorno manual' });
    await expect(batches.reverse(scope, original, randomUUID(), 2, 'Fechar lote já estornado'))
      .resolves.toMatchObject({ state: 'reversed', version: 3 });
    expect((await finance.movements(scope, { status: 'reversed' })).movements).toEqual([
      expect.objectContaining({ id: movementId, version: 2 }),
    ]);
    await expect(batches.stage(scope, next, randomUUID(), input)).resolves.toMatchObject({ totals: { new: 1 } });
    await expect(batches.confirm(scope, next, randomUUID(), 1)).resolves.toMatchObject({ state: 'confirmed' });
    expect((await finance.movements(scope, { status: 'posted' })).movements).toHaveLength(1);
  });

  it('reverte a transação inteira se uma linha falhar na confirmação', async () => {
    const { scope, movement } = await family();
    const { id: disposable } = await finance.execute(scope, randomUUID(), {
      type: 'createAccount', name: 'Conta passageira', institution: null, kind: 'cash',
    });
    const id = await batchId(scope);
    await batches.stage(scope, id, randomUUID(), {
      version: 0, source: 'inter', lines: [{ position: 1, movement }, { position: 2, movement: { ...movement, accountId: disposable } }],
    });
    await finance.execute(scope, randomUUID(), { type: 'archiveAccount', id: disposable, archived: true });
    await expect(batches.confirm(scope, id, randomUUID(), 1)).rejects.toMatchObject({ status: 409 });
    expect((await finance.movements(scope, {})).movements).toHaveLength(0);
    expect(await batches.batch(scope, id)).toMatchObject({ state: 'preview', version: 1 });
  });
});
