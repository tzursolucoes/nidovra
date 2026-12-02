<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue';
import { PhPlus } from '@phosphor-icons/vue';
import FinanceAccounts from './FinanceAccounts.vue';
import FinanceCategories from './FinanceCategories.vue';
import FinanceLedger from './FinanceLedger.vue';
import FinanceOverview from './FinanceOverview.vue';
import { currentMonth, loadMonthlyMovements, monthRange, type MonthOverview } from './overview';
import { createFinanceClient, FinanceError, type Account, type Category, type MovementFields, type MovementFilters, type MovementPage } from './finance-client';

const CardsPanel = defineAsyncComponent(() => import('../cards/CardsPanel.vue'));
type FinanceView = 'overview' | 'ledger' | 'accounts' | 'cards' | 'categories';
const props = defineProps<{
  householdId: string; view: FinanceView | null; actionRequest: number; theme: 'light' | 'dark';
}>();
const emit = defineEmits<{ sessionExpired: []; navigate: [view: FinanceView] }>();
const api = createFinanceClient(props.householdId, fetch, import.meta.env.VITE_API_BASE_URL);
const views = {
  overview: { name: 'Visão geral', description: '' },
  ledger: { name: 'Extrato', description: 'Movimentações por conta e período.' },
  accounts: { name: 'Contas', description: 'Saldos e referências de cada conta.' },
  cards: { name: 'Cartões', description: 'Compras, parcelas e faturas.' },
  categories: { name: 'Categorias', description: 'Categorias de receita e de despesa.' },
};
const heading = computed(() => views[props.view ?? 'overview']);
const accounts = ref<Account[]>([]);
const categories = ref<Category[]>([]);
const page = ref<MovementPage>();
const headingId = computed(() => {
  if (page.value && props.view === 'accounts') return 'finance-accounts-heading';
  if (page.value && props.view === 'categories') return 'finance-categories-heading';
  return 'finance-heading';
});
const busy = ref(false);
const cardsOpened = ref(props.view === 'cards');
const cardsChanged = ref(false);
const notice = ref('');
const error = ref('');
const lastConflict = ref(false);
const appliedFilters = ref<MovementFilters>({});
const actionIntent = ref(0);
let actionSequence = 0;
const latestMonth = currentMonth();
const month = ref(latestMonth);
const overview = ref<MonthOverview | null>(null);
const overviewLoading = ref(false);
const overviewError = ref('');
let overviewRequest: AbortController | undefined;
let disposed = false;
let accessRevision = 0;

const labelMonth = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const monthLabel = computed(() => {
  const range = monthRange(month.value);
  if (!range) return '';
  const label = labelMonth.format(new Date(range.from + 'T00:00:00Z'));
  return label.charAt(0).toLocaleUpperCase('pt-BR') + label.slice(1);
});

const errors: Record<number, string> = {
  401: 'Sua sessão terminou. Entre novamente para acessar as movimentações.',
  403: 'Esta operação financeira não está disponível para sua conta.',
  404: 'O recurso financeiro está indisponível. Confirme seu acesso à família e tente novamente.',
  409: 'O registro mudou ou já existe. Atualize os dados e confira o registro antes de repetir a operação.',
  422: 'Confira os dados preenchidos e tente novamente.',
  429: 'Aguarde um pouco antes de tentar novamente.',
};

function displayError(failure: unknown) {
  if (disposed) return;
  const status = failure instanceof FinanceError ? failure.status : 0;
  error.value = errors[status] ?? 'Não foi possível acessar as movimentações. Tente novamente.';
  lastConflict.value = status === 409;
  if ([401, 403, 404].includes(status)) {
    accessRevision += 1;
    overviewRequest?.abort();
    overviewLoading.value = false;
    actionIntent.value = 0;
    accounts.value = [];
    categories.value = [];
    page.value = undefined;
    overview.value = null;
  }
  if (status === 401) emit('sessionExpired');
}

async function task<T>(operation: () => Promise<T>): Promise<T | undefined> {
  if (busy.value || disposed) return;
  busy.value = true;
  error.value = '';
  notice.value = '';
  lastConflict.value = false;
  try {
    return await operation();
  } catch (failure) {
    displayError(failure);
  } finally {
    busy.value = false;
  }
}

