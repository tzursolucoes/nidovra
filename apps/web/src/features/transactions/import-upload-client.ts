import type { InterPdfText, PdfTextPages } from '@nidovra/importers/inter-pdf-contract';
import type { MovementFields } from './finance-client';

const documentTypes = {
  ofx: 'application/x-ofx',
  csv: 'text/csv',
  xml: 'application/xml',
  pdf: 'application/pdf',
} as const;

const documentFormats = ['ofx', 'csv', 'pdf', 'fiscal_xml'] as const;
const batchStates = ['uploaded', 'preview', 'review', 'confirmed', 'reversed', 'failed'] as const;
const lineStatuses = ['new', 'linked', 'duplicate', 'pending', 'rejected'] as const;

export type ImportDocumentFormat = typeof documentFormats[number];
export type ImportBatchState = typeof batchStates[number];
export type ImportBatchLineStatus = typeof lineStatuses[number];
export type ImportMovement = Omit<MovementFields, 'categoryId' | 'note'> & {
  categoryId: string | null;
  note: string | null;
};

export interface UploadReceipt {
  batchId: string;
  duplicate: boolean;
  format: ImportDocumentFormat;
  statementKind?: 'card';
}

export interface ImportBatchLine {
  position: number;
  status: ImportBatchLineStatus;
  movement: ImportMovement | null;
  externalId: string | null;
  reason: string | null;
  movementId: string | null;
}

export interface ImportBatch {
  id: string;
  documentId: string;
  state: ImportBatchState;
  version: number;
  lines: ImportBatchLine[];
  totals: Record<ImportBatchLineStatus, number>;
}

export interface ImportReviewDecision {
  position: number;
  action: 'new' | 'link' | 'reject';
  movementId?: string;
  categoryId?: string | null;
}

export type StatementBank = 'inter' | 'nubank';
type StatementPreview = ImportBatch & { statement: { balanceCents: string; balanceDate: string } | null };
export interface CardOfxLine {
  position: number;
  date: string;
  description: string;
  amountCents: string;
  kind: 'charge' | 'payment' | 'refund' | 'credit';
  installment: { number: number; total: number } | null;
}
export interface CardOfxPreview {
  periodStart: string;
  periodEnd: string;
  balanceCents: string;
  balanceDate: string;
  lines: CardOfxLine[];
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function oneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return values.some((candidate) => candidate === value);
}

function unsignedInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function validCardLine(value: unknown) {
  const line = object(value);
  if (!line || !unsignedInteger(line.position) || line.position < 1 ||
    typeof line.description !== 'string' || !line.description || !oneOf(['charge', 'payment', 'refund', 'credit'], line.kind) ||
    typeof line.amountCents !== 'string' || !/^[1-9]\d{0,18}$/.test(line.amountCents) ||
    typeof line.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(line.date)) return false;
  if (line.installment === null) return true;
  const installment = object(line.installment);
  return Boolean(installment && unsignedInteger(installment.number) && unsignedInteger(installment.total) &&
    installment.number > 0 && installment.total >= installment.number);
}

function validLine(value: unknown) {
  const line = object(value);
  if (!line || !unsignedInteger(line.position) || line.position < 1 || !oneOf(lineStatuses, line.status) ||
    ![line.externalId, line.reason, line.movementId].every((item) => item === null || typeof item === 'string')) return false;
  if (line.movement === null) return true;
  const movement = object(line.movement);
  return Boolean(movement && typeof movement.accountId === 'string' && typeof movement.description === 'string' &&
    typeof movement.amountCents === 'string' && /^\d{1,19}$/.test(movement.amountCents) &&
    typeof movement.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(movement.date) &&
    oneOf(['income', 'expense', 'adjustment'], movement.kind) && oneOf(['in', 'out'], movement.direction) &&
    [movement.categoryId, movement.note].every((item) => item === null || typeof item === 'string'));
}

function readBatch(result: unknown, expectedId: string): ImportBatch {
  const batch = object(result);
  const totals = object(batch?.totals);
  if (!batch || batch.id !== expectedId || typeof batch.documentId !== 'string' || !batch.documentId ||
    !oneOf(batchStates, batch.state) || !unsignedInteger(batch.version) || !Array.isArray(batch.lines) ||
    batch.lines.length > 500 || !batch.lines.every(validLine) || !totals ||
    !lineStatuses.every((status) => unsignedInteger(totals[status]))) throw new ImportUploadError(502);
  return batch as unknown as ImportBatch;
}

export function importDocument(file: File) {
  const name = file.name.trim().normalize('NFC');
  const dot = name.lastIndexOf('.');
  const extension = name.slice(dot + 1).toLowerCase();
  if (dot < 1 || !Object.hasOwn(documentTypes, extension) || [...name].length > 180 ||
    /[\\/\p{C}]/u.test(name) || !file.size || file.size > 20 * 1024 * 1024) return null;
  return { name, mime: documentTypes[extension as keyof typeof documentTypes] };
}

