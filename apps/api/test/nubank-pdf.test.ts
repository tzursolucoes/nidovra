import { extractBankPdfText, extractInterPdfText } from '@nidovra/importers/inter-pdf-text';
import { describe, expect, it } from 'vitest';
import { parseNubankPdfText } from '../src/modules/imports/nubank-pdf.ts';
import { nubankPdfFixture } from './fixtures/nubank-pdf.ts';

const accountId = 'conta-local-sintetica';

describe('extrato Nubank PDF textual', () => {
  it('reconcilia a continuação entre páginas com centavos exatos e sem inventar identificador', async () => {
    const pages = await extractBankPdfText(nubankPdfFixture());
    expect(pages).toHaveLength(2);
    const result = parseNubankPdfText(pages, accountId);
    expect(result).toMatchObject({
      balanceCents: '16024',
      balanceDate: '2024-02-29',
      accountFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
      lines: [
        { position: 1, movement: { accountId, date: '2024-02-01', kind: 'income', direction: 'in', amountCents: '7753' } },
        { position: 2, movement: { accountId, date: '2024-02-29', kind: 'expense', direction: 'out', amountCents: '1729' } },
      ],
    });
    expect(result.lines.every(line => line.externalId === undefined)).toBe(true);
  });

  it('mantém o limite de uma página para a entrada específica do Inter', async () => {
    await expect(extractInterPdfText(nubankPdfFixture())).rejects.toMatchObject({ status: 422 });
  });

  it.each([
    ['valor do movimento divergente', '17,29', '17,28', 2],
    ['saldo final divergente', '160,24', '160,25', 1],
    ['mês de outro período', '29 FEV 2024', '29 MAR 2024', 1],
    ['conta divergente', '12345678-9', '12345677-9', 2],
    ['período divergente', '29 DE FEVEREIRO DE 2024', '28 DE FEVEREIRO DE 2024', 2],
    ['página repetida', '2 de 2', '1 de 2', 2],
    ['sinal de subtotal incompatível', '- 17,29', '+ 17,29', 1],
  ])('recusa %s', async (_case, text, replacement, pageNumber) => {
    const pages = await extractBankPdfText(nubankPdfFixture((value, page) => (
      page === pageNumber && value === text ? replacement : value
    )));
    expect(() => parseNubankPdfText(pages, accountId)).toThrow(expect.objectContaining({ status: 422 }));
  });

  it('recusa a ausência da página indicada no rodapé', async () => {
    const pages = await extractBankPdfText(nubankPdfFixture());
    expect(() => parseNubankPdfText(pages.slice(0, 1), accountId)).toThrow(expect.objectContaining({ status: 422 }));
  });

  it('não omite rendimento do resumo quando ele altera a variação do extrato', async () => {
    const pages = await extractBankPdfText(nubankPdfFixture(value => {
      if (value === '+0,00') return '+0,01';
      return value === '160,24' ? '160,25' : value;
    }));
    expect(() => parseNubankPdfText(pages, accountId)).toThrow(expect.objectContaining({
      status: 422, code: 'NUBANK_PDF_YIELD_UNSUPPORTED',
    }));
  });
});
