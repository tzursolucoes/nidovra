<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import type { Account, AccountKind } from './finance-client';
import { formatCents, parseCents } from './money';

const props = defineProps<{
  accounts: Account[];
  disabled: boolean;
  create: (input: { name: string; kind: AccountKind; institution?: string; opening?: { date: string; amountCents: string } }) => Promise<boolean>;
  archive: (id: string, archived: boolean) => Promise<boolean>;
  reconcile: (id: string, input: { date: string; amountCents: string; confirm?: boolean; reviewedCents?: string | null }) => Promise<{
    status: 'pending' | 'confirmed'; expectedCents: string | null;
  } | undefined>;
}>();

const kinds: Record<AccountKind, string> = { bank: 'Conta bancária', cash: 'Dinheiro em espécie', other: 'Outra conta' };
const initialAccount = () => ({ name: '', institution: '', kind: 'bank' as AccountKind, date: '', amount: '' });
const account = reactive(initialAccount());
const balance = reactive({ accountId: '', date: '', amount: '' });
const activeAccounts = computed(() => props.accounts.filter((item) => !item.archivedAt));
const accountError = ref('');
const balanceError = ref('');
const review = ref<{ accountId: string; date: string; amountCents: string; expectedCents: string | null }>();

async function createAccount() {
  accountError.value = '';
  const name = account.name.trim();
  const amountCents = parseCents(account.amount);
  const hasOpening = Boolean(account.date || account.amount.trim());
  if (!name || (hasOpening && (!account.date || amountCents === null))) {
    accountError.value = 'Informe o nome. Se houver saldo inicial, preencha o valor e a data.';
    return;
  }
  const created = await props.create({
    name, kind: account.kind, institution: account.institution.trim() || undefined,
    opening: hasOpening && amountCents !== null ? { date: account.date, amountCents } : undefined,
  });
  if (created) Object.assign(account, initialAccount());
}

async function reconcileBalance() {
  balanceError.value = '';
  const amountCents = parseCents(balance.amount);
  const { accountId, date } = balance;
  if (!accountId || !date || amountCents === null) {
    balanceError.value = 'Informe uma conta, uma data e um valor válido em reais.';
    return;
  }
  const result = await props.reconcile(accountId, { date, amountCents });
  if (result?.status === 'pending') review.value = { accountId, date, amountCents, expectedCents: result.expectedCents };
  if (result?.status === 'confirmed') Object.assign(balance, { date: '', amount: '' });
}

async function confirmBalance() {
  const entry = review.value;
  if (!entry) return;
  const result = await props.reconcile(entry.accountId, {
    date: entry.date, amountCents: entry.amountCents, confirm: true, reviewedCents: entry.expectedCents,
  });
  if (result?.status === 'confirmed') {
    review.value = undefined;
    Object.assign(balance, { date: '', amount: '' });
  }
}
</script>

<template>
  <section class="finance-section" aria-labelledby="finance-accounts-heading">
    <h3 id="finance-accounts-heading">Contas</h3>
    <p v-if="!accounts.length" class="finance-muted">Cadastre uma conta para registrar as movimentações da família.</p>
    <ul v-else class="finance-list">
      <li v-for="item in accounts" :key="item.id" class="finance-row">
        <div>
          <strong>{{ item.name }}</strong>
          <small>{{ item.institution || kinds[item.kind] }}<template v-if="item.archivedAt"> · Arquivada</template></small>
        </div>
        <div class="finance-row-total">
          <strong>{{ formatCents(item.balanceCents) }}</strong>
          <small v-if="item.anchorDate">Referência de {{ item.anchorDate.split('-').reverse().join('/') }}</small>
          <small>{{ item.coverage === 'partial' ? 'Cobertura parcial' : 'Cobertura desconhecida' }}</small>
        </div>
        <button class="finance-secondary" type="button" :disabled="disabled"
          :aria-label="`${item.archivedAt ? 'Reativar' : 'Arquivar'} conta ${item.name}`" @click="archive(item.id, !item.archivedAt)">
          {{ item.archivedAt ? 'Reativar' : 'Arquivar' }}
        </button>
      </li>
    </ul>

    <div class="finance-pair">
      <details class="finance-box" :open="!accounts.length || undefined">
        <summary>Nova conta</summary>
        <form class="finance-form" @submit.prevent="createAccount">
          <fieldset :disabled="disabled">
            <label>Nome da conta<input v-model="account.name" required maxlength="120"></label>
            <label>Tipo de conta<select v-model="account.kind">
              <option v-for="(label, kind) in kinds" :key="kind" :value="kind">{{ label }}</option>
            </select></label>
            <label>Instituição (opcional)<input v-model="account.institution" maxlength="120"></label>
            <label>Saldo inicial em R$ (opcional)<input v-model="account.amount" inputmode="decimal" maxlength="28"></label>
            <label>Data do saldo inicial<input v-model="account.date" type="date"></label>
            <p v-if="accountError" class="finance-error" role="alert">{{ accountError }}</p>
            <button type="submit">Cadastrar conta</button>
          </fieldset>
        </form>
      </details>

      <details v-if="activeAccounts.length" class="finance-box">
        <summary>Conferir saldo de referência</summary>
        <form class="finance-form" @submit.prevent="reconcileBalance">
          <fieldset :disabled="disabled || !!review">
            <label>Conta<select v-model="balance.accountId" required>
              <option disabled value="">Selecione uma conta</option>
              <option v-for="item in activeAccounts" :key="item.id" :value="item.id">{{ item.name }}</option>
            </select></label>
            <label>Data da referência<input v-model="balance.date" type="date" required></label>
            <label>Saldo conferido em R$<input v-model="balance.amount" inputmode="decimal" maxlength="28" required></label>
            <p v-if="balanceError" class="finance-error" role="alert">{{ balanceError }}</p>
            <button type="submit">Conferir saldo</button>
          </fieldset>
        </form>
        <div v-if="review" class="finance-review" role="status">
          <strong>Revise a divergência</strong>
          <p>Saldo calculado: {{ formatCents(review.expectedCents) }}. Saldo conferido: {{ formatCents(review.amountCents) }}.</p>
          <p>Confirmar passa a usar o saldo conferido como referência da conta.</p>
          <div class="finance-actions">
            <button type="button" :disabled="disabled" @click="confirmBalance">Confirmar novo saldo</button>
            <button class="finance-secondary" type="button" :disabled="disabled" @click="review = undefined">Voltar</button>
          </div>
        </div>
      </details>
    </div>
  </section>
</template>
