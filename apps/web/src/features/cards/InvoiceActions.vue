<script setup lang="ts">
import { ref, watch } from 'vue';
import type { Account } from '../transactions/finance-client';
import { centsInput } from '../transactions/money';
import { useStudioMoney } from '../../shared/studio-privacy';
import type { Card, Invoice, InvoiceLine } from './cards-client';
import { formatDate, invoiceItemName, positiveCents } from './card-forms';
import { type CardActions, useCardPage } from './card-workspace';
import CashEvidence from './CashEvidence.vue';

const formatCents = useStudioMoney();

const props = defineProps<{ invoiceId: string; invoice: Invoice; card: Card; householdId: string;
  accounts: Account[]; actions: CardActions; busy: boolean; refreshVersion: number }>();
const emit = defineEmits<{ refresh: [] }>();
const kindNames: Record<InvoiceLine['kind'], string> = { installment: 'Parcela', interest: 'Juros', fee: 'Tarifa' };
const open = ref<'' | 'installment' | 'charge' | 'settle' | 'allocate' | 'revise'>('');
const installmentId = ref('');
const kind = ref<'interest' | 'fee'>('interest');
const amount = ref('');
const reason = ref('');
const line = ref<InvoiceLine>();
const formError = ref('');
const { items: purchaseItems, cursor, loading, error, load } = useCardPage(
  (cursor, signal) => props.actions.api.purchases(props.card.id, cursor, signal), props.actions.report,
);

function change(action: typeof open.value, selected?: InvoiceLine) {
  open.value = action;
  line.value = selected;
  installmentId.value = '';
  amount.value = selected ? centsInput(selected.amountCents) : '';
  reason.value = '';
  formError.value = '';
  if (action === 'installment') void load();
}

function confirm() {
  change('');
  emit('refresh');
}

async function attach() {
  if (!installmentId.value) return;
  if (await props.actions.write(() => props.actions.api.attachInstallment(props.invoiceId, installmentId.value),
    'Parcela vinculada à fatura.')) confirm();
}

async function charge() {
  formError.value = '';
  const amountCents = positiveCents(amount.value);
  if (!amountCents) {
    formError.value = 'Informe um valor de encargo positivo, em reais.';
    return;
  }
  if (await props.actions.write(() => props.actions.api.addCharge(props.invoiceId, kind.value, amountCents),
    'Encargo incluído na fatura.')) confirm();
}

async function revise() {
  formError.value = '';
  const amountCents = positiveCents(amount.value);
  const item = line.value;
  if (!amountCents || !item || amountCents === item.amountCents || !reason.value.trim()) {
    formError.value = 'Informe um valor diferente e o motivo da revisão.';
    return;
  }
  if (await props.actions.write(() => props.actions.api.reviseCharge(props.invoiceId, {
    itemId: item.id, amountCents, reason: reason.value.trim(), expectedVersion: item.version,
  }), 'Encargo revisado.')) confirm();
}

watch(() => props.refreshVersion, () => {
  if (open.value === 'installment') {
    installmentId.value = '';
    void load();
  }
});
</script>

