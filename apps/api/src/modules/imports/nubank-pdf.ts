import { maximumBankPdfPages, maximumInterPdfCharacters, maximumInterPdfTextItems } from '@nidovra/importers/inter-pdf-contract';
import { isMoneyCents } from '../../domain/money.ts';
import { maximumBatchLines, type StageBatchInput } from './batch-contracts.ts';
import { ImportError } from './contracts.ts';
import { interStatementReviewReason } from './inter-ofx.ts';
import { pdfTableRows, validatedPdfSpans } from './inter-pdf.ts';
import { nubankAccountFingerprint } from './nubank-account.ts';

const monthNames = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const summaryLabels = ['Saldo inicial', 'Rendimento líquido', 'Total de entradas', 'Total de saídas', 'Saldo final do período'];
const entryLabel = 'Total de entradas';
const exitLabel = 'Total de saídas';
const periodLabel = /^(\d{1,2}) de ([a-zç]+) de (\d{4}) a (\d{1,2}) de ([a-zç]+) de (\d{4}) Valores em R\$$/iu;
const groupDay = /^(\d{1,2}) ([a-zç]{3}) (\d{4})$/iu;
type PdfRow = ReturnType<typeof pdfTableRows>[number];

function invalid(reason = 'O arquivo não corresponde ao extrato PDF de conta corrente do Nubank.'): never {
  throw new ImportError(422, 'INVALID_NUBANK_PDF', reason);
}

function date(year: string, month: number, day: string) {
  const iso = [year, String(month).padStart(2, '0'), day.padStart(2, '0')].join('-');
  const parsed = new Date(iso + 'T00:00:00Z');
  if (year === '0000' || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== iso) {
    return invalid('O extrato PDF contém uma data inválida.');
  }
  return iso;
}

function cents(value: string, sign?: '+' | '-' | '') {
  const match = /^([+\-−]?)\s*(\d{1,17}|\d{1,3}(?:\.\d{3}){1,5}),(\d{2})$/u.exec(value);
  if (!match) return invalid('O extrato PDF contém um valor monetário inválido.');
  const prefix = match[1]!.replace('−', '-');
  if (sign !== undefined && prefix !== sign) return invalid('O sinal do valor no extrato PDF é inválido.');
  const amount = BigInt(prefix + match[2]!.replaceAll('.', '') + match[3]);
  if (!isMoneyCents(amount.toString())) return invalid('O extrato PDF contém um valor fora do limite monetário.');
  return amount;
}

/** O cabeçalho e o rodapé de cada página confirmam identidade, período, moeda e sequência do PDF. */
function pageParts(rows: PdfRow[], index: number, pageCount: number) {
  const periodIndex = rows.findIndex(row => periodLabel.test(row.text));
  const period = periodIndex < 0 ? null : periodLabel.exec(rows[periodIndex]!.text);
  if (!period || periodIndex > 8) return invalid();
  const identityIndex = rows.slice(0, periodIndex).findIndex(row => /\bAgência:?\s+\d+\s+Conta:?(?:\s|$)/iu.test(row.text));
  if (identityIndex < 0) return invalid();
  const identity = /\bAgência:?\s+(\d+)\s+Conta:?(?:\s+(\d{1,29}(?:-\d)?))?$/iu.exec(rows[identityIndex]!.text);
  const account = identity?.[2] ?? rows[identityIndex + 1]?.text;
  const fingerprint = identity && account && nubankAccountFingerprint(identity[1]!, account);
  if (!fingerprint) return invalid();
  const monthNumber = (label: string) => monthNames.indexOf(label.toLowerCase()) + 1;
  const from = date(period[3]!, monthNumber(period[2]!), period[1]!);
  const to = date(period[6]!, monthNumber(period[5]!), period[4]!);
  if (from > to) return invalid();

  const footer = rows.findIndex((row, position) => position > periodIndex && row.x < 100 && /^Tem alguma dúvida/iu.test(row.text));
  const generated = rows.at(-1);
  if (footer <= periodIndex || !generated || !generated.text.startsWith('Extrato gerado') ||
    generated.fields.at(-1) !== String(index + 1) + ' de ' + String(pageCount)) {
    return invalid('As páginas do PDF estão incompletas ou fora de ordem.');
  }
  return { fingerprint, from, to, body: rows.slice(periodIndex + 1, footer) };
}

function summaryAmounts(header: PdfRow[]) {
  const values = summaryLabels.map(label => {
    const candidates = header.filter(row => row.x >= 300 && row.fields[0] === label);
    if (candidates.length !== 1 || candidates[0]!.fields.length !== 2) return invalid();
    return cents(candidates[0]!.fields[1]!, label === entryLabel ? '+' : label === exitLabel ? '-' : undefined);
  });
  const [initial, yieldAmount, incoming, outgoing, final] = values;
  if (initial! + yieldAmount! + incoming! + outgoing! !== final!) {
    return invalid('O saldo final do PDF diverge do resumo do período.');
  }
  if (yieldAmount !== 0n) {
    throw new ImportError(422, 'NUBANK_PDF_YIELD_UNSUPPORTED',
      'O PDF informa rendimento no resumo sem indicar uma data de lançamento. Use OFX ou CSV para este extrato.');
  }
  return { incoming: incoming!, outgoing: outgoing!, final: final! };
}

