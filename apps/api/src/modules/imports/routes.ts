import { randomUUID } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { identityError, requireSession, type IdentityContext } from '../../middleware/auth.ts';
import { isUuid } from '../../middleware/household.ts';
import { FinanceError } from '../finance/contracts.ts';
import type { IdentityDependencies } from '../identity/contracts.ts';
import { ImportError, type ImportStore } from './contracts.ts';
import { readDocument } from './documents.ts';

// O Worker limita buffers compartilhados pelo mesmo isolado até entregar os bytes ao armazenamento.
let uploadsInProgress = 0;

function attachment(filename: string) {
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (character) =>
    '%' + character.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="documento"; filename*=UTF-8''${encoded}`;
}

export function createImportRoutes(allowedOrigins: readonly string[], identity?: IdentityDependencies, store?: ImportStore) {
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
  const membership = createMiddleware<IdentityContext>(async (context, next) => {
    if (!identity || !store) return unavailable(context);
    const id = context.req.header('X-Household-Id');
    const active = isUuid(id) && await identity.identityStore.getMembership(id, context.var.user.id);
    if (!active) return identityError(context, 404, 'HOUSEHOLD_NOT_FOUND', 'Família indisponível.');
    context.set('membership', active);
    await next();
  });
  const allowedOrigin = createMiddleware<IdentityContext>(async (context, next) => {
    if (!allowedOrigins.includes(context.req.header('Origin') ?? '')) {
      return identityError(context, 403, 'ORIGIN_NOT_ALLOWED', 'Origem da solicitação não permitida.');
    }
    await next();
  });
  function scope(context: Context<IdentityContext>) {
    return { householdId: context.var.membership.householdId, actorId: context.var.user.id };
  }

  app.post('/imports/documents', prepare, allowedOrigin, session, membership, async (context) => {
    if (!store) return unavailable(context);
    if (uploadsInProgress >= 2) {
      context.header('Retry-After', '5');
      return identityError(context, 503, 'IMPORTS_BUSY', 'Há outros documentos em processamento. Tente novamente.');
    }
    uploadsInProgress++;
    try {
      const result = await store.upload(scope(context), await readDocument(context.req.raw));
      return context.json(result, result.duplicate ? 200 : 201);
    } finally {
      uploadsInProgress--;
    }
  });
  app.get('/imports/documents/:id', prepare, session, membership, async (context) => {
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
  return app;
}
