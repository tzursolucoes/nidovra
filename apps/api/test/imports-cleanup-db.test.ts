import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createPostgresIdentityStore } from '../src/modules/identity/postgres.ts';
import type { FinanceScope } from '../src/modules/finance/contracts.ts';
import { createPostgresReservationCleanup } from '../src/modules/imports/reservation-cleanup.ts';

const port = Number(process.env.NIDOVRA_DB_TEST_PORT ?? 0);

describe.skipIf(!port)('limpeza de objetos de importação em PostgreSQL isolado', () => {
  const connection = {
    host: '127.0.0.1', port, database: 'nidovra_test', user: process.env.NIDOVRA_DB_TEST_USER ?? 'postgres',
    password: process.env.POSTGRES_PASSWORD,
  };
  const admin = new Pool(connection);
  const runtime = new Pool({ ...connection, max: 1, options: '-c role=nidovra_app' });
  const identity = createPostgresIdentityStore(admin);
  afterAll(() => Promise.all([admin.end(), runtime.end()]));

  async function household(): Promise<FinanceScope> {
    const actorId = 'limpeza-' + randomUUID();
    const { id: householdId } = await identity.createHousehold({ actorId, key: randomUUID(), name: 'Limpeza de importação' });
    return { householdId, actorId };
  }

  async function reservation(scope: FinanceScope, age: '3 hours' | '2 days', ready = false) {
    const id = randomUUID();
    const key = randomUUID();
    await admin.query(`
      INSERT INTO public.documentos_importacao
        (familia_id,id,sha256,nome,formato,tamanho_bytes,chave_objeto,registrado_por,ultimo_envio_em)
      VALUES ($1,$2,$3,'extrato.csv','csv',7,$4,$5,now()-$6::interval)`,
    [scope.householdId, id, randomUUID().replaceAll('-', '').repeat(2), key, scope.actorId, age]);
    if (ready) {
      await admin.query(`
        INSERT INTO public.lotes_importacao (familia_id,documento_id,registrado_por) VALUES ($1,$2,$3)`,
      [scope.householdId, id, scope.actorId]);
    }
    return { id, key };
  }

  async function currentKey(id: string) {
    const { rows: [row] } = await admin.query<{ chave_objeto: string }>(
      'SELECT chave_objeto FROM public.documentos_importacao WHERE id=$1', [id]);
    return row!.chave_objeto;
  }

  it('aposenta somente chaves antigas sem lote da família administrada', async () => {
    const scope = await household();
    const other = await household();
    const stale = await reservation(scope, '2 days');
    const fresh = await reservation(scope, '3 hours');
    const completed = await reservation(scope, '2 days', true);
    const foreign = await reservation(other, '2 days');
    const member = { householdId: scope.householdId, actorId: 'membro-' + randomUUID() };
    await admin.query("INSERT INTO public.memberships (household_id,auth_user_id,role) VALUES ($1,$2,'member')",
      [member.householdId, member.actorId]);
    const remove = vi.fn(async (_key: string) => {});
    const cleanup = createPostgresReservationCleanup(runtime, { remove });

    await expect(cleanup.run(member)).rejects.toMatchObject({ status: 403 });
    await expect(cleanup.run({ householdId: scope.householdId, actorId: other.actorId })).rejects.toMatchObject({ status: 404 });
    expect(remove).not.toHaveBeenCalled();
    expect(await cleanup.run(scope)).toEqual({ retired: 1, removed: 1, failed: 0 });
    expect(remove.mock.calls).toEqual([['imports/' + stale.key]]);
    expect(await currentKey(stale.id)).not.toBe(stale.key);
    expect(await currentKey(fresh.id)).toBe(fresh.key);
    expect(await currentKey(completed.id)).toBe(completed.key);
    expect(await currentKey(foreign.id)).toBe(foreign.key);
  });

  it('coordena concorrência, persiste falha e reexamina chaves aposentadas após limpeza', async () => {
    const scope = await household();
    const stale = await reservation(scope, '2 days');
    let started!: () => void;
    let release!: () => void;
    const ready = new Promise<void>((resolve) => { started = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const remove = vi.fn(async (_key: string) => {}).mockImplementationOnce(async () => {
      started();
      await gate;
      throw new Error('falha temporária de transporte');
    });
    const cleanup = createPostgresReservationCleanup(runtime, { remove });
    const first = cleanup.run(scope);
    await ready;
    try {
      expect(await cleanup.run(scope)).toEqual({ retired: 0, removed: 0, failed: 0 });
      expect(remove).toHaveBeenCalledTimes(1);
    } finally {
      release();
    }
    expect(await first).toEqual({ retired: 1, removed: 0, failed: 1 });

    await admin.query(`
      UPDATE public.objetos_importacao_retidos
      SET retirado_em=now()-interval '3 days',ultima_tentativa_em=now()-interval '2 hours'
      WHERE familia_id=$1 AND chave_objeto=$2`, [scope.householdId, stale.key]);
    expect(await cleanup.run(scope)).toEqual({ retired: 0, removed: 1, failed: 0 });
    expect(await cleanup.run(scope)).toEqual({ retired: 0, removed: 0, failed: 0 });

    // O tombstone persiste e torna inofensivo um PUT tardio para a chave antiga.
    await admin.query(`
      UPDATE public.objetos_importacao_retidos
      SET ultima_tentativa_em=now()-interval '2 days',limpo_em=now()-interval '2 days'
      WHERE familia_id=$1 AND chave_objeto=$2`, [scope.householdId, stale.key]);
    expect(await cleanup.run(scope)).toEqual({ retired: 0, removed: 1, failed: 0 });
    expect(remove.mock.calls).toEqual(Array.from({ length: 3 }, () => ['imports/' + stale.key]));
  });

  it('não chama o armazenamento se a chave aposentada reaparecer como ativa', async () => {
    const scope = await household();
    const other = await household();
    const stale = await reservation(scope, '2 days');
    const foreign = await reservation(other, '3 hours', true);
    const remove = vi.fn(async (_key: string) => {});
    const cleanup = createPostgresReservationCleanup(runtime, { remove });
    expect(await cleanup.run(scope)).toEqual({ retired: 1, removed: 1, failed: 0 });
    // Simula reintrodução por um processo externo com privilégios administrativos.
    await admin.query('UPDATE public.documentos_importacao SET chave_objeto=$1 WHERE familia_id=$2 AND id=$3',
      [stale.key, other.householdId, foreign.id]);
    await admin.query(`
      UPDATE public.objetos_importacao_retidos
      SET retirado_em=now()-interval '3 days',ultima_tentativa_em=now()-interval '2 days',limpo_em=now()-interval '2 days'
      WHERE familia_id=$1 AND chave_objeto=$2`, [scope.householdId, stale.key]);
    expect(await cleanup.run(scope)).toEqual({ retired: 0, removed: 0, failed: 0 });
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
