import { createHash } from 'node:crypto';
import { maximumInterPdfCharacters, maximumInterPdfTextItems, type InterPdfTextSpan } from '@nidovra/importers/inter-pdf-contract';
import { isMoneyCents } from '../../domain/money.ts';
import { maximumBatchLines, type StageBatchInput } from './batch-contracts.ts';
import { ImportError } from './contracts.ts';
import { interStatementReviewReason } from './inter-ofx.ts';

const bankHeader = /\bBanco Inter,\s*Agência:\s*\d{1,15}(?:-\d)?\s*,\s*Conta:\s*(\d{1,29}(?:-\d)?)(?=\s|$)/u;
const periodHeader = /^Período:\s*(\d{2})\/(\d{2})\/(\d{4}) a (\d{2})\/(\d{2})\/(\d{4})$/u;
const dailyHeader = /^(\d{1,2}) de ([a-zç]+) de (\d{4}) Saldo do dia:\s*(.+?)(?: Valor Saldo por transação)?$/iu;
const monthNames = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const rowBaselineTolerance = 2;
const cellGap = 18;
const maximumPdfCoordinate = 2_000;
const footerLabel = 'Fale com a gente';
const tableLabel = 'Valor Saldo por transação';

type ImportMovement = NonNullable<StageBatchInput['lines'][number]['movement']>;

function invalid(reason = 'O arquivo não corresponde ao layout de extrato PDF de conta corrente do Inter.'): never {
  throw new ImportError(422, 'INVALID_INTER_PDF', reason);
}

function position(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= maximumPdfCoordinate;
}

export function validatedPdfSpans(input: unknown, reject = invalid): InterPdfTextSpan[] {
  if (!Array.isArray(input) || !input.length || input.length > maximumInterPdfTextItems) return reject();
  let characters = 0;
  return input.map((span: unknown) => {
    if (typeof span !== 'object' || span === null || Array.isArray(span)) return reject();
    const { text, x, y, width } = span as Record<string, unknown>;
    if (Object.keys(span).length !== 4 || typeof text !== 'string' || !text ||
        !position(x) || !position(y) || !position(width) || x + width > maximumPdfCoordinate) return reject();
    characters += text.length;
    if (characters > maximumInterPdfCharacters) return reject('A camada de texto do PDF excede o limite da prévia.');
    if (!text.trim() || /[\p{Cc}\p{Cf}\uFFFD]/u.test(text)) return reject();
    return { text, x, y, width };
  });
}

/** O PDF não fornece linhas lógicas. As baselines agrupam a linha e os espaços separam as colunas. */
export function pdfTableRows(spans: InterPdfTextSpan[]) {
  const rows: InterPdfTextSpan[][] = [];
  for (const span of spans.sort((a, b) => b.y - a.y || a.x - b.x)) {
    const last = rows.at(-1);
    if (last && last[0]!.y - span.y <= rowBaselineTolerance) last.push(span);
    else rows.push([span]);
  }
  return rows.map((spans) => {
    const cells: string[] = [];
    let right = -Infinity;
    for (const span of spans.sort((a, b) => a.x - b.x)) {
      const gap = span.x - right;
      if (gap >= cellGap) cells.push(span.text);
      else cells[cells.length - 1] += (gap > 1.5 ? ' ' : '') + span.text;
      right = Math.max(right, span.x + span.width);
    }
    const fields = cells.map((value) => value.replace(/\s+/gu, ' ').trim());
    return { y: spans[0]!.y, x: spans[0]!.x, fields, text: fields.join(' ') };
  });
}

function day(year: string, month: string, date: string) {
  const iso = [year, month.padStart(2, '0'), date.padStart(2, '0')].join('-');
  const result = new Date(iso + 'T00:00:00Z');
  if (year === '0000' || Number.isNaN(result.getTime()) || result.toISOString().slice(0, 10) !== iso) {
    return invalid('O extrato PDF contém uma data inválida.');
  }
  return iso;
}

function cents(value: string) {
  const match = /^(-?)R\$\s*(\d{1,17}|\d{1,3}(?:\.\d{3}){1,5}),(\d{2})$/u.exec(value);
  if (!match) return invalid('O extrato PDF contém um valor monetário inválido.');
  const result = BigInt(match[1]! + match[2]!.replaceAll('.', '') + match[3]);
  if (!isMoneyCents(result.toString())) return invalid('O extrato PDF contém um valor fora do limite monetário.');
  return result;
}

