import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { ImportError, maximumDocumentBytes, type DocumentFormat, type DocumentInput } from './contracts.ts';
import { interCsvHeaderOffset } from './inter-csv.ts';

const formats = {
  ofx: { format: 'ofx', mime: ['application/x-ofx', 'application/ofx', 'text/ofx', 'text/plain', 'application/xml', 'text/xml'] },
  csv: { format: 'csv', mime: ['text/csv', 'text/plain', 'application/csv', 'application/vnd.ms-excel'] },
  pdf: { format: 'pdf', mime: ['application/pdf'] },
  xml: { format: 'fiscal_xml', mime: ['application/xml', 'text/xml'] },
} as const;

function invalidFormat(): never {
  throw new ImportError(415, 'UNSUPPORTED_DOCUMENT', 'O formato informado não corresponde a um documento aceito.');
}

function tooLarge(): never {
  throw new ImportError(413, 'DOCUMENT_TOO_LARGE', 'O documento excede o limite de 20 MiB.');
}

function filename(header: string | null) {
  let name = '';
  try { name = decodeURIComponent(header ?? '').trim().normalize('NFC'); } catch { /* A validação rejeita a codificação inválida. */ }
  if (!name || [...name].length > 180 || /[\\/\p{C}]/u.test(name)) {
    throw new ImportError(400, 'INVALID_DOCUMENT_NAME', 'Informe somente o nome do documento em X-Filename.');
  }
  return name;
}

async function readBody(request: Request): Promise<Uint8Array> {
  const contentLength = request.headers.get('Content-Length');
  if (contentLength !== null && !/^\d+$/.test(contentLength)) {
    throw new ImportError(400, 'INVALID_DOCUMENT_LENGTH', 'O tamanho informado é inválido.');
  }
  const expected = contentLength === null ? undefined : Number(contentLength);
  if (expected !== undefined && expected > maximumDocumentBytes) tooLarge();
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const deadline = AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]);
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  deadline.addEventListener('abort', cancel, { once: true });
  let buffer = new Uint8Array(expected ?? 8192);
  let size = 0;
  try {
    for (;;) {
      if (deadline.aborted) throw new ImportError(408, 'DOCUMENT_RECEIVE_TIMEOUT', 'O recebimento do documento foi interrompido.');
      const { value, done } = await reader.read();
      if (deadline.aborted) throw new ImportError(408, 'DOCUMENT_RECEIVE_TIMEOUT', 'O recebimento do documento foi interrompido.');
      if (done) break;
      const nextSize = size + value.length;
      if (nextSize > maximumDocumentBytes) tooLarge();
      if (expected !== undefined && nextSize > expected) {
        throw new ImportError(400, 'INVALID_DOCUMENT_LENGTH', 'O tamanho real diverge do informado.');
      }
      if (nextSize > buffer.length) {
        const grown = new Uint8Array(Math.min(maximumDocumentBytes, Math.max(nextSize, buffer.length * 2)));
        grown.set(buffer);
        buffer = grown;
      }
      buffer.set(value, size);
      size = nextSize;
    }
  } catch (error) {
    cancel();
    throw error;
  } finally {
    deadline.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
  if (expected !== undefined && size !== expected) {
    throw new ImportError(400, 'INVALID_DOCUMENT_LENGTH', 'O tamanho real diverge do informado.');
  }
  return buffer.subarray(0, size);
}

function textSample(bytes: Uint8Array, strictUtf8: boolean) {
  try {
    // Uma amostra pode terminar no meio de um caractere. O último fragmento fica fora da detecção.
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true });
  } catch {
    return strictUtf8 ? invalidFormat() : new TextDecoder('windows-1252').decode(bytes);
  }
}

