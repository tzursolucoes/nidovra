import { extractBankPdfText, extractInterPdfText, InterPdfTextError } from '@nidovra/importers/inter-pdf-text';
import type { StatementBank } from './import-upload-client';

self.onmessage = async ({ data }: MessageEvent<{ bytes: ArrayBuffer; bank: StatementBank }>) => {
  try {
    const bytes = new Uint8Array(data.bytes);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    const sheet = data.bank === 'nubank' ? await extractBankPdfText(bytes) : await extractInterPdfText(bytes);
    self.postMessage({ sha256, sheet });
  } catch (error) {
    self.postMessage({ code: error instanceof InterPdfTextError ? error.code : 'INVALID_INTER_PDF' });
  }
};
