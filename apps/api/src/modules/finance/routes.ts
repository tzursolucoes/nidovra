import { randomUUID } from 'node:crypto';
import { Hono, type Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { createMiddleware } from 'hono/factory';
import { bodyLimit } from 'hono/body-limit';
import { identityError, requireSession, type IdentityContext } from '../../middleware/auth.ts';
import { isUuid } from '../../middleware/household.ts';
import type { IdentityDependencies } from '../identity/contracts.ts';
import { FinanceError, type FinanceCommand, type FinanceStore } from './contracts.ts';
import { parseCommand, parseFilters, uuid } from './input.ts';

export function createFinanceRoutes(
  allowedOrigins: readonly string[],
  identity?: IdentityDependencies,
  store?: FinanceStore,
) {
  const app = new Hono<IdentityContext>();
  const session = requireSession(identity?.resolveSession);
  const unavailable = (context: Context<IdentityContext>) =>
    identityError(context, 503, 'FINANCE_UNAVAILABLE', 'Movimentações temporariamente indisponíveis.');

  app.use('*', async (context, next) => {
    context.set('requestId', randomUUID());
    context.header('Cache-Control', 'no-store');
    await next();
  });
  app.onError((error, context) => error instanceof FinanceError
    ? identityError(context, error.status, error.code, error.message)
    : unavailable(context));

  const membership = createMiddleware<IdentityContext>(async (context, next) => {
    if (!identity || !store) return unavailable(context);
    const id = context.req.header('X-Household-Id');
    const active = isUuid(id) && await identity.identityStore.getMembership(id, context.var.user.id);
    if (!active) return identityError(context, 404, 'HOUSEHOLD_NOT_FOUND', 'Família indisponível.');
    context.set('membership', active);
    await next();
  });
  const mutationOrigin = createMiddleware<IdentityContext>(async (context, next) => {
    if (!allowedOrigins.includes(context.req.header('Origin') ?? '')) {
      return identityError(context, 403, 'ORIGIN_NOT_ALLOWED', 'Origem da solicitação não permitida.');
    }
    await next();
  });
  const limit = bodyLimit({
    maxSize: 8192,
    onError: (context) => identityError(context, 413, 'PAYLOAD_TOO_LARGE', 'Dados da solicitação excedem o limite.'),
  });
  function scope(context: Context<IdentityContext>) {
    return { householdId: context.var.membership.householdId, actorId: context.var.user.id };
  }
  function mutation(type: FinanceCommand['type'], status: ContentfulStatusCode) {
    return async (context: Context<IdentityContext>) => {
      if (!store) return unavailable(context);
      if (!/^application\/json(?:\s*;|$)/i.test(context.req.header('Content-Type') ?? '')) {
        return identityError(context, 415, 'INVALID_CONTENT_TYPE', 'Envie os dados no formato JSON.');
      }
      const key = uuid(context.req.header('Idempotency-Key'), 'chave de idempotência');
      const body: unknown = await context.req.json().catch(() => null);
      const command = parseCommand(type, body, context.req.param('id'));
      return context.json(await store.execute(scope(context), key, command), status);
    };
  }

  app.get('/accounts', session, membership, async (context) => store
    ? context.json({ accounts: await store.accounts(scope(context)) })
    : unavailable(context));
  app.get('/categories', session, membership, async (context) => store
    ? context.json({ categories: await store.categories(scope(context)) })
    : unavailable(context));
  app.get('/movements', session, membership, async (context) => store
    ? context.json(await store.movements(scope(context), parseFilters(context.req.query())))
    : unavailable(context));

  const write = [mutationOrigin, session, membership, limit] as const;
  app.post('/accounts', ...write, mutation('createAccount', 201));
  app.patch('/accounts/:id', ...write, mutation('archiveAccount', 200));
  app.post('/accounts/:id/anchors', ...write, mutation('reconcileBalance', 200));
  app.post('/categories', ...write, mutation('createCategory', 201));
  app.patch('/categories/:id', ...write, mutation('updateCategory', 200));
  app.post('/movements', ...write, mutation('recordMovement', 201));
  app.patch('/movements/:id', ...write, mutation('correctMovement', 200));
  app.post('/movements/:id/reverse', ...write, mutation('reverseMovement', 200));
  app.post('/transfers', ...write, mutation('transferFunds', 201));
  return app;
}
