import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import type { MovementInput } from '../src/modules/finance/contracts.ts';
import { createPostgresFinanceStore } from '../src/modules/finance/postgres.ts';
import { createPostgresIdentityStore } from '../src/modules/identity/postgres.ts';
import { createPostgresImportBatchStore } from '../src/modules/imports/batches.ts';
import { createPostgresImportStore } from '../src/modules/imports/postgres.ts';
import { interOfxSample } from './fixtures/inter-ofx.ts';

const port = Number(process.env.NIDOVRA_DB_TEST_PORT ?? 0);
const origin = 'https://nidovra.example.test';

describe.skipIf(!port)('fluxo HTTP de importação com dados sintéticos', () => {
  const connection = {
    host: '127.0.0.1', port, database: 'nidovra_test', user: process.env.NIDOVRA_DB_TEST_USER ?? 'postgres',
    password: process.env.POSTGRES_PASSWORD,
  };
  const admin = new Pool(connection);
  const runtime = new Pool({ ...connection, max: 1, options: '-c role=nidovra_app' });
  const identity = createPostgresIdentityStore(admin);
  const finance = createPostgresFinanceStore(runtime);
  const batches = createPostgresImportBatchStore(runtime);
  afterAll(() => Promise.all([admin.end(), runtime.end()]));

  it('prepara OFX do Inter pela API e preserva a deduplicação do original e do FITID', async () => {
    const actorId = 'inter-ofx-' + randomUUID();
    const { id: householdId } = await identity.createHousehold({ actorId, key: randomUUID(), name: 'Família sintética OFX' });
    const scope = { actorId, householdId };
    const { id: accountId } = await finance.execute(scope, randomUUID(), { type: 'createAccount', kind: 'bank', name: 'Conta sintética', institution: null });
    const objects = new Map<string, Uint8Array>();
    const documents = createPostgresImportStore(runtime, {
      put: async (key, bytes) => { objects.set(key, bytes.slice()); },
      get: async (key) => new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(objects.get(key)!); controller.close(); } }),
    });
    const app = createApp(loadConfig({ APP_ENV: 'production', ALLOWED_ORIGINS: origin }), {
      identityStore: identity,
      resolveSession: async () => ({ id: actorId, email: 'ofx@example.test', emailVerified: true }),
    }, finance, undefined, documents, batches);
    const headers = { Cookie: 'session=synthetic', Origin: origin, 'X-Household-Id': householdId };
    const upload = (body = interOfxSample) => app.request('/api/v1/imports/documents', { method: 'POST', body,
      headers: { ...headers, 'Content-Type': 'application/x-ofx', 'X-Filename': 'sintetico.ofx' } });
    const command = (id: string, action: string, value: object, key = randomUUID(), familyId = householdId) =>
      app.request('/api/v1/imports/batches/' + id + '/' + action, { method: 'POST', body: JSON.stringify(value),
        headers: { ...headers, 'X-Household-Id': familyId, 'Content-Type': 'application/json', 'Idempotency-Key': key } });
    const uploaded = await upload();
    expect(uploaded.status).toBe(201);
    const { batchId } = await uploaded.json();
    const previewKey = randomUUID();
    expect((await command(batchId, 'prepare-inter-ofx', { accountId }, randomUUID(), randomUUID())).status).toBe(404);
    const prepared = await command(batchId, 'prepare-inter-ofx', { accountId }, previewKey);
    expect(prepared.status).toBe(200);
    let preview = await prepared.json();
    expect(preview.state).toBe('preview');
    expect(preview.totals.pending).toBeGreaterThan(0);
    expect(await (await command(batchId, 'prepare-inter-ofx', { accountId }, previewKey)).json()).toEqual(preview);
    expect((await command(batchId, 'prepare-inter-ofx', { accountId })).status).toBe(409);
    const refreshed = await command(batchId, 'prepare-inter-ofx', { accountId, version: preview.version });
    expect(refreshed.status).toBe(200);
    preview = await refreshed.json();
    expect((await command(batchId, 'confirm', { version: preview.version })).status).toBe(409);
    const reviewed = await command(batchId, 'review', { version: preview.version,
      decisions: preview.lines.map(({ position }: { position: number }) => ({ position, action: 'new' })) });
    expect(reviewed.status).toBe(200);
    const { version } = await reviewed.json();
    const confirmKey = randomUUID();
    const confirmed = await command(batchId, 'confirm', { version }, confirmKey);
    expect(confirmed.status).toBe(200);
    expect(await (await command(batchId, 'confirm', { version }, confirmKey)).json()).toEqual(await confirmed.json());
    const duplicate = await upload();
    expect(duplicate.status).toBe(200);
    expect(await duplicate.json()).toMatchObject({ batchId, duplicate: true });
    const changedOriginal = await upload(interOfxSample + '\n');
    expect(changedOriginal.status).toBe(201);
    const { batchId: second } = await changedOriginal.json();
    const { id: anotherAccount } = await finance.execute(scope, randomUUID(), {
      type: 'createAccount', kind: 'bank', name: 'Outra conta sintética', institution: null,
    });
    expect((await command(second, 'prepare-inter-ofx', { accountId: anotherAccount })).status).toBe(409);
    const overlap = await command(second, 'prepare-inter-ofx', { accountId });
    expect(overlap.status).toBe(200);
    expect((await overlap.json()).totals.duplicate).toBe(preview.lines.length);
    expect((await finance.movements(scope, { status: 'posted' })).movements).toHaveLength(preview.lines.length);
  });

  it('recebe, revisa, confirma e estorna só o registro criado pelo lote', async () => {
    const actorId = 'import-flow-' + randomUUID();
    const { id: householdId } = await identity.createHousehold({ actorId, key: randomUUID(), name: 'Família de teste de importação' });
    const scope = { actorId, householdId };
    const { id: accountId } = await finance.execute(scope, randomUUID(), {
      type: 'createAccount', kind: 'bank', name: 'Conta de teste', institution: null,
    });
    const fields: MovementInput = { accountId, categoryId: null, kind: 'expense', direction: 'out',
      amountCents: '350', date: '2026-11-30', description: 'Compra de teste', note: null };
    const manual = await finance.execute(scope, randomUUID(), { type: 'recordMovement', movement: fields });
    const objects = new Map<string, Uint8Array>();
    const documents = createPostgresImportStore(runtime, {
      put: async (key, value) => { objects.set(key, value.slice()); },
      get: async (key) => new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(objects.get(key)!); controller.close(); },
      }),
    });
    const headers = { Cookie: 'session=synthetic', Origin: origin, 'X-Household-Id': householdId };
    const app = createApp(loadConfig({ APP_ENV: 'production', ALLOWED_ORIGINS: origin }), {
      identityStore: identity,
      resolveSession: async () => ({ id: actorId, email: 'fixture@example.test', emailVerified: true }),
    }, finance, undefined, documents, batches);
    const upload = () => app.request('/api/v1/imports/documents', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'text/csv', 'X-Filename': 'sintetico.csv' },
      body: 'Data;Descrição;Valor\n30/11/2026;Compra de teste;-3,50\n30/11/2026;Compra nova;-7,00\n',
    });
    const uploaded = await upload();
    expect(uploaded.status).toBe(201);
    const { batchId } = await uploaded.json();
    expect(objects.size).toBe(1);
    const endpoint = '/api/v1/imports/batches/' + batchId;
    const read = async () => {
      const result = await app.request(endpoint, { headers });
      expect(result.status).toBe(200);
      return result.json();
    };
    const command = (action: string, body: object, key = randomUUID()) => app.request(endpoint + '/' + action, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(body),
    });
    const initial = await read();
    expect(initial.state).toBe('uploaded');
    // A fixture simula a entrega de linhas normalizadas por um adaptador. Não declara um layout bancário compatível.
    await batches.stage(scope, batchId, randomUUID(), {
      version: initial.version, source: 'fixture-csv',
      lines: [{ position: 1, movement: fields }, { position: 2, movement: { ...fields, amountCents: '700', description: 'Compra nova' } }],
    });
    const preview = await read();
    expect(preview.totals).toMatchObject({ pending: 1, new: 1 });
    expect((await command('confirm', { version: preview.version })).status).toBe(409);
    const reviewed = await command('review', {
      version: preview.version, decisions: [{ position: 1, action: 'link', movementId: manual.id }],
    });
    expect(reviewed.status).toBe(200);
    const ready = await reviewed.json();
    const confirmKey = randomUUID();
    const [first, replay] = await Promise.all([
      command('confirm', { version: ready.version }, confirmKey),
      command('confirm', { version: ready.version }, confirmKey),
    ]);
    expect(first.status).toBe(200);
    expect(replay.status).toBe(200);
    const confirmed = await first.json();
    expect(await replay.json()).toEqual(confirmed);
    expect(await finance.movements(scope, { status: 'posted' })).toMatchObject({ totals: { expenseCents: '1050' } });
    const reversed = await command('reverse', { version: confirmed.version, reason: 'Teste de estorno integral' });
    expect(reversed.status).toBe(200);
    expect((await reversed.json()).state).toBe('reversed');
    const history = await app.request(endpoint + '/history', { headers });
    expect(history.status).toBe(200);
    expect((await history.json()).entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ state: 'confirmed', actorId }), expect.objectContaining({ state: 'reversed', actorId }),
    ]));
    const statement = await finance.movements(scope, { status: 'posted' });
    expect(statement.totals.expenseCents).toBe('350');
    expect(statement.movements.map(({ id }) => id)).toEqual([manual.id]);
    const duplicate = await upload();
    expect(duplicate.status).toBe(200);
    expect(await duplicate.json()).toMatchObject({ batchId, duplicate: true });
  });
});
