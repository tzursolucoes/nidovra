import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGarageStorage } from '../src/integrations/storage/garage.ts';

const config = {
  endpoint: 'https://files.example.test:8443',
  bucket: 'nidovra-private',
  accessKeyId: 'GKFIXTURE',
  secretAccessKey: 'fixture-secret',
  region: 'garage',
};
const key = 'imports/123e4567-e89b-42d3-a456-426614174000';
const bytes = new TextEncoder().encode('original\u0000bytes');

function fixedDate() {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-02T12:34:56Z'));
}

afterEach(() => { vi.useRealTimers(); });

describe('armazenamento privado no Garage', () => {
  it('assina o PUT em SigV4 com a região, o host, o caminho e os bytes exatos', async () => {
    fixedDate();
    const remote = vi.fn<typeof fetch>().mockResolvedValue(new Response(null));
    await createGarageStorage(config, remote).put(key, bytes);

    const [endpoint, options] = remote.mock.calls[0]!;
    expect(String(endpoint)).toBe(`${config.endpoint}/${config.bucket}/${key}`);
    expect(options).toMatchObject({ method: 'PUT', cache: 'no-store', redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(new Uint8Array(await new Response(options?.body).arrayBuffer())).toEqual(bytes);
    const headers = new Headers(options?.headers);
    expect(headers.get('x-amz-date')).toBe('20261202T123456Z');
    expect(headers.get('x-amz-content-sha256')).toBe('0aa95cdd57d619c6d435097da934ae3a9273917c5da57b13224aa60af17a5180');
    // Vetor independente calculado com hashlib e hmac a partir da especificação SigV4.
    expect(headers.get('authorization')).toBe('AWS4-HMAC-SHA256 Credential=GKFIXTURE/20261202/garage/s3/aws4_request, ' +
      'SignedHeaders=host;x-amz-content-sha256;x-amz-date, ' +
      'Signature=bae3d0dca13ad800b53c5d7bc7e21f7528edb2f5b34d10fd22dd5839085b591a');
  });

  it('assina o GET com o hash vazio e entrega o stream original sem pré-consumir o conteúdo', async () => {
    fixedDate();
    const response = new Response(bytes);
    const remote = vi.fn<typeof fetch>().mockResolvedValue(response);
    const result = await createGarageStorage(config, remote).get(key);

    const [, options] = remote.mock.calls[0]!;
    expect(options?.method).toBe('GET');
    expect(options?.body).toBeUndefined();
    const headers = new Headers(options?.headers);
    expect(headers.get('x-amz-content-sha256')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(headers.get('authorization')).toBe('AWS4-HMAC-SHA256 Credential=GKFIXTURE/20261202/garage/s3/aws4_request, ' +
      'SignedHeaders=host;x-amz-content-sha256;x-amz-date, ' +
      'Signature=a6edb9b4187d9a09ac1cfb99a7515d326e9d2f178854fbcab60b3cdfcacc9256');
    expect(result).toBe(response.body);
    expect(response.bodyUsed).toBe(false);
    expect(new Uint8Array(await new Response(result).arrayBuffer())).toEqual(bytes);
  });

  it('recusa origem com credenciais, HTTP, caminho, fragmento ou consulta', () => {
    for (const endpoint of ['http://files.example.test', 'https://user:secret@files.example.test',
      'https://files.example.test/api', 'https://files.example.test/?query', 'https://files.example.test/#frag']) {
      expect(() => createGarageStorage({ ...config, endpoint })).toThrow('Configuração de armazenamento inválida.');
    }
  });

  it('recusa chaves não opacas sem enviar cabeçalhos ou dados ao provedor', async () => {
    const remote = vi.fn<typeof fetch>();
    const storage = createGarageStorage(config, remote);
    for (const key of ['/imports/id', 'imports/../id', 'imports//id', 'imports/x%2fy', 'imports/id\n', 'imports/a b']) {
      await expect(storage.get(key)).rejects.toThrow('Chave de armazenamento inválida.');
    }
    expect(remote).not.toHaveBeenCalled();
  });

  it('falha de forma genérica em redirecionamentos, respostas parciais e falhas de transporte', async () => {
    const remote = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('private payload', { status: 302 }))
      .mockResolvedValueOnce(new Response('partial', { status: 206 }))
      .mockRejectedValueOnce(new Error(config.secretAccessKey));
    const storage = createGarageStorage(config, remote);

    const genericError = 'Armazenamento de documentos indisponível.';
    await expect(storage.get(key)).rejects.toThrow(genericError);
    await expect(storage.get(key)).rejects.toThrow(genericError);
    await expect(storage.put(key, bytes)).rejects.toThrow(genericError);
  });
});