/** IMP-08. Confere estrutura delimitada em duas linhas lógicas, sem interpretar valores bancários. */
function delimited(sample: string, delimiter: string) {
  let quoted = false;
  let columns = 1;
  let previous = 0;
  let nonempty = false;
  for (let i = 0; i <= sample.length; i++) {
    const char = sample[i];
    if (char === '"') {
      if (quoted && sample[i + 1] === '"') i++;
      else quoted = !quoted;
      nonempty = true;
    } else if (!quoted && char === delimiter) {
      columns++;
    } else if (!quoted && (char === '\n' || char === '\r' || char === undefined)) {
      if (nonempty || columns > 1) {
        if (previous) return previous === columns;
        if (columns < 2) return false;
        previous = columns;
      }
      columns = 1;
      nonempty = false;
    } else if (char !== undefined && /\S/.test(char)) {
      nonempty = true;
    }
  }
  return false;
}

function skipXmlPreamble(sample: string) {
  let text = sample.trimStart().replace(/^<\?xml\s+[^?]*\?>\s*/u, '');
  while (text.startsWith('<!--')) {
    const end = text.indexOf('-->', 4);
    if (end === -1) return '';
    text = text.slice(end + 3).trimStart();
  }
  return text;
}

function selectFormat(name: string, mime: string): DocumentFormat {
  const extension = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  if (name.lastIndexOf('.') < 1 || !Object.hasOwn(formats, extension)) return invalidFormat();
  const { format, mime: accepted } = formats[extension as keyof typeof formats];
  if (mime !== 'application/octet-stream' && !(accepted as readonly string[]).includes(mime)) return invalidFormat();
  return format;
}

function confirmFormat(format: DocumentFormat, bytes: Uint8Array): DocumentFormat {
  const source = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tail = source.subarray(Math.max(0, source.length - 1024)).toString('latin1').trimEnd();
  if (format === 'pdf') {
    if (!/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(source.subarray(0, 16).toString('latin1')) || !tail.endsWith('%%EOF')) {
      return invalidFormat();
    }
    return format;
  }
  if (!source.length || source.includes(0) || source.includes('<!DOCTYPE') || source.includes('<!ENTITY')) return invalidFormat();
  const prefix = textSample(source.subarray(0, 65_536), format === 'fiscal_xml');
  if (format === 'fiscal_xml') {
    const declarationEncoding = /^\s*<\?xml\s+[^?]*\bencoding\s*=\s*(['"])([^'"]+)\1/iu.exec(prefix)?.[2];
    const root = /^<((?:[\w.-]+:)?(?:NFe|nfeProc))(?=\s|>)/u.exec(skipXmlPreamble(prefix))?.[1];
    if ((declarationEncoding && !/^UTF-8$/i.test(declarationEncoding)) || !root || !tail.endsWith('</' + root + '>')) {
      return invalidFormat();
    }
    return format;
  }
  if (format === 'ofx') {
    const text = skipXmlPreamble(prefix);
    if (!/^(?:OFXHEADER\s*:[^<]*|<\?OFX\s+[^?]*\?>\s*)?<OFX\s*>/iu.test(text) || !/<\/OFX>$/iu.test(tail)) {
      return invalidFormat();
    }
    return format;
  }
  if (/^\s*</u.test(prefix) || /[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]/u.test(prefix)) return invalidFormat();
  const interHeader = interCsvHeaderOffset(prefix);
  const isDelimited = interHeader >= 0 ? delimited(prefix.slice(interHeader), ';') :
    [',', ';', '\t'].some((delimiter) => delimited(prefix, delimiter));
  if (!isDelimited) return invalidFormat();
  return format;
}

/** IMP-08. A extensão seleciona a família de formato. A assinatura e o conteúdo precisam concordar. */
export function detectFormat(name: string, mime: string, bytes: Uint8Array): DocumentFormat {
  return confirmFormat(selectFormat(name, mime), bytes);
}

export async function readDocument(request: Request): Promise<DocumentInput> {
  const name = filename(request.headers.get('X-Filename'));
  const encoding = request.headers.get('Content-Encoding');
  if (encoding && encoding.toLowerCase() !== 'identity') return invalidFormat();
  const mime = (request.headers.get('Content-Type') ?? 'application/octet-stream').split(';')[0]!.trim().toLowerCase();
  const format = selectFormat(name, mime);
  const bytes = await readBody(request);
  return { name, format: confirmFormat(format, bytes), sha256: createHash('sha256').update(bytes).digest('hex'),
    sizeBytes: bytes.byteLength, bytes };
}
