import { expect, it, vi } from 'vitest';

it('preserva o cabeçalho e os bytes do documento sem encaminhar cabeçalhos alheios ao contrato', async () => {
  const { onRequest } = await vi.importActual<{
    onRequest(context: { request: Request }): Promise<Response>;
  }>('../functions/api/v1/[[path]].js');
  const body = 'Data;Valor\n02/12/2026;20,00\n';
  const request = new Request('https://nidovra.pages.dev/api/v1/imports/documents', {
    method: 'POST', body,
    headers: {
      'X-Filename': 'Extr%C3%A1to.csv', 'Content-Type': 'text/csv', 'Content-Encoding': 'identity', 'X-Unrelated': 'ignore',
    },
  });
  const fetcher = vi.fn(async (upstream: Request) => {
    expect(upstream.url).toBe('https://nidovra-api.tzursolucoes.workers.dev/api/v1/imports/documents');
    expect(upstream.headers.get('X-Filename')).toBe('Extr%C3%A1to.csv');
    expect(upstream.headers.get('Content-Encoding')).toBe('identity');
    expect(upstream.headers.has('X-Unrelated')).toBe(false);
    expect(await upstream.text()).toBe(body);
    return Response.json({ duplicate: false }, { status: 201 });
  });
  vi.stubGlobal('fetch', fetcher);
  try {
    expect((await onRequest({ request })).status).toBe(201);
    expect(fetcher).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
