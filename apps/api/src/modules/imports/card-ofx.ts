import { isMoneyCents } from '../../domain/money.ts';
import { maximumBatchLines } from './batch-contracts.ts';
import { ImportError } from './contracts.ts';
import { nubankTransactionId } from './nubank-account.ts';
import { maximumOfxBytes, ofxBranch, ofxBrtDay, ofxDay, ofxField, ofxSignedCents, readOfxStructure } from './statement-ofx.ts';

export const maximumCardOfxBytes = maximumOfxBytes;
export type CardOfxLine = {
  position: number;
  externalId: string;
  date: string;
  description: string;
  amountCents: string;
  kind: 'charge' | 'payment' | 'refund' | 'credit';
  installment: { number: number; total: number } | null;
};

function invalid(reason: string): never {
  throw new ImportError(422, 'INVALID_CARD_OFX', reason);
}

function normalized(text: string) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function installmentIn(text: string) {
  const matches = Array.from(text.matchAll(/\bparcela\s+([1-9]\d{0,2})\s*\/\s*([1-9]\d{0,2})\b/g));
  if (matches.length !== 1) return null;
  const number = Number(matches[0]![1]);
  const total = Number(matches[0]![2]);
  return number <= total ? { number, total } : null;
}

function cardDay(value: string, bank: 'inter' | 'nubank') {
  return bank === 'inter' && value.length === 8 ? ofxDay(value) : ofxBrtDay(value);
}

/** IMP-04/05. O OFX fornece evidência de cartão; nenhum item é caixa ou liquidação por si só. */
export function parseCardOfx(bytes: Uint8Array, bank: 'inter' | 'nubank') {
  if (bytes.byteLength > maximumCardOfxBytes) {
    throw new ImportError(413, 'CARD_OFX_TOO_LARGE', 'O OFX do cartão excede o limite de 1 MiB para prévia.');
  }

  try {
    const root = readOfxStructure(bytes);
    if (root.children.has('BANKMSGSRSV1')) return invalid('Envie apenas o OFX de cartão, sem extrato de conta corrente.');
    const signon = ofxBranch(ofxBranch(root, 'SIGNONMSGSRSV1'), 'SONRS');
    const institution = ofxField(ofxBranch(signon, 'FI'), 'FID');
    const validInstitution = bank === 'inter' ? /^0?077$/.test(institution) : /^0?260$/.test(institution);
    if (!validInstitution) return invalid('A instituição declarada no OFX não corresponde ao banco selecionado.');
    const response = ofxBranch(ofxBranch(root, 'CREDITCARDMSGSRSV1'), 'CCSTMTTRNRS');
    if ([signon, response].some(parent => ofxField(ofxBranch(parent, 'STATUS'), 'CODE') !== '0')) {
      return invalid('O OFX informa falha na emissão do extrato do cartão.');
    }
    const statement = ofxBranch(response, 'CCSTMTRS');
    const card = ofxField(ofxBranch(statement, 'CCACCTFROM'), 'ACCTID');
    if (ofxField(statement, 'CURDEF') !== 'BRL' || !/^[a-z0-9*-]{1,64}$/i.test(card)) {
      return invalid('A prévia exige um cartão com moeda BRL e identificador válido.');
    }
    const transactions = ofxBranch(statement, 'BANKTRANLIST');
    const periodStart = cardDay(ofxField(transactions, 'DTSTART'), bank);
    const periodEnd = cardDay(ofxField(transactions, 'DTEND'), bank);
    const ledger = ofxBranch(statement, 'LEDGERBAL');
    const balanceDate = cardDay(ofxField(ledger, 'DTASOF'), bank);
    if (periodStart > periodEnd || balanceDate !== periodEnd) return invalid('O período ou a data do saldo do OFX está inválido.');
    const balanceCents = ofxSignedCents(ofxField(ledger, 'BALAMT')).toString();
    const records = transactions.children.get('STMTTRN') ?? [];
    if (!records.length || records.length > maximumBatchLines) {
      return invalid('O OFX do cartão deve conter de 1 a 500 lançamentos.');
    }

    const seen = new Set<string>();
    const lines = records.map((record, index): CardOfxLine => {
      if (typeof record === 'string') return invalid('A estrutura dos lançamentos do cartão está inválida.');
      const rawId = ofxField(record, 'FITID');
      const externalId = bank === 'nubank' ? nubankTransactionId(rawId) : rawId;
      if (!externalId || !/^[a-z0-9._:-]{1,160}$/i.test(externalId) || seen.has(externalId)) {
        return invalid('O OFX do cartão contém identificadores de lançamento inválidos ou repetidos.');
      }
      seen.add(externalId);
      const date = cardDay(ofxField(record, 'DTPOSTED'), bank);
      if (date < periodStart || date > periodEnd) return invalid('A data do lançamento está fora do período do OFX.');
      const amount = ofxSignedCents(ofxField(record, 'TRNAMT'));
      const type = ofxField(record, 'TRNTYPE');
      if (!((type === 'DEBIT' && amount < 0n) || (['CREDIT', 'PAYMENT'].includes(type) && amount > 0n))) {
        return invalid('O OFX do cartão contém tipo ou sinal de valor incompatível.');
      }
      const amountCents = (amount < 0n ? -amount : amount).toString();
      if (!isMoneyCents(amountCents, true)) return invalid('O valor absoluto do lançamento excede o limite monetário.');
      const name = ofxField(record, 'NAME', true);
      const memo = ofxField(record, 'MEMO', true);
      const description = memo || name;
      if (!description || description.length > 240 || /[\p{Cc}\p{Cf}]/u.test(description)) {
        return invalid('O OFX do cartão contém uma descrição de lançamento inválida.');
      }
      const text = normalized(description);
      const identifiesRefund = /^(?:estorno|reembolso|devolucao)\b/.test(text);
      const identifiesPayment = !identifiesRefund && (type === 'PAYMENT' ||
        /^(?:pagamento recebido|(?:pagamento|pagto|pgto) (?:d[aeo] )?(?:fatura|cartao)|liquidacao (?:d[aeo] )?fatura)$/.test(text));
      const kind = amount < 0n ? 'charge' : identifiesPayment ? 'payment' : identifiesRefund ? 'refund' : 'credit';
      return { position: index + 1, externalId, date, description, kind,
        amountCents, installment: kind === 'charge' ? installmentIn(text) : null };
    });
    // LEDGERBAL é informação emitida pelo banco. Não deduzir total, vencimento ou saldo a pagar.
    return { periodStart, periodEnd, balanceDate, balanceCents, lines };
  } catch (error) {
    if (error instanceof ImportError && error.code === 'INVALID_BANK_OFX') {
      throw new ImportError(422, 'INVALID_CARD_OFX', error.message);
    }
    throw error;
  }
}
