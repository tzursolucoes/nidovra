import { maximumBankPdfPages, maximumInterPdfBytes, maximumInterPdfCharacters, maximumInterPdfTextItems,
  type InterPdfText, type PdfTextPages } from '@nidovra/importers/inter-pdf-contract';

export class InterPdfTextError extends Error {
  readonly status: 413 | 422;

  constructor(readonly code: 'INTER_PDF_TOO_LARGE' | 'INVALID_INTER_PDF', message: string) {
    super(message);
    this.status = code === 'INTER_PDF_TOO_LARGE' ? 413 : 422;
  }
}

function invalid(reason = 'Não foi possível ler o extrato PDF.'): never {
  throw new InterPdfTextError('INVALID_INTER_PDF', reason);
}

/** Extrai apenas a camada textual posicionada. A API valida a interpretação financeira. */
export async function extractInterPdfText(bytes: Uint8Array): Promise<InterPdfText> {
  return (await extractPages(bytes, 1))[0]!;
}

/** Preserva a ordem e a separação das páginas para validar continuações e rodapés bancários. */
export function extractBankPdfText(bytes: Uint8Array): Promise<PdfTextPages> {
  return extractPages(bytes, maximumBankPdfPages);
}

async function extractPages(bytes: Uint8Array, maxPages: number): Promise<PdfTextPages> {
  if (bytes.byteLength > maximumInterPdfBytes) {
    throw new InterPdfTextError('INTER_PDF_TOO_LARGE', 'O extrato PDF excede o limite de 1 MiB para prévia.');
  }
  if (!/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(new TextDecoder().decode(bytes.subarray(0, 12)))) return invalid('O arquivo não é um PDF compatível.');
  const { getDocument } = await import('unpdf/pdfjs');
  // Apenas bytes locais. Não abrir anotações, formulários, links ou recursos externos.
  const loading = getDocument({
    data: Uint8Array.from(bytes), useWasm: false, useWorkerFetch: false, useSystemFonts: false,
    disableFontFace: true, enableXfa: false, stopAtErrors: true, maxImageSize: 1, verbosity: 0,
  });
  const deadline = setTimeout(() => { void loading.destroy().catch(() => undefined); }, 4000);
  try {
    const pdf = await loading.promise;
    if (pdf.numPages < 1 || pdf.numPages > maxPages) return maxPages === 1 ?
      invalid('A prévia aceita apenas extratos PDF do Inter com uma página.') :
      invalid('O PDF excede o limite de páginas da prévia bancária.');
    const pages: PdfTextPages = [];
    let characters = 0;
    let itemCount = 0;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      if (page.rotate !== 0) return invalid();
      const reader = page.streamTextContent().getReader();
      const spans: InterPdfText = [];
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          for (const item of chunk.value.items) {
            if (++itemCount > maximumInterPdfTextItems) return invalid('A camada de texto do PDF excede o limite da prévia.');
            if (!('str' in item)) continue;
            characters += item.str.length;
            if (characters > maximumInterPdfCharacters) return invalid('A camada de texto do PDF excede o limite da prévia.');
            if (!item.str.trim()) continue;
            const [, vertical, horizontal, , x, y] = item.transform;
            if (Math.abs(vertical) > 0.01 || Math.abs(horizontal) > 0.01) return invalid();
            spans.push({ text: item.str, x, y, width: item.width });
          }
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
      if (!spans.length) return invalid('Uma página do PDF não contém texto selecionável para a prévia bancária.');
      pages.push(spans);
    }
    return pages;
  } catch (error) {
    if (error instanceof InterPdfTextError) throw error;
    if (error instanceof Error && error.name === 'PasswordException') return invalid('O PDF está protegido por senha.');
    return invalid();
  } finally {
    clearTimeout(deadline);
    await loading.destroy().catch(() => undefined);
  }
}
