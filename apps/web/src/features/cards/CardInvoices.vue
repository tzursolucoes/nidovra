<script setup lang="ts">
import { onMounted, onUnmounted, reactive, ref, shallowRef, watch } from 'vue';
import { PhPlus, PhReceipt } from '@phosphor-icons/vue';
import type { Account } from '../transactions/finance-client';
import { useStudioMoney } from '../../shared/studio-privacy';
import type { Card, Invoice, InvoiceSummary } from './cards-client';
import { formatDate } from './card-forms';
import { type CardActions, mergeById, useCardPage } from './card-workspace';
import InvoiceActions from './InvoiceActions.vue';

const formatCents = useStudioMoney();

const props = defineProps<{ householdId: string; card: Card; accounts: Account[]; actions: CardActions; busy: boolean; refreshVersion: number }>();
const { items, cursor, loading, error, load, cancel } = useCardPage(
  (cursor, signal) => props.actions.api.invoices(props.card.id, cursor, signal), props.actions.report,
);
const active = shallowRef<Pick<InvoiceSummary, 'id' | 'opensOn' | 'closesOn' | 'dueOn'>>();
const invoice = shallowRef<Invoice>();
const detailLoading = ref(false);
const detailError = ref('');
const formError = ref('');
const showForm = ref(false);
const form = reactive({ opensOn: '', closesOn: '', dueOn: '' });
let detailRequest: AbortController | undefined;

async function showInvoice(entry = active.value) {
  if (!entry) return;
  if (active.value?.id !== entry.id) invoice.value = undefined;
  active.value = entry;
  detailRequest?.abort();
  const request = new AbortController();
  detailRequest = request;
  detailLoading.value = true;
  detailError.value = '';
  try {
    const result = await props.actions.api.invoice(entry.id, request.signal);
    if (request.signal.aborted) return;
    invoice.value = result;
    const { contractedCents, paidCents, unallocatedCents, outstandingCents } = result;
    items.value = mergeById(items.value, [{ ...entry, contractedCents, paidCents, unallocatedCents, outstandingCents }]);
  } catch (failure) {
    if (!request.signal.aborted) detailError.value = props.actions.report(failure);
  } finally {
    if (detailRequest === request) detailLoading.value = false;
  }
}

function closeInvoice() {
  detailRequest?.abort();
  active.value = undefined;
  invoice.value = undefined;
  detailLoading.value = false;
}

async function createInvoice() {
  formError.value = '';
  const { opensOn, closesOn, dueOn } = form;
  if (!opensOn || !closesOn || !dueOn || opensOn > closesOn || closesOn > dueOn) {
    formError.value = 'Informe a abertura, o fechamento e o vencimento nessa ordem.';
    return;
  }
  const created = await props.actions.write(
    () => props.actions.api.createInvoice({ cardId: props.card.id, opensOn, closesOn, dueOn }), 'Ciclo de fatura cadastrado.',
  );
  if (!created) return;
  showForm.value = false;
  Object.assign(form, { opensOn: '', closesOn: '', dueOn: '' });
  cancel();
  await showInvoice({ id: created.id, opensOn, closesOn, dueOn });
}

onMounted(() => void load());
onUnmounted(() => detailRequest?.abort());
watch(() => props.refreshVersion, () => {
  const entry = active.value;
  if (entry) {
    detailRequest?.abort();
    detailLoading.value = true;
  }
  void load().then(() => {
    if (entry?.id === active.value?.id) void showInvoice();
  });
});
function refreshAfterWrite() {
  cancel();
  void showInvoice();
}
</script>

