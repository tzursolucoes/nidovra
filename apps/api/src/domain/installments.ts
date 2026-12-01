import { isMoneyCents } from './money.ts';

type BillingCycle = { id: string; opensOn: string; closesOn: string; dueOn: string };

export function isCalendarDate(value: string) {
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value);
}

/** CAR-02 / AC-08. A agenda exige datas informadas. O rateio igual pressupõe contratação em parcelas iguais. */
export function scheduleInstallments(
  totalCents: string,
  dueDates: readonly string[],
  explicitAmounts?: readonly string[],
) {
  if (!isMoneyCents(totalCents, true)) throw new Error('Valor contratado inválido.');
  if (!dueDates.length || dueDates.some((date, index) =>
    !isCalendarDate(date) || (index > 0 && date < dueDates[index - 1]!))) {
    throw new Error('Informe os vencimentos válidos em ordem cronológica.');
  }

  const total = BigInt(totalCents);
  const count = BigInt(dueDates.length);
  const quotient = total / count;
  const remainder = total % count;
  if (explicitAmounts === undefined && quotient === 0n) {
    throw new Error('Cada parcela deve ter pelo menos um centavo.');
  }
  if (explicitAmounts !== undefined && (explicitAmounts.length !== dueDates.length ||
      !explicitAmounts.every((amount) => isMoneyCents(amount, true)) ||
      explicitAmounts.reduce((sum, amount) => sum + BigInt(amount), 0n) !== total)) {
    throw new Error('Os valores informados devem totalizar o valor contratado.');
  }

  // Distribui os centavos restantes nas primeiras parcelas, preservando a soma.
  return dueDates.map((dueOn, index) => ({
    number: index + 1,
    dueOn,
    amountCents: explicitAmounts?.[index] ?? (quotient + (BigInt(index) < remainder ? 1n : 0n)).toString(),
  }));
}

/** CAR-02. Localiza a data de referência somente em um ciclo informado e inequívoco. */
export function firstEligibleCycle(referenceDate: string, cycles: readonly BillingCycle[]) {
  if (!isCalendarDate(referenceDate)) throw new Error('Data de referência inválida.');
  const ordered = [...cycles].sort((a, b) => a.opensOn.localeCompare(b.opensOn));
  let eligible: BillingCycle | null = null;
  let previousClose = '';
  for (const cycle of ordered) {
    if (!isCalendarDate(cycle.opensOn) || !isCalendarDate(cycle.closesOn) || !isCalendarDate(cycle.dueOn) ||
        cycle.closesOn < cycle.opensOn || cycle.dueOn < cycle.closesOn) {
      throw new Error('Calendário de fatura inválido.');
    }
    if (cycle.opensOn <= previousClose) throw new Error('Ciclos de fatura sobrepostos.');
    if (cycle.opensOn <= referenceDate && referenceDate <= cycle.closesOn) eligible = cycle;
    previousClose = cycle.closesOn;
  }
  return eligible;
}
