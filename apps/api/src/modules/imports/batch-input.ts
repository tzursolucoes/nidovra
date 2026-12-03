import { invalid, oneOf, record, text, uuid } from '../finance/input.ts';
import { maximumBatchLines, type ReviewBatchInput } from './batch-contracts.ts';

export function batchVersion(value: unknown) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 2_147_483_646) {
    return invalid('versão do lote');
  }
  return value;
}

export function reviewInput(body: Record<string, unknown>): ReviewBatchInput {
  const version = batchVersion(body.version);
  if (!Array.isArray(body.decisions) || body.decisions.length < 1 || body.decisions.length > maximumBatchLines) {
    return invalid('decisões do lote');
  }
  const decisions = body.decisions.map((entry: unknown): ReviewBatchInput['decisions'][number] => {
    const decision = record(entry);
    const { position } = decision;
    if (typeof position !== 'number' || !Number.isInteger(position) || position < 1 || position > 2_147_483_647) {
      return invalid('posição da linha');
    }
    if (Object.keys(decision).some((field) => !['position', 'action', 'movementId', 'categoryId'].includes(field))) {
      return invalid('campos da revisão');
    }
    const action = oneOf(decision.action, ['new', 'link', 'reject'], 'decisão sobre a linha');
    if ((action !== 'link' && decision.movementId !== undefined) || (action !== 'new' && decision.categoryId !== undefined)) {
      return invalid('campos da decisão');
    }
    return {
      action, position,
      ...(action === 'link' ? { movementId: uuid(decision.movementId, 'lançamento vinculado') } : {}),
      ...(decision.categoryId !== undefined ? {
        categoryId: decision.categoryId === null ? null : uuid(decision.categoryId, 'categoria'),
      } : {}),
    };
  });
  if (new Set(decisions.map(({ position }) => position)).size !== decisions.length) return invalid('posições da revisão');
  return { version, decisions };
}

export function reverseInput(body: Record<string, unknown>) {
  return { version: batchVersion(body.version), reason: text(body.reason, 'motivo do estorno', 500) };
}
