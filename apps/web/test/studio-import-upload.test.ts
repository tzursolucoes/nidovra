import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { expect, it, vi } from 'vitest';
import { createSSRApp, nextTick, type ComponentOptions, type Ref } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { createImportUploadClient, importDocument } from '../src/features/transactions/import-upload-client';

function importsServer() {
  return createServer({
    root: fileURLToPath(new URL('..', import.meta.url)), appType: 'custom',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, watch: null },
  });
}

it('mostra a ação de envio sem liberar o upload antes da consulta de disponibilidade', async () => {
  const server = await importsServer();
  try {
    const { default: Panel } = await server.ssrLoadModule('/src/features/transactions/FinancePanel.vue');
    const html = await renderToString(createSSRApp(Panel, {
      householdId: 'familia-ficticia', view: 'imports', actionRequest: 0, theme: 'light', studio: true,
    }));
    expect(html).toContain('selecionado');
    expect(html).toMatch(/<button\b[^>]*disabled[^>]*>[^<]*Enviar arquivo/);
    expect(html).toContain('Verificando disponibilidade do envio');
  } finally {
    await server.close();
  }
}, 60_000);

it('retoma a conta efetiva, vincula transferência e só confirma após revisão e consentimento', async () => {
  const server = await importsServer();
  const movement = { accountId: 'atual', categoryId: null, direction: 'out', kind: 'expense', amountCents: '345',
    date: '2026-01-10', description: 'Pagamento sintético', note: null };
  const line = { position: 1, status: 'pending', movement, externalId: 'FITID-FICTICIO', reason: null, movementId: null };
  const totals = { new: 0, linked: 0, duplicate: 0, pending: 1, rejected: 0 };
  const preview = { id: 'lote-ficticio', documentId: 'documento-ficticio', state: 'preview', version: 1, lines: [line], totals };
  const review = { ...preview, state: 'review', version: 2,
    lines: [{ ...line, status: 'linked', movementId: 'movimento' }], totals: { ...totals, pending: 0, linked: 1 } };
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(preview))
    .mockResolvedValueOnce(Response.json({ movements: [
      { ...movement, id: 'movimento', kind: 'transfer', status: 'posted' },
      { ...movement, id: 'invalido', amountCents: '346', status: 'posted' },
    ], nextCursor: null }))
    .mockResolvedValueOnce(Response.json({ code: 'TEMPORARY' }, { status: 503 }))
    .mockResolvedValueOnce(Response.json(review))
    .mockResolvedValueOnce(Response.json({ ...review, state: 'confirmed', version: 3 }));
  vi.stubGlobal('fetch', fetcher);
  try {
    const { default: Preview } = await server.ssrLoadModule('/src/features/transactions/StudioOfxPreview.vue');
    const component: ComponentOptions = {
      ...Preview,
      async setup(props, context) {
        const state = Preview.setup(props, context) as {
          reload: () => Promise<void>; accountId: Ref<string>; confirmChecked: Ref<boolean>;
          decisions: Ref<Record<number, { position: number; action: 'link'; movementId?: string }>>;
          candidates: Ref<Record<number, { movements: { id: string }[] }>>;
          findCandidates: (value: typeof line) => Promise<void>;
          saveReview: () => Promise<void>; confirm: () => Promise<void>;
        };
        await state.reload();
        expect(state.accountId.value).toBe('atual');
        state.decisions.value[1] = { position: 1, action: 'link', movementId: 'movimento' };
        state.accountId.value = 'outra';
        await state.saveReview();
        expect(fetcher).toHaveBeenCalledTimes(1);
        state.accountId.value = 'atual';
        await state.findCandidates(line);
        expect(state.candidates.value[1]?.movements.map(({ id }) => id)).toEqual(['movimento']);
        await state.saveReview();
        await state.saveReview();
        const first = fetcher.mock.calls[2]?.[1];
        const second = fetcher.mock.calls[3]?.[1];
        expect(first?.body).toBe(second?.body);
        expect(new Headers(first?.headers).get('Idempotency-Key')).toBe(new Headers(second?.headers).get('Idempotency-Key'));
        await state.confirm();
        expect(fetcher).toHaveBeenCalledTimes(4);
        await nextTick();
        state.confirmChecked.value = true;
        await state.confirm();
        expect(fetcher.mock.calls[4]?.[1]?.body).toBe(JSON.stringify({ version: 2 }));
        return state;
      },
    };
    const html = await renderToString(createSSRApp(component, { householdId: 'familia-ficticia', batchId: 'lote-ficticio',
      hidden: true, accounts: [{ id: 'atual', name: 'Conta atual', kind: 'bank' }, { id: 'outra', name: 'Outra', kind: 'bank' }] }));
    expect(html).toContain('Lote confirmado.');
  } finally {
    vi.unstubAllGlobals();
    await server.close();
  }
}, 30_000);

