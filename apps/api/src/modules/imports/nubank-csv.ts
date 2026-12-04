import { isMoneyCents } from '../../domain/money.ts';
import { maximumBatchLines, type StageBatchInput } from './batch-contracts.ts';
import { ImportError } from './contracts.ts';
import { nubankTransactionId } from './nubank-account.ts';
import { statementCsvDay, statementCsvRecords } from './statement-csv.ts';
import { statementReviewReason } from './statement-ofx.ts';

export const maximumNubankCsvBytes = 1024 * 1024;

function invalid(reason = 'O arquivo não corresponde ao layout de extrato CSV do Nubank.'): never {
  throw new ImportError(422, 'INVALID_NUBANK_CSV', reason);
}

function decode(bytes: Uint8Array) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return invalid('O extrato CSV do Nubank deve estar em UTF-8.');
  }
}

/** IMP-02/04/08. CSV traz o UUID do lançamento, mas não informa conta ou saldo de fechamento. */
export function parseNubankCsv(bytes: Uint8Array, accountId: string) {
  if (bytes.byteLength > maximumNubankCsvBytes) {
    throw new ImportError(413, 'NUBANK_CSV_TOO_LARGE', 'O extrato CSV excede o limite de 1 MiB para prévia.');
  }
  const [header, ...items] = statementCsvRecords(decode(bytes), ',', 4, invalid);
  if (header?.join(',') !== 'Data,Valor,Identificador,Descrição' || !items.length || items.length > maximumBatchLines) return invalid();
  const seen = new Set<string>();
  const lines = items.map((row, index): StageBatchInput['lines'][number] => {
    const [day, value, identifier, description] = row;
    if (!day || !value || !identifier || !description || row.length !== 4 || description.length > 160) return invalid();
    const date = statementCsvDay(day, invalid);
    const externalId = nubankTransactionId(identifier);
    if (!externalId || seen.has(externalId)) {
      return invalid('O extrato CSV do Nubank contém identificadores de lançamentos inválidos ou repetidos.');
    }
    seen.add(externalId);
    if (!/^[+-]?\d{1,17}\.\d{2}$/.test(value)) return invalid('O extrato CSV contém um valor monetário inválido.');
    const amount = BigInt(value.replace('.', ''));
    const amountCents = (amount < 0n ? -amount : amount).toString();
    if (!isMoneyCents(amountCents, true)) return invalid('O extrato CSV contém um valor lançado inválido.');
    const movement = {
      accountId, categoryId: null, amountCents, date, description, note: null,
      direction: amount < 0n ? 'out' as const : 'in' as const,
      kind: amount < 0n ? 'expense' as const : 'income' as const,
    };
    const reason = statementReviewReason(description, '');
    return { position: index + 1, movement, externalId, ...(reason ? { requiresReview: true, reason } : {}) };
  });
  return { lines, accountFingerprint: null, balanceCents: null, balanceDate: null };
}