<template>
  <section class="finance-section finance-surface" aria-label="Faturas do cartão">
    <header class="finance-section-bar">
      <div class="cards-title"><span class="finance-mark"><PhReceipt :size="19" aria-hidden="true" /></span><h3>Faturas</h3></div>
      <button type="button" class="finance-secondary cards-icon-button" :aria-expanded="showForm"
        :disabled="busy" @click="showForm = !showForm"><PhPlus :size="17" aria-hidden="true" /> Cadastrar ciclo</button>
    </header>
    <form v-if="showForm" class="finance-form cards-form" @submit.prevent="createInvoice">
      <fieldset :disabled="busy">
        <legend>Novo ciclo de fatura</legend>
        <div class="cards-fields">
          <label>Abertura<input v-model="form.opensOn" type="date" required></label>
          <label>Fechamento<input v-model="form.closesOn" type="date" :min="form.opensOn || undefined" required></label>
          <label>Vencimento<input v-model="form.dueOn" type="date" :min="form.closesOn || undefined" required></label>
        </div>
        <p v-if="formError" class="finance-error" role="alert">{{ formError }}</p>
        <div class="finance-actions"><button type="submit">Salvar ciclo</button><button type="button" class="finance-secondary" @click="showForm = false">Fechar</button></div>
      </fieldset>
    </form>

    <p v-if="loading" class="finance-muted" role="status">Atualizando faturas…</p>
    <div v-if="error" class="finance-actions">
      <p class="finance-error" role="alert">{{ error }}</p>
      <button type="button" class="finance-secondary" :disabled="busy" @click="load()">Atualizar faturas</button>
    </div>
    <p v-if="!error && !loading && !items.length" class="finance-muted">Nenhuma fatura cadastrada neste cartão.</p>
    <ul v-if="items.length" class="finance-list">
      <li v-for="entry in items" :key="entry.id" class="finance-row">
        <div><strong>Vencimento em {{ formatDate(entry.dueOn) }}</strong>
          <small>Ciclo de {{ formatDate(entry.opensOn) }} a {{ formatDate(entry.closesOn) }}</small></div>
        <div class="finance-row-total">{{ formatCents(entry.outstandingCents) }} em aberto</div>
        <button type="button" class="finance-secondary" :disabled="busy" :aria-expanded="active?.id === entry.id"
          @click="active?.id === entry.id ? closeInvoice() : showInvoice(entry)">{{ active?.id === entry.id ? 'Fechar fatura' : 'Abrir fatura' }}</button>
      </li>
    </ul>
    <button v-if="cursor" type="button" class="finance-secondary" :disabled="loading || busy" @click="load(true)">Carregar mais faturas</button>

    <section v-if="active" class="cards-inline" aria-label="Detalhes da fatura" :aria-busy="detailLoading">
      <div class="finance-section-bar">
        <div><h4>Fatura de {{ formatDate(active.dueOn) }}</h4><p>Fechamento em {{ formatDate(active.closesOn) }}</p></div>
        <button type="button" class="finance-secondary" :disabled="busy || detailLoading" @click="showInvoice()">Atualizar fatura</button>
      </div>
      <p v-if="detailLoading" class="finance-muted" role="status">Atualizando detalhes…</p>
      <p v-if="detailError" class="finance-error" role="alert">{{ detailError }}</p>
      <template v-if="invoice">
        <dl class="cards-stats cards-invoice-totals">
          <div><dt>Contratado nesta fatura</dt><dd>{{ formatCents(invoice.contractedCents) }}</dd></div>
          <div><dt>Pagamento confirmado</dt><dd>{{ formatCents(invoice.paidCents) }}</dd></div>
          <div><dt>Saldo em aberto</dt><dd>{{ formatCents(invoice.outstandingCents) }}</dd></div>
          <div><dt>Crédito sem alocação</dt><dd>{{ formatCents(invoice.unallocatedCents) }}</dd></div>
        </dl>
        <InvoiceActions :key="active.id" :invoice-id="active.id" :invoice="invoice" :card="card" :household-id="householdId"
          :accounts="accounts" :actions="actions" :busy="busy || detailLoading || !!detailError"
          :refresh-version="refreshVersion" @refresh="refreshAfterWrite" />
      </template>
    </section>
  </section>
</template>
