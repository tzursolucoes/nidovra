import { describe, expect, it } from 'vitest';
import { parseCardOfx } from '../src/modules/imports/card-ofx.ts';
import { cardOfxSample } from './fixtures/card-ofx.ts';
import { nubankOfxSample } from './fixtures/nubank-statement.ts';

const read = (text = cardOfxSample, bank: 'inter' | 'nubank' = 'nubank') =>
  parseCardOfx(new TextEncoder().encode(text), bank);

describe('extrato de cartão OFX SGML 1.02', () => {
  it('preserva saldo informado, datas e magnitudes exatas sem confundir pagamento, estorno e parcela', () => {
    const result = read();
    expect(result).toMatchObject({
      periodStart: '2024-02-01', periodEnd: '2024-02-29', balanceDate: '2024-02-29', balanceCents: '-12345',
      lines: [
        { position: 1, date: '2024-02-06', amountCents: '8839', kind: 'charge', installment: { number: 2, total: 4 } },
        { position: 2, date: '2024-02-07', amountCents: '7530', kind: 'payment', installment: null },
        { position: 3, date: '2024-02-10', amountCents: '1211', kind: 'refund', installment: null },
      ],
    });
    expect(result.lines[0]?.externalId).toBe('00000000-0000-4000-8000-000000000011');
    expect(result).not.toHaveProperty('accountNumber');
  });

  it('aceita a mesma estrutura para a instituição identificada como Inter', () => {
    const inter = cardOfxSample.replace('<FID>260', '<FID>077').replaceAll('000000[-3:BRT]', '');
    expect(read(inter, 'inter').lines).toEqual(read().lines);
    expect(() => read(cardOfxSample, 'inter')).toThrow(expect.objectContaining({ status: 422 }));
  });

  it('não interpreta um extrato bancário como cartão', () => {
    expect(() => read(nubankOfxSample)).toThrow(expect.objectContaining({ status: 422 }));
  });

  it.each([
    ['compra com sinal incompatível', '<TRNAMT>-88.39', '<TRNAMT>+88.39'],
    ['pagamento com centavos inválidos', '<TRNAMT>75.30', '<TRNAMT>75.301'],
    ['débito com magnitude fora do limite', '<TRNAMT>-88.39', '<TRNAMT>-92233720368547758.08'],
    ['data fora do período', '<DTPOSTED>20240206000000', '<DTPOSTED>20240306000000'],
    ['data inexistente', '<DTPOSTED>20240206000000', '<DTPOSTED>20240230000000'],
    ['FITID repetido', '000000000013', '000000000012'],
    ['moeda diferente', '<CURDEF>BRL', '<CURDEF>USD'],
    ['status de falha', '<CODE>0', '<CODE>2000'],
  ])('recusa %s', (_case, from, to) => {
    expect(() => read(cardOfxSample.replace(from, to))).toThrow(expect.objectContaining({ status: 422 }));
  });

  it('não interpreta número livre como parcela nem crédito como pagamento quando a descrição não o confirma', () => {
    const text = cardOfxSample.replace('Parcela 2/4', 'Edição 2/4').replace('Pagamento recebido', 'Estorno de pagamento recebido');
    expect(read(text).lines.map(({ installment, kind }) => [installment, kind])).toEqual([
      [null, 'charge'], [null, 'refund'], [null, 'refund'],
    ]);
  });
});
