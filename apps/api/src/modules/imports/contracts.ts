import type { FinanceScope } from '../finance/contracts.ts';

export const maximumDocumentBytes = 20 * 1024 * 1024;
export type DocumentFormat = 'ofx' | 'csv' | 'pdf' | 'fiscal_xml';

export interface DocumentInput {
  name: string;
  format: DocumentFormat;
  sha256: string;
  sizeBytes: number;
  bytes: Uint8Array;
}

export interface ImportDocument {
  id: string;
  name: string;
  format: DocumentFormat;
  sha256: string;
  sizeBytes: number;
  createdAt: string;
}

export interface ImportStore {
  upload(scope: FinanceScope, input: DocumentInput): Promise<{ document: ImportDocument; batchId: string; duplicate: boolean }>;
  download(scope: FinanceScope, id: string): Promise<{ document: ImportDocument; body: ReadableStream<Uint8Array> }>;
}

export interface DocumentStorage {
  put(key: string, bytes: Uint8Array): Promise<void>;
  get(key: string): Promise<ReadableStream<Uint8Array>>;
}

export class ImportError extends Error {
  constructor(readonly status: 400 | 403 | 404 | 408 | 409 | 413 | 415 | 422 | 503, readonly code: string, message: string) {
    super(message);
  }
}
