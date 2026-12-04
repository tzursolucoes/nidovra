<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { createFinanceClient, FinanceError, type Account, type Movement } from './finance-client';
import { createImportUploadClient, ImportUploadError, type ImportBatch, type StatementBank } from './import-upload-client';
import { formatCents } from './money';
import { readLocalBankPdf, type PdfPreparation } from './inter-pdf-client';

const props = defineProps<{ householdId: string; batchId: string; accounts: Account[]; hidden: boolean; format?: 'ofx' | 'csv' | 'pdf'; pdfFile?: File }>();
const format = props.format ?? 'ofx';
const formatLabel = format.toUpperCase();
const bank = ref<StatementBank>('inter');
const bankLabel = computed(() => bank.value === 'inter' ? 'Inter' : 'Nubank');
const emit = defineEmits<{ sessionExpired: []; confirmed: []; busy: [active: boolean] }>();
const origin = import.meta.env.VITE_API_BASE_URL;
const api = createImportUploadClient(props.householdId, fetch, origin);
const finance = createFinanceClient(props.householdId, fetch, origin);
const scope = new AbortController();
const pdfPreparations = new Map<StatementBank, PdfPreparation>();
const batch = ref<ImportBatch>();
const accountId = ref('');
const statement = ref<{ balanceCents: string; balanceDate: string } | null>();
const busy = ref(false);
const error = ref('');
const confirmChecked = ref(false);
type Decision = { position: number; action: 'new' | 'link' | 'reject'; movementId?: string };
const decisions = ref<Record<number, Decision>>({});
const candidates = ref<Record<number, { movements: Movement[]; next: string | null }>>({});
const editing = ref<Record<number, boolean>>({});
const keys = new Map<string, string>();

const accounts = computed(() => props.accounts.filter((account) => account.kind === 'bank' && !account.archivedAt));
const editable = computed(() => batch.value?.state === 'preview' || batch.value?.state === 'review');
const canPrepare = computed(() => !!batch.value && !['confirmed', 'reversed'].includes(batch.value.state));
const effectiveAccountId = computed(() => batch.value?.lines.find((line) => line.movement)?.movement?.accountId);
const effectiveAccount = computed(() => props.accounts.find((account) => account.id === effectiveAccountId.value));
const matchingAccount = computed(() => accountId.value === effectiveAccountId.value &&
  accounts.value.some((account) => account.id === effectiveAccountId.value));
const pending = computed(() => batch.value?.lines.filter((line) => line.status === 'pending').length ?? 0);
const legacyPreview = computed(() => batch.value?.state === 'preview' && batch.value.lines.some((line) =>
  line.status === 'pending' && line.reason === 'Revise a natureza financeira antes de confirmar.'));
const canUpdateClassification = computed(() => legacyPreview.value && matchingAccount.value);
const changes = computed(() => Object.values(decisions.value));
const canSave = computed(() => matchingAccount.value && changes.value.length > 0 &&
  changes.value.every((item) => item.action !== 'link' || item.movementId));
const canConfirm = computed(() => editable.value && matchingAccount.value && !pending.value && !changes.value.length && confirmChecked.value);
const labels = { new: 'A lançar', linked: 'Vinculado', pending: 'Revisar', duplicate: 'Duplicado', rejected: 'Excluído' };
const summaries = computed(() => {
  let entries = 0n, exits = 0n, income = 0n, expenses = 0n;
  for (const { movement, status } of batch.value?.lines ?? []) {
    if (!movement) continue;
    const amount = BigInt(movement.amountCents);
    if (movement.direction === 'in') {
      entries += amount;
      if (status === 'new') income += amount;
    } else {
      exits += amount;
      if (status === 'new') expenses += amount;
    }
  }
  return [
    { title: 'Totais do extrato', detail: 'Inclui todas as linhas do arquivo, inclusive duplicadas e excluídas.',
      labels: ['Entradas', 'Saídas', 'Variação'], values: [entries, exits, entries - exits] },
    { title: 'A lançar na confirmação', detail: 'Somente novas receitas e despesas da prévia salva.',
      labels: ['Receitas', 'Despesas', 'Resultado'], values: [income, expenses, income - expenses] },
  ];
});
watch(accountId, () => { confirmChecked.value = false; });

