import { describe, expect, it } from 'vitest';
import { parseNubankOfx, maximumNubankOfxBytes } from '../src/modules/imports/nubank-ofx.ts';
import { parseNubankCsv, maximumNubankCsvBytes } from '../src/modules/imports/nubank-csv.ts';
import { nubankAccountFingerprint } from '../src/modules/imports/nubank-account.ts';
import { nubankOfxSample, nubankCsvSample } from './fixtures/nubank-statement.ts';

const account = '346be90f-1278-43ed-b33d-64045c8201f2';
const encode = (text: string) => new TextEncoder().encode(text);
const ofx = (text = nubankOfxSample) => parseNubankOfx(encode(text), account);
const csv = (text = nubankCsvSample) => parseNubankCsv(encode(text), account);

describe('extrato Nubank OFX e CSV', () => {
  it('compara FITID, descrição, dia local e centavos, sem inferir o saldo e a conta ausentes do CSV', () => {
    const csvResult = csv('\uFEFF' + nubankCsvSample);
    const ofxResult = ofx();
    expect(csvResult.lines).toEqual(ofxResult.lines);
    expect(csvResult).toMatchObject({ accountFingerprint: null, balanceCents: null, balanceDate: null });
    expect(ofxResult).toMatchObject({
      accountFingerprint: nubankAccountFingerprint('0001', '123456789'),
      balanceCents: '16024', balanceDate: '2024-02-29',
    });
    expect(ofxResult.lines.map(({ movement }) => [movement?.date, movement?.direction, movement?.amountCents])).toEqual([
      ['2024-02-01', 'in', '7753'], ['2024-02-29', 'out', '1729'],
    ]);
  });

  it('encaminha resgate para revisão e mantém em centavos a sugestão baseada no sinal', () => {
    const original = nubankCsvSample.replace('Compra de teste', 'Resgate RDB');
    expect(csv(original).lines[1]).toMatchObject({ requiresReview: true, movement: { amountCents: '1729', direction: 'out' } });
  });

  it.each([
    ['outro banco', '<BANKID>0260', '<BANKID>077'],
    ['outra moeda', 'BRL', 'USD'],
    ['fuso ou hora inválida', '20240201000000[-3:BRT]<TRNAMT>', '20240201240000[-3:BRT]<TRNAMT>'],
    ['dia inexistente', '20240229000000[-3:BRT]<TRNAMT>', '20240230000000[-3:BRT]<TRNAMT>'],
    ['saldo sem a data final', '<DTASOF>20240229000000[-3:BRT]', '<DTASOF>20240228000000[-3:BRT]'],
    ['FITID conflitante', '22222222-ABCD-4222-8222-222222222222', '11111111-AAAA-4111-8111-111111111111'],
    ['sinal incompatível', '<TRNAMT>-17.29', '<TRNAMT>17.29'],
  ])('recusa OFX com %s', (_label, before, after) => {
    expect(() => ofx(nubankOfxSample.replace(before, after))).toThrow(expect.objectContaining({ code: 'INVALID_NUBANK_OFX' }));
  });

  it.each([
    ['data impossível', '29/02/2024', '30/02/2024'],
    ['separador decimal brasileiro', '-17.29', '"-17,29"'],
    ['valor além do limite', '-17.29', '-92233720368547758.09'],
    ['valor zero', '-17.29', '0.00'],
    ['ID repetido', '22222222-abcd-4222-8222-222222222222', '11111111-AAAA-4111-8111-111111111111'],
    ['ID inválido', '22222222-abcd-4222-8222-222222222222', 'ID desconhecido'],
    ['aspas inválidas', 'Compra de teste', '"Compra de teste'],
  ])('recusa CSV com %s', (_label, before, after) => {
    expect(() => csv(nubankCsvSample.replace(before, after))).toThrow(expect.objectContaining({ code: 'INVALID_NUBANK_CSV' }));
  });

  it('limita o tamanho do original nos dois formatos', () => {
    expect(() => parseNubankOfx(new Uint8Array(maximumNubankOfxBytes + 1), account)).toThrow(expect.objectContaining({ status: 413 }));
    expect(() => parseNubankCsv(new Uint8Array(maximumNubankCsvBytes + 1), account)).toThrow(expect.objectContaining({ status: 413 }));
  });
});
