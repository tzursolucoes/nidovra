import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import type { IdentityDependencies } from '../src/modules/identity/contracts.ts';
import type { FinanceStore } from '../src/modules/finance/contracts.ts';

const origin = 'https://nidovra.example.test';
const householdId = 'db906643-14d0-4606-8e67-ffc94f832287';
const accountId = '75c4e083-1f45-4585-a105-d5920d67cff0';
const key = '335d2fdd-3e95-437b-9dd9-a081421f988f';
const config = loadConfig({ APP_ENV: 'production', ALLOWED_ORIGINS: origin });

function fixture() {
  const execute = vi.fn<FinanceStore['execute']>().mockResolvedValue({ id: accountId });
  const accounts = vi.fn<FinanceStore['accounts']>().mockResolvedValue([]);
  const store: FinanceStore = { execute, accounts, categories: vi.fn(), movements: vi.fn() };
  const identity: IdentityDependencies = {
    resolveSession: async (request) => request.headers.has('Cookie')
      ? { id: 'titular', email: 'titular@example.test', emailVerified: true } : null,
    identityStore: { getMembership: vi.fn().mockResolvedValue({ householdId, role: 'member' }) } as unknown as IdentityDependencies['identityStore'],
  };
  return { app: createApp(config, identity, store), execute, accounts, identity };
}

const movement = {
  accountId, direction: 'in', kind: 'income', amountCents: '12345', date: '2026-11-30', description: 'Recebimento',
};

function mutation(body: object, requestOrigin = origin) {
  return {
    method: 'POST', headers: {
      Origin: requestOrigin, Cookie: 'session=synthetic', 'Content-Type': 'application/json',
      'Idempotency-Key': key, 'X-Household-Id': householdId,
    }, body: JSON.stringify(body),
  };
}

describe('contratos HTTP de movimentações', () => {
  it('exige sessão e valida o vínculo antes de consultar a família solicitada', async () => {
    const { app, accounts, identity } = fixture();
    const headers = { 'X-Household-Id': householdId };
    expect((await app.request('/api/v1/accounts', { headers })).status).toBe(401);
    vi.mocked(identity.identityStore.getMembership).mockResolvedValueOnce(null);
    const rejected = await app.request('/api/v1/accounts', { headers: { ...headers, Cookie: 'session=synthetic' } });
    expect(rejected.status).toBe(404);
    expect(accounts).not.toHaveBeenCalled();
    const response = await app.request('/api/v1/accounts', { headers: { ...headers, Cookie: 'session=synthetic' } });
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ accounts: [] });
    expect(accounts).toHaveBeenCalledWith({ householdId, actorId: 'titular' });
  });

  it('preserva os centavos e deriva o contexto apenas da sessão e do cabeçalho validado', async () => {
    const { app, execute } = fixture();
    const response = await app.request('/api/v1/movements', mutation({ ...movement, actorId: 'forjado' }));
    expect(response.status).toBe(201);
    expect(execute).toHaveBeenCalledWith({ householdId, actorId: 'titular' }, key, {
      type: 'recordMovement', movement: { ...movement, categoryId: null, note: null },
    });
  });

  it('rejeita origem externa, moeda inválida, data inexistente e valores fracionários', async () => {
    const { app, execute } = fixture();
    expect((await app.request('/api/v1/movements', mutation(movement, 'https://external.test'))).status).toBe(403);
    expect((await app.request('/api/v1/accounts', mutation({ name: 'Conta', kind: 'bank', currency: 'USD' }))).status).toBe(422);
    expect((await app.request('/api/v1/movements', mutation({ ...movement, date: '2026-02-29' }))).status).toBe(422);
    expect((await app.request('/api/v1/movements', mutation({ ...movement, amountCents: 123.45 }))).status).toBe(422);
    expect(execute).not.toHaveBeenCalled();
  });
});
