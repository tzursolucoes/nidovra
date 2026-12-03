<script setup lang="ts">
import { computed, nextTick, reactive, ref } from 'vue';
import { PhBank, PhDotsThree, PhListBullets, PhPlus, PhWallet, PhX } from '@phosphor-icons/vue';
import type { Account, AccountKind } from './finance-client';
import { parseCents } from './money';
import { useStudioMoney } from '../../shared/studio-privacy';
import './finance-management.css';

const formatCents = useStudioMoney();
const props = defineProps<{
  accounts: Account[];
  disabled: boolean;
  create: (input: { name: string; kind: AccountKind; institution?: string; opening?: { date: string; amountCents: string } }) => Promise<boolean>;
  archive: (id: string, archived: boolean) => Promise<boolean>;
  reconcile: (id: string, input: { date: string; amountCents: string; confirm?: boolean; reviewedCents?: string | null }) => Promise<{
    status: 'pending' | 'confirmed'; expectedCents: string | null;
  } | undefined>;
}>();
const emit = defineEmits<{ extract: [accountId: string] }>();

const kinds: Record<AccountKind, string> = { bank: 'Conta bancária', cash: 'Dinheiro em espécie', other: 'Outra conta' };
const icons = { bank: PhBank, cash: PhWallet, other: PhWallet };
const initialAccount = () => ({ name: '', institution: '', kind: 'bank' as AccountKind, date: '', amount: '' });
const account = reactive(initialAccount());
const balance = reactive({ accountId: '', date: '', amount: '' });
const balanceAccount = computed(() => props.accounts.find((item) => item.id === balance.accountId));
const accountError = ref('');
const balanceError = ref('');
const review = ref<{ accountId: string; date: string; amountCents: string; expectedCents: string | null }>();
const accountDialog = ref<HTMLDialogElement>();
const balanceDialog = ref<HTMLDialogElement>();
const reviewHeading = ref<HTMLElement>();
const balanceDate = ref<HTMLInputElement>();
const openActions = ref<string>();
const actionButtons = new Map<string, HTMLElement>();

function openNewAccount() {
  Object.assign(account, initialAccount());
  accountError.value = '';
  accountDialog.value?.showModal();
}

function focusAccountActions(id: string) {
  openActions.value = undefined;
  actionButtons.get(id)?.focus();
}

function openBalance(id: string) {
  Object.assign(balance, { accountId: id, date: '', amount: '' });
  balanceError.value = '';
  review.value = undefined;
  balanceDialog.value?.showModal();
  openActions.value = undefined;
}

function returnFromBalance() {
  focusAccountActions(balance.accountId);
  review.value = undefined;
}

function dismissActions(event: FocusEvent, id: string) {
  const area = event.currentTarget as HTMLElement;
  if (openActions.value === id && !area.contains(event.relatedTarget as Node | null)) {
    openActions.value = undefined;
  }
}

async function archiveAccount(item: Account) {
  focusAccountActions(item.id);
  await props.archive(item.id, !item.archivedAt);
}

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
  if (created) accountDialog.value?.close();
  else accountError.value = 'Não foi possível cadastrar a conta. Confira os dados e tente novamente.';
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
  if (result?.status === 'pending') {
    review.value = { accountId, date, amountCents, expectedCents: result.expectedCents };
    await nextTick();
    reviewHeading.value?.focus();
  }
  if (result?.status === 'confirmed') balanceDialog.value?.close();
  if (!result) balanceError.value = 'Não foi possível conferir a referência. Confira os dados e tente novamente.';
}

async function confirmBalance() {
  const entry = review.value;
  if (!entry) return;
  const result = await props.reconcile(entry.accountId, {
    date: entry.date, amountCents: entry.amountCents, confirm: true, reviewedCents: entry.expectedCents,
  });
  if (result?.status === 'confirmed') {
    review.value = undefined;
    balanceDialog.value?.close();
  }
  if (!result) balanceError.value = 'Não foi possível confirmar. Volte e faça uma nova conferência.';
}

async function returnToBalanceForm() {
  review.value = undefined;
  balanceError.value = '';
  await nextTick();
  balanceDate.value?.focus();
}
</script>

