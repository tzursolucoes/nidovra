<script setup lang="ts">
import { onMounted, reactive, ref, watch } from 'vue';
import { PhPlus, PhShoppingBag, PhTrash } from '@phosphor-icons/vue';
import { useStudioMoney } from '../../shared/studio-privacy';
import type { Card, Installment, Purchase, Revision } from './cards-client';
import { formatDate, purchaseSchedule } from './card-forms';
import { type CardActions, useCardPage } from './card-workspace';
import InstallmentReview from './InstallmentReview.vue';

const formatCents = useStudioMoney();

const props = defineProps<{ card: Card; actions: CardActions; busy: boolean; refreshVersion: number }>();
const { items, cursor, loading, error, load, cancel } = useCardPage(
  (cursor, signal) => props.actions.api.purchases(props.card.id, cursor, signal), props.actions.report,
);
const initial = () => ({ description: '', date: '', amount: '', mode: '' as '' | 'equal' | 'explicit',
  rows: [{ id: 0, dueOn: '', amount: '' }] });
const form = reactive(initial());
let rowSequence = 0;
const showForm = ref(false);
const formError = ref('');
const activeInstallment = ref('');

function addRow() {
  form.rows.push({ id: ++rowSequence, dueOn: '', amount: '' });
}

async function createPurchase() {
  formError.value = '';
  const description = form.description.trim();
  const schedule = purchaseSchedule(form.amount, form.rows, form.mode, form.date);
  if (!description || !schedule) {
    formError.value = 'Informe a descrição, o total e os vencimentos em ordem. Para várias parcelas, confirme valores iguais ou informe valores que somem o total.';
    return;
  }
  const result = await props.actions.write(() => props.actions.api.createPurchase({
    ...schedule, cardId: props.card.id, description, date: form.date,
  }), 'Compra registrada na agenda do cartão.');
  if (!result) return;
  showForm.value = false;
  Object.assign(form, initial());
  await load(false, true);
}

function applyRevision(purchase: Purchase, installment: Installment, revision: Revision) {
  // CAR-04: o recibo determina a versão vigente. O histórico e o valor original permanecem intactos.
  cancel();
  const current = items.value.find(({ id }) => id === purchase.id)?.installments.find(({ id }) => id === installment.id);
  if (!current || current.version >= revision.version) return;
  const cancelled = revision.action === 'cancel';
  items.value = items.value.map((item) => item.id !== purchase.id ? item : {
    ...item,
    currentAmountCents: (BigInt(item.currentAmountCents) - (cancelled ? BigInt(current.currentAmountCents) : 0n)).toString(),
    installments: item.installments.map((entry) => entry.id !== installment.id ? entry : {
      ...entry,
      currentDueOn: revision.dueOn, version: revision.version,
      currentAmountCents: cancelled ? '0' : entry.currentAmountCents,
      scheduleStatus: cancelled ? 'cancelled' : 'scheduled',
    }),
  });
}

watch(() => props.refreshVersion, () => { void load(false, true); });
onMounted(() => void load());
</script>