function money(value: string) { return props.hidden ? '••••••' : formatCents(value); }
function displayDate(value: string) { return value.split('-').reverse().join('/'); }
function commandIdentity(action: string, body: object) { return JSON.stringify([action, body]); }
function commandKey(action: string, body: object) {
  const identity = commandIdentity(action, body);
  let key = keys.get(identity);
  if (!key) { key = crypto.randomUUID(); keys.set(identity, key); }
  return key;
}

function apply(next: ImportBatch) {
  const changed = batch.value?.version !== next.version;
  batch.value = next;
  if (changed) {
    accountId.value = next.lines.find((line) => line.movement)?.movement?.accountId ?? accountId.value;
    decisions.value = {};
    candidates.value = {};
    editing.value = {};
    confirmChecked.value = false;
    keys.clear();
  }
}

function clearPreview() {
  batch.value = undefined;
  accountId.value = '';
  statement.value = undefined;
  decisions.value = {};
  candidates.value = {};
  editing.value = {};
  confirmChecked.value = false;
  keys.clear();
}

async function perform(operation: () => Promise<void>, onConflict?: 'prepare' | 'review' | 'confirm', prepareIdentity?: string) {
  if (busy.value || scope.signal.aborted) return;
  busy.value = true;
  emit('busy', true);
  error.value = '';
  try { await operation(); } catch (failure) {
    if (scope.signal.aborted) return;
    const status = failure instanceof ImportUploadError || failure instanceof FinanceError ? failure.status : 0;
    const code = failure instanceof ImportUploadError ? failure.code : undefined;
    if (status === 401 || status === 403 || status === 404) clearPreview();
    if (status === 401) emit('sessionExpired');
    if (status === 409 && onConflict) {
      confirmChecked.value = false;
      // Invalida a versão local até a releitura confirmar o estado vigente.
      const prior = batch.value;
      batch.value = undefined;
      try {
        const next = await api.batch(props.batchId, scope.signal);
        if (scope.signal.aborted) return;
        if (prior?.version === next.version) batch.value = prior;
        apply(next);
        if (prepareIdentity && failure instanceof ImportUploadError && failure.code === 'IDEMPOTENCY_CONFLICT') {
          keys.delete(prepareIdentity);
        }
        if (next.state === 'confirmed' && prior?.state !== 'confirmed') emit('confirmed');
        error.value = code?.endsWith('_ACCOUNT_CONFLICT') ?
          'Este extrato já tem lançamentos em outra conta. Selecione a conta usada na importação anterior.' :
          'A operação entrou em conflito. Confira o estado atual do lote antes de tentar novamente.';
      } catch (reloadFailure) {
        if (scope.signal.aborted) return;
        clearPreview();
        if (reloadFailure instanceof ImportUploadError && reloadFailure.status === 401) emit('sessionExpired');
        error.value = 'Não foi possível atualizar o lote após o conflito. Recarregue o lote antes de continuar.';
      }
    } else {
      error.value = code === 'NUBANK_PDF_YIELD_UNSUPPORTED' ? 'Este PDF traz rendimento no resumo sem data de lançamento. Para este extrato, envie OFX ou CSV.' :
        status === 422 || status === 415 ? 'Confira o formato e os dados do extrato ' + formatLabel + ' do ' + bankLabel.value + '.' :
        status === 413 ? 'A prévia aceita extratos ' + formatLabel + ' de até 1 MiB.' :
          status === 404 ? 'O lote ou a conta está indisponível nesta família.' :
            'Não foi possível concluir a operação. Tente novamente.';
    }
  } finally {
    busy.value = false;
    if (!scope.signal.aborted) emit('busy', false);
  }
}

