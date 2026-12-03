<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue';
import { PhArrowCircleDownLeft, PhArrowCircleUpRight, PhArrowsLeftRight, PhCalendarBlank, PhCreditCard,
  PhDotsThree, PhListBullets, PhSlidersHorizontal, PhX } from '@phosphor-icons/vue';
import type { Account, Category, Direction, ManualKind, Movement, MovementFields, MovementFilters, MovementPage } from './finance-client';
import { centsInput, parseCents } from './money';
import { useStudioMoney } from '../../shared/studio-privacy';
import StudioIcon from '../../shared/StudioIcon.vue';
import { cardPaymentParts } from './overview';
import './finance-management.css';

const formatCents = useStudioMoney();
const props = defineProps<{
  accounts: Account[];
  categories: Category[];
  page: MovementPage;
  disabled: boolean;
  period?: string;
  actionRequest?: number;
  feedback?: string;
  activeFilters?: MovementFilters;
  filter: (input: MovementFilters) => Promise<boolean>;
  more: () => Promise<boolean>;
  save: (input: MovementFields, correction?: { id: string; version: number }) => Promise<boolean>;
  reverse: (id: string, version: number, reason: string) => Promise<boolean>;
  transfer: (input: {
    fromAccountId: string; toAccountId: string; date: string; amountCents: string; description: string;
    fee?: { amountCents: string; categoryId?: string };
  }) => Promise<boolean>;
}>();
const emit = defineEmits<{ accounts: []; actionHandled: [request: number] }>();

const movementLabels = { income: 'Receita', expense: 'Despesa', adjustment: 'Ajuste', transfer: 'Transferência', fee: 'Tarifa' };
const filterFields = ({ from = '', to = '', accountId = '', categoryId = '', status = '', q = '' }: MovementFilters = {}) =>
  ({ from, to, accountId, categoryId, status, q });
const emptyMovement = () => ({ accountId: '', categoryId: '', kind: 'expense' as ManualKind, direction: 'out' as Direction, date: '', description: '', amount: '', note: '' });
const emptyTransfer = () => ({ fromAccountId: '', toAccountId: '', date: '', description: '', amount: '', fee: '', feeCategory: '' });
const filterDraft = reactive(filterFields(props.activeFilters));
const movement = reactive(emptyMovement());
const transferDraft = reactive(emptyTransfer());
const correcting = ref<{ id: string; version: number; accountId: string; categoryId: string | null }>();
const reversing = ref<Movement>();
const reversalReason = ref('');
type Action = 'choose' | 'movement' | 'transfer' | 'reverse';
const action = ref<Action>('choose');
const actionDialog = ref<HTMLDialogElement>();
const actionTitle = computed(() => ({
  choose: 'Novo lançamento', movement: correcting.value ? 'Corrigir lançamento' : movementLabels[movement.kind],
  transfer: 'Transferir entre contas', reverse: 'Estornar lançamento',
})[action.value]);
const movementDescription = ref<HTMLInputElement>();
const reasonInput = ref<HTMLInputElement>();
const formError = ref({ filter: '', movement: '', transfer: '', reversal: '' });
const requestFailed = ref(false);

const activeAccounts = computed(() => props.accounts.filter((item) => !item.archivedAt));
const openAccounts = computed(() => props.accounts.filter((item) => !item.archivedAt || item.id === correcting.value?.accountId));
const entryCategories = computed(() => props.categories.filter((item) =>
  item.kind === movement.kind && (item.active || item.id === correcting.value?.categoryId)));
const feeCategories = computed(() => props.categories.filter((item) => item.active && item.kind === 'expense'));
const accountNames = computed(() => new Map(props.accounts.map(({ id, name }) => [id, name])));
const categoryNames = computed(() => new Map(props.categories.map(({ id, name }) => [id, name])));
const dateLabel = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: 'short', timeZone: 'UTC' });
const groups = computed(() => {
  const grouped = new Map<string, Movement[]>();
  for (const item of props.page.movements) {
    if (flowFilter.value === 'Receitas' && item.kind !== 'income') continue;
    if (flowFilter.value === 'Despesas' && item.kind !== 'expense' && item.kind !== 'fee') continue;
    const group = grouped.get(item.date) ?? [];
    group.push(item);
    grouped.set(item.date, group);
  }
  return grouped;
});
const flowOptions = ['Todos', 'Receitas', 'Despesas'] as const;
const flowFilter = ref<typeof flowOptions[number]>('Todos');
const filtersOpen = ref(false);

