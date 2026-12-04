import { createHash } from 'node:crypto';
import { isMoneyCents } from '../../domain/money.ts';
import { maximumBatchLines, type StageBatchInput } from './batch-contracts.ts';
import { ImportError } from './contracts.ts';
import { nubankAccountFingerprint, nubankTransactionId } from './nubank-account.ts';

export const maximumOfxBytes = 1024 * 1024;

const aggregates = new Set([
  'OFX', 'SIGNONMSGSRSV1', 'SONRS', 'STATUS', 'FI', 'BANKMSGSRSV1', 'STMTTRNRS',
  'STMTRS', 'BANKACCTFROM', 'BANKTRANLIST', 'STMTTRN', 'LEDGERBAL', 'AVAILBAL', 'BALLIST', 'BAL',
  'CREDITCARDMSGSRSV1', 'CCSTMTTRNRS', 'CCSTMTRS', 'CCACCTFROM',
]);
type Branch = { tag: string; children: Map<string, (Branch | string)[]> };

function invalidOfx(reason: string): never {
  throw new ImportError(422, 'INVALID_BANK_OFX', reason);
}

function malformed(): never {
  return invalidOfx('A estrutura do extrato OFX está incompleta ou inválida.');
}

function decode(bytes: Uint8Array) {
  // O exportador observado declara USASCII/1252. O preâmbulo é ASCII e pode ser lido antes do corpo.
  const headerView = new TextDecoder('windows-1252').decode(bytes.subarray(0, 1024));
  const rootAt = headerView.indexOf('<OFX>');
  if (rootAt === -1) return malformed();
  const hasBom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const entries = new Map<string, string>();
  const preamble = headerView.slice(hasBom ? 3 : 0, rootAt).trim();
  for (const line of preamble.split(/\r?\n/)) {
    const match = /^([A-Z]+):([A-Za-z0-9._-]+)$/.exec(line.trim());
    if (!match || entries.has(match[1]!)) return malformed();
    entries.set(match[1]!, match[2]!);
  }
  if (entries.get('OFXHEADER') !== '100' || entries.get('DATA') !== 'OFXSGML' || entries.get('VERSION') !== '102' ||
      entries.get('SECURITY') !== 'NONE' || entries.get('COMPRESSION') !== 'NONE') {
    return invalidOfx('Envie um extrato OFX SGML 1.02 sem proteção ou compactação.');
  }
  const encoding = entries.get('ENCODING');
  const charset = entries.get('CHARSET');
  const isWindows = encoding === 'USASCII' && (charset === '1252' || charset === 'NONE' || charset === undefined);
  const isUtf8 = encoding === 'UTF-8' && (charset === 'NONE' || charset === undefined);
  if (!isWindows && !isUtf8) return invalidOfx('A codificação do extrato OFX ainda não é aceita.');
  try {
    const decoded = new TextDecoder(isUtf8 || hasBom ? 'utf-8' : 'windows-1252', { fatal: true }).decode(bytes.subarray(rootAt));
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(decoded)) return malformed();
    return decoded.trimEnd();
  } catch {
    return malformed();
  }
}

