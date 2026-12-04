import { parseBankOfx } from './statement-ofx.ts';

export { maximumOfxBytes as maximumInterOfxBytes, statementReviewReason as interStatementReviewReason } from './statement-ofx.ts';

export function parseInterOfx(bytes: Uint8Array, accountId: string) {
  return parseBankOfx(bytes, accountId, 'inter');
}