async function refresh() {
  const revision = accessRevision;
  const [accountResult, categoryResult, movementResult] = await Promise.all([
    api.accounts(), api.categories(), api.movements(appliedFilters.value),
  ]);
  if (disposed || revision !== accessRevision) return;
  accounts.value = accountResult.accounts;
  categories.value = categoryResult.categories;
  page.value = movementResult;
}

function reload() {
  return task(refresh);
}

async function loadOverview() {
  overviewRequest?.abort();
  overviewLoading.value = false;
  if (disposed || props.view !== 'overview') return;
  const range = monthRange(month.value);
  overview.value = null;
  overviewError.value = '';
  if (!range) {
    overviewError.value = 'Selecione um mês válido.';
    return;
  }
  const request = new AbortController();
  overviewRequest = request;
  overviewLoading.value = true;
  try {
    const snapshot = await loadMonthlyMovements((filters) => api.movements(filters, request.signal), range);
    if (!disposed && !request.signal.aborted) overview.value = snapshot;
  } catch (failure) {
    if (disposed || request.signal.aborted) return;
    if (failure instanceof FinanceError && [401, 403, 404].includes(failure.status)) displayError(failure);
    overviewError.value = 'Não foi possível atualizar a visão geral. Tente novamente.';
  } finally {
    if (overviewRequest === request) overviewLoading.value = false;
  }
}

watch([() => props.view, month], loadOverview);
watch(() => props.view, (view) => {
  if (view === 'cards') cardsOpened.value = true;
});
watch([() => props.view, busy, cardsChanged], ([view, loading, changed]) => {
  if (!view || view === 'cards' || loading || !changed) return;
  cardsChanged.value = false;
  // AC-10/11: vincular ou alocar uma evidência pode mudar a classificação de uma saída já exibida.
  void reload().then(() => {
    if (props.view === 'overview') void loadOverview();
  });
});
watch(() => props.actionRequest, (request) => {
  if (request) actionIntent.value = ++actionSequence;
}, { immediate: true });

function newMovement() {
  emit('navigate', 'ledger');
  actionIntent.value = ++actionSequence;
}

function acknowledgeAction(request: number) {
  if (actionIntent.value === request) actionIntent.value = 0;
}
async function openLedger(filters: MovementFilters = {}) {
  const previousView = props.view;
  if (await filter(filters) && props.view === previousView) emit('navigate', 'ledger');
}

function openCategory(categoryId: string) {
  const range = monthRange(month.value);
  if (range) void openLedger({ from: range.from, to: range.to, categoryId, status: 'posted' });
}

async function save<T>(operation: () => Promise<T>, success: (result: T) => string) {
  return await task(async () => {
    const revision = accessRevision;
    const result = await operation();
    if (disposed || revision !== accessRevision) return;
    notice.value = success(result);
    // A gravação pode ter sido concluída mesmo que a leitura seguinte falhe.
    try { await refresh(); } catch (failure) { displayError(failure); }
    if (!disposed && revision === accessRevision && props.view === 'overview') void loadOverview();
    return result;
  });
}

const createAccount = async (input: Parameters<typeof api.createAccount>[0]) => Boolean(await save(() => api.createAccount(input), () => 'Conta cadastrada.'));
const archiveAccount = async (id: string, archived: boolean) => Boolean(await save(() => api.archiveAccount(id, archived), () => archived ? 'Conta arquivada.' : 'Conta reativada.'));
const reconcile = (id: string, input: Parameters<typeof api.reconcile>[1]) => save(() => api.reconcile(id, input),
  (result) => result.status === 'pending' ? 'Referência aguardando confirmação.' : 'Saldo de referência confirmado.');
const createCategory = async (name: string, kind: Parameters<typeof api.createCategory>[1]) => Boolean(await save(() => api.createCategory(name, kind), () => 'Categoria cadastrada.'));
const updateCategory = async (id: string, input: Parameters<typeof api.updateCategory>[1]) => Boolean(await save(() => api.updateCategory(id, input), () => 'Categoria atualizada.'));
const transfer = async (input: Parameters<typeof api.transfer>[0]) => Boolean(await save(() => api.transfer(input), () => 'Transferência registrada.'));
const reverse = async (id: string, version: number, reason: string) => Boolean(await save(() => api.reverseMovement(id, version, reason), () => 'Estorno registrado.'));

