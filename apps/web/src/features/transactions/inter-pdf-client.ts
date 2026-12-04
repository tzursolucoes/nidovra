import { maximumInterPdfBytes, type InterPdfText, type PdfTextPages } from '@nidovra/importers/inter-pdf-contract';
import { ImportUploadError, type StatementBank } from './import-upload-client';

export type PdfPreparation = { sha256: string; sheet: InterPdfText | PdfTextPages };

export async function readLocalBankPdf(file: File, bank: StatementBank, signal: AbortSignal): Promise<PdfPreparation> {
  if (file.size > maximumInterPdfBytes) throw new ImportUploadError(413, 'INTER_PDF_TOO_LARGE');
  const bytes = await file.arrayBuffer();
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  deadline.throwIfAborted();
  const worker = new Worker(new URL('./inter-pdf.worker.ts', import.meta.url), { type: 'module' });
  let onAbort: (() => void) | undefined;
  try {
    return await new Promise<PdfPreparation>((resolve, reject) => {
      onAbort = () => reject(deadline.reason);
      deadline.addEventListener('abort', onAbort, { once: true });
      worker.onmessage = ({ data }: MessageEvent<PdfPreparation | { code: string }>) => {
        if ('code' in data) {
          reject(new ImportUploadError(data.code === 'INTER_PDF_TOO_LARGE' ? 413 : 422, data.code));
        } else resolve(data);
      };
      worker.onerror = () => reject(new ImportUploadError(422, 'INVALID_INTER_PDF'));
      worker.postMessage({ bytes, bank }, [bytes]);
    });
  } finally {
    if (onAbort) deadline.removeEventListener('abort', onAbort);
    worker.terminate();
  }
}
