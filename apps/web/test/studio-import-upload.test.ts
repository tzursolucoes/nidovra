import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { expect, it, vi } from 'vitest';
import { createSSRApp, type ComponentOptions } from 'vue';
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
}, 30_000);

it('mantém os bytes originais e envia o nome codificado com o escopo familiar', async () => {
  const controller = new AbortController();
  const signal = controller.signal;
  const file = new File(['d,v\n1,2'], 'Extrato São João.CSV', { type: 'application/octet-stream' });
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ enabled: true }))
    .mockResolvedValueOnce(Response.json({ batchId: 'lote-ficticio', duplicate: true }));
  const api = createImportUploadClient('familia-ficticia', fetcher);

  expect(await api.availability(signal)).toBe(true);
  expect(await api.upload(file, signal)).toEqual({ duplicate: true });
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
    .mockResolvedValueOnce(Response.json({ batchId: 'lote-ficticio', duplicate: true }));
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
