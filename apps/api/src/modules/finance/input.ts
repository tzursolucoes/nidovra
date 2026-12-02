import { isMoneyCents } from '../../domain/money.ts';
import { isUuid } from '../../middleware/household.ts';
import { FinanceError, type FinanceCommand, type MovementFilters, type MovementInput } from './contracts.ts';

export function invalid(field: string): never {
  throw new FinanceError(422, 'INVALID_INPUT', `Confira o campo ${field}.`);
}

export function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid('dados da solicitação');
  return input as Record<string, unknown>;
}

export function text(input: unknown, field: string, limit = 120) {
  const value = typeof input === 'string' ? input.trim() : '';
  if (!value || value.length > limit || value.includes('\0')) return invalid(field);
  return value;
}

function optionalText(input: unknown, field: string, limit?: number) {
  return input === undefined || input === null || input === '' ? null : text(input, field, limit);
}

export function uuid(input: unknown, field: string) {
  if (!isUuid(input)) return invalid(field);
  return input.toLowerCase();
}

function optionalUuid(input: unknown, field: string) {
  return input === undefined || input === null ? null : uuid(input, field);
}

export function date(input: unknown) {
  if (typeof input !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(input)) return invalid('data');
  const value = new Date(input + 'T00:00:00Z');
  if (Number.isNaN(value.getTime()) || value.toISOString().slice(0, 10) !== input) return invalid('data');
  return input;
}

const saoPauloDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' });

function postedDate(input: unknown) {
  const value = date(input);
  return value > saoPauloDate.format(new Date()) ? invalid('data efetiva') : value;
}

export function cents(input: unknown, positive = false) {
  if (!isMoneyCents(input, positive)) return invalid('valor em centavos');
  return input;
}

export function oneOf<const T extends string>(input: unknown, options: readonly T[], field: string): T {
  const option = options.find((value) => value === input);
  return option ?? invalid(field);
}

function bool(input: unknown, field: string) {
  if (typeof input !== 'boolean') return invalid(field);
  return input;
}

function version(input: unknown) {
  if (typeof input !== 'number' || !Number.isInteger(input) || input < 1 || input > 2_147_483_647) {
    return invalid('versão');
  }
  return input;
}

function anchor(input: unknown) {
  const data = record(input);
  return { date: postedDate(data.date), amountCents: cents(data.amountCents) };
}

function movement(body: Record<string, unknown>): MovementInput {
  const kind = oneOf(body.kind, ['income', 'expense', 'adjustment'], 'tipo');
  const direction = oneOf(body.direction, ['in', 'out'], 'direção');
  const categoryId = optionalUuid(body.categoryId, 'categoria');
  const note = optionalText(body.note, 'observação', 500);
  if ((kind === 'income' && direction !== 'in') || (kind === 'expense' && direction !== 'out')) {
    return invalid('direção');
  }
  if (kind === 'adjustment' && (categoryId || !note)) return invalid('justificativa do ajuste');
  return {
    accountId: uuid(body.accountId, 'conta'), categoryId, direction, kind,
    amountCents: cents(body.amountCents, true), date: postedDate(body.date),
    description: text(body.description, 'descrição', 160), note,
  };
}

export function parseCommand(type: FinanceCommand['type'], input: unknown, routeId?: string): FinanceCommand {
  const body = record(input);
  switch (type) {
    case 'createAccount':
      if (body.currency !== undefined && body.currency !== 'BRL') return invalid('moeda');
      return {
        type, name: text(body.name, 'nome'), institution: optionalText(body.institution, 'instituição'),
        kind: oneOf(body.kind, ['bank', 'cash', 'other'], 'tipo de conta'),
        ...(body.opening === undefined ? {} : { opening: anchor(body.opening) }),
      };
    case 'archiveAccount':
      return { type, id: uuid(routeId, 'conta'), archived: bool(body.archived, 'arquivamento') };
    case 'createCategory':
      return { type, name: text(body.name, 'nome'), kind: oneOf(body.kind, ['income', 'expense'], 'tipo') };
    case 'updateCategory':
      if (body.name === undefined && body.active === undefined) return invalid('alteração de categoria');
      return {
        type, id: uuid(routeId, 'categoria'),
        ...(body.name === undefined ? {} : { name: text(body.name, 'nome') }),
        ...(body.active === undefined ? {} : { active: bool(body.active, 'situação da categoria') }),
      };
    case 'reconcileBalance': {
      const confirm = body.confirm === undefined ? false : bool(body.confirm, 'confirmação');
      const reviewedCents = body.reviewedCents;
      if (confirm && reviewedCents !== null &&
          (typeof reviewedCents !== 'string' || !/^(?:0|-?[1-9][0-9]{0,39})$/.test(reviewedCents))) {
        return invalid('saldo revisado');
      }
      return {
        type, id: uuid(routeId, 'conta'), anchor: anchor(body), confirm,
        ...(confirm ? { reviewedCents: reviewedCents as string | null } : {}),
      };
    }
    case 'recordMovement':
      return { type, movement: movement(body) };
    case 'correctMovement':
      return { type, id: uuid(routeId, 'lançamento'), version: version(body.version), movement: movement(body) };
    case 'reverseMovement':
      return { type, id: uuid(routeId, 'lançamento'), version: version(body.version), reason: text(body.reason, 'motivo', 500) };
    case 'transferFunds': {
      const fromAccountId = uuid(body.fromAccountId, 'conta de origem');
      const toAccountId = uuid(body.toAccountId, 'conta de destino');
      if (fromAccountId === toAccountId) return invalid('contas da transferência');
      const fee = body.fee === undefined ? undefined : record(body.fee);
      return {
        type, fromAccountId, toAccountId, date: postedDate(body.date),
        amountCents: cents(body.amountCents, true), description: text(body.description, 'descrição', 160),
        ...(fee ? { fee: { amountCents: cents(fee.amountCents, true), categoryId: optionalUuid(fee.categoryId, 'categoria de tarifa') } } : {}),
      };
    }
  }
}

export function parseFilters(query: Record<string, string>): MovementFilters {
  const { from, to, accountId, categoryId, status, q, cursor } = query;
  if (from && to && from > to) return invalid('período');
  const parts = cursor?.split(':');
  if (parts && parts.length !== 2) return invalid('paginação');
  return {
    ...(from ? { from: date(from) } : {}),
    ...(to ? { to: date(to) } : {}),
    ...(accountId ? { accountId: uuid(accountId, 'conta') } : {}),
    ...(categoryId ? { categoryId: uuid(categoryId, 'categoria') } : {}),
    ...(status ? { status: oneOf(status, ['posted', 'reversed'], 'situação') } : {}),
    ...(q ? { q: text(q, 'busca') } : {}),
    ...(parts ? { cursor: { date: date(parts[0]), id: uuid(parts[1], 'paginação') } } : {}),
  };
}
