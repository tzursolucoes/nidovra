import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { FinanceError } from '../src/modules/finance/contracts.ts';
import type { IdentityDependencies } from '../src/modules/identity/contracts.ts';

const origin = 'https://nidovra.example.test';
const householdId = 'db906643-14d0-4606-8e67-ffc94f832287';
const resourceId = '75c4e083-1f45-4585-a105-d5920d67cff0';
const key = '335d2fdd-3e95-437b-9dd9-a081421f988f';
const headers = { Cookie: 'session=synthetic', 'X-Household-Id': householdId };
const invoiceUrl = '/api/v1/invoices/' + resourceId;
const revisionUrl = '/api/v1/purchases/' + resourceId + '/installments/' + key + '/revisions';
const config = loadConfig({ APP_ENV: 'production', ALLOWED_ORIGINS: origin });

function fixture() {
  const cards = {
    cards: vi.fn(), purchases: vi.fn(), invoices: vi.fn(),
    createCard: vi.fn(), createInvoice: vi.fn(), createPurchase: vi.fn(), attachInstallment: vi.fn(),
    addCharge: vi.fn(), settle: vi.fn(), allocateSettlement: vi.fn(), reviseCharge: vi.fn(), invoice: vi.fn(),
    reviseInstallment: vi.fn(), installmentRevisions: vi.fn(),
  };
  const getMembership = vi.fn().mockResolvedValue({ householdId, role: 'member' });
  const identity: IdentityDependencies = {
    resolveSession: async (request) => request.headers.has('Cookie')
      ? { id: 'titular', email: 'titular@example.test', emailVerified: true } : null,
    identityStore: { getMembership } as unknown as IdentityDependencies['identityStore'],
  };
  return { app: createApp(config, identity, undefined, cards), cards, getMembership };
}

function write(body: object, extraHeaders: Record<string, string> = {}) {
  return {
    method: 'POST',
    headers: { ...headers, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': key, ...extraHeaders },
    body: JSON.stringify(body),
  };
}

describe('contratos HTTP de cartões', () => {
  it('exige sessão e vínculo ativo antes de ler a fatura da família', async () => {
    const { app, cards, getMembership } = fixture();
    expect((await app.request(invoiceUrl)).status).toBe(401);
    getMembership.mockResolvedValueOnce(null);
    expect((await app.request(invoiceUrl, { headers })).status).toBe(404);
    expect(cards.invoice).not.toHaveBeenCalled();
    cards.invoice.mockResolvedValueOnce({ outstandingCents: '12345' });
    const response = await app.request(invoiceUrl, { headers });
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ outstandingCents: '12345' });
    expect(cards.invoice).toHaveBeenCalledWith({ householdId, actorId: 'titular' }, resourceId);
  });

  it('respeita origem, tipo de conteúdo, idempotência, centavos e agenda explícita', async () => {
    const { app, cards } = fixture();
    const purchase = { cardId: resourceId, description: 'Compra', date: '2026-12-01',
      dueDates: ['2026-12-15', '2027-01-15'], amountCents: '12345' };
    const url = '/api/v1/purchases';
    expect((await app.request(url, write(purchase, { Origin: 'https://external.test' }))).status).toBe(403);
    expect((await app.request(url, write(purchase, { 'Content-Type': 'text/plain' }))).status).toBe(415);
    expect((await app.request(url, write(purchase, { 'Idempotency-Key': '' }))).status).toBe(422);
    expect((await app.request(url, write(purchase))).status).toBe(422);
    expect((await app.request(url, write({ ...purchase, amountCents: 123.45, equalInstallments: true }))).status).toBe(422);
    expect(cards.createPurchase).not.toHaveBeenCalled();
    cards.createPurchase.mockResolvedValueOnce({ id: resourceId, installmentIds: [resourceId, key] });
    expect((await app.request(url, write({ ...purchase, actorId: 'forjado', equalInstallments: true }))).status).toBe(201);
    expect(cards.createPurchase).toHaveBeenCalledWith({ householdId, actorId: 'titular' }, purchase, key);
  });

  it('obtém o pagamento pelo movimento e devolve o conflito de negócio', async () => {
    const { app, cards } = fixture();
    cards.settle.mockRejectedValueOnce(new FinanceError(409, 'CARD_CONFLICT', 'Pagamento excede o saldo.'));
    const response = await app.request(invoiceUrl + '/settlements', write({ movementId: key, amountCents: '1' }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'CARD_CONFLICT', requestId: expect.any(String) });
    expect(cards.settle).toHaveBeenCalledWith({ householdId, actorId: 'titular' }, resourceId, key, key);
  });

  it('exige confirmação, versão, evidência e vencimento coerente com a ação', async () => {
    const { app, cards } = fixture();
    const revision = {
      action: 'anticipate', confirmed: true, expectedVersion: 0,
      reason: 'Antecipação confirmada', evidenceReference: 'Protocolo 125', dueOn: '2026-12-12',
    };
    expect((await app.request(revisionUrl, write(revision, { Origin: 'https://external.test' }))).status).toBe(403);
    expect((await app.request(revisionUrl, write({ ...revision, confirmed: false }))).status).toBe(422);
    expect((await app.request(revisionUrl, write({ ...revision, expectedVersion: -1 }))).status).toBe(422);
    expect((await app.request(revisionUrl, write({ ...revision, evidenceReference: '' }))).status).toBe(422);
    expect((await app.request(revisionUrl, write({ ...revision, dueOn: '2026-02-29' }))).status).toBe(422);
    expect((await app.request(revisionUrl, write({ ...revision, action: 'cancel' }))).status).toBe(422);
    expect(cards.reviseInstallment).not.toHaveBeenCalled();
    cards.reviseInstallment.mockResolvedValueOnce({ id: resourceId, version: 1 });
    const response = await app.request(revisionUrl, write({ ...revision, actorId: 'forjado', amountCents: '1' }));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: resourceId, version: 1 });
    expect(cards.reviseInstallment).toHaveBeenCalledWith(
      { householdId, actorId: 'titular' }, resourceId, key, revision, key,
    );
  });

  it('autoriza e pagina o histórico da parcela', async () => {
    const { app, cards, getMembership } = fixture();
    expect((await app.request(revisionUrl)).status).toBe(401);
    getMembership.mockResolvedValueOnce(null);
    expect((await app.request(revisionUrl, { headers })).status).toBe(404);
    expect((await app.request(revisionUrl + '?cursor=inválido', { headers })).status).toBe(422);
    expect(cards.installmentRevisions).not.toHaveBeenCalled();
    cards.installmentRevisions.mockResolvedValueOnce({ revisions: [], nextCursor: null });
    const response = await app.request(revisionUrl + '?cursor=1', { headers });
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ revisions: [], nextCursor: null });
    expect(cards.installmentRevisions).toHaveBeenCalledWith(
      { householdId, actorId: 'titular' }, resourceId, key, 1,
    );
  });
});