function saveMovement(input: MovementFields, correction?: { id: string; version: number }) {
  return correction
    ? save(() => api.correctMovement(correction.id, { ...input, version: correction.version }), () => 'Correção registrada.').then(Boolean)
    : save(() => api.createMovement(input), () => 'Lançamento registrado.').then(Boolean);
}

async function filter(input: MovementFilters) {
  return Boolean(await task(async () => {
    const revision = accessRevision;
    const result = await api.movements(input);
    if (disposed || revision !== accessRevision) return;
    appliedFilters.value = input;
    page.value = result;
    return true;
  }));
}

async function more() {
  return Boolean(await task(async () => {
    const revision = accessRevision;
    const current = page.value;
    if (!current?.nextCursor) return;
    const next = await api.movements({ ...appliedFilters.value, cursor: current.nextCursor });
    if (disposed || revision !== accessRevision) return;
    page.value = { ...next, movements: [...current.movements, ...next.movements] };
    return true;
  }));
}

onMounted(() => {
  void reload();
  void loadOverview();
});
onUnmounted(() => {
  disposed = true;
  overviewRequest?.abort();
  api.clear();
});
</script>

<template>
  <section class="finance-panel" :aria-labelledby="headingId" :aria-busy="busy">
    <header v-if="headingId === 'finance-heading'" class="finance-header">
      <div><h2 id="finance-heading">{{ heading.name }}</h2><p v-if="view === 'overview' ? monthLabel : heading.description">{{ view === 'overview' ? monthLabel : heading.description }}</p></div>
      <div v-if="view === 'overview' || view === 'ledger'" class="finance-actions">
        <input v-if="view === 'overview'" v-model="month" type="month" aria-label="Período" :max="latestMonth" class="finance-month">
        <button type="button" class="finance-desktop-add" :disabled="busy || !page" @click="newMovement"><PhPlus :size="18" aria-hidden="true" />Novo lançamento</button>
      </div>
    </header>
    <p v-if="busy" class="finance-muted" role="status">Atualizando movimentações…</p>
    <p v-if="notice" class="finance-notice" role="status">{{ notice }}</p>
    <p v-if="error" class="finance-error" role="alert">{{ error }}</p>
    <button v-if="error && (!page || lastConflict)" type="button" class="finance-secondary" :disabled="busy" @click="reload">
      Atualizar dados
    </button>

    <template v-if="page">
      <template v-if="view === 'overview'">
        <p v-if="overviewLoading" class="finance-muted" role="status">Atualizando o período…</p>
        <div v-if="overviewError" class="finance-actions">
          <p class="finance-error" role="alert">{{ overviewError }}</p>
          <button type="button" class="finance-secondary" :disabled="overviewLoading" @click="loadOverview">Tentar novamente</button>
        </div>
        <FinanceOverview :accounts="accounts" :categories="categories" :month="overview" :theme="theme"
          @accounts="emit('navigate', 'accounts')" @ledger="openLedger()" @category="openCategory" />
      </template>
      <FinanceLedger v-show="view === 'ledger'" :accounts="accounts" :categories="categories" :page="page" :disabled="busy"
        :filter="filter" :more="more" :save="saveMovement" :reverse="reverse" :transfer="transfer"
        :feedback="error" :action-request="view === 'ledger' ? actionIntent : 0" :active-filters="appliedFilters"
        @action-handled="acknowledgeAction" @accounts="emit('navigate', 'accounts')" />
      <FinanceAccounts v-show="view === 'accounts'" :accounts="accounts" :disabled="busy" :create="createAccount"
        :archive="archiveAccount" :reconcile="reconcile" @extract="(accountId) => openLedger({ accountId })" />
      <FinanceCategories v-show="view === 'categories'" :categories="categories" :disabled="busy" :create="createCategory" :update="updateCategory" />
      <CardsPanel v-if="cardsOpened" v-show="view === 'cards'" :active="view === 'cards'"
        :household-id="householdId" :accounts="accounts"
        @changed="cardsChanged = true" @session-expired="emit('sessionExpired')" />
    </template>
  </section>
</template>

<style src="./finance.css"></style>
