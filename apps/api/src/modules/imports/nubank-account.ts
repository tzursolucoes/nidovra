import { createHash } from 'node:crypto';

/** Identidade compartilhada pelos exportadores bancários Nubank que informam a conta. */
export function nubankAccountFingerprint(agency: string, account: string) {
  if (!/^\d{1,15}$/.test(agency) || !/^\d{1,29}(?:-\d)?$/.test(account)) return null;
  return createHash('sha256').update(JSON.stringify(['260', agency.replace(/^0+(?=\d)/, ''), account.replace('-', '')])).digest('hex');
}

/** FITID do OFX e Identificador do CSV representam o mesmo UUID bancário. */
export function nubankTransactionId(value: string) {
  return /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value) ? value.toLowerCase() : null;
}
