import { maximumBatchLines } from './batch-contracts.ts';

/** Leitor de CSV restrito aos delimitadores bancários, respeitando aspas escapadas e quebras em campos citados. */
export function statementCsvRecords(text: string, delimiter: ',' | ';', maximumColumns: number, invalid: () => never) {
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text)) return invalid();
  const token = new RegExp(String.raw`(?:"((?:[^"]|"")*)"|([^"${delimiter}\r\n]*))(${delimiter}|\r\n|\n|\r|$)`, 'gy');
  const rows: string[][] = [];
  let row: string[] = [];
  while (token.lastIndex < text.length) {
    const match = token.exec(text);
    if (!match || row.length >= maximumColumns || rows.length > maximumBatchLines + 6) return invalid();
    row.push((match[1]?.replaceAll('""', '"') ?? match[2] ?? '').trim());
    if (match[3] !== delimiter) {
      if (row.length !== 1 || row[0]) rows.push(row);
      row = [];
    }
  }
  if (row.length) return invalid();
  return rows;
}

export function statementCsvDay(value: string, invalid: (reason: string) => never) {
  const match = /^(\d{2})\/(\d{2})\/((?!0000)\d{4})$/.exec(value);
  if (!match) return invalid('O extrato CSV contém uma data inválida.');
  const iso = [match[3], match[2], match[1]].join('-');
  const parsed = new Date(iso + 'T00:00:00Z');
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== iso) return invalid('O extrato CSV contém uma data inválida.');
  return iso;
}
