import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import { randomUUID } from 'node:crypto';
import { identityError, requireSession, type IdentityContext } from '../../middleware/auth.ts';
import { isUuid } from '../../middleware/household.ts';
import { FinanceError, type FinanceScope } from '../finance/contracts.ts';
import { cents, date, invalid, oneOf, record, text, uuid } from '../finance/input.ts';
import type { IdentityDependencies } from '../identity/contracts.ts';
import type { createPostgresCardsStore } from './postgres.ts';
import { parseInstallmentRevision } from './schedule-revisions.ts';

type CardsStore = ReturnType<typeof createPostgresCardsStore>;
type Body = Record<string, unknown>;
type ReadOperation = (store: CardsStore, scope: FinanceScope, context: Context<IdentityContext>) => Promise<object>;
type Operation = (store: CardsStore, scope: FinanceScope, body: Body, key: string, context: Context<IdentityContext>) => Promise<object>;

function purchase(body: Body) {
  if (!Array.isArray(body.dueDates) || !body.dueDates.length) invalid('vencimentos da compra');
  const count = body.dueDates.length;
  const explicit = body.installmentAmounts;
  if (explicit === undefined && count > 1 && body.equalInstallments !== true) invalid('valores das parcelas');
  if (explicit !== undefined && (!Array.isArray(explicit) || explicit.length !== count)) invalid('valores das parcelas');
  return {
    cardId: uuid(body.cardId, 'cartão'), description: text(body.description, 'descrição', 240),
    date: date(body.date), amountCents: cents(body.amountCents, true), dueDates: body.dueDates.map(date),
    ...(explicit === undefined ? {} : { installmentAmounts: explicit.map((amount) => cents(amount, true)) }),
  };
}

