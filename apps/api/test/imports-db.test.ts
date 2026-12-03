import { createHash, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createPostgresIdentityStore } from '../src/modules/identity/postgres.ts';
import type { FinanceScope } from '../src/modules/finance/contracts.ts';
import { createPostgresImportStore } from '../src/modules/imports/postgres.ts';
import { createPostgresReservationCleanup } from '../src/modules/imports/reservation-cleanup.ts';

const port = Number(process.env.NIDOVRA_DB_TEST_PORT ?? 0);

describe.skipIf(!port)('recebimento de documentos em PostgreSQL isolado', () => {
  const connection = {
    host: '127.0.0.1', port, database: 'nidovra_test', user: process.env.NIDOVRA_DB_TEST_USER ?? 'postgres',
    password: process.env.POSTGRES_PASSWORD,
  };
  const pool = new Pool(connection);
  const runtime = new Pool({ ...connection, max: 1, options: '-c role=nidovra_app' });
  const identity = createPostgresIdentityStore(pool);
  afterAll(() => Promise.all([pool.end(), runtime.end()]));

  async function family(): Promise<FinanceScope> {
    const actorId = 'documentos-' + randomUUID();
    const { id: householdId } = await identity.createHousehold({ actorId, key: randomUUID(), name: 'Família documentos' });
    return { actorId, householdId };
  }

  const bytes = new TextEncoder().encode('Data;Valor\n2026-12-01;10,00\n');
  const document = {
    name: 'extrato.csv', format: 'csv' as const, sizeBytes: bytes.byteLength,
    sha256: createHash('sha256').update(bytes).digest('hex'), bytes,
  };

  function storageFixture() {
    const objects = new Map<string, Uint8Array>();
    const storage = {
      put: vi.fn(async (key: string, data: Uint8Array) => { objects.set(key, data.slice()); }),
      get: vi.fn(async (key: string) => {
        const data = objects.get(key);
        if (!data) throw new Error('Objeto ausente');
        return new ReadableStream<Uint8Array>({ start(c) { c.enqueue(data); c.close(); } });
      }),
    };
    return { objects, storage, store: createPostgresImportStore(runtime, storage) };
  }

  async function records(scope: FinanceScope) {
    const result = await pool.query<{ id: string; chave_objeto: string; lote_id: string | null; registrado_por: string }>(`
      SELECT d.id, d.chave_objeto, l.id AS lote_id, l.registrado_por
      FROM public.documentos_importacao AS d
      LEFT JOIN public.lotes_importacao AS l ON l.familia_id = d.familia_id AND l.documento_id = d.id
      WHERE d.familia_id = $1`, [scope.householdId]);
    return result.rows;
  }

  it('deduplica por família e hash sob concorrência e impede download cruzado', async () => {
    const scope = await family();
    const outsider = await family();
    const { storage, store } = storageFixture();
    const [first, second] = await Promise.all([store.upload(scope, document), store.upload(scope, document)]);
    expect(first.document).toEqual(second.document);
    expect(first.batchId).toBe(second.batchId);
    expect([first.duplicate, second.duplicate].sort()).toEqual([false, true]);
    expect(await records(scope)).toEqual([expect.objectContaining({ id: first.document.id, lote_id: first.batchId })]);
    const [key] = storage.put.mock.calls[0]!;
    expect(key).toMatch(/^imports\/[0-9a-f-]{36}$/);
    expect(new Set(storage.put.mock.calls.map(([object]) => object))).toEqual(new Set([key]));
    await expect(store.download(outsider, first.document.id)).rejects.toMatchObject({ status: 404 });
    expect(storage.get).not.toHaveBeenCalled();
    const opened = await store.download(scope, first.document.id);
    expect(opened.document).toEqual(first.document);
    expect(await new Response(opened.body).text()).toBe(new TextDecoder().decode(bytes));
    const crossFamily = await store.upload(outsider, document);
    expect(crossFamily).toMatchObject({ duplicate: false });
    expect(crossFamily.document.id).not.toBe(first.document.id);
    expect(storage.put.mock.lastCall?.[0]).not.toBe(key);
  });

  it('recupera reserva rastreada após PUT sem resposta, conservando a mesma chave', async () => {
    const scope = await family();
    const { storage, store } = storageFixture();
    const put = storage.put.getMockImplementation()!;
    storage.put.mockImplementationOnce(async (key, data) => {
      await put(key, data);
      throw new Error('Resposta perdida após gravação');
    });
    await expect(store.upload(scope, document)).rejects.toMatchObject({ status: 503 });
    const [pending] = await records(scope);
    expect(pending).toMatchObject({ lote_id: null });
    await expect(store.download(scope, pending!.id)).rejects.toMatchObject({ status: 404 });
    expect(storage.get).not.toHaveBeenCalled();
    const recovered = await store.upload(scope, { ...document, name: 'reenvio.csv' });
    expect(recovered).toMatchObject({ document: { id: pending!.id, name: document.name }, duplicate: false });
    expect(await records(scope)).toEqual([expect.objectContaining({ id: pending!.id, lote_id: expect.any(String) })]);
    expect(storage.put.mock.calls.map(([key]) => key)).toEqual(Array.from({ length: 2 }, () => `imports/${pending!.chave_objeto}`));
  });

  it('revalida o vínculo após PUT e permite a recuperação por outro integrante ativo', async () => {
    const owner = await family();
    const scope = { householdId: owner.householdId, actorId: 'documentos-membro-' + randomUUID() };
    await pool.query("INSERT INTO public.memberships (household_id, auth_user_id, role) VALUES ($1, $2, 'member')",
      [scope.householdId, scope.actorId]);
    const { storage, store } = storageFixture();
    const put = storage.put.getMockImplementation()!;
    storage.put.mockImplementationOnce(async (key, data) => {
      await put(key, data);
      await pool.query("UPDATE public.memberships SET status = 'revoked' WHERE household_id = $1 AND auth_user_id = $2",
        [scope.householdId, scope.actorId]);
    });
    await expect(store.upload(scope, document)).rejects.toMatchObject({ status: 404 });
    const [pending] = await records(scope);
    expect(pending).toMatchObject({ lote_id: null });
    const recovered = await store.upload(owner, document);
    expect(recovered.document.id).toBe(pending!.id);
    expect(await records(owner)).toEqual([expect.objectContaining({ id: pending!.id, registrado_por: scope.actorId })]);
  });

  it('rejeita confirmação de PUT atrasado após a chave ser aposentada e recupera pelo reenvio', async () => {
    const scope = await family();
    const { objects, storage, store } = storageFixture();
    const cleanup = createPostgresReservationCleanup(runtime, { remove: async (key) => { objects.delete(key); } });
    const put = storage.put.getMockImplementation()!;
    storage.put.mockImplementationOnce(async (key, data) => {
      await pool.query(`
        UPDATE public.documentos_importacao SET ultimo_envio_em=now()-interval '25 hours' WHERE familia_id=$1`,
      [scope.householdId]);
      await expect(cleanup.run(scope)).resolves.toMatchObject({ retired: 1, removed: 1 });
      await put(key, data);
    });
    await expect(store.upload(scope, document)).rejects.toMatchObject({ status: 409, code: 'DOCUMENT_RESERVATION_CHANGED' });
    const [pending] = await records(scope);
    expect(pending).toMatchObject({ lote_id: null });
    await expect(store.download(scope, pending!.id)).rejects.toMatchObject({ status: 404 });
    const uploaded = await store.upload(scope, document);
    expect(uploaded).toMatchObject({ document: { id: pending!.id }, batchId: expect.any(String), duplicate: false });
    expect(storage.put.mock.calls[0]![0]).not.toBe(storage.put.mock.calls[1]![0]);
    expect((await records(scope))[0]?.lote_id).toBe(uploaded.batchId);
  });
});
