<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue';
import StudioIcon from '../../shared/StudioIcon.vue';
import { createCardsClient, type Card, type InvoiceSummary } from '../cards/cards-client';
import FinanceAccounts from './FinanceAccounts.vue';
import FinanceCategories from './FinanceCategories.vue';
import FinanceLedger from './FinanceLedger.vue';
import FinanceOverview from './FinanceOverview.vue';
import StudioModules from './StudioModules.vue';
import { currentMonth, loadMonthlyMovements, monthRange, type MonthOverview, type StudioHistoryMonth } from './overview';
import { createFinanceClient, FinanceError, type Account, type Category, type MovementFields, type MovementFilters, type MovementPage } from './finance-client';

const CardsPanel = defineAsyncComponent(() => import('../cards/CardsPanel.vue'));
type FinanceView = 'overview' | 'ledger' | 'accounts' | 'cards' | 'categories' | 'planning' | 'acquisitions' | 'imports';
const props = defineProps<{
  householdId: string; view: FinanceView | null; actionRequest: number; theme: 'light' | 'dark';
  period?: string; hidden?: boolean; studio?: boolean;
}>();
const emit = defineEmits<{ sessionExpired: []; navigate: [view: FinanceView]; 'toggle-privacy': [] }>();
const api = createFinanceClient(props.householdId, fetch, import.meta.env.VITE_API_BASE_URL);
const cardsApi = createCardsClient(props.householdId, fetch, import.meta.env.VITE_API_BASE_URL);
const views = {
  overview: { name: 'Visão geral', description: '' },
  ledger: { name: 'Movimentações', description: 'Histórico financeiro familiar.' },
  accounts: { name: 'Contas', description: 'Saldos e referências de cada conta.' },
  cards: { name: 'Cartões', description: 'Compras, parcelas e faturas.' },
  categories: { name: 'Categorias', description: 'Categorias de receita e de despesa.' },
  planning: { name: 'Planejamento', description: '' },
  acquisitions: { name: 'Aquisições', description: '' },
  imports: { name: 'Importações', description: '' },
};
const heading = computed(() => views[props.view ?? 'overview']);
const moduleView = computed(() => /^(cards|planning|acquisitions|imports)$/.test(props.view ?? '')
  ? props.view as 'cards' | 'planning' | 'acquisitions' | 'imports' : null);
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
const invoiceRequest = ref(0);

function openInvoices() {
  invoiceRequest.value += 1;
  emit('navigate', 'cards');
}
const movementsChanged = ref(false);
const notice = ref('');
const error = ref('');
const lastConflict = ref(false);
const actionIntent = ref(0);
let actionSequence = 0;
const latestMonth = currentMonth();
const month = computed(() => props.period ?? latestMonth);
const selectionRange = () => {
  const range = monthRange(month.value);
  return range ? { from: range.from, to: range.to } : {};
};
let ledgerPeriod = month.value;
const appliedFilters = ref<MovementFilters>(props.studio ? selectionRange() : {});
const overview = ref<MonthOverview | null>(null);
const history = ref<StudioHistoryMonth[]>([]);
const primaryCard = ref<Card | null>(null);
const invoices = ref<InvoiceSummary[]>([]);
const cardsLoading = ref(false);
const cardError = ref('');
const currentCard = computed(() => {
  if (!primaryCard.value) return null;
  const matching = invoices.value.filter(({ dueOn }) => dueOn.startsWith(`${month.value}-`));
  return { name: primaryCard.value.name, invoiceCents: matching.length
    ? matching.reduce((total, item) => total + BigInt(item.outstandingCents), 0n).toString() : null };
});
const overviewLoading = ref(false);
const overviewError = ref('');
let overviewRequest: AbortController | undefined;
let cardsRequest: AbortController | undefined;
let disposed = false;
let accessRevision = 0;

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
    cardsRequest?.abort();
    overviewLoading.value = false;
    actionIntent.value = 0;
    accounts.value = [];
    categories.value = [];
    page.value = undefined;
    overview.value = null;
    history.value = [];
    primaryCard.value = null;
    invoices.value = [];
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
  if (disposed || !['overview', 'planning'].includes(props.view ?? '')) return;
  const range = monthRange(month.value);
  overview.value = null;
  history.value = [];
  overviewError.value = '';
  if (!range) {
    overviewError.value = 'Selecione um mês válido.';
    return;
  }
  const request = new AbortController();
  overviewRequest = request;
  overviewLoading.value = true;
  const older = precedingMonths(range.from).map(async (period): Promise<StudioHistoryMonth> => {
    const interval = monthRange(period)!;
    try {
      const result = await api.movements({ from: interval.from, to: interval.to, status: 'posted' }, request.signal);
      return { period, ...result.totals };
    } catch (failure) {
      if (!disposed && !request.signal.aborted && failure instanceof FinanceError && [401, 403, 404].includes(failure.status)) {
        displayError(failure);
      }
      return { period, expenseCents: null, incomeCents: null };
    }
  });
  void Promise.all(older).then((rows) => {
    if (!disposed && !request.signal.aborted) history.value = rows;
  });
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

