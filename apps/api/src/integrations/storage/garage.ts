import { createHash, createHmac } from 'node:crypto';
import type { DocumentStorage } from '../../modules/imports/contracts.ts';

interface GarageConfig {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
}

const algorithm = 'AWS4-HMAC-SHA256';
const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
const timeoutMs = 30_000;
const unavailable = 'Armazenamento de documentos indisponível.';

function hash(value: string | Uint8Array) {
  return createHash('sha256').update(value).digest('hex');
}

function hmac(key: string | Uint8Array, value: string) {
  return createHmac('sha256', key).update(value).digest();
}

// IMP-08. Assina o caminho e o conteúdo exatos conforme SigV4 para S3.
// Bucket e chave aceitam somente caracteres ASCII que dispensam codificação na URI.
function authorize(method: 'GET' | 'PUT', url: URL, config: GarageConfig, payloadHash: string) {
  const timestamp = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = timestamp.slice(0, 8);
  const scope = `${date}/${config.region}/s3/aws4_request`;
  const headers = `host:${url.host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${timestamp}\n`;
  const canonical = [method, url.pathname, '', headers, signedHeaders, payloadHash].join('\n');
  const toSign = [algorithm, timestamp, scope, hash(canonical)].join('\n');
  const dateKey = hmac(`AWS4${config.secretAccessKey}`, date);
  const regionKey = hmac(dateKey, config.region);
  const serviceKey = hmac(regionKey, 's3');
  const signingKey = hmac(serviceKey, 'aws4_request');
  const signature = hmac(signingKey, toSign).toString('hex');
  return {
    authorization: `${algorithm} Credential=${config.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': timestamp,
  };
}

/** Transfere objetos privados entre a API e o bucket autorizado, sem entregar credenciais ou URLs ao cliente. */
export function createGarageStorage(config: GarageConfig, fetcher: typeof fetch = fetch): DocumentStorage {
  const endpoint = URL.parse(config.endpoint);
  if (!endpoint || endpoint.protocol !== 'https:' || endpoint.username || endpoint.password ||
      (config.endpoint !== endpoint.origin && config.endpoint !== `${endpoint.origin}/`) ||
      config.bucket.length < 3 || config.bucket.length > 63 || config.bucket.includes('..') ||
      /[^a-z0-9.-]/.test(config.bucket) || !/^[a-z0-9].*[a-z0-9]$/.test(config.bucket) ||
      !config.region || /[^a-z0-9-]/.test(config.region) ||
      !config.accessKeyId || /[^A-Za-z0-9]/.test(config.accessKeyId) ||
      !config.secretAccessKey || /[^\x21-\x7e]/.test(config.secretAccessKey)) {
    throw new Error('Configuração de armazenamento inválida.');
  }
  const settings = { ...config };
  const base = `${endpoint.origin}/${settings.bucket}/`;

  async function request(method: 'GET' | 'PUT', key: string, bytes?: Uint8Array) {
    if (key.length > 200 || key.split('/').some(part => !part || /[^A-Za-z0-9_-]/.test(part))) {
      throw new Error('Chave de armazenamento inválida.');
    }
    const url = new URL(base + key);
    const headers = authorize(method, url, settings, hash(bytes ?? ''));
    // Reaproveita o ArrayBuffer normal. Fetch não aceita buffers compartilhados.
    const body = bytes?.buffer instanceof ArrayBuffer
      ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : bytes && new Uint8Array(bytes);
    try {
      return await fetcher(url, {
        method, headers, ...(body ? { body } : {}), cache: 'no-store',
        redirect: 'manual', signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new Error(unavailable);
    }
  }

  return {
    async put(key, bytes) {
      const response = await request('PUT', key, bytes);
      void response.body?.cancel().catch(() => undefined);
      if (response.status !== 200) throw new Error(unavailable);
    },
    async get(key) {
      const response = await request('GET', key);
      if (response.status === 200 && response.body) return response.body;
      void response.body?.cancel().catch(() => undefined);
      throw new Error(unavailable);
    },
  };
}
