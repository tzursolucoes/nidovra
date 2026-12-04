<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import StudioIcon from '../../shared/StudioIcon.vue';
import type { Account } from './finance-client';
import { createImportUploadClient, importDocument, ImportUploadError, type UploadReceipt } from './import-upload-client';
import StudioOfxPreview from './StudioOfxPreview.vue';
import StudioCardOfxPreview from './StudioCardOfxPreview.vue';

const props = withDefaults(defineProps<{ householdId: string; accounts?: Account[]; hidden?: boolean }>(), {
  accounts: () => [], hidden: false,
});
const emit = defineEmits<{ sessionExpired: []; confirmed: []; openCards: [] }>();
const api = createImportUploadClient(props.householdId, fetch, import.meta.env.VITE_API_BASE_URL);
const scope = new AbortController();
const field = ref<HTMLInputElement>();
const selected = ref<File>();
const pdfFile = ref<File>();
const receipt = ref<UploadReceipt & { name: string }>();
const previewBusy = ref(false);
const availability = ref<'checking' | 'enabled' | 'disabled' | 'failed'>('checking');
const sending = ref(false);
const validationError = ref('');
const requestError = ref('');

function statusOf(error: unknown) {
  return error instanceof ImportUploadError ? error.status : undefined;
}

async function checkAvailability() {
  availability.value = 'checking';
  requestError.value = '';
  try {
    const enabled = await api.availability(scope.signal);
    if (scope.signal.aborted) return false;
    availability.value = enabled ? 'enabled' : 'disabled';
    return enabled;
  } catch (error) {
    if (scope.signal.aborted) return false;
    availability.value = 'failed';
    if (statusOf(error) === 401) emit('sessionExpired');
    return false;
  }
}

function selectFile(event: Event) {
  if (previewBusy.value || sending.value) return;
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  selected.value = undefined;
  pdfFile.value = undefined;
  receipt.value = undefined;
  validationError.value = '';
  requestError.value = '';
  if (!file) return;
  if (!importDocument(file)) {
    validationError.value = 'Selecione um OFX, CSV, XML ou PDF não vazio, de até 20 MiB, com um nome válido.';
    input.value = '';
    return;
  }
  selected.value = file;
}

const errors: Record<number, string> = {
  400: 'Não foi possível receber este arquivo. Confira o nome e tente novamente.',
  403: 'Sua conta não pode enviar arquivos para esta família.',
  404: 'A família está indisponível para sua conta.',
  413: 'O arquivo excede 20 MiB.',
  415: 'O conteúdo do arquivo não corresponde a um formato aceito.',
  429: 'Aguarde um pouco antes de enviar novamente.',
  503: 'O recebimento está temporariamente indisponível. Tente novamente.',
};

async function send() {
  const file = selected.value;
  if (!file || availability.value !== 'enabled' || sending.value) return;
  sending.value = true;
  // O recebimento pode ser desativado enquanto a pessoa seleciona o arquivo.
  try {
    if (!await checkAvailability()) return;
    const result = await api.upload(file, scope.signal);
    if (scope.signal.aborted) return;
    receipt.value = { name: file.name, ...result };
    pdfFile.value = result.format === 'pdf' ? file : undefined;
    selected.value = undefined;
    if (field.value) field.value.value = '';
  } catch (error) {
    if (scope.signal.aborted) return;
    const status = statusOf(error);
    if (status === 401) emit('sessionExpired');
    if (error instanceof ImportUploadError && error.code === 'IMPORTS_UNAVAILABLE') availability.value = 'disabled';
    requestError.value = errors[status ?? 0] ?? 'Não foi possível confirmar o recebimento. Tente novamente.';
  } finally {
    sending.value = false;
  }
}

onMounted(checkAvailability);
onUnmounted(() => scope.abort());
</script>

<template>
  <small>Central de arquivos financeiros.</small>
  <form class="card studio-panel-lead studio-upload" @submit.prevent="send">
    <span class="bubble"><StudioIcon name="upload" /></span>
    <h2><label for="studio-document">Selecionar arquivo</label></h2>
    <input id="studio-document" ref="field" type="file" accept=".ofx,.csv,.xml,.pdf" :disabled="sending || previewBusy"
      aria-describedby="studio-document-help studio-document-status" @change="selectFile">
    <p id="studio-document-help" class="muted">OFX, CSV, XML e PDF · até 20 MiB</p>
    <button type="submit" class="primary" :disabled="!selected || sending || availability !== 'enabled'"
      aria-describedby="studio-document-status">{{ sending ? 'Enviando…' : 'Enviar arquivo' }}</button>
    <p id="studio-document-status" class="muted" role="status">
      <template v-if="availability === 'checking'">Verificando disponibilidade do envio…</template>
      <template v-else-if="availability === 'disabled'">O envio está desativado. O arquivo selecionado fica neste dispositivo.</template>
      <template v-else-if="availability === 'failed'">Não foi possível verificar a disponibilidade do envio.</template>
    </p>
    <button v-if="availability === 'failed' || availability === 'disabled'" type="button" class="pill" @click="checkAvailability">
      Verificar novamente
    </button>
    <p v-if="validationError || requestError" role="alert" class="red">{{ validationError || requestError }}</p>
  </form>
  <div class="card studio-panel-space">
    <h2>Arquivos selecionados</h2>
    <div v-if="selected || receipt" class="entry studio-upload-file">
      <StudioIcon name="upload" />
      <div class="grow studio-break">{{ selected?.name ?? receipt?.name }}</div>
      <span class="tag">{{ receipt ? 'Recebido' : 'Somente neste dispositivo' }}</span>
    </div>
    <p v-else class="muted">Nenhum arquivo selecionado.</p>
    <p v-if="receipt" role="status" class="muted">
      {{ receipt.duplicate ? 'Este arquivo já foi recebido nesta família.' : 'Arquivo recebido.' }}
      O recebimento não gera lançamentos.
      <template v-if="receipt.format !== 'ofx' && receipt.format !== 'csv' && receipt.format !== 'pdf'">A leitura e a revisão desse formato ainda não estão disponíveis.</template>
    </p>
  </div>
  <StudioCardOfxPreview v-if="receipt?.statementKind === 'card'" :key="receipt.batchId" :batch-id="receipt.batchId"
    :household-id="householdId" :hidden="hidden" @busy="previewBusy = $event"
    @session-expired="emit('sessionExpired')" @open-cards="emit('openCards')" />
  <StudioOfxPreview v-else-if="receipt?.format === 'ofx' || receipt?.format === 'csv' || receipt?.format === 'pdf'" :key="receipt.batchId" :batch-id="receipt.batchId" :format="receipt.format"
    :household-id="householdId" :accounts="accounts" :hidden="hidden" :pdf-file="pdfFile" @busy="previewBusy = $event"
    @session-expired="emit('sessionExpired')" @confirmed="emit('confirmed')" />
</template>

<style scoped>
.studio-upload-file { flex-wrap: wrap; }
.studio-upload-file .grow { flex-basis: 9rem; }
</style>
