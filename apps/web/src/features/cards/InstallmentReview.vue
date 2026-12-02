<script setup lang="ts">
import { onMounted, reactive, ref, watch } from 'vue';
import type { Installment, Purchase, Revision, RevisionInput } from './cards-client';
import { formatDate } from './card-forms';
import { type CardActions, useCardPage } from './card-workspace';

const props = defineProps<{ purchase: Purchase; installment: Installment; actions: CardActions; busy: boolean; refreshVersion: number }>();
const emit = defineEmits<{ revised: [revision: Revision]; refresh: [] }>();
const { items, cursor, loading, error, load } = useCardPage(
  (cursor, signal) => props.actions.api.revisions(props.purchase.id, props.installment.id, cursor, signal), props.actions.report,
);
const form = reactive({ action: 'anticipate' as RevisionInput['action'], dueOn: '', reason: '', evidenceReference: '', confirmed: false });
const formError = ref('');

async function revise() {
  formError.value = '';
  const reason = form.reason.trim();
  const evidenceReference = form.evidenceReference.trim();
  const dueOn = props.installment.currentDueOn;
  if (!form.confirmed || !reason || !evidenceReference || !dueOn ||
      (form.action === 'anticipate' && (!form.dueOn || form.dueOn < props.purchase.date || form.dueOn >= dueOn))) {
    formError.value = 'Confirme a alteração, informe motivo e referência da evidência. A data antecipada deve estar entre a compra e o vencimento vigente.';
    return;
  }
  const fields = { confirmed: true as const, expectedVersion: props.installment.version, reason, evidenceReference };
  const input: RevisionInput = form.action === 'anticipate'
    ? { ...fields, action: 'anticipate', dueOn: form.dueOn } : { ...fields, action: 'cancel' };
  const revised = await props.actions.write(
    () => props.actions.api.reviseInstallment(props.purchase.id, props.installment.id, input),
    input.action === 'cancel' ? 'Parcela cancelada na agenda.' : 'Vencimento antecipado na agenda.',
  );
  if (!revised) return;
  form.confirmed = false;
  form.dueOn = '';
  form.reason = '';
  form.evidenceReference = '';
  emit('revised', revised);
  await load();
}

onMounted(() => void load());
watch(() => props.refreshVersion, () => { void load(false, true); });
</script>

<template>
  <section class="cards-inline" :aria-label="`Histórico e revisão da parcela ${installment.number}`">
    <h4>Histórico da parcela {{ installment.number }}</h4>
    <p v-if="loading" class="finance-muted" role="status">Atualizando histórico…</p>
    <div v-if="error" class="finance-actions">
      <p class="finance-error" role="alert">{{ error }}</p>
      <button type="button" class="finance-secondary" :disabled="busy" @click="load()">Atualizar histórico</button>
    </div>
    <p v-if="!loading && !error && !items.length" class="finance-muted">Nenhuma revisão registrada.</p>
    <ol v-if="items.length" class="cards-history">
      <li v-for="revision in items" :key="revision.id">
        <strong>{{ revision.action === 'anticipate' ? 'Antecipação' : 'Cancelamento' }} · versão {{ revision.version }}</strong>
        <p>{{ formatDate(revision.previousDueOn) }}{{ revision.dueOn ? ' → ' + formatDate(revision.dueOn) : '' }}</p>
        <p>{{ revision.reason }} · Evidência {{ revision.evidenceReference }}</p>
        <small>Registrado em {{ new Date(revision.recordedAt).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) }}</small>
      </li>
    </ol>
    <button v-if="cursor" type="button" class="finance-secondary" :disabled="loading || busy" @click="load(true)">Carregar mais revisões</button>
    <form v-if="installment.scheduleStatus !== 'cancelled' && !installment.invoiceId" class="finance-form cards-form" @submit.prevent="revise">
      <fieldset :disabled="busy">
        <legend>Revisar agenda vigente</legend>
        <p class="finance-muted">A agenda pode ser revisada antes de vincular a parcela a uma fatura.</p>
        <div class="cards-fields">
          <label>Alteração<select v-model="form.action">
            <option value="anticipate">Antecipar vencimento</option>
            <option value="cancel">Cancelar parcela</option>
          </select></label>
          <label v-if="form.action === 'anticipate'">Novo vencimento<input v-model="form.dueOn" type="date" :min="purchase.date" required></label>
          <label>Motivo<input v-model="form.reason" required maxlength="300"></label>
          <label>Referência da evidência<input v-model="form.evidenceReference" required maxlength="300"></label>
        </div>
        <label class="cards-check">
          <input v-model="form.confirmed" type="checkbox" required> Confirmo a revisão da agenda com base na evidência informada.
        </label>
        <p v-if="formError" class="finance-error" role="alert">{{ formError }}</p>
        <div class="finance-actions">
          <button type="submit">Registrar revisão</button>
          <button type="button" class="finance-secondary" @click="emit('refresh')">Atualizar agenda</button>
        </div>
      </fieldset>
    </form>
  </section>
</template>