function entryDate() {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  return props.period && props.period !== today.slice(0, 7) ? `${props.period}-01` : today;
}

async function openAction(next: Action) {
  action.value = next;
  requestFailed.value = false;
  await nextTick();
  const dialog = actionDialog.value;
  if (dialog && !dialog.open) dialog.showModal();
  if (next === 'movement') movementDescription.value?.focus();
  if (next === 'reverse') reasonInput.value?.focus();
}

function closeAction() {
  actionDialog.value?.close();
}

function clearAction() {
  clearCorrection();
  Object.assign(transferDraft, emptyTransfer());
  reversing.value = undefined;
  reversalReason.value = '';
  formError.value.transfer = '';
  formError.value.reversal = '';
  requestFailed.value = false;
  action.value = 'choose';
}

watch(() => props.actionRequest, (request) => {
  if (request) {
    emit('actionHandled', request);
    void openAction('choose');
  }
}, { immediate: true, flush: 'post' });

watch(() => props.activeFilters, (filters) => Object.assign(filterDraft, filterFields(filters)));

function startMovement(kind: ManualKind) {
  clearCorrection();
  movement.kind = kind;
  movement.date = entryDate();
  if (activeAccounts.value.length === 1) movement.accountId = activeAccounts.value[0]?.id ?? '';
  void openAction('movement');
}

function startTransfer() {
  Object.assign(transferDraft, emptyTransfer());
  transferDraft.date = entryDate();
  void openAction('transfer');
}

async function applyFilters() {
  const { from, to } = filterDraft;
  formError.value.filter = '';
  if (from && to && from > to) {
    formError.value.filter = 'A data inicial deve ser anterior ou igual à data final.';
    return;
  }
  await props.filter({ ...filterDraft, q: filterDraft.q.trim() });
}

async function clearFilters() {
  Object.assign(filterDraft, filterFields());
  await applyFilters();
}

function clearCorrection() {
  correcting.value = undefined;
  formError.value.movement = '';
  Object.assign(movement, emptyMovement());
}

function closeRowMenu(event: Event) {
  const details = (event.currentTarget as HTMLElement).closest('details');
  details?.removeAttribute('open');
  details?.querySelector('summary')?.focus();
}

function dismissRowMenu(event: FocusEvent) {
  const details = event.currentTarget as HTMLDetailsElement;
  if (!details.contains(event.relatedTarget as Node | null)) details.open = false;
}

async function selectCorrection(item: Movement, event: Event) {
  if (item.kind === 'transfer' || item.kind === 'fee') return;
  closeRowMenu(event);
  Object.assign(movement, {
    accountId: item.accountId, categoryId: item.categoryId ?? '', kind: item.kind, direction: item.direction,
    date: item.date, description: item.description, amount: centsInput(item.amountCents), note: item.note ?? '',
  });
  correcting.value = { id: item.id, version: item.version, accountId: item.accountId, categoryId: item.categoryId };
  formError.value.movement = '';
  await openAction('movement');
}

async function saveMovement() {
  formError.value.movement = '';
  requestFailed.value = false;
  const { kind, accountId, date, categoryId } = movement;
  const amountCents = parseCents(movement.amount);
  const description = movement.description.trim();
  const note = movement.note.trim();
  if (!accountId || !description || !date || amountCents === null || BigInt(amountCents) <= 0n) {
    formError.value.movement = 'Informe a conta, a descrição, a data e um valor maior que zero.';
    return;
  }
  if (kind === 'adjustment' && !note) {
    formError.value.movement = 'Informe o motivo do ajuste de saldo.';
    return;
  }
  if (!openAccounts.value.some((item) => item.id === accountId) ||
    (categoryId && kind !== 'adjustment' && !entryCategories.value.some((item) => item.id === categoryId))) {
    formError.value.movement = 'Confira a conta e a categoria do lançamento.';
    return;
  }
  const direction = kind === 'adjustment' ? movement.direction : kind === 'income' ? 'in' : 'out';
  if (await props.save({
    kind, direction, accountId, date, description, amountCents, note: note || undefined,
    categoryId: kind === 'adjustment' ? undefined : categoryId || undefined,
  }, correcting.value)) closeAction();
  else requestFailed.value = true;
}