export class ImportUploadError extends Error {
  constructor(readonly status: number, readonly code?: string) { super('Falha no processamento do documento.'); }
}

export function createImportUploadClient(householdId: string, fetcher: typeof fetch = fetch, configuredOrigin = '') {
  const value = configuredOrigin.trim();
  const origin = value ? URL.parse(value) : null;
  if (value && (!origin || origin.protocol !== 'https:' || origin.username || origin.password || origin.href !== `${origin.origin}/`)) {
    throw new Error('VITE_API_BASE_URL deve ser uma origem HTTPS.');
  }

  async function request(path: string, init: RequestInit) {
    const headers = new Headers(init.headers);
    headers.set('X-Household-Id', householdId);
    const response = await fetcher(`${origin?.origin ?? ''}/api/v1/imports${path}`, {
      ...init, headers, credentials: 'include', cache: 'no-store', redirect: 'error',
    });
    const result = object(await response.json().catch(() => null));
    if (!response.ok) throw new ImportUploadError(response.status, typeof result?.code === 'string' ? result.code : undefined);
    return result;
  }

  const batchPath = (id: string) => '/batches/' + encodeURIComponent(id);

  function command(id: string, action: string, body: object, key: string, signal: AbortSignal, timeout: number) {
    return request(`${batchPath(id)}/${action}`, {
      method: 'POST', body: JSON.stringify(body), signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
    });
  }

  return {
    async availability(signal: AbortSignal) {
      const result = await request('/documents/availability', { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
      if (typeof result?.enabled !== 'boolean') throw new ImportUploadError(502);
      return result.enabled;
    },
    async upload(file: File, signal: AbortSignal): Promise<UploadReceipt> {
      const document = importDocument(file);
      if (!document) throw new ImportUploadError(400);
      const result = await request('/documents', {
        method: 'POST', body: file, signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
        headers: { 'Content-Type': document.mime, 'X-Filename': encodeURIComponent(document.name) },
      });
      if (typeof result?.duplicate !== 'boolean' || typeof result.batchId !== 'string' || !result.batchId) {
        throw new ImportUploadError(502);
      }
      const format = object(result.document)?.format;
      if (!oneOf(documentFormats, format)) throw new ImportUploadError(502);
      return { duplicate: result.duplicate, batchId: result.batchId, format,
        ...(format === 'ofx' && result.statementKind === 'card' ? { statementKind: 'card' as const } : {}) };
    },
    async batch(id: string, signal: AbortSignal) {
      return readBatch(await request(batchPath(id), { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) }), id);
    },
    async previewCardOfx(id: string, bank: StatementBank, signal: AbortSignal): Promise<CardOfxPreview> {
      const result = await command(id, 'preview-card-ofx', { bank }, crypto.randomUUID(), signal, 60_000);
      if (!result || ![result.periodStart, result.periodEnd, result.balanceDate].every(value =>
        typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) || typeof result.balanceCents !== 'string' ||
        !/^-?\d{1,19}$/.test(result.balanceCents) || !Array.isArray(result.lines) || !result.lines.length ||
        result.lines.length > 500 || !result.lines.every(validCardLine)) throw new ImportUploadError(502);
      return result as unknown as CardOfxPreview;
    },
    async prepareStatement(id: string, bank: StatementBank, format: 'ofx' | 'csv' | 'pdf', input: {
      accountId: string; version?: number; sha256?: string; sheet?: InterPdfText | PdfTextPages;
    }, key: string, signal: AbortSignal): Promise<StatementPreview> {
      const result = await command(id, 'prepare-' + bank + '-' + format, input, key, signal, 60_000);
      const preview = readBatch(result, id);
      if (bank === 'nubank' && format === 'csv' && result?.statement === null) return { ...preview, statement: null };
      const statement = object(result?.statement);
      if (!statement || typeof statement.balanceCents !== 'string' || !/^-?\d{1,19}$/.test(statement.balanceCents) ||
        typeof statement.balanceDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(statement.balanceDate)) throw new ImportUploadError(502);
      return { ...preview, statement: { balanceCents: statement.balanceCents, balanceDate: statement.balanceDate } };
    },
    async review(id: string, input: { version: number; decisions: ImportReviewDecision[] }, key: string, signal: AbortSignal) {
      return readBatch(await command(id, 'review', input, key, signal, 30_000), id);
    },
    async confirm(id: string, version: number, key: string, signal: AbortSignal) {
      return readBatch(await command(id, 'confirm', { version }, key, signal, 60_000), id);
    },
  };
}