/** IMP-02/04/08. Usa subtotais explícitos para interpretar o sinal e conferir a extração. O PDF não contém FITID. */
export function parseNubankPdfText(sheet: unknown, accountId: string) {
  if (!Array.isArray(sheet) || !sheet.length || sheet.length > maximumBankPdfPages) return invalid();
  let itemCount = 0;
  let characters = 0;
  const pages = sheet.map((input: unknown, index) => {
    const spans = validatedPdfSpans(input, invalid);
    itemCount += spans.length;
    for (const { text } of spans) characters += text.length;
    if (itemCount > maximumInterPdfTextItems || characters > maximumInterPdfCharacters) return invalid();
    return pageParts(pdfTableRows(spans), index, sheet.length);
  });
  const { fingerprint, from, to, body: firstBody } = pages[0]!;
  if (pages.some(page => page.fingerprint !== fingerprint || page.from !== from || page.to !== to)) {
    return invalid('A conta ou o período diverge entre as páginas do PDF.');
  }
  const movementStart = firstBody.findIndex(row => row.x < 100 && row.text === 'Movimentações');
  if (movementStart < 0) return invalid();
  const summary = summaryAmounts(firstBody.slice(0, movementStart));
  const lines: StageBatchInput['lines'] = [];
  let day = '';
  let group: { incoming: boolean; total: bigint; scanned: bigint; count: number } | undefined;
  let incoming = 0n;
  let outgoing = 0n;

  function verifyGroup() {
    if (group && (!group.count || group.scanned !== group.total)) {
      return invalid('O subtotal de entradas ou saídas de um grupo do PDF não confere.');
    }
  }

  for (const [index, page] of pages.entries()) {
    const rows = index === 0 ? page.body.slice(movementStart + 1) : page.body;
    const disclosure = rows.findIndex(row => row.x < 100 && /^O saldo líquido corresponde\b/iu.test(row.text));
    if (disclosure >= 0 && (index !== pages.length - 1 || rows.slice(disclosure).some(row => row.x >= 110 && row.x <= 135))) {
      return invalid();
    }
    for (const row of disclosure < 0 ? rows : rows.slice(0, disclosure)) {
      const [first] = row.fields;
      const heading = /^(?:(.+) )?(Total de entradas|Total de saídas)$/u.exec(row.fields.slice(0, -1).join(' '));
      const label = heading?.[2];
      if (label === entryLabel || label === exitLabel) {
        verifyGroup();
        if (row.x < 100) {
          const dated = groupDay.exec(heading?.[1] ?? '');
          if (!dated) return invalid();
          const month = monthNames.findIndex(name => name.startsWith(dated[2]!.toLowerCase())) + 1;
          const nextDay = date(dated[3]!, month, dated[1]!);
          if (nextDay < from || nextDay > to || nextDay < day) return invalid();
          day = nextDay;
        } else if (!day || heading?.[1]) return invalid();
        const isEntry = label === entryLabel;
        const total = cents(row.fields.at(-1)!, isEntry ? '+' : '-');
        group = { incoming: isEntry, total: isEntry ? total : -total, scanned: 0n, count: 0 };
        continue;
      }
      // Linhas iniciadas na coluna de contraparte são detalhes bancários de um movimento anterior.
      if (row.x >= 240 && row.x <= 300 && group?.count && row.fields.length === 1 && !/^[+\-−]?\d[\d.,]*,\d{2}$/u.test(row.text)) continue;
      if (row.x < 110 || row.x > 135 || !group || !first || row.fields.length < 2 || lines.length >= maximumBatchLines) return invalid();
      const amount = cents(row.fields.at(-1)!, '');
      if (!isMoneyCents(amount.toString(), true)) return invalid();
      const detail = row.fields.slice(1, -1).join(' ').split(/\s+-\s*(?=[•*.\d])/u, 1)[0]!;
      const description = detail ? first + ' - ' + detail : first;
      if (description.length > 160) return invalid();
      const reason = interStatementReviewReason(first, detail);
      group.scanned += amount;
      group.count++;
      if (group.incoming) incoming += amount;
      else outgoing -= amount;
      const direction = group.incoming ? 'in' : 'out';
      const kind = group.incoming ? 'income' : 'expense';
      lines.push({
        position: lines.length + 1,
        movement: { accountId, categoryId: null, date: day, direction, kind, amountCents: amount.toString(), description, note: null },
        ...(reason ? { requiresReview: true, reason } : {}),
      });
    }
  }
  verifyGroup();
  if (!lines.length || summary.incoming !== incoming || summary.outgoing !== outgoing) {
    return invalid('Os totais de entradas e saídas do PDF divergem das movimentações.');
  }
  return { lines, accountFingerprint: fingerprint, balanceCents: summary.final.toString(), balanceDate: to };
}
