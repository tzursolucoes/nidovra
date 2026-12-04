import { parseBankOfx } from './statement-ofx.ts';

export { maximumOfxBytes as maximumNubankOfxBytes } from './statement-ofx.ts';

export function parseNubankOfx(bytes: Uint8Array, accountId: string) {
  return parseBankOfx(bytes, accountId, 'nubank');
}
