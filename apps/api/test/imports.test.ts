import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import type { IdentityDependencies } from '../src/modules/identity/contracts.ts';
import { ImportError, maximumDocumentBytes, type ImportStore } from '../src/modules/imports/contracts.ts';
import { detectFormat } from '../src/modules/imports/documents.ts';

const origin = 'https://nidovra.example.test';
const householdId = 'db906643-14d0-4606-8e67-ffc94f832287';
const documentId = '75c4e083-1f45-4585-a105-d5920d67cff0';
const endpoint = '/api/v1/imports/documents';
const bytes = new TextEncoder().encode('Data;Descrição;Valor\n01/12/2026;Compra;-2,00\n');
const activeHeaders = { Cookie: 'session=test', 'X-Household-Id': householdId };

function fixture(withStorage = true) {
  const getMembership = vi.fn().mockResolvedValue({ householdId, role: 'member' });
  const identity: IdentityDependencies = {
    resolveSession: async (request) => request.headers.get('Cookie')
      ? { id: 'titular', email: 'teste@example.test', emailVerified: true } : null,
    identityStore: { getMembership } as unknown as IdentityDependencies['identityStore'],
  };
  const upload = vi.fn<ImportStore['upload']>().mockImplementation(async (_scope, input) => ({
    duplicate: false, batchId: documentId, document: { id: documentId, name: input.name, sha256: input.sha256,
      sizeBytes: input.sizeBytes, format: input.format, createdAt: '2026-12-02T12:00:00.000Z' },
  }));
  const download = vi.fn<ImportStore['download']>().mockImplementation(async () => ({
    document: { id: documentId, name: 'Extráto.csv', format: 'csv', sha256: '0'.repeat(64),
      sizeBytes: bytes.length, createdAt: '2026-12-02T12:00:00.000Z' },
    body: new Response(bytes).body!,
  }));
  const config = loadConfig({ APP_ENV: 'production', ALLOWED_ORIGINS: origin });
  return { app: createApp(config, identity, undefined, undefined, withStorage ? { upload, download } : undefined), getMembership, upload, download };
}

function post(body: BodyInit = bytes, filename = 'Extráto.csv', mime = 'text/csv', extra: Record<string, string> = {}) {
  return { method: 'POST', body, headers: { ...activeHeaders, Origin: origin, 'Content-Type': mime,
    'X-Filename': encodeURIComponent(filename), ...extra } };
}