function reload() {
  return perform(async () => {
    const prior = batch.value?.state;
    const next = await api.batch(props.batchId, scope.signal);
    if (!scope.signal.aborted) {
      apply(next);
      if (next.state === 'confirmed' && prior !== 'confirmed') emit('confirmed');
    }
  });
}

function prepare() {
  const current = batch.value;
  if (!current || !canPrepare.value || !accounts.value.some(({ id }) => id === accountId.value)) return;
  const body = { accountId: accountId.value, version: current.version };
  const selectedBank = bank.value;
  const keyInput = { ...body, bank: selectedBank };
  return perform(async () => {
    let pdfPreparation = pdfPreparations.get(selectedBank);
    if (format === 'pdf' && !pdfPreparation) {
      if (!props.pdfFile) throw new ImportUploadError(422, 'INVALID_INTER_PDF');
      pdfPreparation = await readLocalBankPdf(props.pdfFile, selectedBank, scope.signal);
      pdfPreparations.set(selectedBank, pdfPreparation);
    }
    const next = await api.prepareStatement(props.batchId, selectedBank, format,
      { ...body, ...pdfPreparation }, commandKey('prepare', keyInput), scope.signal);
    if (!scope.signal.aborted) { statement.value = next.statement; apply(next); }
  }, 'prepare', commandIdentity('prepare', keyInput));
}

function changeDecision(position: number, event: Event) {
  const action = (event.target as HTMLSelectElement).value;
  confirmChecked.value = false;
  if (action === 'new' || action === 'link' || action === 'reject') decisions.value[position] = { position, action };
  else delete decisions.value[position];
}

function findCandidates(line: ImportBatch['lines'][number]) {
  const movement = line.movement;
  if (!movement) return;
  const prior = candidates.value[line.position];
  return perform(async () => {
    const result = await finance.movements({ from: movement.date, to: movement.date,
      accountId: movement.accountId, status: 'posted', ...(prior?.next ? { cursor: prior.next } : {}) }, scope.signal);
    if (!scope.signal.aborted) candidates.value[line.position] = { next: result.nextCursor, movements: [
      ...(prior?.movements ?? []), ...result.movements.filter((item) => item.status === 'posted' && item.date === movement.date &&
        item.accountId === movement.accountId && item.direction === movement.direction && item.amountCents === movement.amountCents),
    ] };
  });
}

function saveReview() {
  if (!canSave.value || !editable.value || !batch.value) return;
  const body = { version: batch.value.version, decisions: changes.value };
  return perform(async () => {
    const next = await api.review(props.batchId, body, commandKey('review', body), scope.signal);
    if (!scope.signal.aborted) apply(next);
  }, 'review');
}

function confirm() {
  if (!canConfirm.value || !batch.value) return;
  const version = batch.value.version;
  return perform(async () => {
    const next = await api.confirm(props.batchId, version, commandKey('confirm', { version }), scope.signal);
    if (!scope.signal.aborted) { apply(next); if (next.state === 'confirmed') emit('confirmed'); }
  }, 'confirm');
}

onMounted(reload);
onUnmounted(() => scope.abort());
</script>