/** IMP-02/04/08. Os saldos validam a extração sem alterar o caixa, e o PDF não fornece FITID. */
export function parseInterPdfText(sheet: unknown, accountId: string) {
  const rows = pdfTableRows(validatedPdfSpans(sheet));
  const firstGroup = rows.findIndex((row) => dailyHeader.test(row.text));
  if (firstGroup < 0) return invalid();
  const header = rows.slice(0, firstGroup);
  const account = header.map((row) => bankHeader.exec(row.text)).find((match) => match)?.[1]?.replace('-', '');
  const period = header.map((row) => periodHeader.exec(row.text)).find((match) => match);
  const summary = header.findIndex((row) => /^Saldo total Saldo disponível: Saldo bloqueado:$/u.test(row.text));
  if (!account || !period || summary < 0 || header[summary + 1]?.fields.length !== 3) return invalid();
  const from = day(period[3]!, period[2]!, period[1]!);
  const to = day(period[6]!, period[5]!, period[4]!);
  if (from > to) return invalid('O período do extrato PDF é inválido.');
  const [finalBalance] = header[summary + 1]!.fields.map(cents);
  const hasTableLabel = rows.slice(firstGroup - 1, firstGroup + 2).some((row) => row.text.endsWith(tableLabel));
  if (!hasTableLabel) return invalid();

  let currentDate = '';
  let latestBalance: bigint | undefined;
  let groupClosingBalance: bigint | undefined;
  let groupMovements = 0;
  let previousRow: { x: number; y: number } | undefined;
  const movements: ImportMovement[] = [];
  function verifyDay() {
    if (currentDate && (groupMovements === 0 || groupClosingBalance !== latestBalance)) {
      return invalid('O saldo de fechamento diário do PDF não confere.');
    }
  }

  const footer = rows.findIndex((row, index) => index > firstGroup && row.text === footerLabel);
  if (footer < 0 || rows.slice(footer + 1).some((row) => !row.text.startsWith('SAC:'))) return invalid();
  for (const row of rows.slice(firstGroup, footer)) {
    if (row.text === tableLabel) continue;
    const heading = dailyHeader.exec(row.text);
    if (heading) {
      verifyDay();
      const month = monthNames.indexOf(heading[2]!.toLowerCase()) + 1;
      const date = day(heading[3]!, String(month), heading[1]!);
      if (date < from || date > to || date <= currentDate) return invalid('As datas dos grupos não seguem a ordem do período do extrato PDF.');
      currentDate = date;
      groupClosingBalance = cents(heading[4]!);
      groupMovements = 0;
      previousRow = undefined;
      continue;
    }

    const [description, amountText, balanceText] = row.fields;
    if (row.fields.length === 1 && description && previousRow && Math.abs(row.x - previousRow.x) <= 8 &&
        previousRow.y - row.y <= 13 && !description.includes('R$')) {
      const movement = movements.at(-1)!;
      movement.description += ' ' + description;
      previousRow = row;
      continue;
    }
    if (row.fields.length !== 3 || !description || !currentDate || movements.length >= maximumBatchLines) return invalid();
    const amount = cents(amountText!);
    const balance = cents(balanceText!);
    if (latestBalance !== undefined && latestBalance + amount !== balance) {
      return invalid('O saldo por lançamento do PDF não confere com a sequência do extrato.');
    }
    const amountCents = (amount < 0n ? -amount : amount).toString();
    if (!isMoneyCents(amountCents, true)) return invalid('O extrato PDF contém um valor lançado inválido.');
    latestBalance = balance;
    groupMovements++;
    previousRow = row;
    movements.push({ accountId, categoryId: null, date: currentDate, description, note: null,
      direction: amount < 0n ? 'out' : 'in', kind: amount < 0n ? 'expense' : 'income', amountCents });
  }
  verifyDay();
  if (!movements.length || finalBalance !== latestBalance) return invalid('O saldo final do PDF não confere com os lançamentos.');

  const lines = movements.map((movement, index): StageBatchInput['lines'][number] => {
    if (movement.description.length > 160) return invalid();
    const reason = interStatementReviewReason(movement.description, '');
    return { position: index + 1, movement, ...(reason ? { requiresReview: true, reason } : {}) };
  });
  const accountFingerprint = createHash('sha256').update(JSON.stringify(['077', account])).digest('hex');
  return { lines, accountFingerprint, balanceCents: finalBalance!.toString(), balanceDate: to };
}