/** Leitor limitado de OFX SGML. Folhas aceitam fechamento implícito, agregados sempre fecham explicitamente. */
function structure(body: string): Branch {
  const stack: Branch[] = [];
  let root: Branch | undefined;
  let previousLeaf: string | undefined;
  const token = /<(\/?)([A-Z][A-Z0-9]*)>([^<]*)/gy;
  for (let count = 0; token.lastIndex < body.length; count++) {
    const match = token.exec(body);
    if (!match || count >= 20_000 || stack.length > 10) return malformed();
    const [, closing, tag = '', raw = ''] = match;
    const value = raw.trim();
    const parent = stack.at(-1);
    if (closing) {
      if (value) return malformed();
      if (previousLeaf !== tag) {
        if (parent?.tag !== tag) return malformed();
        stack.pop();
      }
      previousLeaf = undefined;
      continue;
    }
    let element: Branch | string;
    if (aggregates.has(tag)) {
      if (value) return malformed();
      element = { tag, children: new Map() };
      stack.push(element);
      previousLeaf = undefined;
    } else {
      // Não expande entidades. Declarações e construções não contempladas falham na leitura dos tokens.
      if (/&(?:#\w+|\w+);/.test(value)) return malformed();
      element = value;
      previousLeaf = tag;
    }
    if (parent) {
      const sameTag = parent.children.get(tag);
      if (sameTag) sameTag.push(element);
      else parent.children.set(tag, [element]);
    } else {
      if (root || typeof element === 'string' || tag !== 'OFX') return malformed();
      root = element;
    }
  }
  if (!root || stack.length) return malformed();
  return root;
}

function once(parent: Branch, tag: string) {
  const nodes = parent.children.get(tag);
  if (!nodes || nodes.length !== 1) return malformed();
  return nodes[0]!;
}

function branch(parent: Branch, tag: string): Branch {
  const found = once(parent, tag);
  if (typeof found === 'string') return malformed();
  return found;
}

function field(parent: Branch, tag: string, optional = false) {
  if (optional && !parent.children.has(tag)) return '';
  const found = once(parent, tag);
  if (typeof found !== 'string' || (!optional && !found)) return malformed();
  return found;
}

function day(value: string) {
  if (!/^(?!0000)\d{8}$/.test(value)) return malformed();
  const iso = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
  const date = new Date(iso + 'T00:00:00Z');
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso) return malformed();
  return iso;
}

/** O exportador Nubank registra a data bancária em BRT. A normalização mantém o dia local. */
function nubankDay(value: string) {
  const match = /^(\d{8})(?:[01]\d|2[0-3])[0-5]\d[0-5]\d\[-3:BRT\]$/.exec(value);
  if (!match) return malformed();
  return day(match[1]!);
}

function signedCents(value: string) {
  const parts = /^([+-]?)(\d{1,17})\.(\d{2})$/.exec(value);
  if (!parts) return invalidOfx('O extrato OFX contém um valor monetário inválido.');
  const amount = BigInt(`${parts[1]}${parts[2]}${parts[3]}`);
  if (!isMoneyCents(amount.toString())) return invalidOfx('O extrato OFX contém um valor fora do limite monetário.');
  return amount;
}

/** A estrutura SGML e a validação de campos são compartilhadas entre extratos de caixa e cartão. */
export function readOfxStructure(bytes: Uint8Array) {
  return structure(decode(bytes));
}

export { branch as ofxBranch, field as ofxField, day as ofxDay, nubankDay as ofxBrtDay, signedCents as ofxSignedCents };

/** O sinal sugere caixa. Indícios de liquidação, transferência própria ou estorno exigem conciliação. */
export function statementReviewReason(name: string, memo: string) {
  const text = `${name} ${memo}`.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  if (/\b(?:mesma titularidade|entre (?:as )?(?:(?:minhas|proprias) )?contas|conta (?:propria|do mesmo titular))\b/.test(text)) {
    return 'Possível transferência entre contas próprias. Confira antes de registrar receita ou despesa.';
  }
  if (/\b(?:(?:pagamento|pagto|pgto) (?:d[aeo] )?(?:fatura|cartao)|liquidacao (?:d[aeo] )?fatura)\b/.test(text)) {
    return 'Possível pagamento de fatura. Confira o vínculo para evitar duplicar a despesa.';
  }
  if (/\b(?:estorno|reembolso|devolucao|resgate|aplicacao financeira)\b/.test(text)) {
    return 'O histórico indica uma reversão ou movimentação de investimento. Revise a natureza do lançamento.';
  }
}

/** IMP-02/04/08. Saldo é metadado, e FITID permanece separado do fato de caixa. */
function parseOfx(bytes: Uint8Array, accountId: string, targetBank: 'inter' | 'nubank') {
  const root = readOfxStructure(bytes);
  const response = branch(branch(root, 'BANKMSGSRSV1'), 'STMTTRNRS');
  if (response.children.has('STATUS') && field(branch(response, 'STATUS'), 'CODE') !== '0') return malformed();
  const statement = branch(response, 'STMTRS');
  const account = branch(statement, 'BANKACCTFROM');
  const bank = field(account, 'BANKID');
  const accountNumber = field(account, 'ACCTID');
  const branchNumber = field(account, 'BRANCHID');
  const accountFingerprint = targetBank === 'inter'
    ? interAccountFingerprint(bank, branchNumber, accountNumber)
    : (/^0?260$/.test(bank) ? nubankAccountFingerprint(branchNumber, accountNumber) : null);
  if (!accountFingerprint || field(statement, 'CURDEF') !== 'BRL' || field(account, 'ACCTTYPE') !== 'CHECKING') {
    const label = targetBank === 'inter' ? 'Inter' : 'Nubank';
    return invalidOfx('A prévia aceita apenas OFX de conta corrente do ' + label + ' em BRL.');
  }
  const readDay = targetBank === 'inter' ? day : nubankDay;
  const transactions = branch(statement, 'BANKTRANLIST');
  const from = readDay(field(transactions, 'DTSTART'));
  const to = readDay(field(transactions, 'DTEND'));
  const ledger = branch(statement, 'LEDGERBAL');
  const balanceDate = readDay(field(ledger, 'DTASOF'));
  if (from > to || balanceDate !== to) return malformed();
  const balanceCents = signedCents(field(ledger, 'BALAMT')).toString();
  const records = transactions.children.get('STMTTRN') ?? [];
  if (!records.length || records.length > maximumBatchLines) {
    return invalidOfx('O extrato deve conter de 1 a 500 lançamentos para preparar a prévia.');
  }
  const seen = new Set<string>();
  const lines = records.map((record, index): StageBatchInput['lines'][number] => {
    if (typeof record === 'string') return malformed();
    const type = field(record, 'TRNTYPE');
    const amount = signedCents(field(record, 'TRNAMT'));
    if (!((type === 'CREDIT' && amount > 0n) || (['PAYMENT', 'DEBIT'].includes(type) && amount < 0n))) {
      return invalidOfx('O extrato OFX contém um tipo de lançamento sem interpretação definida ou um sinal incompatível.');
    }
    const rawId = field(record, 'FITID');
    const externalId = targetBank === 'inter' ? rawId : nubankTransactionId(rawId);
    if (!externalId || externalId.length > 160 || /\s/.test(externalId) || seen.has(externalId)) {
      return invalidOfx('O extrato OFX contém identificadores de lançamentos inválidos ou repetidos.');
    }
    seen.add(externalId);
    const date = readDay(field(record, 'DTPOSTED'));
    if (date < from || date > to) return malformed();
    const name = field(record, 'NAME', true);
    const memo = field(record, 'MEMO', true);
    const description = name || memo;
    if (!description || description.length > 160 || memo.length > 500) return malformed();
    const isIncome = amount > 0n;
    const movement = { accountId, categoryId: null, direction: isIncome ? 'in' as const : 'out' as const,
      kind: isIncome ? 'income' as const : 'expense' as const, amountCents: (isIncome ? amount : -amount).toString(),
      date, description, note: name && memo ? memo : null };
    if (!isMoneyCents(movement.amountCents, true)) return invalidOfx('O valor do lançamento excede o limite monetário.');
    const reason = statementReviewReason(name, memo);
    return { position: index + 1, externalId, movement, ...(reason ? { requiresReview: true, reason } : {}) };
  });
  return { lines, balanceCents, balanceDate, accountFingerprint };
}

function interAccountFingerprint(bank: string, agency: string, account: string) {
  if (bank !== '077' || !/^\d{1,20}(?:-\d)?$/.test(agency) || !/^\d{1,30}$/.test(account)) return null;
  // Preserva a identidade usada nas prévias e nos lotes confirmados do Inter.
  return createHash('sha256').update(JSON.stringify([bank, agency.replace('-', ''), account])).digest('hex');
}

export function parseBankOfx(bytes: Uint8Array, accountId: string, bank: 'inter' | 'nubank') {
  const code = bank.toUpperCase() + '_OFX';
  if (bytes.byteLength > maximumOfxBytes) {
    throw new ImportError(413, code + '_TOO_LARGE', 'O extrato OFX excede o limite de 1 MiB para prévia.');
  }
  try {
    return parseOfx(bytes, accountId, bank);
  } catch (error) {
    if (error instanceof ImportError && error.code === 'INVALID_BANK_OFX') {
      throw new ImportError(422, 'INVALID_' + code, error.message);
    }
    throw error;
  }
}
