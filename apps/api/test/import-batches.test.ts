import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import type { IdentityDependencies } from '../src/modules/identity/contracts.ts';
import type { BatchStore, BatchView } from '../src/modules/imports/batch-contracts.ts';

const origin = 'https://nidovra.example.test';
const householdId = 'db906643-14d0-4606-8e67-ffc94f832287';
const id = '75c4e083-1f45-4585-a105-d5920d67cff0';
const key = '335d2fdd-3e95-437b-9dd9-a081421f988f';
const path = '/api/v1/imports/batches/' + id;
const headers = { Cookie: 'session=test', 'X-Household-Id': householdId };
const view: BatchView = { id, documentId: key, state: 'preview', version: 1, lines: [],
  totals: { new: 0, linked: 0, duplicate: 0, pending: 0, rejected: 0 } };

function fixture() {
  const getMembership = vi.fn().mockResolvedValue({ householdId, role: 'member' });
  const identity: IdentityDependencies = {
    resolveSession: async (request) => request.headers.get('Cookie')
      ? { id: 'titular', email: 'teste@example.test', emailVerified: true } : null,
    identityStore: { getMembership } as unknown as IdentityDependencies['identityStore'],
  };
  const batches = {
    batch: vi.fn<BatchStore['batch']>().mockResolvedValue(view), stage: vi.fn<BatchStore['stage']>(),
    history: vi.fn<BatchStore['history']>().mockResolvedValue({ entries: [], nextCursor: null }),
    review: vi.fn<BatchStore['review']>().mockResolvedValue(view), confirm: vi.fn<BatchStore['confirm']>().mockResolvedValue(view),
    reverse: vi.fn<BatchStore['reverse']>().mockResolvedValue(view),
  };
  const config = loadConfig({ APP_ENV: 'production', ALLOWED_ORIGINS: origin });
  return { app: createApp(config, identity, undefined, undefined, undefined, batches), batches, getMembership };
}

function post(body: unknown, more: Record<string, string> = {}) {
  return { method: 'POST', headers: { ...headers, Origin: origin, 'Idempotency-Key': key,
    'Content-Type': 'application/json', ...more }, body: JSON.stringify(body) };
}

describe('contrato HTTP dos lotes de importação', () => {
  it('autoriza a prévia somente para membro ativo e não expõe o caminho interno de normalização', async () => {
    const { app, batches, getMembership } = fixture();
    expect((await app.request(path)).status).toBe(401);
    getMembership.mockResolvedValueOnce(null);
    expect((await app.request(path, { headers })).status).toBe(404);
    expect(batches.batch).not.toHaveBeenCalled();
    const response = await app.request(path, { headers });
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual(view);
    expect((await app.request(path + '/history?after=-1', { headers })).status).toBe(422);
    expect((await app.request(path + '/history?after=0', { headers })).status).toBe(200);
    expect(batches.history).toHaveBeenCalledWith({ householdId, actorId: 'titular' }, id, 0);
    expect((await app.request(path + '/stage', post({ lines: [] }))).status).toBe(404);
    expect(batches.stage).not.toHaveBeenCalled();
  });

  it('exige origem, versão e idempotência e limita as alterações das linhas', async () => {
    const { app, batches } = fixture();
    expect((await app.request(path + '/confirm', post({ version: 1 }, { Origin: 'https://fora.test' }))).status).toBe(403);
    expect((await app.request(path + '/confirm', post({ version: '1' }))).status).toBe(422);
    expect((await app.request(path + '/confirm', post({ version: 1 }, { 'Idempotency-Key': 'inválida' }))).status).toBe(422);
    expect((await app.request(path + '/confirm', post({ version: 1 }, { 'Content-Type': 'text/plain' }))).status).toBe(415);
    expect((await app.request(path + '/review', post({ version: 1, decisions: [{ position: 1, action: 'link' }] }))).status).toBe(422);
    expect((await app.request(path + '/review', post({ version: 1, decisions: [{ position: 1, action: 'new', amountCents: '100' }] }))).status).toBe(422);
    expect(batches.confirm).not.toHaveBeenCalled();
    expect(batches.review).not.toHaveBeenCalled();
    expect((await app.request(path + '/review', post({ version: 1, decisions: [{ position: 1, action: 'new', categoryId: null }] }))).status).toBe(200);
    expect(batches.review).toHaveBeenCalledWith({ householdId, actorId: 'titular' }, id, key,
      { version: 1, decisions: [{ position: 1, action: 'new', categoryId: null }] });
    expect((await app.request(path + '/confirm', post({ version: 2 }))).status).toBe(200);
    expect(batches.confirm).toHaveBeenCalledWith({ householdId, actorId: 'titular' }, id, key, 2);
    expect((await app.request(path + '/reverse', post({ version: 3, reason: '  Erro na conciliação  ' }))).status).toBe(200);
    expect(batches.reverse).toHaveBeenCalledWith({ householdId, actorId: 'titular' }, id, key, 3, 'Erro na conciliação');
  });
});