<template>
  <section class="finance-section finance-surface" aria-label="Compras e parcelas">
    <header class="finance-section-bar">
      <div class="cards-title"><span class="finance-mark"><PhShoppingBag :size="19" aria-hidden="true" /></span><h3>Compras e parcelas</h3></div>
      <button type="button" class="finance-secondary cards-icon-button" :aria-expanded="showForm"
        :disabled="busy" @click="showForm = !showForm"><PhPlus :size="17" aria-hidden="true" /> Registrar compra</button>
    </header>
    <form v-if="showForm" class="finance-form cards-form" @submit.prevent="createPurchase">
      <fieldset :disabled="busy">
        <legend>Nova compra</legend>
        <div class="cards-fields">
          <label>Descrição<input v-model="form.description" maxlength="240" required></label>
          <label>Data da compra<input v-model="form.date" type="date" required></label>
          <label>Valor total em reais<input v-model="form.amount" inputmode="decimal" required></label>
          <label v-if="form.rows.length > 1">Valores das parcelas
            <select v-model="form.mode" required>
              <option disabled value="">Selecione as condições contratadas</option>
              <option value="equal">Confirmo que as parcelas são iguais</option>
              <option value="explicit">Informar o valor de cada parcela</option>
            </select>
          </label>
        </div>
        <div class="cards-fields">
          <div v-for="(row, index) in form.rows" :key="row.id" class="cards-installment-fields">
            <label>Vencimento da parcela {{ index + 1 }}<input v-model="row.dueOn" type="date" :min="form.date || undefined" required></label>
            <label v-if="form.rows.length > 1 && form.mode === 'explicit'">Valor da parcela {{ index + 1 }} em reais
              <input v-model="row.amount" inputmode="decimal" required>
            </label>
            <button v-if="form.rows.length > 1" type="button" class="finance-secondary cards-icon-button"
              :aria-label="`Remover parcela ${index + 1}`" @click="form.rows.splice(index, 1)"><PhTrash :size="16" aria-hidden="true" /> Remover</button>
          </div>
        </div>
        <p v-if="formError" class="finance-error" role="alert">{{ formError }}</p>
        <div class="finance-actions">
          <button type="button" class="finance-secondary" @click="addRow">Adicionar parcela</button>
          <button type="submit">Salvar compra</button>
          <button type="button" class="finance-secondary" @click="showForm = false">Fechar</button>
        </div>
      </fieldset>
    </form>
    <p v-if="loading" class="finance-muted" role="status">Atualizando compras…</p>
    <div v-if="error" class="finance-actions">
      <p class="finance-error" role="alert">{{ error }}</p>
      <button type="button" class="finance-secondary" :disabled="busy" @click="load()">Atualizar compras</button>
    </div>
    <p v-if="!loading && !error && !items.length" class="finance-muted">Nenhuma compra registrada neste cartão.</p>
    <div v-for="purchase in items" :key="purchase.id" class="cards-purchase">
      <details class="finance-box">
        <summary>{{ purchase.description }} · {{ formatDate(purchase.date) }}</summary>
        <dl class="cards-stats">
          <div><dt>Contratado originalmente</dt><dd>{{ formatCents(purchase.amountCents) }}</dd></div>
          <div><dt>Contratado vigente</dt><dd>{{ formatCents(purchase.currentAmountCents) }}</dd></div>
        </dl>
        <ul class="finance-list">
          <li v-for="installment in purchase.installments" :key="installment.id" class="finance-row">
            <div><strong>Parcela {{ installment.number }}</strong>
              <small v-if="installment.currentDueOn">Vencimento vigente em {{ formatDate(installment.currentDueOn) }}</small>
              <small v-else>Cancelada</small>
              <small v-if="installment.invoiceId">Vinculada a uma fatura</small>
              <small v-if="installment.version > 0">Original {{ formatDate(installment.dueOn) }} · {{ formatCents(installment.amountCents) }}</small>
            </div>
            <div class="finance-row-total">{{ formatCents(installment.currentAmountCents) }}</div>
            <button type="button" class="finance-secondary" :disabled="busy" :aria-expanded="activeInstallment === installment.id"
              @click="activeInstallment = activeInstallment === installment.id ? '' : installment.id">{{ installment.scheduleStatus === 'cancelled' || installment.invoiceId ? 'Histórico' : 'Revisar ou ver histórico' }}</button>
            <InstallmentReview v-if="activeInstallment === installment.id" :purchase="purchase" :installment="installment"
              :actions="actions" :busy="busy" :refresh-version="refreshVersion" @revised="applyRevision(purchase, installment, $event)" @refresh="load(false, true)" />
          </li>
        </ul>
      </details>
    </div>
    <button v-if="cursor" type="button" class="finance-secondary" :disabled="loading || busy" @click="load(true)">Carregar mais compras</button>
  </section>
</template>
