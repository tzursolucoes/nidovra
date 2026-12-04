import { createHash } from 'node:crypto';
import { isMoneyCents } from '../../domain/money.ts';
import { maximumBatchLines, type StageBatchInput } from './batch-contracts.ts';
import { ImportError } from './contracts.ts';
import { interStatementReviewReason } from './inter-ofx.ts';

export const maximumInterCsvBytes = 1024 * 1024;
const titleLabel = 'Extrato Conta Corrente';
const headerLabel = 'Data Lançamento;Histórico;Descrição;Valor;Saldo';

/** Localiza o cabeçalho após o preâmbulo bancário para a verificação leve no recebimento. */
export function interCsvHeaderOffset(text: string) {
  const preamble = /^[ \t\r\n]*Extrato Conta Corrente[ \t]*\r?\n[ \t]*Conta[ \t]*;[^\r\n]+\r?\n[ \t]*Período[ \t]*;[^\r\n]+\r?\n[ \t]*Saldo[ \t]*;[^\r\n]+\r?\n(?:[ \t]*\r?\n)*/u.exec(text);
  const offset = preamble?.[0].length;
  if (offset === undefined || !text.slice(offset).startsWith(headerLabel + '\n') &&
      !text.slice(offset).startsWith(headerLabel + '\r\n')) return -1;
  return offset;
}

function invalid(reason = 'O arquivo não corresponde ao layout de extrato CSV do Inter.'): never {
  throw new ImportError(422, 'INVALID_INTER_CSV', reason);
}

function decode(bytes: Uint8Array) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch {
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return invalid();
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** Lê o layout delimitado por ponto e vírgula, inclusive aspas escapadas e quebras em campos citados. */
function records(text: string) {
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text)) return invalid();
  const token = /(?:"((?:[^"]|"")*)"|([^";\r\n]*))(;|\r\n|\n|\r|$)/gy;
  const rows: string[][] = [];
  let row: string[] = [];
  while (token.lastIndex < text.length) {
    const match = token.exec(text);
    if (!match || row.length >= 5 || rows.length > maximumBatchLines + 6) return invalid();
    row.push((match[1]?.replaceAll('""', '"') ?? match[2] ?? '').trim());
    if (match[3] !== ';') {
      if (row.length !== 1 || row[0]) rows.push(row);
      row = [];
    }
  }
  if (row.length) return invalid();
  return rows;
}

function day(value: string) {
  const match = /^(\d{2})\/(\d{2})\/((?!0000)\d{4})$/.exec(value);
  if (!match) return invalid('O extrato CSV contém uma data inválida.');
  const iso = [match[3], match[2], match[1]].join('-');
  const parsed = new Date(iso + 'T00:00:00Z');
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== iso) return invalid('O extrato CSV contém uma data inválida.');
  return iso;
}

function cents(value: string) {
  if (!/^[+-]?(?:\d{1,17}|\d{1,3}(?:\.\d{3}){1,5}),\d{2}$/.test(value)) {
    return invalid('O extrato CSV contém um valor monetário inválido.');
  }
  const amount = BigInt(value.replace(/[.,]/g, ''));
  if (!isMoneyCents(amount.toString())) return invalid('O extrato CSV contém um valor fora do limite monetário.');
  return amount;
}

/** IMP-02/04/08. O saldo confere a continuidade do arquivo; o CSV não fornece FITID. */
export function parseInterCsv(bytes: Uint8Array, accountId: string) {
  if (bytes.byteLength > maximumInterCsvBytes) {
    throw new ImportError(413, 'INTER_CSV_TOO_LARGE', 'O extrato CSV excede o limite de 1 MiB para prévia.');
  }
  const [title, account, period, balance, header, ...items] = records(decode(bytes));
  const accountNumber = account?.[1] ?? '';
  const dates = period?.[1]?.split(' a ') ?? [];
  if (title?.join(';') !== titleLabel || account?.length !== 2 || account[0] !== 'Conta' ||
      !/^\d{1,30}$/.test(accountNumber) || period?.length !== 2 || period[0] !== 'Período' || dates.length !== 2 ||
      balance?.length !== 2 || balance[0] !== 'Saldo' || header?.join(';') !== headerLabel ||
      !items.length || items.length > maximumBatchLines) return invalid();
  const from = day(dates[0]!);
  const to = day(dates[1]!);
  if (from > to) return invalid('O período do extrato CSV é inválido.');
  const finalBalance = cents(balance[1]!);
  let nextBalance = finalBalance;
  let latestDate = to;
  const lines = items.map((row, index): StageBatchInput['lines'][number] => {
    if (row.length !== 5) return invalid();
    const [transactionDate, history, detail, amountText, balanceText] = row as [string, string, string, string, string];
    const date = day(transactionDate);
    const amount = cents(amountText);
    if (date < from || date > latestDate) return invalid('Os lançamentos do CSV devem estar em ordem decrescente e dentro do período.');
    if (cents(balanceText) !== nextBalance) return invalid('O saldo por lançamento do CSV não confere com a sequência do extrato.');
    latestDate = date;
    nextBalance -= amount;
    const description = detail || history;
    const amountCents = (amount < 0n ? -amount : amount).toString();
    if (!description || description.length > 160 || history.length > 500 || !isMoneyCents(amountCents, true)) return invalid();
    const direction = amount < 0n ? 'out' : 'in';
    const kind = amount < 0n ? 'expense' : 'income';
    const movement = { accountId, categoryId: null, direction, kind, amountCents, date, description,
      note: detail && history ? history : null } satisfies NonNullable<StageBatchInput['lines'][number]['movement']>;
    const reason = interStatementReviewReason(detail, history);
    return { position: index + 1, movement, ...(reason ? { requiresReview: true, reason } : {}) };
  });
  const accountFingerprint = createHash('sha256').update(JSON.stringify(['077', accountNumber])).digest('hex');
  return { lines, accountFingerprint, balanceCents: finalBalance.toString(), balanceDate: to };
}
