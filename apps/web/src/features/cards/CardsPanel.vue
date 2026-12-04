<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { PhCreditCard, PhPlus } from '@phosphor-icons/vue';
import { FinanceError, type Account } from '../transactions/finance-client';
import { parseCents } from '../transactions/money';
import { useStudioMoney } from '../../shared/studio-privacy';
import CardPurchases from './CardPurchases.vue';
import CardInvoices from './CardInvoices.vue';
import { CardsError, createCardsClient, type Card } from './cards-client';
import { type CardActions, mergeById, useCardPage } from './card-workspace';
import './cards.css';

const formatCents = useStudioMoney();

const props = withDefaults(defineProps<{ householdId: string; accounts: Account[]; active?: boolean; invoiceRequest?: number }>(), { active: true });
const emit = defineEmits<{ sessionExpired: []; changed: [] }>();
const api = createCardsClient(props.householdId, fetch, import.meta.env.VITE_API_BASE_URL);
const selection = ref('');
const tab = ref<'purchases' | 'invoices'>('purchases');
watch(() => props.invoiceRequest, (request) => {
  if (request) tab.value = 'invoices';
}, { immediate: true });
const refreshVersion = ref(0);
const busy = ref(false);
const blocked = ref(false);
const feedback = ref('');
const notice = ref('');
const cardError = ref('');
const showForm = ref(false);
let disposed = false;
const initial = () => ({ name: '', payerAccountId: '', closingDay: 1, dueDay: 10, limit: '' });
const form = reactive(initial());
const availableAccounts = computed(() => props.accounts.filter(({ archivedAt }) => !archivedAt));

function report(failure: unknown) {
  const status = failure instanceof FinanceError ? failure.status : 0;
  const code = failure instanceof CardsError ? failure.code : '';
  if (status === 401 || code === 'HOUSEHOLD_NOT_FOUND' || status === 403) {
    blocked.value = true;
    selection.value = '';
    if (status === 401 && !disposed) emit('sessionExpired');
  }
  switch (status) {
    case 401: return 'Sua sessão terminou. Entre novamente para acessar os cartões.';
    case 403: return 'A operação não está disponível para sua conta.';
    case 404: return 'O cartão, a fatura ou a parcela está indisponível nesta família.';
    case 409: return code === 'VERSION_CONFLICT' ? 'O registro mudou. Consulte a versão atual antes de revisar.'
      : 'A operação entrou em conflito com o registro atual. Confira os vínculos, a versão e os valores antes de tentar novamente.';
    case 422: return 'Confira os valores, as datas e os campos informados.';
    default: return 'Não foi possível confirmar a operação. Se houve falha de conexão, tente novamente com os mesmos dados.';
  }
}

const { items: cards, cursor, loading, error, load } = useCardPage(api.cards, report);
const selected = computed(() => cards.value.find((card) => card.id === selection.value));
const accountName = computed(() => {
  const payer = selected.value?.payerAccountId;
  return payer ? props.accounts.find(({ id }) => id === payer)?.name ?? 'Conta pagadora indisponível' : 'Conta pagadora não informada';
});
watch(cards, (entries) => {
  if (!blocked.value && !entries.some(({ id }) => id === selection.value)) selection.value = entries[0]?.id ?? '';
});

const actions: CardActions = {
  api, report,
  async write(operation, success) {
    if (busy.value || blocked.value || disposed) return;
    busy.value = true;
    feedback.value = '';
    notice.value = '';
    try {
      const result = await operation();
      if (disposed || blocked.value) return;
      notice.value = success;
      emit('changed');
      return result;
    } catch (failure) {
      if (!disposed) feedback.value = report(failure);
    } finally {
      busy.value = false;
    }
  },
};

async function createCard() {
  cardError.value = '';
  const name = form.name.trim();
  const limitCents = form.limit.trim() ? parseCents(form.limit) : undefined;
  if (!name || limitCents === null || (limitCents !== undefined && BigInt(limitCents) < 0n) ||
      [form.closingDay, form.dueDay].some((day) => !Number.isInteger(day) || day < 1 || day > 31)) {
    cardError.value = 'Informe o nome e os dias entre 1 e 31. O limite informado deve ser igual ou maior que zero.';
    return;
  }
  const fields = { name, closingDay: form.closingDay, dueDay: form.dueDay,
    payerAccountId: form.payerAccountId || undefined, limitCents };
  const result = await actions.write(() => api.createCard(fields), 'Cartão cadastrado.');
  if (!result) return;
  const card: Card = { ...fields, id: result.id, payerAccountId: fields.payerAccountId ?? null, limitCents: limitCents ?? null };
  cards.value = mergeById(cards.value, [card]);
  selection.value = card.id;
  tab.value = 'purchases';
  showForm.value = false;
  Object.assign(form, initial());
}