async function saveTransfer() {
  formError.value.transfer = '';
  requestFailed.value = false;
  const { fromAccountId, toAccountId, date } = transferDraft;
  const amountCents = parseCents(transferDraft.amount);
  const feeCents = parseCents(transferDraft.fee);
  const description = transferDraft.description.trim();
  if (!fromAccountId || !toAccountId || fromAccountId === toAccountId || !date || !description || amountCents === null || BigInt(amountCents) <= 0n) {
    formError.value.transfer = 'Selecione duas contas diferentes e informe a descrição, a data e um valor maior que zero.';
    return;
  }
  if (transferDraft.fee.trim() && (feeCents === null || BigInt(feeCents) <= 0n)) {
    formError.value.transfer = 'Quando houver tarifa, informe um valor maior que zero.';
    return;
  }
  if (await props.transfer({
    fromAccountId, toAccountId, date, amountCents, description,
    fee: feeCents === null ? undefined : { amountCents: feeCents, categoryId: transferDraft.feeCategory || undefined },
  })) closeAction();
  else requestFailed.value = true;
}

async function selectReversal(item: Movement, event: Event) {
  closeRowMenu(event);
  reversing.value = item;
  reversalReason.value = '';
  formError.value.reversal = '';
  await openAction('reverse');
}

async function confirmReversal() {
  const item = reversing.value;
  const reason = reversalReason.value.trim();
  if (!item || !reason) {
    formError.value.reversal = 'Informe o motivo do estorno.';
    return;
  }
  formError.value.reversal = '';
  requestFailed.value = false;
  if (await props.reverse(item.id, item.version, reason)) closeAction();
  else requestFailed.value = true;
}
</script>

