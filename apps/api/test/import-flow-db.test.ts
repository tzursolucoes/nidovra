import { createHash, randomUUID } from 'node:crypto';
import { extractBankPdfText, extractInterPdfText } from '@nidovra/importers/inter-pdf-text';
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
import { interPdfFixture } from './fixtures/inter-pdf.ts';
import { nubankOfxSample, nubankCsvSample } from './fixtures/nubank-statement.ts';
import { nubankPdfFixture } from './fixtures/nubank-pdf.ts';
import { cardOfxSample } from './fixtures/card-ofx.ts';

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

  it.each(['nubank', 'inter'] as const)('reabre a evidência OFX de cartão %s sem movimentar caixa', async (bank) => {
    const actorId = 'card-ofx-' + randomUUID();
    const { id: householdId } = await identity.createHousehold({ actorId, key: randomUUID(), name: 'Família sintética cartão OFX' });
    const scope = { actorId, householdId };
    const { id: accountId } = await finance.execute(scope, randomUUID(),
      { type: 'createAccount', kind: 'bank', name: 'Conta pagadora sintética', institution: null });
    const objects = new Map<string, Uint8Array>();
    const documents = createPostgresImportStore(runtime, {
      put: async (key, bytes) => { objects.set(key, bytes.slice()); },
      get: async (key) => new Response(new Uint8Array(objects.get(key)!)).body!,
    });
    const app = createApp(loadConfig({ APP_ENV: 'production', ALLOWED_ORIGINS: origin }), {
      identityStore: identity,
      resolveSession: async (request) => request.headers.has('Cookie')
        ? { id: actorId, email: 'cartao@example.test', emailVerified: true } : null,
    }, finance, undefined, documents, batches);
    const headers = { Cookie: 'session=synthetic', Origin: origin, 'X-Household-Id': householdId };
    const body = bank === 'inter' ? cardOfxSample.replace('<FID>260', '<FID>077') :
      cardOfxSample.replace('<FI>', '<DTSERVER>' + '0'.repeat(8_200) + '<FI>');
    const upload = () => app.request('/api/v1/imports/documents', { method: 'POST', body,
      headers: { ...headers, 'Content-Type': 'application/x-ofx', 'X-Filename': 'cartao-sintetico.ofx' } });
    const received = await upload();
    expect(received.status).toBe(201);
    const { batchId, statementKind } = await received.json();
    expect(statementKind).toBe('card');
    expect(await (await upload()).json()).toMatchObject({ batchId, duplicate: true, statementKind: 'card' });
    const endpoint = '/api/v1/imports/batches/' + batchId;
    const command = (action: string, value: object, extra: Record<string, string> = {}) =>
      app.request(endpoint + '/' + action, { method: 'POST', body: JSON.stringify(value),
        headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID(), ...extra } });
    expect((await command('preview-card-ofx', { bank }, { 'X-Household-Id': randomUUID() })).status).toBe(404);
    expect((await command('preview-card-ofx', { bank }, { Origin: 'https://external.example.test' })).status).toBe(403);
    expect((await command('preview-card-ofx', { bank: bank === 'nubank' ? 'inter' : 'nubank' })).status).toBe(422);
    const prepared = await command('preview-card-ofx', { bank });
    expect(prepared.status).toBe(200);
    expect(prepared.headers.get('cache-control')).toBe('no-store');
    const preview = await prepared.json();
    expect(preview).toMatchObject({ balanceCents: '-12345', lines: [
      { kind: 'charge', installment: { number: 2, total: 4 }, amountCents: '8839' },
      { kind: 'payment', installment: null, amountCents: '7530' },
      { kind: 'refund', installment: null, amountCents: '1211' },
    ] });
    expect(preview.lines.every((line: object) => !('externalId' in line))).toBe(true);
    expect(await (await command('preview-card-ofx', { bank })).json()).toEqual(preview);
    expect((await command('prepare-' + bank + '-ofx', { accountId })).status).toBe(422);
    expect((await command('confirm', { version: 0 })).status).toBe(409);
    expect(await (await app.request(endpoint, { headers })).json()).toMatchObject({ state: 'uploaded', version: 0, lines: [] });
    expect((await finance.movements(scope, { status: 'posted' })).movements).toHaveLength(0);
  });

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
    expect(preview.totals).toMatchObject({ pending: 0, new: 2 });
    expect(preview.lines.map((line: { movement: { kind: string } }) => line.movement.kind)).toEqual(['income', 'expense']);
    expect(await (await command(batchId, 'prepare-inter-ofx', { accountId }, previewKey)).json()).toEqual(preview);
    expect((await command(batchId, 'prepare-inter-ofx', { accountId })).status).toBe(409);
    const refreshed = await command(batchId, 'prepare-inter-ofx', { accountId, version: preview.version });
    expect(refreshed.status).toBe(200);
    preview = await refreshed.json();
    expect((await finance.movements(scope, { status: 'posted' })).movements).toHaveLength(0);
    const { version } = preview;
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
    const csv = [
      'Extrato Conta Corrente', 'Conta;1234567890', 'Período;01/02/2024 a 29/02/2024', 'Saldo;160,24',
      'Data Lançamento;Histórico;Descrição;Valor;Saldo',
      '29/02/2024;Débito;Compra;-17,29;160,24', '01/02/2024;Crédito;Recebimento;77,53;177,53',
    ].join('\n');
    const uploadCsv = () => app.request('/api/v1/imports/documents', { method: 'POST', body: csv,
      headers: { ...headers, 'Content-Type': 'text/csv', 'X-Filename': 'sintetico.csv' } });
    const receivedCsv = await uploadCsv();
    expect(receivedCsv.status).toBe(201);
    const { batchId: csvBatchId } = await receivedCsv.json();
    expect(await (await uploadCsv()).json()).toMatchObject({ batchId: csvBatchId, duplicate: true });
    expect((await command(csvBatchId, 'prepare-inter-ofx', { accountId })).status).toBe(415);
    const preparedCsv = await command(csvBatchId, 'prepare-inter-csv', { accountId });
    expect(preparedCsv.status).toBe(200);
    const csvPreview = await preparedCsv.json();
    expect(csvPreview.statement).toEqual({ balanceDate: '2024-02-29', balanceCents: '16024' });
    expect(csvPreview.totals).toMatchObject({ pending: 2, new: 0, duplicate: 0 });
    expect((await command(csvBatchId, 'confirm', { version: csvPreview.version })).status).toBe(409);
    const { movements } = await finance.movements(scope, { status: 'posted' });
    const reviewed = await command(csvBatchId, 'review', {
      version: csvPreview.version,
      decisions: [
        { position: 1, action: 'link', movementId: movements.find(m => m.direction === 'out')?.id },
        { position: 2, action: 'link', movementId: movements.find(m => m.direction === 'in')?.id },
      ],
    });
    expect(reviewed.status).toBe(200);
    expect((await command(csvBatchId, 'confirm', { version: (await reviewed.json()).version })).status).toBe(200);
    const pdf = new Uint8Array(interPdfFixture());
    const uploadPdf = () => app.request('/api/v1/imports/documents', { method: 'POST', body: pdf,
      headers: { ...headers, 'Content-Type': 'application/pdf', 'X-Filename': 'sintetico.pdf' } });
    const receivedPdf = await uploadPdf();
    expect(receivedPdf.status).toBe(201);
    const { batchId: pdfBatchId } = await receivedPdf.json();
    expect(await (await uploadPdf()).json()).toMatchObject({ batchId: pdfBatchId, duplicate: true });
    const pdfInput = { sha256: createHash('sha256').update(pdf).digest('hex'), sheet: await extractInterPdfText(pdf.slice()) };
    expect((await command(pdfBatchId, 'prepare-inter-pdf', { ...pdfInput, accountId, sha256: '0'.repeat(64) })).status).toBe(422);
    expect((await command(pdfBatchId, 'prepare-inter-pdf', { ...pdfInput, accountId: anotherAccount })).status).toBe(409);
    const preparedPdf = await command(pdfBatchId, 'prepare-inter-pdf', { ...pdfInput, accountId });
    expect(preparedPdf.status).toBe(200);
    const pdfPreview = await preparedPdf.json();
    expect(pdfPreview.statement).toEqual(csvPreview.statement);
    expect(pdfPreview.totals).toMatchObject({ pending: 2, new: 0, duplicate: 0 });
    expect((await command(pdfBatchId, 'confirm', { version: pdfPreview.version })).status).toBe(409);
    const reviewedPdf = await command(pdfBatchId, 'review', {
      version: pdfPreview.version,
      decisions: [
        { position: 1, action: 'link', movementId: movements.find(m => m.direction === 'in')?.id },
        { position: 2, action: 'link', movementId: movements.find(m => m.direction === 'out')?.id },
      ],
    });
    expect(reviewedPdf.status).toBe(200);
    expect((await command(pdfBatchId, 'confirm', { version: (await reviewedPdf.json()).version })).status).toBe(200);
    expect((await finance.movements(scope, { status: 'posted' })).movements).toHaveLength(preview.lines.length);
  });

  it.each(['ofx', 'csv'] as const)('concilia extratos Nubank com %s confirmado primeiro', async (firstFormat) => {
    const actorId = 'nubank-' + randomUUID();
    const { id: householdId } = await identity.createHousehold({ actorId, key: randomUUID(), name: 'Família sintética Nubank' });
    const scope = { actorId, householdId };
    const { id: accountId } = await finance.execute(scope, randomUUID(), { type: 'createAccount', kind: 'bank', name: 'Conta digital', institution: 'Nubank' });
    const { id: anotherAccount } = await finance.execute(scope, randomUUID(), { type: 'createAccount', kind: 'bank', name: 'Outra conta', institution: null });
    const objects = new Map<string, Uint8Array>();
    const documents = createPostgresImportStore(runtime, {
      put: async (key, bytes) => { objects.set(key, bytes.slice()); },
      get: async (key) => new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(objects.get(key)!); controller.close(); } }),
    });
    const app = createApp(loadConfig({ APP_ENV: 'production', ALLOWED_ORIGINS: origin }), {
      identityStore: identity, resolveSession: async () => ({ id: actorId, email: 'nubank@example.test', emailVerified: true }),
    }, finance, undefined, documents, batches);
    const headers = { Cookie: 'session=synthetic', Origin: origin, 'X-Household-Id': householdId };
    const upload = async (format: string, contentType: string, body: BodyInit) => {
      const response = await app.request('/api/v1/imports/documents', { method: 'POST', body,
        headers: { ...headers, 'Content-Type': contentType, 'X-Filename': 'sintetico.' + format } });
      expect(response.status).toBe(201);
      return (await response.json()).batchId as string;
    };
    const command = (id: string, action: string, body: object) =>
      app.request('/api/v1/imports/batches/' + id + '/' + action, { method: 'POST', body: JSON.stringify(body),
        headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() } });
    const ids = {
      ofx: await upload('ofx', 'application/x-ofx', nubankOfxSample),
      csv: await upload('csv', 'text/csv', nubankCsvSample),
    };
    expect((await command(ids.ofx, 'prepare-inter-ofx', { accountId })).status).toBe(422);
    const prepare = async (format: 'ofx' | 'csv', version?: number) => {
      const response = await command(ids[format], 'prepare-nubank-' + format, { accountId, version });
      expect(response.status).toBe(200);
      return response.json();
    };
    const ofx = await prepare('ofx');
    const csv = await prepare('csv');
    expect(ofx.statement).toEqual({ balanceDate: '2024-02-29', balanceCents: '16024' });
    expect(csv.statement).toBeNull();
    expect(ofx.totals).toMatchObject({ new: 2, pending: 0 });
    expect(csv.totals).toMatchObject({ new: 2, pending: 0 });
    expect((await finance.movements(scope, { status: 'posted' })).movements).toHaveLength(0);
    const first = firstFormat === 'ofx' ? ofx : csv;
    const second = firstFormat === 'ofx' ? csv : ofx;
    const secondFormat = firstFormat === 'ofx' ? 'csv' : 'ofx';
    expect((await command(ids[firstFormat], 'confirm', { version: first.version })).status).toBe(200);
    const wrongDestination = await command(ids[secondFormat], 'prepare-nubank-' + secondFormat,
      { accountId: anotherAccount, version: second.version });
    expect(wrongDestination.status).toBe(409);
    expect((await wrongDestination.json()).code).toBe('NUBANK_STATEMENT_ACCOUNT_CONFLICT');
    expect((await command(ids[secondFormat], 'confirm', { version: second.version })).status).toBe(409);
    const overlap = await prepare(secondFormat, second.version);
    expect(overlap.totals).toMatchObject({ duplicate: 2, new: 0, pending: 0 });
    expect((await command(ids[secondFormat], 'confirm', { version: overlap.version })).status).toBe(200);

    const pdf = new Uint8Array(nubankPdfFixture());
    const pdfBatchId = await upload('pdf', 'application/pdf', pdf);
    const pdfInput = { sha256: createHash('sha256').update(pdf).digest('hex'), sheet: await extractBankPdfText(pdf.slice()) };
    expect((await command(pdfBatchId, 'prepare-nubank-pdf', { ...pdfInput, accountId: anotherAccount })).status).toBe(409);
    const prepared = await command(pdfBatchId, 'prepare-nubank-pdf', { ...pdfInput, accountId });
    expect(prepared.status).toBe(200);
    const preview = await prepared.json();
    expect(preview.statement).toEqual(ofx.statement);
    expect(preview.totals).toMatchObject({ pending: 2, new: 0 });
    expect((await command(pdfBatchId, 'confirm', { version: preview.version })).status).toBe(409);
    const { movements } = await finance.movements(scope, { status: 'posted' });
    const reviewed = await command(pdfBatchId, 'review', {
      version: preview.version,
      decisions: preview.lines.map((line: { position: number; movement: { direction: string } }) => ({
        position: line.position, action: 'link', movementId: movements.find(m => m.direction === line.movement.direction)?.id,
      })),
    });
    expect(reviewed.status).toBe(200);
    expect((await command(pdfBatchId, 'confirm', { version: (await reviewed.json()).version })).status).toBe(200);
    expect((await finance.movements(scope, { status: 'posted' })).movements).toHaveLength(2);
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