function precedingMonths(from: string) {
  const date = new Date(`${from}T00:00:00Z`);
  return Array.from({ length: 5 }, () => {
    date.setUTCMonth(date.getUTCMonth() - 1);
    return date.toISOString().slice(0, 7);
  }).filter((period) => monthRange(period)).reverse();
}

async function loadCardSummary() {
  cardsRequest?.abort();
  cardsLoading.value = false;
  if (!props.studio || disposed || (props.view !== 'overview' && props.view !== 'cards')) return;
  const request = new AbortController();
  cardsRequest = request;
  cardsLoading.value = true;
  cardError.value = '';
  try {
    const card = (await cardsApi.cards(undefined, request.signal)).items[0] ?? null;
    const result: InvoiceSummary[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    if (card) do {
      const page = await cardsApi.invoices(card.id, cursor, request.signal);
      result.push(...page.items);
      cursor = page.nextCursor ?? undefined;
      if (cursor && seen.has(cursor)) throw new Error('Paginação de faturas indisponível.');
      if (cursor) seen.add(cursor);
    } while (cursor);
    if (request.signal.aborted || disposed) return;
    primaryCard.value = card;
    invoices.value = result;
  } catch (failure) {
    if (request.signal.aborted || disposed) return;
    primaryCard.value = null;
    invoices.value = [];
    cardError.value = 'Não foi possível carregar o resumo de faturas.';
    if (failure instanceof FinanceError && [401, 403].includes(failure.status)) displayError(failure);
  } finally {
    if (cardsRequest === request) cardsLoading.value = false;
  }
}

watch([() => props.view, month], loadOverview);
watch(() => props.view, loadCardSummary);
watch([month, () => props.view, busy], ([period, view, loading]) => {
  if (view !== 'ledger' || loading || ledgerPeriod === period) return;
  ledgerPeriod = period;
  void filter({ ...appliedFilters.value, ...selectionRange() });
});
watch(() => props.view, (view) => {
  if (view === 'cards') cardsOpened.value = true;
});
watch([() => props.view, busy, movementsChanged], ([view, loading, changed]) => {
  if (!view || view === 'cards' || loading || !changed) return;
  movementsChanged.value = false;
  // AC-05/10/11: a confirmação de um lote ou a conciliação de fatura pode mudar o extrato exibido.
  void reload().then(() => {
    if (props.view === 'overview' || props.view === 'planning') void loadOverview();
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
  const period = month.value;
  if (await filter({ ...selectionRange(), ...filters }) && props.view === previousView && month.value === period) {
    ledgerPeriod = period;
    emit('navigate', 'ledger');
  }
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
  void loadCardSummary();
});
onUnmounted(() => {
  disposed = true;
  overviewRequest?.abort();
  cardsRequest?.abort();
  api.clear();
  cardsApi.clear();
});
</script>

<template>
  <section :class="studio ? 'studio-finance' : 'finance-panel'" :aria-labelledby="headingId" :aria-busy="busy">
    <template v-if="headingId === 'finance-heading' && (!studio || view !== 'overview' || !page)">
      <h1 v-if="studio" id="finance-heading" tabindex="-1">{{ heading.name }}</h1>
      <h2 v-else id="finance-heading">{{ heading.name }}</h2>
      <small v-if="!moduleView && heading.description">{{ heading.description }}</small>
    </template>
    <p v-if="busy" class="finance-muted" role="status">Atualizando movimentações…</p>
    <p v-if="notice" class="finance-notice" role="status">{{ notice }}</p>
    <p v-if="error" class="finance-error" role="alert">{{ error }}</p>
    <button v-if="error && (!page || lastConflict)" type="button" class="finance-secondary" :disabled="busy" @click="reload">
      Atualizar dados
    </button>

    <template v-if="view === 'overview' || view === 'planning'">
      <p v-if="overviewLoading" class="muted" role="status">Atualizando o período…</p>
      <div v-if="overviewError" class="row studio-feedback">
        <p class="red" role="alert">{{ overviewError }}</p>
        <button type="button" class="pill" :disabled="overviewLoading" @click="loadOverview">Tentar novamente</button>
      </div>
    </template>
    <div v-if="(view === 'overview' || view === 'cards') && cardError" class="row studio-feedback">
      <p class="red" role="alert">{{ cardError }}</p>
      <button type="button" class="pill" @click="loadCardSummary">Atualizar resumo</button>
    </div>
    <FinanceOverview v-if="view === 'overview' && page" :accounts="accounts" :categories="categories" :month="overview"
      :theme="theme" :period="month" :history="history" :card="currentCard" :hidden="hidden"
      @accounts="emit('navigate', 'accounts')" @ledger="openLedger()" @category="openCategory"
      @add="newMovement" @toggle-privacy="emit('toggle-privacy')"
      @navigate="(target) => target === 'transactions' ? openLedger() : emit('navigate', target)" />
    <StudioModules v-if="studio && moduleView" :view="moduleView" :period="month" :hidden="hidden ?? false"
      :month="overview" :history="history" :categories="categories" :card="primaryCard" :invoices="invoices" :loading="cardsLoading"
      :household-id="householdId" :accounts="accounts" @import-confirmed="movementsChanged = true"
      @navigate="emit('navigate', $event)" @open-invoices="openInvoices" @session-expired="emit('sessionExpired')" />
    <div v-if="page" v-show="view === 'ledger' || view === 'accounts' || view === 'categories' || view === 'cards'"
      class="finance-panel studio-panel-space">
      <FinanceLedger v-show="view === 'ledger'" :accounts="accounts" :categories="categories" :page="page" :disabled="busy"
        :filter="filter" :more="more" :save="saveMovement" :reverse="reverse" :transfer="transfer" :period="month"
        :feedback="error" :action-request="view === 'ledger' ? actionIntent : 0" :active-filters="appliedFilters"
        @action-handled="acknowledgeAction" @accounts="emit('navigate', 'accounts')" />
      <FinanceAccounts v-show="view === 'accounts'" :accounts="accounts" :disabled="busy" :create="createAccount"
        :archive="archiveAccount" :reconcile="reconcile" @extract="(accountId) => openLedger({ accountId })" />
      <FinanceCategories v-show="view === 'categories'" :categories="categories" :disabled="busy" :create="createCategory" :update="updateCategory" />
      <CardsPanel v-if="cardsOpened" v-show="view === 'cards'" :active="view === 'cards'" :invoice-request="invoiceRequest"
        :household-id="householdId" :accounts="accounts"
        @changed="movementsChanged = true; loadCardSummary()" @session-expired="emit('sessionExpired')" />
    </div>
  </section>
</template>

<style src="./finance.css"></style>
