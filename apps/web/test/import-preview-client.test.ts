import { expect, it, vi } from 'vitest';
import { createImportUploadClient, ImportUploadError } from '../src/features/transactions/import-upload-client';

const batch = {
  id: 'lote-de-teste', documentId: 'arquivo-de-teste', state: 'preview', version: 1, lines: [],
  totals: { new: 0, linked: 0, duplicate: 0, pending: 0, rejected: 0 },
};
const statement = { balanceCents: '-350', balanceDate: '2026-11-05' };

it.each(['ofx', 'pdf'] as const)('consulta e processa %s com a família, a versão e a chave recebidas', async (format) => {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(batch))
    .mockResolvedValueOnce(Response.json({ ...batch, statement }))
    .mockResolvedValueOnce(Response.json({ ...batch, state: 'review', version: 2 }))
    .mockResolvedValueOnce(Response.json({ ...batch, state: 'confirmed', version: 3 }));
  const api = createImportUploadClient('familia', fetcher);
  const controller = new AbortController();
  const key = 'chave-para-reenvio';
  expect(await api.batch(batch.id, controller.signal)).toEqual(batch);
  expect(await api.prepareStatement(batch.id, 'inter', format, { accountId: 'conta', version: 1 }, key, controller.signal)).toEqual({ ...batch, statement });
  await api.review(batch.id, { version: 1, decisions: [{ position: 1, action: 'link', movementId: 'existente' }] }, key, controller.signal);
  await api.confirm(batch.id, 2, key, controller.signal);
  const calls = fetcher.mock.calls;
  expect(calls.map(([url]) => url)).toEqual(['', '/prepare-inter-' + format, '/review', '/confirm'].map(suffix => `/api/v1/imports/batches/${batch.id}${suffix}`));
  expect(calls.map(([, init]) => init?.body && JSON.parse(init.body as string))).toEqual([
    undefined, { accountId: 'conta', version: 1 }, { version: 1, decisions: [{ position: 1, action: 'link', movementId: 'existente' }] }, { version: 2 },
  ]);
  for (const [, init] of calls) {
    expect(init).toMatchObject({ credentials: 'include', cache: 'no-store', redirect: 'error' });
    expect(new Headers(init?.headers).get('X-Household-Id')).toBe('familia');
    expect(new Headers(init?.headers).get('Idempotency-Key')).toBe(init?.method === 'POST' ? key : null);
  }
  controller.abort();
  expect(calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
});

it('retorna o identificador e formato efetivo do documento recebido', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ batchId: batch.id, duplicate: true, document: { format: 'ofx' } }));
  const client = createImportUploadClient('familia', fetcher);
  const signal = new AbortController().signal;
  expect(await client.upload(new File(['conteúdo sintético'], 'teste.ofx'), signal)).toEqual({ batchId: batch.id, duplicate: true, format: 'ofx' });
});

it('exige o formato reconhecido pela API no recibo do original', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ batchId: batch.id, duplicate: false }));
  const client = createImportUploadClient('familia', fetcher);
  const signal = new AbortController().signal;
  await expect(client.upload(new File(['conteúdo sintético'], 'teste.ofx'), signal)).rejects.toMatchObject({ status: 502 });
});

it('rejeita prévias malformadas e preserva conflito de versão da API', async () => {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ ...batch, statement: { ...statement, balanceCents: 350 } }))
    .mockResolvedValueOnce(Response.json({ code: 'BATCH_VERSION_CONFLICT' }, { status: 409 }));
  const client = createImportUploadClient('familia', fetcher);
  const signal = new AbortController().signal;
  await expect(client.prepareStatement(batch.id, 'inter', 'csv', { accountId: 'conta' }, 'chave', signal)).rejects.toMatchObject({ status: 502 });
  const conflict = client.confirm(batch.id, 1, 'chave', signal);
  await expect(conflict).rejects.toBeInstanceOf(ImportUploadError);
  await expect(conflict).rejects.toMatchObject({ status: 409, code: 'BATCH_VERSION_CONFLICT' });
});

it('prepara CSV do Nubank e mantém o saldo indisponível', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ ...batch, statement: null }));
  const client = createImportUploadClient('familia', fetcher);
  const signal = new AbortController().signal;
  expect(await client.prepareStatement(batch.id, 'nubank', 'csv', { accountId: 'conta' }, 'chave', signal))
    .toEqual({ ...batch, statement: null });
  expect(fetcher.mock.calls[0]?.[0]).toBe('/api/v1/imports/batches/' + batch.id + '/prepare-nubank-csv');
});

it('detecta OFX de cartão no recibo e chama a prévia de conferência sem comando de caixa', async () => {
  const preview = { periodStart: '2024-02-01', periodEnd: '2024-02-29', balanceDate: '2024-02-29',
    balanceCents: '-16024', lines: [{ position: 1, date: '2024-02-01', description: 'Compra sintética',
      kind: 'charge', amountCents: '1750', installment: { number: 1, total: 3 } }] };
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ duplicate: false, batchId: batch.id, document: { format: 'ofx' }, statementKind: 'card' }))
    .mockResolvedValueOnce(Response.json(preview));
  const client = createImportUploadClient('familia', fetcher);
  const signal = new AbortController().signal;
  expect(await client.upload(new File(['sintético'], 'cartao.ofx'), signal))
    .toMatchObject({ batchId: batch.id, format: 'ofx', statementKind: 'card' });
  expect(await client.previewCardOfx(batch.id, 'nubank', signal)).toEqual(preview);
  expect(fetcher.mock.calls[1]?.[0]).toBe('/api/v1/imports/batches/' + batch.id + '/preview-card-ofx');
  expect(fetcher.mock.calls[1]?.[1]?.body).toBe(JSON.stringify({ bank: 'nubank' }));
});
