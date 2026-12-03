const documentTypes = {
  ofx: 'application/x-ofx',
  csv: 'text/csv',
  xml: 'application/xml',
  pdf: 'application/pdf',
} as const;

export function importDocument(file: File) {
  const name = file.name.trim().normalize('NFC');
  const dot = name.lastIndexOf('.');
  const extension = name.slice(dot + 1).toLowerCase();
  if (dot < 1 || !Object.hasOwn(documentTypes, extension) || [...name].length > 180 ||
    /[\\/\p{C}]/u.test(name) || !file.size || file.size > 20 * 1024 * 1024) return null;
  return { name, mime: documentTypes[extension as keyof typeof documentTypes] };
}

export class ImportUploadError extends Error {
  constructor(readonly status: number, readonly code?: string) { super('Falha no recebimento do documento.'); }
}

export function createImportUploadClient(householdId: string, fetcher: typeof fetch = fetch, configuredOrigin = '') {
  const value = configuredOrigin.trim();
  const origin = value ? URL.parse(value) : null;
  if (value && (!origin || origin.protocol !== 'https:' || origin.username || origin.password || origin.href !== `${origin.origin}/`)) {
    throw new Error('VITE_API_BASE_URL deve ser uma origem HTTPS.');
  }

  async function request(suffix: string, init: RequestInit) {
    const headers = new Headers(init.headers);
    headers.set('X-Household-Id', householdId);
    const response = await fetcher(`${origin?.origin ?? ''}/api/v1/imports/documents${suffix}`, {
      ...init, headers, credentials: 'include', cache: 'no-store', redirect: 'error',
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) throw new ImportUploadError(response.status, typeof result?.code === 'string' ? result.code : undefined);
    return result;
  }

  return {
    async availability(signal: AbortSignal) {
      const result = await request('/availability', { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
      if (typeof result?.enabled !== 'boolean') throw new ImportUploadError(502);
      return result.enabled as boolean;
    },
    async upload(file: File, signal: AbortSignal) {
      const document = importDocument(file);
      if (!document) throw new ImportUploadError(400);
      const result = await request('', {
        method: 'POST', body: file, signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
        headers: { 'Content-Type': document.mime, 'X-Filename': encodeURIComponent(document.name) },
      });
      if (typeof result?.duplicate !== 'boolean' || typeof result.batchId !== 'string' || !result.batchId) {
        throw new ImportUploadError(502);
      }
      return { duplicate: result.duplicate as boolean };
    },
  };
}