<template>
  <div class="finance-section">
    <div v-if="invoice.lines.length">
      <h4>Itens da fatura</h4>
      <ul class="finance-list">
        <li v-for="(entry, index) in invoice.lines" :key="entry.id" class="finance-row">
          <div>
            <strong>{{ invoiceItemName(entry, index) }}</strong>
            <small v-if="entry.kind !== 'installment' && entry.version > 0">Revisão {{ entry.version }}</small>
          </div>
          <div class="finance-row-total">{{ formatCents(entry.amountCents) }} <small>Pago {{ formatCents(entry.paidCents) }}</small></div>
          <button v-if="entry.kind !== 'installment' && invoice.paidCents === '0'" type="button" class="finance-secondary"
            :disabled="busy" :aria-expanded="open === 'revise' && line?.id === entry.id" @click="change('revise', entry)">Revisar {{ kindNames[entry.kind].toLocaleLowerCase('pt-BR') }}</button>
        </li>
      </ul>
    </div>
    <p v-else class="finance-muted">Nenhum item vinculado à fatura.</p>
    <div class="finance-actions">
      <button v-if="invoice.paidCents === '0' && !invoice.hasSettlementHistory" type="button" class="finance-secondary" :disabled="busy"
        :aria-expanded="open === 'installment'" @click="change('installment')">Vincular parcela</button>
      <button v-if="invoice.paidCents === '0' && !invoice.hasSettlementHistory" type="button" class="finance-secondary" :disabled="busy"
        :aria-expanded="open === 'charge'" @click="change('charge')">Incluir juros ou tarifa</button>
      <button v-if="BigInt(invoice.outstandingCents) > 0n" type="button" :disabled="busy"
        :aria-expanded="open === 'settle'" @click="change('settle')">Vincular pagamento confirmado</button>
      <button v-if="BigInt(invoice.unallocatedCents) > 0n" type="button" class="finance-secondary" :disabled="busy"
        :aria-expanded="open === 'allocate'" @click="change('allocate')">Alocar crédito já confirmado</button>
      <button v-if="open" type="button" class="finance-secondary" :disabled="busy" @click="change('')">Fechar ação</button>
    </div>
    <p v-if="invoice.hasSettlementHistory && invoice.paidCents === '0'" class="finance-muted">
      O histórico de pagamentos mantém a inclusão de itens bloqueada, mesmo após estornos.
    </p>

    <form v-if="open === 'installment'" class="finance-form cards-form" @submit.prevent="attach">
      <fieldset :disabled="busy || loading">
        <legend>Vincular uma parcela do cartão</legend>
        <p class="finance-muted">A API confirma se a parcela já pertence a alguma fatura.</p>
        <label>Parcela
          <select v-model="installmentId" required>
            <option value="" disabled>Selecione uma parcela</option>
            <optgroup v-for="purchase in purchaseItems" :key="purchase.id" :label="purchase.description + ' · ' + formatDate(purchase.date)">
              <option v-for="installment in purchase.installments.filter(item => item.scheduleStatus === 'scheduled' && !item.invoiceId)" :key="installment.id" :value="installment.id">
                {{ installment.number }} · {{ installment.currentDueOn ? formatDate(installment.currentDueOn) : '' }} · {{ formatCents(installment.currentAmountCents) }}
              </option>
            </optgroup>
          </select>
        </label>
        <p v-if="loading" class="finance-muted" role="status">Atualizando parcelas…</p>
        <p v-if="error" class="finance-error" role="alert">{{ error }}</p>
        <div class="finance-actions">
          <button type="submit">Vincular à fatura</button>
          <button v-if="cursor" type="button" class="finance-secondary" @click="load(true)">Procurar em mais compras</button>
          <button v-if="error" type="button" class="finance-secondary" @click="load()">Atualizar parcelas</button>
        </div>
      </fieldset>
    </form>

    <form v-if="open === 'charge' || open === 'revise'" class="finance-form cards-form"
      @submit.prevent="open === 'charge' ? charge() : revise()">
      <fieldset :disabled="busy">
        <legend>{{ open === 'charge' ? 'Incluir encargo' : `Revisar ${line ? kindNames[line.kind].toLocaleLowerCase('pt-BR') : 'encargo'}` }}</legend>
        <div class="cards-fields">
          <label v-if="open === 'charge'">Tipo de encargo<select v-model="kind"><option value="interest">Juros</option><option value="fee">Tarifa</option></select></label>
          <label>Valor em reais<input v-model="amount" required inputmode="decimal"></label>
          <label v-if="open === 'revise'">Motivo da revisão<input v-model="reason" required maxlength="300"></label>
        </div>
        <p v-if="formError" class="finance-error" role="alert">{{ formError }}</p>
        <div class="finance-actions"><button type="submit">{{ open === 'charge' ? 'Salvar encargo' : 'Confirmar revisão' }}</button></div>
      </fieldset>
    </form>
    <CashEvidence v-if="open === 'settle' || open === 'allocate'" :key="open" :mode="open" :invoice-id="invoiceId"
      :invoice="invoice" :card="card" :household-id="householdId" :accounts="accounts"
      :actions="actions" :busy="busy" :refresh-version="refreshVersion" @confirmed="confirm" />
  </div>
</template>
