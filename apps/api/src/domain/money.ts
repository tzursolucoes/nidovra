const minBigInt = -9_223_372_036_854_775_808n;
const maxBigInt = 9_223_372_036_854_775_807n;

/** MOV-02/04: aceita centavos decimais canônicos no intervalo do BIGINT PostgreSQL. */
export function isMoneyCents(input: unknown, positive = false): input is string {
  if (typeof input !== 'string' || !/^(?:0|-?[1-9][0-9]{0,18})$/.test(input)) return false;
  const cents = BigInt(input);
  return cents >= (positive ? 1n : minBigInt) && cents <= maxBigInt;
}
