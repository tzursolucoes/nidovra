<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { createFinanceClient, FinanceError, type Account, type MovementFilters } from '../transactions/finance-client';
import { useStudioMoney } from '../../shared/studio-privacy';
import { CardsError, type Card, type Invoice } from './cards-client';
import { eligibleCardMovements, formatDate, invoiceItemName, positiveCents, type CardMovement } from './card-forms';
import { type CardActions, useCardPage } from './card-workspace';

const formatCents = useStudioMoney();

const props = defineProps<{ mode: 'settle' | 'allocate'; invoiceId: string; invoice: Invoice; card: Card;
  householdId: string; accounts: Account[]; actions: CardActions; busy: boolean; refreshVersion: number }>();
const emit = defineEmits<{ confirmed: [] }>();
const movements = createFinanceClient(props.householdId, fetch, import.meta.env.VITE_API_BASE_URL);
const filters = reactive({ q: '', accountId: props.card.payerAccountId ?? '', from: '', to: '' });
const applied = ref<MovementFilters>({ accountId: filters.accountId || undefined });
const searchError = ref('');
const movementId = ref('');
const itemId = ref('');
const amount = ref('');
const confirmed = ref(false);
const formError = ref('');
const { items, cursor, loading, error, load } = useCardPage<CardMovement>(async (cursor, signal) => {
  const result = await movements.movements({ ...applied.value, status: 'posted', cursor }, signal);
  return { items: result.movements, nextCursor: result.nextCursor };
}, (failure) => props.actions.report(failure instanceof FinanceError && failure.status === 404
  ? new CardsError(404, 'HOUSEHOLD_NOT_FOUND')
  : failure));
const candidates = computed(() => eligibleCardMovements(items.value, props.invoiceId, props.invoice.outstandingCents, props.mode));
const selected = computed(() => candidates.value.find(({ id }) => id === movementId.value));
const outstandingItems = computed(() => props.invoice.lines.filter(line => BigInt(line.paidCents) < BigInt(line.amountCents)));

function search(apply = true) {
  searchError.value = '';
  formError.value = '';
  if (apply && filters.from && filters.to && filters.from > filters.to) {
    searchError.value = 'O início do período precisa ser anterior ou igual ao fim.';
    return;
  }
  movementId.value = '';
  confirmed.value = false;
  if (apply) applied.value = { ...filters, q: filters.q.trim() };
  void load();
}

function accountName(id: string) {
  return props.accounts.find(account => account.id === id)?.name ?? 'Conta não identificada';
}

async function save() {
  formError.value = '';
  const movement = selected.value;
  if (!movement || !confirmed.value) {
    formError.value = 'Selecione uma saída confirmada e confirme a operação.';
    return;
  }
  if (props.mode === 'settle') {
    if (await props.actions.write(() => props.actions.api.settle(props.invoiceId, movement.id), 'Pagamento confirmado vinculado à fatura.')) {
      emit('confirmed');
    }
    return;
  }
  const line = outstandingItems.value.find(({ id }) => id === itemId.value);
  const amountCents = positiveCents(amount.value);
  if (!line || !amountCents || BigInt(amountCents) > BigInt(movement.cardPayment?.unallocatedCents ?? '0') ||
    BigInt(amountCents) > BigInt(line.amountCents) - BigInt(line.paidCents)) {
    formError.value = 'Informe um item e um valor que caiba no crédito e no saldo do item.';
    return;
  }
  if (await props.actions.write(() => props.actions.api.allocate(movement.id, line.id, amountCents), 'Crédito alocado ao item.')) {
    emit('confirmed');
  }
}

onMounted(() => search());
watch(() => props.refreshVersion, () => { search(false); });
</script>

<template>
  <section class="cards-inline" aria-label="Pesquisar evidências de caixa">
    <h4>{{ mode === 'settle' ? 'Procurar pagamento no extrato' : 'Procurar crédito no extrato' }}</h4>
    <form class="finance-form" @submit.prevent="search()">
      <fieldset :disabled="busy || loading">
        <div class="cards-fields">
          <label>Descrição da saída<input v-model="filters.q" type="search" maxlength="120"></label>
          <label>Conta<select v-model="filters.accountId"><option value="">Todas as contas</option>
            <option v-for="account in accounts" :key="account.id" :value="account.id">{{ account.name }}</option>
          </select></label>
          <label>Data inicial<input v-model="filters.from" type="date"></label>
          <label>Data final<input v-model="filters.to" type="date" :min="filters.from || undefined"></label>
        </div>
        <p v-if="searchError" class="finance-error" role="alert">{{ searchError }}</p>
        <div class="finance-actions">
          <button type="submit" class="finance-secondary">Buscar no extrato</button>
          <button v-if="cursor" type="button" class="finance-secondary" @click="load(true)">Procurar em mais movimentos</button>
        </div>
      </fieldset>
    </form>
    <p v-if="loading" class="finance-muted" role="status">Consultando saídas confirmadas…</p>
    <p v-if="error" class="finance-error" role="alert">{{ error }}</p>
    <p v-if="!loading && !error && !candidates.length" class="finance-muted">Nenhum movimento elegível entre os registros carregados.</p>
    <form v-if="candidates.length" class="finance-form cards-form" @submit.prevent="save">
      <fieldset :disabled="busy || loading || !!error">
        <legend>{{ mode === 'settle' ? 'Vincular evidência de caixa' : 'Classificar o crédito de uma saída já vinculada' }}</legend>
        <label>Saída confirmada
          <select v-model="movementId" required @change="confirmed = false">
            <option value="" disabled>Selecione o movimento</option>
            <option v-for="movement in candidates" :key="movement.id" :value="movement.id">
              {{ formatDate(movement.date) }} · {{ movement.description }} · {{ accountName(movement.accountId) }} · {{ formatCents(movement.amountCents) }}
            </option>
          </select>
        </label>
        <div v-if="mode === 'allocate'" class="cards-fields">
          <p v-if="selected" class="finance-muted">Crédito disponível neste movimento {{ formatCents(selected.cardPayment?.unallocatedCents ?? '0') }}</p>
          <label>Item da fatura<select v-model="itemId" required @change="confirmed = false">
            <option value="" disabled>Selecione o item</option>
            <option v-for="line in outstandingItems" :key="line.id" :value="line.id">
              {{ invoiceItemName(line, invoice.lines.indexOf(line)) }} · {{ formatCents(line.amountCents) }} · pago {{ formatCents(line.paidCents) }}
            </option>
          </select></label>
          <label>Valor a alocar em reais<input v-model="amount" required inputmode="decimal" @input="confirmed = false"></label>
        </div>
        <label class="cards-check">
          <input v-model="confirmed" type="checkbox" required>
          {{ mode === 'settle' ? 'Confirmo que esta saída bancária é um pagamento desta fatura.' : 'Confirmo a alocação do crédito ao item selecionado.' }}
        </label>
        <p v-if="formError" class="finance-error" role="alert">{{ formError }}</p>
        <div class="finance-actions"><button type="submit">{{ mode === 'settle' ? 'Confirmar vínculo' : 'Confirmar alocação' }}</button></div>
      </fieldset>
    </form>
  </section>
</template>