<template>
  <section class="finance-section managed-section" aria-labelledby="finance-accounts-heading">
    <header class="managed-heading">
      <div>
        <h3 id="finance-accounts-heading">Contas</h3>
        <p>Saldos e referências de cada conta.</p>
      </div>
      <button type="button" :disabled="disabled" @click="openNewAccount">
        <PhPlus :size="18" aria-hidden="true" /> Nova conta
      </button>
    </header>
    <div v-if="!accounts.length" class="managed-empty">
      <PhWallet :size="28" aria-hidden="true" />
      <strong>Cadastre sua primeira conta</strong>
      <p>Adicione uma conta bancária ou carteira. O saldo inicial é opcional.</p>
    </div>
    <ul v-else class="managed-account-grid">
        <li v-for="item in accounts" :key="item.id" class="managed-account" :data-archived="Boolean(item.archivedAt)">
          <div class="managed-account-heading">
            <span class="managed-account-icon" :data-kind="item.kind">
              <component :is="icons[item.kind]" :size="22" aria-hidden="true" />
            </span>
            <div class="managed-account-label">
              <strong>{{ item.name }}</strong>
              <small>{{ item.institution || kinds[item.kind] }}</small>
            </div>
            <span v-if="item.archivedAt" class="managed-badge">Arquivada</span>
          </div>
          <div class="managed-balance">
            <span>Saldo atual</span>
            <strong>{{ formatCents(item.balanceCents) }}</strong>
          </div>
          <div class="managed-account-foot">
            <span>{{ item.coverage === 'partial' ? 'Cobertura parcial' : 'Cobertura desconhecida' }}</span>
            <small v-if="item.anchorDate">Referência em {{ item.anchorDate.split('-').reverse().join('/') }}</small>
          </div>
          <div class="managed-account-links">
            <button class="finance-secondary" type="button" :disabled="disabled"
              :aria-label="`Ver extrato de ${item.name}`" @click="emit('extract', item.id)">
              <PhListBullets :size="16" aria-hidden="true" /> Ver extrato
            </button>
            <div class="managed-account-actions" @focusout="dismissActions($event, item.id)"
              @keydown.esc.stop="focusAccountActions(item.id)">
              <button :ref="(element) => element ? actionButtons.set(item.id, element as HTMLElement) : actionButtons.delete(item.id)"
                class="finance-secondary" type="button" :disabled="disabled"
                :aria-label="`Opções da conta ${item.name}`" :aria-expanded="openActions === item.id"
                @click="openActions = openActions === item.id ? undefined : item.id">
                <PhDotsThree :size="18" weight="bold" aria-hidden="true" /> Gerenciar
              </button>
              <div v-show="openActions === item.id" class="managed-action-popover">
                <button v-if="!item.archivedAt" type="button" :disabled="disabled" @click="openBalance(item.id)">Conferir saldo</button>
                <button type="button" :disabled="disabled"
                  :aria-label="`${item.archivedAt ? 'Reativar' : 'Arquivar'} conta ${item.name}`" @click="archiveAccount(item)">
                  {{ item.archivedAt ? 'Reativar conta' : 'Arquivar conta' }}
                </button>
              </div>
            </div>
          </div>
        </li>
    </ul>

    <dialog ref="accountDialog" class="managed-dialog" aria-labelledby="new-account-heading">
      <div class="managed-dialog-content">
        <div class="managed-heading">
          <h4 id="new-account-heading">Nova conta</h4>
          <button class="managed-icon-button" type="button" aria-label="Fechar nova conta" @click="accountDialog?.close()">
            <PhX :size="20" aria-hidden="true" />
          </button>
        </div>
        <form class="finance-form" @submit.prevent="createAccount">
          <fieldset :disabled="disabled">
            <label>Nome da conta<input v-model="account.name" required maxlength="120" autofocus></label>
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
      </div>
    </dialog>

    <dialog ref="balanceDialog" class="managed-dialog" aria-labelledby="balance-account-heading" @close="returnFromBalance">
      <div class="managed-dialog-content">
        <div class="managed-heading">
          <div>
            <h4 id="balance-account-heading">Conferir saldo</h4>
            <p v-if="balanceAccount">{{ balanceAccount.name }}</p>
          </div>
          <button class="managed-icon-button" type="button" aria-label="Fechar conferência de saldo" @click="balanceDialog?.close()">
            <PhX :size="20" aria-hidden="true" />
          </button>
        </div>
        <form v-if="!review" class="finance-form" @submit.prevent="reconcileBalance">
          <fieldset :disabled="disabled">
            <label>Data da referência<input ref="balanceDate" v-model="balance.date" type="date" required autofocus></label>
            <label>Saldo conferido em R$<input v-model="balance.amount" inputmode="decimal" maxlength="28" required></label>
            <button type="submit">Conferir saldo</button>
          </fieldset>
        </form>
        <div v-else class="finance-review">
          <strong ref="reviewHeading" tabindex="-1">Revise a divergência</strong>
          <dl class="managed-review-values">
            <div><dt>Calculado</dt><dd>{{ formatCents(review.expectedCents) }}</dd></div>
            <div><dt>Conferido</dt><dd>{{ formatCents(review.amountCents) }}</dd></div>
          </dl>
          <p>Confirmar passa a usar o saldo conferido como referência da conta.</p>
          <div class="finance-actions">
            <button type="button" :disabled="disabled" @click="confirmBalance">Confirmar novo saldo</button>
            <button class="finance-secondary" type="button" :disabled="disabled" @click="returnToBalanceForm">Voltar</button>
          </div>
        </div>
        <p v-if="balanceError" class="finance-error" role="alert">{{ balanceError }}</p>
      </div>
    </dialog>
  </section>
</template>
