import { randomUUID } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { Hono, type Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { bodyLimit } from 'hono/body-limit';
import { identityError, requireSession, type IdentityContext } from '../../middleware/auth.ts';
import { isUuid } from '../../middleware/household.ts';
import { FinanceError } from '../finance/contracts.ts';
import { invalid, record, uuid } from '../finance/input.ts';
import type { BatchStore, BatchView } from './batch-contracts.ts';
import { batchVersion, reverseInput, reviewInput } from './batch-input.ts';
import type { IdentityDependencies } from '../identity/contracts.ts';
import { ImportError, type ImportStore } from './contracts.ts';
import { readDocument } from './documents.ts';
import { maximumInterOfxBytes, parseInterOfx } from './inter-ofx.ts';
import { maximumInterCsvBytes, parseInterCsv } from './inter-csv.ts';
import { maximumInterPdfBytes } from '@nidovra/importers/inter-pdf-contract';
import { parseInterPdfText } from './inter-pdf.ts';
import { parseNubankOfx } from './nubank-ofx.ts';
import { parseNubankCsv } from './nubank-csv.ts';
import { parseNubankPdfText } from './nubank-pdf.ts';
import { maximumCardOfxBytes, parseCardOfx } from './card-ofx.ts';

// O Worker limita buffers compartilhados pelo mesmo isolado até entregar os bytes ao armazenamento.
let uploadsInProgress = 0;

function attachment(filename: string) {
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (character) =>
    '%' + character.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="documento"; filename*=UTF-8''${encoded}`;
}

export function createImportRoutes(
  allowedOrigins: readonly string[], identity?: IdentityDependencies, store?: ImportStore, batches?: BatchStore,
) {
  const app = new Hono<IdentityContext>();
  const unavailable = (context: Context<IdentityContext>) =>
    identityError(context, 503, 'IMPORTS_UNAVAILABLE', 'Recebimento de documentos temporariamente indisponível.');
  app.onError((error, context) => error instanceof ImportError || error instanceof FinanceError
    ? identityError(context, error.status, error.code, error.message)
    : unavailable(context));
  const prepare = createMiddleware<IdentityContext>(async (context, next) => {
    context.set('requestId', randomUUID());
    context.header('Cache-Control', 'no-store');
    await next();
  });
  const session = requireSession(identity?.resolveSession);
  const activeMembership = createMiddleware<IdentityContext>(async (context, next) => {
    if (!identity) return unavailable(context);
    const id = context.req.header('X-Household-Id');
    const active = isUuid(id) && await identity.identityStore.getMembership(id, context.var.user.id);
    if (!active) return identityError(context, 404, 'HOUSEHOLD_NOT_FOUND', 'Família indisponível.');
    context.set('membership', active);
    await next();
  });
  const requiresAdapter = (dependency?: ImportStore | BatchStore) => createMiddleware<IdentityContext>(async (context, next) =>
    dependency ? next() : unavailable(context));
  const documentsReady = requiresAdapter(store);
  const batchesReady = requiresAdapter(batches);
  const allowedOrigin = createMiddleware<IdentityContext>(async (context, next) => {
    if (!allowedOrigins.includes(context.req.header('Origin') ?? '')) {
      return identityError(context, 403, 'ORIGIN_NOT_ALLOWED', 'Origem da solicitação não permitida.');
    }
    await next();
  });
  function scope(context: Context<IdentityContext>) {
    return { householdId: context.var.membership.householdId, actorId: context.var.user.id };
  }

  // A seleção local do arquivo não exige enviar bytes para descobrir se o recebimento está habilitado.
  app.get('/imports/documents/availability', prepare, session, activeMembership, (context) => context.json({ enabled: Boolean(store) }));

  app.post('/imports/documents', prepare, allowedOrigin, session, documentsReady, activeMembership, async (context) => {
    if (!store) return unavailable(context);
    if (uploadsInProgress >= 2) {
      context.header('Retry-After', '5');
      return identityError(context, 503, 'IMPORTS_BUSY', 'Há outros documentos em processamento. Tente novamente.');
    }
    uploadsInProgress++;
    try {
      const input = await readDocument(context.req.raw);
      const result = await store.upload(scope(context), input);
      // O marcador serve apenas para escolher a prévia. O leitor valida a estrutura completa.
      const cardOfx = input.format === 'ofx' &&
        Buffer.from(input.bytes.buffer, input.bytes.byteOffset, input.bytes.byteLength).includes('<CREDITCARDMSGSRSV1>');
      return context.json(cardOfx ? { ...result, statementKind: 'card' } : result, result.duplicate ? 200 : 201);
    } finally {
      uploadsInProgress--;
    }
  });
  app.get('/imports/documents/:id', prepare, session, documentsReady, activeMembership, async (context) => {
    if (!store) return unavailable(context);
    const id = context.req.param('id');
    if (!isUuid(id)) return identityError(context, 404, 'DOCUMENT_NOT_FOUND', 'Documento indisponível.');
    const { document, body } = await store.download(scope(context), id.toLowerCase());
    return context.body(body, 200, {
      'Content-Disposition': attachment(document.name),
      'Content-Type': 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
    });
  });

  const batchPath = '/imports/batches/:id';
  app.get(batchPath, prepare, session, batchesReady, activeMembership, async (context) => {
    if (!batches) return unavailable(context);
    return context.json(await batches.batch(scope(context), uuid(context.req.param('id'), 'lote')));
  });
  app.get(batchPath + '/history', prepare, session, batchesReady, activeMembership, async (context) => {
    if (!batches) return unavailable(context);
    const cursor = context.req.query('after');
    if (cursor !== undefined && !/^\d{1,10}$/.test(cursor)) return invalid('cursor do histórico');
    const after = cursor === undefined ? undefined : batchVersion(Number(cursor));
    return context.json(await batches.history(scope(context), uuid(context.req.param('id'), 'lote'), after));
  });
  const batchLimit = bodyLimit({
    maxSize: 65_536,
    onError: (context) => identityError(context, 413, 'IMPORT_COMMAND_TOO_LARGE', 'A revisão excede o tamanho permitido.'),
  });
  const pdfLimit = bodyLimit({
    maxSize: 256 * 1024,
    onError: (context) => identityError(context, 413, 'IMPORT_COMMAND_TOO_LARGE', 'O texto da prévia PDF excede o tamanho permitido.'),
  });
  type BatchAction<T = BatchView> = (store: BatchStore, actor: ReturnType<typeof scope>, id: string, key: string,
    body: Record<string, unknown>) => Promise<T>;
  const command = <T extends object>(name: string, action: BatchAction<T>, limit = batchLimit) =>
    app.post(batchPath + '/' + name, prepare, allowedOrigin, session, batchesReady, activeMembership, limit, async (context) => {
      if (!batches) return unavailable(context);
      if (!/^application\/json(?:\s*;|$)/i.test(context.req.header('Content-Type') ?? '')) {
        return identityError(context, 415, 'INVALID_CONTENT_TYPE', 'Envie o comando no formato JSON.');
      }
      const key = uuid(context.req.header('Idempotency-Key'), 'chave de idempotência');
      const id = uuid(context.req.param('id'), 'lote');
      return context.json(await action(batches, scope(context), id, key, record(await context.req.json().catch(() => null))));
    });

  const readers = {
    inter: { ofx: parseInterOfx, csv: parseInterCsv, pdf: parseInterPdfText },
    nubank: { ofx: parseNubankOfx, csv: parseNubankCsv, pdf: parseNubankPdfText },
  };
  async function verifiedOriginal(batchStore: BatchStore, actor: ReturnType<typeof scope>, id: string,
    format: 'ofx' | 'csv' | 'pdf', maximum: number, contentType: string, code: string) {
    if (!store) throw new ImportError(503, 'IMPORTS_UNAVAILABLE', 'Recebimento de documentos temporariamente indisponível.');
    const { documentId } = await batchStore.batch(actor, id);
    const original = await store.download(actor, documentId);
    const { document } = original;
    if (document.format !== format || document.sizeBytes > maximum) {
      void original.body.cancel().catch(() => undefined);
      const label = format.toUpperCase();
      if (document.format !== format) throw new ImportError(415, code + '_REQUIRED', 'Selecione um lote com extrato ' + label + '.');
      throw new ImportError(413, code + '_TOO_LARGE', 'O extrato ' + label + ' excede 1 MiB.');
    }
    // Confere o original privado antes de registrar a prévia.
    const request = new Request('https://original.nidovra.invalid', {
      method: 'POST', body: original.body, duplex: 'half',
      headers: { 'Content-Type': contentType, 'Content-Length': String(document.sizeBytes),
        'X-Filename': encodeURIComponent(document.name) },
    } as RequestInit);
    const input = await readDocument(request);
    if (input.sha256 !== document.sha256) {
      throw new ImportError(503, 'DOCUMENT_INTEGRITY_MISMATCH', 'Não foi possível confirmar a integridade do documento original.');
    }
    return input;
  }

  const prepareStatement = (bank: keyof typeof readers, format: 'ofx' | 'csv' | 'pdf', maximum: number,
    contentType: string): BatchAction => async (batchStore, actor, id, key, body) => {
    const allowed = format === 'pdf' ? ['accountId', 'version', 'sha256', 'sheet'] : ['accountId', 'version'];
    if (Object.keys(body).some((field) => !allowed.includes(field))) invalid('campos da prévia');
    if (format === 'pdf' && (typeof body.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(body.sha256))) invalid('SHA-256 do PDF');
    const accountId = uuid(body.accountId, 'conta bancária');
    const version = batchVersion(body.version === undefined ? 0 : body.version);
    const input = await verifiedOriginal(batchStore, actor, id, format, maximum, contentType,
      bank.toUpperCase() + '_' + format.toUpperCase());
    if (format === 'pdf' && body.sha256 !== input.sha256) {
      throw new ImportError(422, 'PDF_DIGEST_MISMATCH', 'Selecione o PDF original deste lote.');
    }
    // No PDF, a leitura de texto roda no dispositivo. A API trata esse conteúdo como entrada não confiável.
    const parse = readers[bank];
    const { lines, accountFingerprint, balanceCents, balanceDate } = format === 'pdf' ? parse.pdf(body.sheet, accountId) :
      parse[format](input.bytes, accountId);
    const source = bank + '-' + format + (accountFingerprint ? ':' + accountFingerprint : '');
    const preview = await batchStore.stage(actor, id, key, { version, source, lines });
    return { ...preview, statement: balanceCents === null || balanceDate === null ? null : { balanceCents, balanceDate } };
  };
  for (const bank of ['inter', 'nubank'] as const) {
    command('prepare-' + bank + '-ofx', prepareStatement(bank, 'ofx', maximumInterOfxBytes, 'application/x-ofx'));
    command('prepare-' + bank + '-csv', prepareStatement(bank, 'csv', maximumInterCsvBytes, 'text/csv'));
    command('prepare-' + bank + '-pdf', prepareStatement(bank, 'pdf', maximumInterPdfBytes, 'application/pdf'), pdfLimit);
  }
  command('preview-card-ofx', async (batchStore, actor, id, _key, body) => {
    if (Object.keys(body).length !== 1 || (body.bank !== 'inter' && body.bank !== 'nubank')) invalid('banco do cartão');
    const input = await verifiedOriginal(batchStore, actor, id, 'ofx', maximumCardOfxBytes, 'application/x-ofx', 'CARD_OFX');
    const preview = parseCardOfx(input.bytes, body.bank);
    // O OFX de cartão é evidência para conferência. Não alimenta o lote de caixa.
    return { ...preview, lines: preview.lines.map(({ externalId: _externalId, ...line }) => line) };
  });

  command('review', (store, actor, id, key, body) => store.review(actor, id, key, reviewInput(body)));
  command('confirm', (store, actor, id, key, body) => store.confirm(actor, id, key, batchVersion(body.version)));
  command('reverse', (store, actor, id, key, body) => {
    const { version, reason } = reverseInput(body);
    return store.reverse(actor, id, key, version, reason);
  });
  return app;
}