export function createCardsRoutes(allowedOrigins: readonly string[], identity?: IdentityDependencies, store?: CardsStore) {
  const app = new Hono<IdentityContext>();
  const unavailable = (context: Context<IdentityContext>) =>
    identityError(context, 503, 'CARDS_UNAVAILABLE', 'Cartões temporariamente indisponíveis.');
  app.onError((error, context) => error instanceof FinanceError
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
  const origin = createMiddleware<IdentityContext>(async (context, next) => {
    if (!allowedOrigins.includes(context.req.header('Origin') ?? '')) {
      return identityError(context, 403, 'ORIGIN_NOT_ALLOWED', 'Origem da solicitação não permitida.');
    }
    await next();
  });
  const limit = bodyLimit({
    maxSize: 8192,
    onError: (context) => identityError(context, 413, 'PAYLOAD_TOO_LARGE', 'Dados da solicitação excedem o limite.'),
  });
  function scope(context: Context<IdentityContext>): FinanceScope {
    return { householdId: context.var.membership.householdId, actorId: context.var.user.id };
  }
  function get(path: string, operation: ReadOperation) {
    app.get(path, prepare, session, membership, async (context) => store
      ? context.json(await operation(store, scope(context), context))
      : unavailable(context));
  }
  function post(path: string, operation: Operation) {
    app.post(path, prepare, origin, session, membership, limit, async (context) => {
      if (!store) return unavailable(context);
      if (!/^application\/json(?:\s*;|$)/i.test(context.req.header('Content-Type') ?? '')) {
        return identityError(context, 415, 'INVALID_CONTENT_TYPE', 'Envie os dados no formato JSON.');
      }
      const key = uuid(context.req.header('Idempotency-Key'), 'chave de idempotência');
      const body = record(await context.req.json().catch(() => null));
      return context.json(await operation(store, scope(context), body, key, context), 201);
    });
  }

  const invoicePath = '/invoices/:id';
  const revisionPath = '/purchases/:id/installments/:installmentId/revisions';
  const invoiceId = (value: unknown) => uuid(value, 'fatura');
  const itemId = (value: unknown) => uuid(value, 'item da fatura');
  const movementId = (value: unknown) => uuid(value, 'movimento');
  const purchaseId = (context: Context<IdentityContext>) => uuid(context.req.param('id'), 'compra');
  const installmentId = (context: Context<IdentityContext>) => uuid(context.req.param('installmentId'), 'parcela');
  const optionalId = (value: string | undefined, field: string) => value === undefined ? undefined : uuid(value, field);
  const cursor = (context: Context<IdentityContext>) => optionalId(context.req.query('cursor'), 'paginação');

  get('/cards', (cards, family, context) => cards.cards(family, cursor(context)));
  get('/purchases', (cards, family, context) =>
    cards.purchases(family, cursor(context), optionalId(context.req.query('cardId'), 'cartão')));
  get(revisionPath, (cards, family, context) => {
    const after = context.req.query('cursor');
    if (after !== undefined && (!/^[1-9]\d{0,9}$/.test(after) || Number(after) > 2_147_483_647)) invalid('paginação');
    return cards.installmentRevisions(family, purchaseId(context), installmentId(context), Number(after ?? 0));
  });
  get('/cards/:id/invoices', (cards, family, context) =>
    cards.invoices(family, uuid(context.req.param('id'), 'cartão'), cursor(context)));
  get(invoicePath, (cards, family, context) => cards.invoice(family, invoiceId(context.req.param('id'))));

  post('/cards', (cards, family, body, key) => {
    const { closingDay, dueDay } = body;
    if (typeof closingDay !== 'number' || typeof dueDay !== 'number') invalid('dias do ciclo');
    return cards.createCard(family, {
      name: text(body.name, 'nome do cartão'), closingDay, dueDay,
      ...(body.payerAccountId == null ? {} : { payerAccountId: uuid(body.payerAccountId, 'conta pagadora') }),
      ...(body.limitCents == null ? {} : { limitCents: cents(body.limitCents) }),
    }, key);
  });
  post('/invoices', (cards, family, body, key) => cards.createInvoice(family, {
    cardId: uuid(body.cardId, 'cartão'), opensOn: date(body.opensOn), closesOn: date(body.closesOn), dueOn: date(body.dueOn),
  }, key));
  post('/purchases', (cards, family, body, key) => cards.createPurchase(family, purchase(body), key));
  post(revisionPath, (cards, family, body, key, context) =>
    cards.reviseInstallment(family, purchaseId(context), installmentId(context), parseInstallmentRevision(body), key));
  post(invoicePath + '/installments', (cards, family, body, key, context) =>
    cards.attachInstallment(family, invoiceId(context.req.param('id')), uuid(body.installmentId, 'parcela'), key));
  post(invoicePath + '/charges', (cards, family, body, key, context) =>
    cards.addCharge(family, invoiceId(context.req.param('id')), {
      kind: oneOf(body.kind, ['interest', 'fee'], 'tipo de encargo'), amountCents: cents(body.amountCents, true),
    }, key));
  post(invoicePath + '/settlements', (cards, family, body, key, context) =>
    cards.settle(family, invoiceId(context.req.param('id')), movementId(body.movementId), key));
  post('/settlements/:id/allocations', (cards, family, body, key, context) => cards.allocateSettlement(family, undefined, {
    id: key, movementId: movementId(context.req.param('id')), itemId: itemId(body.itemId), amountCents: cents(body.amountCents, true),
  }, key));
  post(invoicePath + '/charge-revisions', (cards, family, body, key, context) => {
    const { expectedVersion } = body;
    if (typeof expectedVersion !== 'number' || !Number.isInteger(expectedVersion) ||
      expectedVersion < 0 || expectedVersion >= 2_147_483_647) invalid('versão vigente do encargo');
    return cards.reviseCharge(family, invoiceId(context.req.param('id')), {
      id: key, itemId: itemId(body.itemId), amountCents: cents(body.amountCents, true),
      reason: text(body.reason, 'motivo da revisão', 300), expectedVersion,
    }, key);
  });
  return app;
}
