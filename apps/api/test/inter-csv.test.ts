import { describe, expect, it } from 'vitest';
import { parseInterCsv } from '../src/modules/imports/inter-csv.ts';
import { detectFormat } from '../src/modules/imports/documents.ts';

export const interCsvSample = [
  ' Extrato Conta Corrente ', 'Conta ;000000123', 'Período ;01/02/2024 a 29/02/2024', 'Saldo ;1.000,00', '',
  'Data Lançamento;Histórico;Descrição;Valor;Saldo',
  '29/02/2024;Débito;"Loja; unidade ""B""";-17,29;1.000,00',
  '28/02/2024;Crédito;Recebimento;1.010,00;1.017,29',
].join('\r\n');

describe('CSV de conta corrente do Inter', () => {
  const parse = (text: string) => parseInterCsv(new TextEncoder().encode(text), 'synthetic');

  it('lê BOM, campos entre aspas, centavos e saldo sem inventar identificadores', () => {
    const result = parse('\ufeff' + interCsvSample);
    expect(result).toMatchObject({ balanceCents: '100000', balanceDate: '2024-02-29' });
    expect(result.lines.map(({ movement }) => movement)).toEqual([
      expect.objectContaining({ kind: 'expense', amountCents: '1729', description: 'Loja; unidade "B"' }),
      expect.objectContaining({ kind: 'income', amountCents: '101000' }),
    ]);
    expect(result.lines.every(line => line.externalId === undefined)).toBe(true);
  });

  it('reconhece o preâmbulo do Inter no recebimento e lê o mesmo original em Windows-1252', () => {
    const bytes = Uint8Array.from(interCsvSample, character => character.charCodeAt(0));
    expect(detectFormat('extrato.csv', 'text/csv', bytes)).toBe('csv');
    expect(parseInterCsv(bytes, 'synthetic').lines).toEqual(parse(interCsvSample).lines);
  });

  it.each([
    ['saldo inconsistente', '1.017,29', '1.017,28'],
    ['data impossível', '29/02/2024;Débito', '30/02/2024;Débito'],
    ['centavos inexatos', '-17,29', '-17,294'],
    ['campo malformado', 'Recebimento;', '"Recebimento;'],
  ])('recusa %s', (_label, from, to) => {
    expect(() => parse(interCsvSample.replace(from, to))).toThrow();
  });
});
