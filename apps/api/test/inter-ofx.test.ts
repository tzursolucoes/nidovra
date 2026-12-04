import { describe, expect, it } from 'vitest';
import { maximumInterOfxBytes, parseInterOfx } from '../src/modules/imports/inter-ofx.ts';
import { interOfxSample } from './fixtures/inter-ofx.ts';

const account = 'a41e93a9-e9bd-4a25-b32c-74a8fd8c328e';
const encode = (input: string) => new TextEncoder().encode(input);
const parse = (input: string) => parseInterOfx(encode(input), account);

describe('OFX SGML de conta corrente do Inter', () => {
  it('normaliza centavos e datas exatos, preserva FITID e separa saldo dos lançamentos', () => {
    const result = parse(interOfxSample.replaceAll('\n', '\r\n'));
    expect(result).toMatchObject({ balanceCents: '16024', balanceDate: '2024-02-29' });
    expect(result.accountFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(result.accountFingerprint).toBe(parse(interOfxSample.replace('<BRANCHID>9999', '<BRANCHID>999-9')).accountFingerprint);
    expect(result.accountFingerprint).not.toBe(parse(interOfxSample.replace('1234567890', '0987654321')).accountFingerprint);
    expect(result.lines).toEqual([
      { position: 1, externalId: 'synthetic-credit', movement: { accountId: account, categoryId: null, direction: 'in', kind: 'income', amountCents: '7753', date: '2024-02-01', description: 'Credito sintetico', note: 'Teste de entrada' } },
      { position: 2, externalId: 'synthetic-payment', movement: { accountId: account, categoryId: null, direction: 'out', kind: 'expense', amountCents: '1729', date: '2024-02-29', description: 'Pagamento sintetico', note: 'Teste de saida' } },
    ]);
  });

  it('limita o corpo e a quantidade de movimentos antes de preparar a prévia', () => {
    expect(() => parseInterOfx(new Uint8Array(maximumInterOfxBytes + 1), account)).toThrowError(/1 MiB/);
    const entry = interOfxSample.match(/<STMTTRN>.*?<\/STMTTRN>/)?.[0] ?? '';
    const overflow = interOfxSample.replace('</BANKTRANLIST>', entry.repeat(499) + '</BANKTRANLIST>');
    expect(() => parse(overflow)).toThrowError(/500 lançamentos/);
  });

  it.each([
    'Transferencia entre contas da mesma titularidade',
    'Pagamento de fatura',
    'PAGTO FATURA',
    'PGTO CARTAO',
    'Estorno de compra',
  ])(
    'encaminha a descrição %s para revisão', (memo) => {
      const result = parse(interOfxSample.replace('Teste de saida', memo));
      expect(result.lines[0]?.requiresReview).toBeUndefined();
      expect(result.lines[1]).toMatchObject({ requiresReview: true, reason: expect.any(String) });
    });

  it('aceita as folhas SGML sem fechamento e o texto em Windows-1252', () => {
    const data = interOfxSample.replace(/<\/(TRNTYPE|FITID|NAME|MEMO|TRNAMT|DTPOSTED)>/g, '').replace('Credito sintetico', 'Crédito sintético');
    const bytes = Uint8Array.from([...data].map((character) => character.charCodeAt(0)));
    expect(parseInterOfx(bytes, account).lines[0]?.movement?.description).toBe('Crédito sintético');
  });

  it.each([
    ['banco diferente', (s: string) => s.replace('<BANKID>077', '<BANKID>260')],
    ['moeda diferente', (s: string) => s.replace('BRL', 'USD')],
    ['versão diferente', (s: string) => s.replace('VERSION:102', 'VERSION:103')],
    ['declaração DTD', (s: string) => s.replace('<OFX>', '<!DOCTYPE OFX><OFX>')],
    ['entidade XML', (s: string) => s.replace('Credito', '&custom;')],
    ['FITID repetido', (s: string) => s.replace('synthetic-payment', 'synthetic-credit')],
    ['FITID vazio', (s: string) => s.replace('synthetic-payment', '')],
    ['dia impossível', (s: string) => s.replace('<DTPOSTED>20240229', '<DTPOSTED>20240230')],
    ['dia fora do período', (s: string) => s.replace('<DTPOSTED>20240229', '<DTPOSTED>20240301')],
    ['centavos excedentes', (s: string) => s.replace('77.53', '77.531')],
    ['valor além do bigint', (s: string) => s.replace('77.53', '92233720368547758.08')],
    ['tipo incongruente', (s: string) => s.replace('77.53', '-77.53')],
    ['transferência sem conciliação', (s: string) => s.replace('<TRNTYPE>PAYMENT', '<TRNTYPE>XFER')],
    ['campo financeiro duplicado', (s: string) => s.replace('</TRNAMT>', '</TRNAMT><TRNAMT>99.99</TRNAMT>')],
    ['FITID repetido', (s: string) => s.replace('synthetic-payment', 'synthetic-credit')],
    ['estrutura truncada', (s: string) => s.replace('</STMTTRN>', '')],
  ])('rejeita %s por inteiro', (_description, alter) => {
    expect(() => parse(alter(interOfxSample))).toThrow();
  });
});