<template>
  <section class="finance-section finance-ledger" aria-label="Extrato">
    <div class="managed-ledger-summary">
      <dl class="grid2 studio-ledger-totals" aria-label="Totais realizados conforme os filtros">
        <div class="card"><dt class="between"><small>Entradas</small><span class="green"><StudioIcon name="down" /></span></dt>
          <dd class="metric green">{{ formatCents(page.totals.incomeCents) }}</dd><small>Receitas realizadas</small></div>
        <div class="card"><dt class="between"><small>Saídas</small><span class="red"><StudioIcon name="up" /></span></dt>
          <dd class="metric red">{{ formatCents(page.totals.expenseCents) }}</dd><small>Despesas realizadas</small></div>
      </dl>
      <div class="quick" aria-label="Filtrar por tipo nos lançamentos carregados">
        <button v-for="option in flowOptions" :key="option" class="pill" type="button"
          :class="{ 'finance-secondary': flowFilter !== option }" :aria-pressed="flowFilter === option"
          @click="flowFilter = option">{{ option }}</button>
        <button class="pill finance-secondary" type="button" :disabled="disabled" @click="openAction('choose')"><StudioIcon name="plus" /> Lançamento</button>
      </div>
    </div>

    <div class="finance-surface finance-list-surface managed-ledger-surface">
      <button type="button" class="finance-secondary ledger-filter-toggle" :aria-expanded="filtersOpen"
        aria-controls="ledger-filters" @click="filtersOpen = !filtersOpen">
        <PhSlidersHorizontal aria-hidden="true" /> {{ filtersOpen ? 'Ocultar filtros' : 'Filtrar extrato' }}
      </button>
      <form id="ledger-filters" class="finance-form managed-ledger-filter" :class="{ 'ledger-filters-open': filtersOpen }"
        aria-label="Filtrar extrato" @submit.prevent="applyFilters">
        <fieldset :disabled="disabled">
          <div class="managed-filter-fields">
            <label>Pesquisar<input v-model="filterDraft.q" type="search" maxlength="120" placeholder="Descrição ou observação"></label>
            <label>Conta<select v-model="filterDraft.accountId">
              <option value="">Todas as contas</option>
              <option v-for="item in accounts" :key="item.id" :value="item.id">{{ item.name }}</option>
            </select></label>
            <label>Categoria<select v-model="filterDraft.categoryId">
              <option value="">Todas as categorias</option>
              <option v-for="item in categories" :key="item.id" :value="item.id">{{ item.name }}</option>
            </select></label>
            <label>Situação<select v-model="filterDraft.status">
              <option value="">Todas as situações</option><option value="posted">Efetivados</option><option value="reversed">Estornados</option>
            </select></label>
            <label>Data inicial<input v-model="filterDraft.from" type="date"></label>
            <label>Data final<input v-model="filterDraft.to" type="date"></label>
          </div>
          <p v-if="formError.filter" class="finance-error" role="alert">{{ formError.filter }}</p>
          <div class="finance-actions managed-filter-actions">
            <button type="submit"><PhSlidersHorizontal :size="16" aria-hidden="true" /> Aplicar filtros</button>
            <button class="finance-secondary" type="button" @click="clearFilters">Limpar filtros</button>
          </div>
        </fieldset>
      </form>

      <div v-if="!groups.size" class="finance-empty">
        <PhListBullets :size="30" aria-hidden="true" />
        <strong>Nenhum lançamento neste extrato</strong>
        <p v-if="!accounts.length">Cadastre uma conta para começar.</p>
        <p v-else-if="page.nextCursor && flowFilter !== 'Todos'">Carregue mais lançamentos para consultar outros registros.</p>
        <p v-else>Os lançamentos que correspondem ao filtro aparecem aqui.</p>
        <button v-if="!accounts.length" class="finance-secondary" type="button" @click="emit('accounts')">Cadastrar conta</button>
      </div>
      <div v-else class="finance-movement-list">
        <section v-for="[date, items] in groups" :key="date" class="finance-date-group" :aria-label="dateLabel.format(new Date(date + 'T00:00:00Z'))">
          <div class="finance-date"><PhCalendarBlank :size="15" aria-hidden="true" /><time :datetime="date">{{ dateLabel.format(new Date(date + 'T00:00:00Z')) }}</time></div>
          <ul class="finance-list">
            <li v-for="item in items" :key="item.id" class="finance-movement" :data-reversed="item.status === 'reversed'">
              <span class="finance-movement-icon" :data-kind="item.kind" aria-hidden="true">
                <PhCreditCard v-if="item.cardInvoiceId" :size="19" />
                <PhArrowsLeftRight v-else-if="item.kind === 'transfer' || item.kind === 'adjustment'" :size="19" />
                <PhArrowCircleDownLeft v-else-if="item.direction === 'in'" :size="19" />
                <PhArrowCircleUpRight v-else :size="19" />
              </span>
              <div class="finance-movement-info">
                <strong>{{ item.description }}</strong>
                <small>{{ accountNames.get(item.accountId) ?? 'Conta indisponível' }} · {{ item.cardInvoiceId ? 'Pagamento de fatura' : item.categoryId && categoryNames.get(item.categoryId) || movementLabels[item.kind] }}
                  <template v-if="item.cardInvoiceId && item.categoryId && categoryNames.has(item.categoryId)"> · {{ categoryNames.get(item.categoryId) }}</template>
                </small>
                <small v-if="item.cardInvoiceId && item.status === 'reversed'">Vínculo histórico com fatura</small>
                <small v-else-if="item.cardInvoiceId && !item.cardPayment">Composição indisponível</small>
                <small v-if="item.note">{{ item.note }}</small>
              </div>
              <div class="finance-row-total" :data-direction="item.direction">
                <strong>{{ formatCents(item.direction === 'out' ? `-${item.amountCents}` : item.amountCents) }}</strong>
                <small v-if="item.status === 'reversed'">Estornado</small>
              </div>
              <details v-if="item.status === 'posted'" class="finance-row-menu" @focusout="dismissRowMenu"
                @keydown.escape.stop="closeRowMenu">
                <summary :aria-label="`Ações para ${item.description}`"><PhDotsThree :size="23" weight="bold" aria-hidden="true" /></summary>
                <div class="finance-menu-items">
                  <button v-if="item.kind !== 'transfer' && item.kind !== 'fee'" class="finance-secondary" type="button" :disabled="disabled"
                    :aria-label="`Corrigir ${item.description}`" @click="selectCorrection(item, $event)">Corrigir</button>
                  <button class="finance-secondary" type="button" :disabled="disabled"
                    :aria-label="`Estornar ${item.description}`" @click="selectReversal(item, $event)">Estornar</button>
                </div>
              </details>
              <dl v-if="item.cardInvoiceId && item.status === 'posted' && item.cardPayment"
                class="finance-card-composition" aria-label="Composição do pagamento">
                <template v-for="{ field, label } in cardPaymentParts" :key="field">
                  <div v-if="item.cardPayment[field] !== '0'">
                    <dt>{{ label }}</dt><dd>{{ formatCents(item.cardPayment[field]) }}</dd>
                  </div>
                </template>
              </dl>
            </li>
          </ul>
        </section>
      </div>
      <button v-if="page.nextCursor" class="finance-secondary finance-more" type="button" :disabled="disabled" @click="more">Mostrar mais lançamentos</button>
    </div>

    <dialog ref="actionDialog" class="finance-dialog" aria-labelledby="finance-action-title" @close="clearAction">
      <header class="finance-dialog-header">
        <h3 id="finance-action-title">{{ actionTitle }}</h3>
        <button class="finance-icon-button" type="button" aria-label="Fechar" @click="closeAction"><PhX :size="21" aria-hidden="true" /></button>
      </header>
      <p v-if="requestFailed" class="finance-error" role="alert">{{ feedback || 'Não foi possível concluir a ação. Tente novamente.' }}</p>
      <div v-if="action === 'choose'" class="finance-action-options">
        <template v-if="activeAccounts.length">
          <button type="button" :disabled="disabled" @click="startMovement('expense')"><PhArrowCircleUpRight :size="23" aria-hidden="true" /><span>Despesa</span></button>
          <button type="button" :disabled="disabled" @click="startMovement('income')"><PhArrowCircleDownLeft :size="23" aria-hidden="true" /><span>Receita</span></button>
          <button v-if="activeAccounts.length > 1" type="button" :disabled="disabled" @click="startTransfer"><PhArrowsLeftRight :size="23" aria-hidden="true" /><span>Transferência</span></button>
          <button type="button" :disabled="disabled" @click="startMovement('adjustment')"><PhSlidersHorizontal :size="23" aria-hidden="true" /><span>Ajuste de saldo</span></button>
        </template>
        <template v-else>
          <p>Cadastre ou reative uma conta para registrar um lançamento.</p>
          <button type="button" @click="closeAction(); emit('accounts')">Abrir contas</button>
        </template>
      </div>
      <form v-if="action === 'movement'" class="finance-form" @submit.prevent="saveMovement">
        <fieldset :disabled="disabled">
          <label>Tipo de lançamento<select v-model="movement.kind" @change="movement.categoryId = ''">
            <option value="expense">Despesa</option><option value="income">Receita</option><option value="adjustment">Ajuste de saldo</option>
          </select></label>
          <label v-if="movement.kind === 'adjustment'">Efeito no saldo<select v-model="movement.direction">
            <option value="in">Aumentar o saldo</option><option value="out">Diminuir o saldo</option>
          </select></label>
          <label>Conta<select v-model="movement.accountId" required>
            <option value="" disabled>Selecione uma conta</option>
            <option v-for="item in openAccounts" :key="item.id" :value="item.id">{{ item.name }}{{ item.archivedAt ? ' · Arquivada' : '' }}</option>
          </select></label>
          <label v-if="movement.kind !== 'adjustment'">Categoria<select v-model="movement.categoryId">
            <option value="">Sem categoria</option>
            <option v-for="item in entryCategories" :key="item.id" :value="item.id">{{ item.name }}{{ item.active ? '' : ' · Desativada' }}</option>
          </select></label>
          <label>Descrição<input v-model="movement.description" ref="movementDescription" maxlength="160" required></label>
          <label>Data<input v-model="movement.date" type="date" required></label>
          <label>Valor em R$<input v-model="movement.amount" inputmode="decimal" maxlength="28" required></label>
          <label>{{ movement.kind === 'adjustment' ? 'Motivo do ajuste' : 'Observação (opcional)' }}
            <textarea v-model="movement.note" maxlength="500" :required="movement.kind === 'adjustment'"></textarea>
          </label>
          <p v-if="formError.movement" class="finance-error" role="alert">{{ formError.movement }}</p>
          <div class="finance-actions">
            <button type="submit">{{ correcting ? 'Salvar correção' : 'Registrar lançamento' }}</button>
            <button class="finance-secondary" type="button" @click="closeAction">Cancelar</button>
          </div>
        </fieldset>
      </form>
      <form v-else-if="action === 'transfer'" class="finance-form" @submit.prevent="saveTransfer">
        <fieldset :disabled="disabled">
          <label>Conta de origem<select v-model="transferDraft.fromAccountId" required>
            <option value="" disabled>Selecione a origem</option>
            <option v-for="item in activeAccounts" :key="item.id" :value="item.id">{{ item.name }}</option>
          </select></label>
          <label>Conta de destino<select v-model="transferDraft.toAccountId" required>
            <option value="" disabled>Selecione o destino</option>
            <option v-for="item in activeAccounts" :key="item.id" :value="item.id" :disabled="item.id === transferDraft.fromAccountId">{{ item.name }}</option>
          </select></label>
          <label>Descrição da transferência<input v-model="transferDraft.description" maxlength="160" required></label>
          <label>Data da transferência<input v-model="transferDraft.date" type="date" required></label>
          <label>Valor da transferência em R$<input v-model="transferDraft.amount" inputmode="decimal" maxlength="28" required></label>
          <label>Tarifa em R$ (opcional)<input v-model="transferDraft.fee" inputmode="decimal" maxlength="28"></label>
          <label v-if="transferDraft.fee.trim()">Categoria da tarifa<select v-model="transferDraft.feeCategory">
            <option value="">Sem categoria</option>
            <option v-for="item in feeCategories" :key="item.id" :value="item.id">{{ item.name }}</option>
          </select></label>
          <p v-if="formError.transfer" class="finance-error" role="alert">{{ formError.transfer }}</p>
          <button type="submit">Registrar transferência</button>
        </fieldset>
      </form>
      <form v-else-if="reversing" class="finance-form" aria-label="Confirmar estorno" @submit.prevent="confirmReversal">
      <fieldset :disabled="disabled">
        <legend>Estornar {{ reversing.description }}</legend>
        <p v-if="reversing.kind === 'transfer' || reversing.kind === 'fee'">
          O estorno afeta as duas contas e também a tarifa, quando houver.
        </p>
        <p v-else-if="reversing.cardInvoiceId">O estorno retira o valor dos saldos e totais, recalcula o saldo em aberto da fatura e preserva o vínculo no histórico.</p>
        <p v-else>O lançamento ficará no extrato como estornado e deixará de compor os saldos e totais.</p>
        <label>Motivo do estorno<input ref="reasonInput" v-model="reversalReason" maxlength="500" required></label>
        <p v-if="formError.reversal" class="finance-error" role="alert">{{ formError.reversal }}</p>
        <div class="finance-actions">
          <button type="submit">Confirmar estorno</button>
          <button class="finance-secondary" type="button" @click="closeAction">Cancelar</button>
        </div>
      </fieldset>
    </form>
    </dialog>
  </section>
</template>