function reload() {
  if (blocked.value) cards.value = [];
  blocked.value = false;
  feedback.value = '';
  void load();
}
watch(() => props.active, (active) => {
  if (!active || blocked.value) return;
  refreshVersion.value += 1;
  void load(false, true);
});
onMounted(reload);
onUnmounted(() => { disposed = true; api.clear(); });
</script>

<template>
  <div class="cards-workspace" :aria-busy="busy">
    <p v-if="feedback" class="finance-error" role="alert">{{ feedback }}</p>
    <p v-if="notice" class="finance-notice" role="status">{{ notice }}</p>
    <p v-if="loading" class="finance-muted" role="status">Atualizando cartões…</p>
    <div v-if="error || blocked" class="finance-actions">
      <p v-if="error && error !== feedback" class="finance-error" role="alert">{{ error }}</p>
      <button type="button" class="finance-secondary" :disabled="busy || loading" @click="reload">Atualizar cartões</button>
    </div>

    <section v-if="!blocked" class="cards-controls finance-surface" aria-label="Seleção e cadastro de cartões">
      <div class="finance-section-bar">
        <div class="cards-title"><span class="finance-mark"><PhCreditCard :size="19" aria-hidden="true" /></span><h3>Seus cartões</h3></div>
        <button type="button" class="finance-secondary cards-icon-button" :aria-expanded="showForm"
          :disabled="busy || loading" @click="showForm = !showForm">
          <PhPlus :size="17" aria-hidden="true" /> Cadastrar cartão
        </button>
      </div>
      <p v-if="!loading && !error && !cards.length" class="finance-muted">Nenhum cartão cadastrado nesta família.</p>
      <div v-if="cards.length" class="finance-form cards-selection">
        <label>Cartão ativo nesta tela
          <select v-model="selection" :disabled="busy">
            <option v-for="card in cards" :key="card.id" :value="card.id">{{ card.name }}</option>
          </select>
        </label>
        <button v-if="cursor" type="button" class="finance-secondary" :disabled="loading || busy" @click="load(true)">Carregar mais cartões</button>
      </div>
      <dl v-if="selected" class="cards-stats">
        <div><dt>Fechamento</dt><dd>Dia {{ selected.closingDay }}</dd></div>
        <div><dt>Vencimento</dt><dd>Dia {{ selected.dueDay }}</dd></div>
        <div><dt>Limite informado</dt><dd>{{ selected.limitCents === null ? 'Não informado' : formatCents(selected.limitCents) }}</dd></div>
        <div><dt>Conta pagadora</dt><dd>{{ accountName }}</dd></div>
      </dl>
      <form v-if="showForm" class="finance-form cards-form" @submit.prevent="createCard">
        <fieldset :disabled="busy">
          <legend>Novo cartão</legend>
          <div class="cards-fields">
            <label>Nome do cartão<input v-model="form.name" required maxlength="120"></label>
            <label>Conta pagadora, se houver
              <select v-model="form.payerAccountId"><option value="">Sem conta vinculada</option>
                <option v-for="account in availableAccounts" :key="account.id" :value="account.id">{{ account.name }}</option>
              </select>
            </label>
            <label>Dia de fechamento<input v-model.number="form.closingDay" type="number" min="1" max="31" required></label>
            <label>Dia de vencimento<input v-model.number="form.dueDay" type="number" min="1" max="31" required></label>
            <label>Limite informado em reais, se houver<input v-model="form.limit" inputmode="decimal" placeholder="0,00"></label>
          </div>
          <p v-if="cardError" class="finance-error" role="alert">{{ cardError }}</p>
          <div class="finance-actions"><button type="submit">Salvar cartão</button><button type="button" class="finance-secondary" @click="showForm = false">Fechar</button></div>
        </fieldset>
      </form>
    </section>

    <template v-if="selected && !blocked">
      <nav class="cards-tabs" aria-label="Compras e faturas do cartão">
        <button type="button" class="finance-secondary" :aria-pressed="tab === 'purchases'" :disabled="busy" @click="tab = 'purchases'">Compras e parcelas</button>
        <button type="button" class="finance-secondary" :aria-pressed="tab === 'invoices'" :disabled="busy" @click="tab = 'invoices'">Faturas</button>
      </nav>
      <CardPurchases v-if="tab === 'purchases'" :key="selected.id" :card="selected" :actions="actions" :busy="busy" :refresh-version="refreshVersion" />
      <CardInvoices v-else :key="selected.id" :card="selected" :accounts="accounts" :household-id="householdId"
        :actions="actions" :busy="busy" :refresh-version="refreshVersion" />
    </template>
  </div>
</template>
