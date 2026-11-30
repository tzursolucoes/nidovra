const wholeReais = new Intl.NumberFormat('pt-BR');
const bigintMax = 9_223_372_036_854_775_807n;

/** MOV-01/02: converte a digitação em reais para uma string de centavos, sem arredondamento. */
export function parseCents(text: string): string | null {
  const value = text.trim();
  if (value.length > 28) return null;
  const brazilian = /^(-?)(\d+|\d{1,3}(?:\.\d{3})+)(?:,(\d{1,2}))?$/.exec(value);
  const decimal = brazilian ?? /^(-?)(\d+)\.(\d{1,2})$/.exec(value);
  if (!decimal) return null;
  const [, sign, whole = '', fraction = ''] = decimal;
  const cents = BigInt(`${sign}${whole.replaceAll('.', '')}${fraction.padEnd(2, '0')}`);
  return cents >= -bigintMax - 1n && cents <= bigintMax ? cents.toString() : null;
}

/** Formata centavos retornados pela API, inclusive totais que excedem o intervalo seguro de Number. */
export function formatCents(value: string | null): string {
  if (value === null) return 'Saldo indisponível';
  const cents = BigInt(value);
  const magnitude = cents < 0n ? -cents : cents;
  return `${cents < 0n ? '-' : ''}R$\u00a0${wholeReais.format(magnitude / 100n)},${String(magnitude % 100n).padStart(2, '0')}`;
}

export function centsInput(value: string): string {
  const cents = BigInt(value);
  const magnitude = cents < 0n ? -cents : cents;
  return `${cents < 0n ? '-' : ''}${magnitude / 100n},${String(magnitude % 100n).padStart(2, '0')}`;
}
