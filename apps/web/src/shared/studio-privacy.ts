import { inject, type InjectionKey, type Ref } from 'vue';
import { formatCents } from '../features/transactions/money';

export const studioPrivacyKey: InjectionKey<Readonly<Ref<boolean>>> = Symbol('nidovra-privacy');

/** A privacidade mascara a apresentação. O valor editado e o contrato da API usam os centavos originais. */
export function useStudioMoney() {
  const hidden = inject(studioPrivacyKey, undefined);
  return (value: string | null) => value !== null && hidden?.value ? '••••••' : formatCents(value);
}
