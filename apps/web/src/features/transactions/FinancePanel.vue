<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import FinanceAccounts from './FinanceAccounts.vue';
import FinanceCategories from './FinanceCategories.vue';
import FinanceLedger from './FinanceLedger.vue';
import { createFinanceClient, FinanceError, type Account, type Category, type MovementFields, type MovementFilters, type MovementPage } from './finance-client';

const props = defineProps<{ householdId: string }>();
const emit = defineEmits<{ sessionExpired: [] }>();
const api = createFinanceClient(props.householdId, fetch, import.meta.env.VITE_API_BASE_URL);
const views = { ledger: 'Extrato', accounts: 'Contas', categories: 'Categorias' } as const;
const view = ref<keyof typeof views>('ledger');
const accounts = ref<Account[]>([]);
const categories = ref<Category[]>([]);
const page = ref<MovementPage>();
const busy = ref(false);
const notice = ref('');
const error = ref('');
const lastConflict = ref(false);
let appliedFilters: MovementFilters = {};
let disposed = false;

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
    accounts.value = [];
    categories.value = [];
    page.value = undefined;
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
  const [accountResult, categoryResult, movementResult] = await Promise.all([
    api.accounts(), api.categories(), api.movements(appliedFilters),
  ]);
  if (disposed) return;
  accounts.value = accountResult.accounts;
  categories.value = categoryResult.categories;
  page.value = movementResult;
}

function reload() {
  return task(async () => {
    await refresh();
    if (!accounts.value.length) view.value = 'accounts';
  });
}

async function save<T>(operation: () => Promise<T>, success: (result: T) => string) {
  return await task(async () => {
    const result = await operation();
    if (disposed) return;
    notice.value = success(result);
    // A gravação pode ter sido concluída mesmo que a leitura seguinte falhe.
    try { await refresh(); } catch (failure) { displayError(failure); }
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
    const result = await api.movements(input);
    if (disposed) return;
    appliedFilters = input;
    page.value = result;
    return true;
  }));
}

async function more() {
  return Boolean(await task(async () => {
    const current = page.value;
    if (!current?.nextCursor) return;
    const next = await api.movements({ ...appliedFilters, cursor: current.nextCursor });
    if (disposed) return;
    page.value = { ...next, movements: [...current.movements, ...next.movements] };
    return true;
  }));
}

onMounted(reload);
onUnmounted(() => {
  disposed = true;
  api.clear();
});
</script>

<template>
  <section class="finance-panel" aria-labelledby="finance-heading" :aria-busy="busy">
    <header class="finance-header">
      <h2 id="finance-heading">Movimentações</h2>
      <nav v-if="page" class="finance-view" aria-label="Seções de movimentações">
        <button v-for="(label, key) in views" :key="key" type="button" :aria-pressed="view === key"
          :disabled="busy" @click="view = key">{{ label }}</button>
      </nav>
    </header>
    <p v-if="busy" class="finance-muted" role="status">Atualizando movimentações…</p>
    <p v-if="notice" class="finance-notice" role="status">{{ notice }}</p>
    <p v-if="error" class="finance-error" role="alert">{{ error }}</p>
    <button v-if="error && (!page || lastConflict)" type="button" class="finance-secondary" :disabled="busy" @click="reload">
      Atualizar dados
    </button>

    <template v-if="page">
      <FinanceLedger v-show="view === 'ledger'" :accounts="accounts" :categories="categories" :page="page" :disabled="busy"
        :filter="filter" :more="more" :save="saveMovement" :reverse="reverse" :transfer="transfer" />
      <FinanceAccounts v-show="view === 'accounts'" :accounts="accounts" :disabled="busy" :create="createAccount"
        :archive="archiveAccount" :reconcile="reconcile" />
      <FinanceCategories v-show="view === 'categories'" :categories="categories" :disabled="busy" :create="createCategory" :update="updateCategory" />
    </template>
  </section>
</template>

<style src="./finance.css"></style>