it('mantém os bytes originais e envia o nome codificado com o escopo familiar', async () => {
  const controller = new AbortController();
  const signal = controller.signal;
  const file = new File(['d,v\n1,2'], 'Extrato São João.CSV', { type: 'application/octet-stream' });
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ enabled: true }))
    .mockResolvedValueOnce(Response.json({ batchId: 'lote-ficticio', duplicate: true, document: { format: 'csv' } }));
  const api = createImportUploadClient('familia-ficticia', fetcher);

  expect(await api.availability(signal)).toBe(true);
  expect(await api.upload(file, signal)).toEqual({ duplicate: true, batchId: 'lote-ficticio', format: 'csv' });
  const [availability, upload] = fetcher.mock.calls;
  expect(availability?.[0]).toBe('/api/v1/imports/documents/availability');
  expect(availability?.[1]).not.toHaveProperty('body');
  expect(upload?.[0]).toBe('/api/v1/imports/documents');
  expect(upload?.[1]).toMatchObject({ method: 'POST', credentials: 'include', cache: 'no-store', redirect: 'error' });
  expect(upload?.[1]?.body).toBe(file);
  expect(new Headers(upload?.[1]?.headers).get('Content-Type')).toBe('text/csv');
  expect(new Headers(upload?.[1]?.headers).get('X-Household-Id')).toBe('familia-ficticia');
  expect(new Headers(upload?.[1]?.headers).get('X-Filename')).toBe(encodeURIComponent(file.name));
  expect(availability?.[1]?.signal?.aborted).toBe(false);
  expect(upload?.[1]?.signal?.aborted).toBe(false);
  controller.abort();
  expect(availability?.[1]?.signal?.aborted).toBe(true);
  expect(upload?.[1]?.signal?.aborted).toBe(true);
  expect(importDocument(new File([], 'vazio.csv'))).toBeNull();
  expect(importDocument(new File(['1'], 'invalido.exe'))).toBeNull();
  expect(importDocument(new File(['1'], 'fora/do/escopo.csv'))).toBeNull();
});

it('reconfirma o gate por clique e bloqueia envio simultâneo do mesmo arquivo', async () => {
  const server = await importsServer();
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ enabled: true }))
    .mockResolvedValueOnce(Response.json({ enabled: false }))
    .mockResolvedValueOnce(Response.json({ enabled: true }))
    .mockResolvedValueOnce(Response.json({ enabled: true }))
    .mockResolvedValueOnce(Response.json({ batchId: 'lote-ficticio', duplicate: true, document: { format: 'csv' } }));
  vi.stubGlobal('fetch', fetcher);
  try {
    const { default: Upload } = await server.ssrLoadModule('/src/features/transactions/StudioImportUpload.vue');
    const component: ComponentOptions = {
      ...Upload,
      async setup(props, context) {
        const state = Upload.setup(props, context) as {
          checkAvailability: () => Promise<boolean>;
          selectFile: (event: { target: { files: File[] } }) => void;
          send: () => Promise<void>;
        };
        await state.checkAvailability();
        state.selectFile({ target: { files: [new File(['d,v\n1,2'], 'extrato.csv')] } });
        expect(fetcher).toHaveBeenCalledTimes(1);
        await state.send();
        expect(fetcher.mock.calls.every(([, init]) => init?.method !== 'POST')).toBe(true);
        await state.checkAvailability();
        await Promise.all([state.send(), state.send()]);
        expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
        return state;
      },
    };
    const html = await renderToString(createSSRApp(component, { householdId: 'familia-ficticia' }));
    expect(html).toContain('Este arquivo já foi recebido nesta família.');
    expect(html).toContain('O recebimento não gera lançamentos.');
  } finally {
    vi.unstubAllGlobals();
    await server.close();
  }
}, 30_000);