<template>
  <section class="card studio-panel-space" :aria-label="'Prévia ' + formatLabel" :aria-busy="busy">
    <h2>Prévia {{ formatLabel }}</h2>
    <p v-if="format !== 'ofx' || bank === 'nubank'" class="muted">Se você já importou este extrato em outro formato, selecione aqui a mesma conta de destino para conferir os lançamentos existentes.</p>
    <p v-if="error" role="alert" class="red">{{ error }}</p>
    <p v-else-if="busy" role="status" class="muted">Processando o lote…</p>
    <button v-if="!batch && !busy" class="pill" type="button" @click="reload">Recarregar lote</button>
    <p v-if="batch?.state === 'confirmed'" role="status">Lote confirmado. Confira os lançamentos em Movimentações.</p>
    <p v-else-if="batch?.state === 'reversed'" role="status">Lote revertido.</p>
    <form v-if="canPrepare" @submit.prevent="prepare">
      <label for="statement-bank">Banco do extrato</label>
      <select id="statement-bank" v-model="bank" :disabled="busy">
        <option value="inter">Inter</option>
        <option value="nubank">Nubank</option>
      </select>
      <p v-if="format === 'pdf'" class="muted">{{ bank === 'inter' ? 'Inter: PDF com texto e uma página.' : 'Nubank: PDF com texto do extrato da conta.' }}</p>
      <label for="ofx-account">Conta bancária de destino</label>
      <select id="ofx-account" v-model="accountId" :disabled="busy || !accounts.length">
        <option value="" disabled>Selecione a conta</option>
        <option v-for="account in accounts" :key="account.id" :value="account.id">{{ account.name }}</option>
      </select>
      <p v-if="!accounts.length" class="muted">Cadastre ou ative uma conta bancária para preparar a prévia.</p>
      <p v-if="batch?.state === 'review' || changes.length" class="muted">Refazer a prévia substitui as decisões de revisão.</p>
      <p v-if="legacyPreview" class="muted">Este lote foi gerado antes da classificação automática. Atualize a classificação para revisar apenas as exceções.</p>
      <div class="quick"><button :class="canUpdateClassification ? 'primary' : 'pill'" type="submit" :disabled="busy || !accountId">
        {{ canUpdateClassification ? 'Atualizar classificação' : editable ? 'Refazer prévia' : 'Preparar prévia' }}
      </button></div>
    </form>
    <p v-if="statement" class="muted">Saldo informado em {{ displayDate(statement.balanceDate) }}: {{ money(statement.balanceCents) }}. A referência da conta não será alterada.</p>
    <p v-else-if="statement === null && editable" class="muted">O CSV do Nubank não informa o saldo final.</p>
    <template v-if="editable && batch">
      <p v-if="effectiveAccount" class="muted">Conta desta prévia: <strong>{{ effectiveAccount.name }}</strong></p>
      <p v-if="!matchingAccount" class="muted" role="status">Selecione a conta ativa desta prévia ou refaça a prévia na conta escolhida para continuar.</p>
      <div class="ofx-summaries">
        <div v-for="summary in summaries" :key="summary.title">
          <h3>{{ summary.title }}</h3>
          <small>{{ summary.detail }}</small>
          <dl class="ofx-totals">
            <div v-for="(label, index) in summary.labels" :key="label">
              <dt>{{ label }}</dt>
              <dd>{{ money(summary.values[index]!.toString()) }}</dd>
            </div>
          </dl>
        </div>
      </div>
      <p>{{ batch.totals.new }} a lançar · {{ pending }} para revisar · {{ batch.totals.duplicate }} duplicados</p>
      <p v-if="pending && !legacyPreview" class="muted">Confira as exceções. Para uma transferência já registrada, vincule o movimento existente.</p>
      <ol class="ofx-lines">
        <li v-for="line in batch.lines" :key="line.position" class="ofx-line">
          <div class="ofx-line-main">
            <div>
              <strong>{{ line.movement?.description ?? `Linha ${line.position}` }}</strong>
              <div class="ofx-meta">
                <small v-if="line.movement">{{ displayDate(line.movement.date) }}</small>
                <span class="tag">{{ labels[line.status] }}</span>
              </div>
            </div>
            <div v-if="line.movement" class="ofx-amount" :class="line.movement.direction === 'in' ? 'green' : 'red'">
              <small v-if="line.status === 'new'">{{ line.movement.direction === 'in' ? 'Receita' : 'Despesa' }}</small>
              <small v-else>{{ line.movement.direction === 'in' ? 'Entrada' : 'Saída' }}</small>
              <strong>{{ money(line.movement.amountCents) }}</strong>
            </div>
          </div>
          <p v-if="line.reason && line.status === 'pending' && !legacyPreview" class="muted">{{ line.reason }}</p>
          <button v-if="!legacyPreview && line.movement && line.status !== 'duplicate' && line.status !== 'pending'" class="pill ofx-adjust"
            type="button" :disabled="busy" :aria-expanded="Boolean(editing[line.position])"
            @click="editing[line.position] = !editing[line.position]">
            {{ editing[line.position] ? 'Recolher ajuste' : 'Ajustar lançamento' }}
          </button>
          <div v-if="!legacyPreview && line.movement && line.status !== 'duplicate' && (line.status === 'pending' || editing[line.position])">
            <label :for="'ofx-decision-' + line.position">Decisão da linha {{ line.position }}</label>
            <select :id="'ofx-decision-' + line.position" :disabled="busy" :value="decisions[line.position]?.action ?? ''" @change="changeDecision(line.position, $event)">
              <option value="">{{ line.status === 'pending' ? 'Selecione uma decisão' : 'Manter decisão atual' }}</option>
              <option value="new">Criar como {{ line.movement.direction === 'in' ? 'receita' : 'despesa' }}</option>
              <option value="link">Vincular a movimento existente</option>
              <option value="reject">Excluir do lote</option>
            </select>
            <div v-if="decisions[line.position]?.action === 'link'">
              <button v-if="!candidates[line.position] || candidates[line.position]?.next" class="pill" type="button" :disabled="busy" @click="findCandidates(line)">
                {{ candidates[line.position] ? 'Buscar mais movimentos' : 'Buscar movimentos compatíveis' }}
              </button>
              <template v-if="candidates[line.position]?.movements.length">
                <label :for="'ofx-target-' + line.position">Movimento da linha {{ line.position }}</label>
                <select :id="'ofx-target-' + line.position" v-model="decisions[line.position]!.movementId" :disabled="busy">
                  <option :value="undefined">Escolha o movimento</option>
                  <option v-for="candidate in candidates[line.position]?.movements" :key="candidate.id" :value="candidate.id">{{ candidate.kind === 'transfer' ? 'Transferência · ' : '' }}{{ candidate.description }}</option>
                </select>
              </template>
              <p v-else-if="candidates[line.position] && !candidates[line.position]?.next" class="muted">Nenhum movimento compatível encontrado.</p>
            </div>
          </div>
        </li>
      </ol>
      <div v-if="changes.length" class="quick"><button class="pill" type="button" :disabled="busy || !canSave" @click="saveReview">Salvar revisão</button></div>
      <label v-if="matchingAccount && !pending && !changes.length" class="ofx-check"><input v-model="confirmChecked" type="checkbox" :disabled="busy"> Confirmo as decisões e a gravação em Movimentações.</label>
      <div class="quick"><button class="primary" type="button" :disabled="busy || !canConfirm" @click="confirm">Confirmar importação</button></div>
    </template>
  </section>
</template>

<style scoped>
.ofx-summaries { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 24rem), 1fr)); gap: 12px; }
.ofx-summaries > div { border: 1px solid var(--line); border-radius: 14px; padding: 12px; }
.ofx-summaries h3 { font-size: 14px; margin: 0 0 4px; }
.ofx-totals { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 6rem), 1fr)); gap: 8px; margin: 10px 0 0; }
.ofx-totals dt, .ofx-meta small { color: var(--muted); }
.ofx-totals dd { margin: 2px 0 0; font-weight: 700; overflow-wrap: anywhere; }
.ofx-lines { list-style: none; margin: 12px 0; padding: 0; }
.ofx-line { border-block-start: 1px solid var(--line); padding: 9px 0; overflow-wrap: anywhere; }
.ofx-line-main { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, auto); align-items: start; gap: 10px; }
.ofx-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 4px; }
.ofx-amount { display: grid; text-align: end; max-inline-size: 12rem; }
.ofx-amount small { color: inherit; }
.ofx-adjust { margin-top: 6px; }
.ofx-check { display: flex; align-items: center; gap: 8px; }
.ofx-check input { width: auto; margin: 0; }
</style>
