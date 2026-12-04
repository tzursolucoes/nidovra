import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { maximumInterPdfBytes } from '@nidovra/importers/inter-pdf-contract';
import { extractInterPdfText } from '@nidovra/importers/inter-pdf-text';
import { parseInterPdfText } from '../src/modules/imports/inter-pdf.ts';
import { interPdfFixture } from './fixtures/inter-pdf.ts';

describe('PDF textual de conta corrente do Inter', () => {
  const accountId = 'b9c5a9c1-a2bd-4a18-915e-baf9a4d916bb';
  const parseInterPdf = async (bytes: Uint8Array, id: string) => parseInterPdfText(await extractInterPdfText(bytes), id);

  it('usa a data do grupo, preserva os centavos e vincula a identidade da conta ao CSV', async () => {
    const result = await parseInterPdf(interPdfFixture(), accountId);
    expect(result.balanceDate).toBe('2024-02-29');
    expect(result.balanceCents).toBe('16024');
    expect(result.accountFingerprint).toBe(createHash('sha256').update(JSON.stringify(['077', '1234567890'])).digest('hex'));
    expect(result.lines).toEqual([
      { position: 1, movement: { accountId, categoryId: null, direction: 'in', kind: 'income', amountCents: '7753',
        date: '2024-02-01', description: 'Crédito sintético', note: null } },
      { position: 2, movement: { accountId, categoryId: null, direction: 'out', kind: 'expense', amountCents: '1729',
        date: '2024-02-29', description: 'Pagamento sintético', note: null } },
    ]);
  });

  it('preserva a descrição quebrada e marca indício de transferência própria para revisão', async () => {
    const pdf = interPdfFixture((s) => s.replace('Pagamento sintético', 'Transferência entre minhas contas')
      .replace('BT /F1 8 Tf 1 0 0 1 40 76',
        'BT /F1 8 Tf 1 0 0 1 44 535 Tm (Descrição adicional) Tj ET\nBT /F1 8 Tf 1 0 0 1 40 76'));
    const { lines } = await parseInterPdf(pdf, accountId);
    expect(lines[1]).toMatchObject({ requiresReview: true, movement: { description: 'Transferência entre minhas contas Descrição adicional' } });
  });

  it.each([
    ['período impossível', '01/02/2024 a 29/02/2024', '01/02/2024 a 30/02/2024'],
    ['data fora do período', '1 de Fevereiro de 2024', '31 de Janeiro de 2024'],
    ['saldo final divergente', '(R$ 160,24)', '(R$ 160,25)'],
    ['acumulado diário divergente', '1 de Fevereiro de 2024 Saldo do dia: R$ 177,53', '1 de Fevereiro de 2024 Saldo do dia: R$ 177,54'],
    ['sequência entre grupos divergente', '(-R$ 17,29)', '(-R$ 17,28)'],
    ['valor ausente em uma coluna', '(-R$ 17,29)', '()'],
    ['outro banco', 'Banco Inter', 'Banco Exemplo'],
    ['outra moeda', '(R$ 77,53)', '(US$ 77,53)'],
    ['extrato truncado ou sem rodapé', '(Fale com a gente)', '()'],
  ])('recusa %s', async (_label, before, after) => {
    const pdf = interPdfFixture((s) => s.replace(before, after));
    await expect(parseInterPdf(pdf, accountId)).rejects.toMatchObject({ status: 422, code: 'INVALID_INTER_PDF' });
  });

  it('recusa documento ilegível, sem texto, multipágina ou acima do limite', async () => {
    for (const pdf of [new Uint8Array([1, 2, 3]), interPdfFixture(() => ''), interPdfFixture(undefined, 2)]) {
      await expect(parseInterPdf(pdf, accountId)).rejects.toMatchObject({ status: 422 });
    }
    await expect(parseInterPdf(new Uint8Array(maximumInterPdfBytes + 1), accountId)).rejects.toMatchObject({ status: 413 });
  });

  it('valida dimensões e caracteres da extração recebida antes de ler o extrato', async () => {
    const sheet = await extractInterPdfText(interPdfFixture());
    const first = sheet[0]!;
    for (const span of [{ ...first, x: Infinity }, { ...first, width: -1 },
      { ...first, text: first.text + '\u202e' }, { ...first, text: 'X'.repeat(32_001) }, { ...first, unused: true }]) {
      expect(() => parseInterPdfText([span, ...sheet.slice(1)], accountId)).toThrow();
    }
  });
});
