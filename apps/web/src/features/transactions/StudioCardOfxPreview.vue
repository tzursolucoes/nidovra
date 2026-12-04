<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue';
import { createImportUploadClient, ImportUploadError, type CardOfxPreview, type StatementBank } from './import-upload-client';
import { formatCents } from './money';

const props = defineProps<{ householdId: string; batchId: string; hidden: boolean }>();
const emit = defineEmits<{ sessionExpired: []; openCards: []; busy: [value: boolean] }>();
const api = createImportUploadClient(props.householdId, fetch, import.meta.env.VITE_API_BASE_URL);
const scope = new AbortController();
const bank = ref<StatementBank>('nubank');
const preview = ref<CardOfxPreview>();
const busy = ref(false);
const error = ref('');
const labels = { charge: 'Débito do cartão', payment: 'Pagamento indicado no OFX', refund: 'Estorno indicado no OFX', credit: 'Crédito a revisar' };
const totals = computed(() => {
  const values = { charge: 0n, payment: 0n, refund: 0n, credit: 0n };
  for (const line of preview.value?.lines ?? []) values[line.kind] += BigInt(line.amountCents);
  return values;
});
const money = (value: string | bigint) => props.hidden ? '••••••' : formatCents(value.toString());
const date = (value: string) => value.split('-').reverse().join('/');

async function prepare() {
  if (busy.value) return;
  busy.value = true;
  emit('busy', true);
  error.value = '';
  preview.value = undefined;
  try {
    const result = await api.previewCardOfx(props.batchId, bank.value, scope.signal);
    if (!scope.signal.aborted) preview.value = result;
  } catch (failure) {
    if (scope.signal.aborted) return;
    const status = failure instanceof ImportUploadError ? failure.status : 0;
    if (status === 401) emit('sessionExpired');
    error.value = status === 413 ? 'A prévia aceita OFX de cartão de até 1 MiB.' :
      status === 422 || status === 415 ? 'Confira o banco escolhido e o formato OFX de cartão.' :
        'Não foi possível ler o OFX de cartão. Tente novamente.';
  } finally {
    busy.value = false;
    if (!scope.signal.aborted) emit('busy', false);
  }
}

onUnmounted(() => scope.abort());
</script>

<template>
  <section class="card studio-panel-space" aria-label="Prévia de OFX de cartão" :aria-busy="busy">
    <h2>Prévia de OFX de cartão</h2>
    <form @submit.prevent="prepare">
      <label for="card-ofx-bank">Banco do cartão</label>
      <select id="card-ofx-bank" v-model="bank" :disabled="busy" @change="preview = undefined; error = ''">
        <option value="nubank">Nubank</option>
        <option value="inter">Inter</option>
      </select>
      <div class="quick"><button class="pill" type="submit" :disabled="busy">{{ busy ? 'Lendo OFX…' : 'Preparar prévia' }}</button></div>
    </form>
    <p v-if="error" class="red" role="alert">{{ error }}</p>
    <template v-if="preview">
      <p class="muted">{{ date(preview.periodStart) }} a {{ date(preview.periodEnd) }} · {{ preview.lines.length }} linhas</p>
      <dl class="card-ofx-summary">
        <div><dt>Débitos</dt><dd>{{ money(totals.charge) }}</dd></div>
        <div><dt>Pagamentos no OFX</dt><dd>{{ money(totals.payment) }}</dd></div>
        <div><dt>Estornos e outros créditos</dt><dd>{{ money(totals.refund + totals.credit) }}</dd></div>
      </dl>
      <p class="muted">Saldo de referência informado no OFX em {{ date(preview.balanceDate) }} · {{ money(preview.balanceCents) }}</p>
      <ol class="card-ofx-lines">
        <li v-for="line in preview.lines" :key="line.position" class="entry">
          <div class="grow studio-break">
            <strong>{{ line.description }}</strong>
            <small class="muted">{{ date(line.date) }} · {{ labels[line.kind] }}<template v-if="line.installment"> · Parcela {{ line.installment.number }} de {{ line.installment.total }}</template></small>
          </div>
          <strong class="studio-break">{{ money(line.amountCents) }}</strong>
        </li>
      </ol>
      <p class="muted">Confira o total e o vencimento do ciclo em Cartões. Vincule as parcelas à fatura e use a saída efetivada do extrato para confirmar o pagamento.</p>
      <button class="primary" type="button" @click="emit('openCards')">Abrir Cartões para conciliar</button>
    </template>
  </section>
</template>

<style scoped>
.card-ofx-summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 7rem), 1fr)); gap: 10px; }
.card-ofx-summary dt { color: var(--muted); }
.card-ofx-summary dd { margin: 2px 0 0; font-weight: 700; overflow-wrap: anywhere; }
.card-ofx-lines { list-style: none; padding: 0; margin: 12px 0; }
.card-ofx-lines li { flex-wrap: wrap; }
.card-ofx-lines small { display: block; }
</style>
