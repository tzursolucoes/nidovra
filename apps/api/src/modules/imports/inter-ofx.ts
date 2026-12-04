import { createHash } from 'node:crypto';
import { isMoneyCents } from '../../domain/money.ts';
import { maximumBatchLines, type StageBatchInput } from './batch-contracts.ts';
import { ImportError } from './contracts.ts';

export const maximumInterOfxBytes = 1024 * 1024;

const aggregates = new Set([
  'OFX', 'SIGNONMSGSRSV1', 'SONRS', 'STATUS', 'FI', 'BANKMSGSRSV1', 'STMTTRNRS',
  'STMTRS', 'BANKACCTFROM', 'BANKTRANLIST', 'STMTTRN', 'LEDGERBAL', 'AVAILBAL',
]);
type Branch = { tag: string; children: Map<string, (Branch | string)[]> };

function invalidInterOfx(reason: string): never {
  throw new ImportError(422, 'INVALID_INTER_OFX', reason);
}

function malformed(): never {
  return invalidInterOfx('A estrutura do extrato OFX do Inter está incompleta ou inválida.');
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
    return invalidInterOfx('O exportador do Inter deve fornecer um extrato OFX SGML 1.02 sem proteção ou compactação.');
  }
  const encoding = entries.get('ENCODING');
  const charset = entries.get('CHARSET');
  const isWindows = encoding === 'USASCII' && (charset === '1252' || charset === 'NONE' || charset === undefined);
  const isUtf8 = encoding === 'UTF-8' && (charset === 'NONE' || charset === undefined);
  if (!isWindows && !isUtf8) return invalidInterOfx('A codificação do extrato OFX ainda não é aceita.');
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

function signedCents(value: string) {
  const parts = /^([+-]?)(\d{1,17})\.(\d{2})$/.exec(value);
  if (!parts) return invalidInterOfx('O extrato OFX contém um valor monetário inválido.');
  const amount = BigInt(`${parts[1]}${parts[2]}${parts[3]}`);
  if (!isMoneyCents(amount.toString())) return invalidInterOfx('O extrato OFX contém um valor fora do limite monetário.');
  return amount;
}

/** O sinal sugere caixa. Indícios de liquidação, transferência própria ou estorno exigem conciliação. */
export function interStatementReviewReason(name: string, memo: string) {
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
export function parseInterOfx(bytes: Uint8Array, accountId: string) {
  if (bytes.byteLength > maximumInterOfxBytes) {
    throw new ImportError(413, 'INTER_OFX_TOO_LARGE', 'O extrato OFX excede o limite de 1 MiB para prévia.');
  }
  const root = structure(decode(bytes));
  const response = branch(branch(root, 'BANKMSGSRSV1'), 'STMTTRNRS');
  if (response.children.has('STATUS') && field(branch(response, 'STATUS'), 'CODE') !== '0') return malformed();
  const statement = branch(response, 'STMTRS');
  const account = branch(statement, 'BANKACCTFROM');
  const bank = field(account, 'BANKID');
  const accountNumber = field(account, 'ACCTID');
  const branchNumber = field(account, 'BRANCHID');
  if (bank !== '077' || field(statement, 'CURDEF') !== 'BRL' || field(account, 'ACCTTYPE') !== 'CHECKING' ||
      !/^\d{1,30}$/.test(accountNumber) || !/^\d{1,20}(?:-\d)?$/.test(branchNumber)) {
    return invalidInterOfx('A prévia aceita apenas OFX de conta corrente do Inter em BRL.');
  }
  const transactions = branch(statement, 'BANKTRANLIST');
  const from = day(field(transactions, 'DTSTART'));
  const to = day(field(transactions, 'DTEND'));
  const ledger = branch(statement, 'LEDGERBAL');
  const balanceDate = day(field(ledger, 'DTASOF'));
  if (from > to || balanceDate !== to) return malformed();
  const balanceCents = signedCents(field(ledger, 'BALAMT')).toString();
  const records = transactions.children.get('STMTTRN') ?? [];
  if (!records.length || records.length > maximumBatchLines) {
    return invalidInterOfx('O extrato deve conter de 1 a 500 lançamentos para preparar a prévia.');
  }
  const seen = new Set<string>();
  const lines = records.map((record, index): StageBatchInput['lines'][number] => {
    if (typeof record === 'string') return malformed();
    const type = field(record, 'TRNTYPE');
    const amount = signedCents(field(record, 'TRNAMT'));
    if (!((type === 'CREDIT' && amount > 0n) || (['PAYMENT', 'DEBIT'].includes(type) && amount < 0n))) {
      return invalidInterOfx('O extrato OFX contém um tipo de lançamento sem interpretação definida ou um sinal incompatível.');
    }
    const externalId = field(record, 'FITID');
    if (externalId.length > 160 || /\s/.test(externalId) || seen.has(externalId)) {
      return invalidInterOfx('O extrato OFX contém identificadores de lançamentos inválidos ou repetidos.');
    }
    seen.add(externalId);
    const date = day(field(record, 'DTPOSTED'));
    if (date < from || date > to) return malformed();
    const name = field(record, 'NAME', true);
    const memo = field(record, 'MEMO', true);
    const description = name || memo;
    if (!description || description.length > 160 || memo.length > 500) return malformed();
    const isIncome = amount > 0n;
    const movement = { accountId, categoryId: null, direction: isIncome ? 'in' as const : 'out' as const,
      kind: isIncome ? 'income' as const : 'expense' as const, amountCents: (isIncome ? amount : -amount).toString(),
      date, description, note: name && memo ? memo : null };
    if (!isMoneyCents(movement.amountCents, true)) return invalidInterOfx('O valor do lançamento excede o limite monetário.');
    const reason = interStatementReviewReason(name, memo);
    return { position: index + 1, externalId, movement, ...(reason ? { requiresReview: true, reason } : {}) };
  });
  const accountFingerprint = createHash('sha256')
    .update(JSON.stringify([bank, branchNumber.replace('-', ''), accountNumber])).digest('hex');
  return { lines, balanceCents, balanceDate, accountFingerprint };
}