describe('recebimento privado de documentos', () => {
  it.each([true, false])('informa recebimento habilitado=%s somente à família ativa', async (enabled) => {
    const { app, getMembership, upload, download } = fixture(enabled);
    const route = endpoint + '/availability';
    expect((await app.request(route)).status).toBe(401);
    expect(getMembership).not.toHaveBeenCalled();
    expect((await app.request(route, { headers: { Cookie: activeHeaders.Cookie, 'X-Household-Id': 'invalido' } })).status).toBe(404);
    getMembership.mockResolvedValueOnce(null);
    expect((await app.request(route, { headers: activeHeaders })).status).toBe(404);
    const response = await app.request(route, { headers: activeHeaders });
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ enabled });
    expect(getMembership).toHaveBeenCalledWith(householdId, 'titular');
    expect(upload).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
  });

  it.each([
    ['extrato.ofx', 'application/x-ofx', 'OFXHEADER:100\nDATA:OFXSGML\n\n<OFX><BANKMSGSRSV1></BANKMSGSRSV1></OFX>', 'ofx'],
    ['documento.pdf', 'application/pdf', '%PDF-1.7\nconteúdo sintético\n%%EOF\n', 'pdf'],
    ['nota.xml', 'application/xml', '<?xml version="1.0" encoding="UTF-8"?><NFe><infNFe/></NFe>', 'fiscal_xml'],
  ])('reconhece a assinatura sintética de %s sem interpretar o documento', (name, mime, content, format) => {
    expect(detectFormat(name, mime, new TextEncoder().encode(content))).toBe(format);
  });

  it('mantém as rotas fechadas quando o adaptador de produção não está disponível', async () => {
    const identity: IdentityDependencies = {
      resolveSession: async () => ({ id: 'titular', email: 'teste@example.test', emailVerified: true }),
      identityStore: {} as IdentityDependencies['identityStore'],
    };
    const app = createApp(loadConfig({ APP_ENV: 'production', ALLOWED_ORIGINS: origin }), identity);
    expect((await app.request(endpoint, post())).status).toBe(503);
    expect((await app.request(endpoint + '/' + documentId, { headers: activeHeaders })).status).toBe(503);
  });

  it('limita buffers simultâneos no isolado e libera a vaga ao terminar', async () => {
    const { app, upload } = fixture();
    let release!: () => void;
    let bothStarted!: () => void;
    let startedCount = 0;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { bothStarted = resolve; });
    const save = upload.getMockImplementation()!;
    upload.mockImplementation(async (scope, input) => {
      const result = await save(scope, input);
      if (++startedCount === 2) bothStarted();
      await gate;
      return result;
    });
    const first = app.request(endpoint, post());
    const second = app.request(endpoint, post());
    try {
      await started;
      const rejected = await app.request(endpoint, post());
      expect(rejected.status).toBe(503);
      expect(rejected.headers.get('Retry-After')).toBe('5');
      expect(upload).toHaveBeenCalledTimes(2);
    } finally {
      release();
      await Promise.all([first, second]);
    }
    upload.mockRejectedValueOnce(new Error('Falha simulada de armazenamento'));
    expect((await app.request(endpoint, post())).status).toBe(503);
    expect((await app.request(endpoint, post())).status).toBe(201);
  });
  it('faz hash dos bytes e recebe somente após autorizar origem, sessão e vínculo', async () => {
    const { app, upload, getMembership } = fixture();
    expect((await app.request(endpoint, post(bytes, 'Extráto.csv', 'text/csv', { Origin: 'https://outside.test' }))).status).toBe(403);
    expect((await app.request(endpoint, post(bytes, 'Extráto.csv', 'text/csv', { Cookie: '' }))).status).toBe(401);
    getMembership.mockResolvedValueOnce(null);
    expect((await app.request(endpoint, post())).status).toBe(404);
    expect(upload).not.toHaveBeenCalled();
    const response = await app.request(endpoint, post());
    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toMatchObject({ duplicate: false, document: { format: 'csv', name: 'Extráto.csv' } });
    expect(upload).toHaveBeenCalledWith({ householdId, actorId: 'titular' }, {
      format: 'csv', name: 'Extráto.csv', bytes, sizeBytes: bytes.length, sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  });

  it('rejeita nomes perigosos, MIME falso, DTD e corpo maior que o limite real', async () => {
    const { app, upload } = fixture();
    expect((await app.request(endpoint, post(bytes, '../dados.csv'))).status).toBe(400);
    expect((await app.request(endpoint, post('<html><body>Falso</body></html>', 'documento.pdf', 'application/pdf'))).status).toBe(415);
    expect((await app.request(endpoint, post(bytes, 'Extráto.csv', 'image/png'))).status).toBe(415);
    expect((await app.request(endpoint, post('<?xml version="1.0"?><!DOCTYPE NFe [<!ENTITY n "evitar">]><NFe>&n;</NFe>',
      'nota.xml', 'application/xml'))).status).toBe(415);
    expect((await app.request(endpoint, post(bytes, 'Extráto.csv', 'text/csv', { 'Content-Length': String(maximumDocumentBytes + 1) }))).status).toBe(413);
    const large = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(maximumDocumentBytes)); controller.enqueue(Uint8Array.of(1)); controller.close(); },
    });
    const streamed = new Request('http://localhost' + endpoint, { ...post(large), duplex: 'half' } as RequestInit);
    expect((await app.request(streamed)).status).toBe(413);
    expect(upload).not.toHaveBeenCalled();
  });

  it('baixa só por vínculo familiar e sempre como anexo privado', async () => {
    const { app, download, getMembership } = fixture();
    const route = endpoint + '/' + documentId;
    expect((await app.request(route)).status).toBe(401);
    getMembership.mockResolvedValueOnce(null);
    expect((await app.request(route, { headers: activeHeaders })).status).toBe(404);
    expect(download).not.toHaveBeenCalled();
    download.mockRejectedValueOnce(new ImportError(404, 'DOCUMENT_NOT_FOUND', 'Documento indisponível.'));
    expect((await app.request(route, { headers: activeHeaders })).status).toBe(404);
    const response = await app.request(route, { headers: activeHeaders });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toContain("filename*=UTF-8''Extr%C3%A1to.csv");
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  });
});
