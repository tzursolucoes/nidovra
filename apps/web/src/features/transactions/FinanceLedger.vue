<script setup lang="ts">
import { computed, nextTick, reactive, ref } from 'vue';
import type { Account, Category, Direction, ManualKind, Movement, MovementFields, MovementFilters, MovementPage } from './finance-client';
import { centsInput, formatCents, parseCents } from './money';

const props = defineProps<{
  accounts: Account[];
  categories: Category[];
  page: MovementPage;
  disabled: boolean;
  filter: (input: MovementFilters) => Promise<boolean>;
  more: () => Promise<boolean>;
  save: (input: MovementFields, correction?: { id: string; version: number }) => Promise<boolean>;
  reverse: (id: string, version: number, reason: string) => Promise<boolean>;
  transfer: (input: {
    fromAccountId: string; toAccountId: string; date: string; amountCents: string; description: string;
    fee?: { amountCents: string; categoryId?: string };
  }) => Promise<boolean>;
}>();

const movementLabels = { income: 'Receita', expense: 'Despesa', adjustment: 'Ajuste', transfer: 'Transferência', fee: 'Tarifa' };
const emptyFilters = () => ({ from: '', to: '', accountId: '', categoryId: '', status: '', q: '' });
const emptyMovement = () => ({ accountId: '', categoryId: '', kind: 'expense' as ManualKind, direction: 'out' as Direction, date: '', description: '', amount: '', note: '' });
const emptyTransfer = () => ({ fromAccountId: '', toAccountId: '', date: '', description: '', amount: '', fee: '', feeCategory: '' });
const filterDraft = reactive(emptyFilters());
const movement = reactive(emptyMovement());
const transferDraft = reactive(emptyTransfer());
const correcting = ref<{ id: string; version: number; accountId: string; categoryId: string | null }>();
const reversing = ref<Movement>();
const reversalReason = ref('');
const entryDetails = ref<HTMLDetailsElement>();
const movementDescription = ref<HTMLInputElement>();
const reasonInput = ref<HTMLInputElement>();
const formError = ref({ filter: '', movement: '', transfer: '', reversal: '' });

const activeAccounts = computed(() => props.accounts.filter((item) => !item.archivedAt));
const openAccounts = computed(() => props.accounts.filter((item) => !item.archivedAt || item.id === correcting.value?.accountId));
const entryCategories = computed(() => props.categories.filter((item) =>
  item.kind === movement.kind && (item.active || item.id === correcting.value?.categoryId)));
const feeCategories = computed(() => props.categories.filter((item) => item.active && item.kind === 'expense'));
const accountNames = computed(() => new Map(props.accounts.map(({ id, name }) => [id, name])));
const categoryNames = computed(() => new Map(props.categories.map(({ id, name }) => [id, name])));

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
  Object.assign(filterDraft, emptyFilters());
  await applyFilters();
}

function clearCorrection() {
  correcting.value = undefined;
  formError.value.movement = '';
  Object.assign(movement, emptyMovement());
}

async function selectCorrection(item: Movement) {
  if (item.kind === 'transfer' || item.kind === 'fee') return;
  Object.assign(movement, {
    accountId: item.accountId, categoryId: item.categoryId ?? '', kind: item.kind, direction: item.direction,
    date: item.date, description: item.description, amount: centsInput(item.amountCents), note: item.note ?? '',
  });
  correcting.value = { id: item.id, version: item.version, accountId: item.accountId, categoryId: item.categoryId };
  formError.value.movement = '';
  await nextTick();
  if (entryDetails.value) entryDetails.value.open = true;
  movementDescription.value?.focus();
}

async function saveMovement() {
  formError.value.movement = '';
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
  }, correcting.value)) clearCorrection();
}

async function saveTransfer() {
  formError.value.transfer = '';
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
  })) Object.assign(transferDraft, emptyTransfer());
}

async function selectReversal(item: Movement) {
  reversing.value = item;
  reversalReason.value = '';
  formError.value.reversal = '';
  await nextTick();
  reasonInput.value?.focus();
}

async function confirmReversal() {
  const item = reversing.value;
  const reason = reversalReason.value.trim();
  if (!item || !reason) {
    formError.value.reversal = 'Informe o motivo do estorno.';
    return;
  }
  formError.value.reversal = '';
  if (await props.reverse(item.id, item.version, reason)) reversing.value = undefined;
}
</script>

<template>
  <section class="finance-section" aria-labelledby="finance-ledger-heading">
    <h3 id="finance-ledger-heading">Extrato</h3>
    <p v-if="!activeAccounts.length" class="finance-muted">Cadastre ou reative uma conta para fazer novos lançamentos.</p>

    <div class="finance-pair">
      <details v-if="activeAccounts.length || correcting" ref="entryDetails" class="finance-box">
        <summary>{{ correcting ? 'Corrigir lançamento' : 'Novo lançamento' }}</summary>
        <form class="finance-form" @submit.prevent="saveMovement">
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
              <button v-if="correcting" class="finance-secondary" type="button" @click="clearCorrection">Cancelar correção</button>
            </div>
          </fieldset>
        </form>
      </details>

      <details v-if="activeAccounts.length > 1" class="finance-box">
        <summary>Transferir entre contas</summary>
        <form class="finance-form" @submit.prevent="saveTransfer">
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
      </details>
    </div>

    <details class="finance-box">
      <summary>Filtrar extrato</summary>
      <form class="finance-form" @submit.prevent="applyFilters">
        <fieldset :disabled="disabled">
          <div class="finance-pair">
            <label>Data inicial<input v-model="filterDraft.from" type="date"></label>
            <label>Data final<input v-model="filterDraft.to" type="date"></label>
            <label>Conta do extrato<select v-model="filterDraft.accountId">
              <option value="">Todas as contas</option>
              <option v-for="item in accounts" :key="item.id" :value="item.id">{{ item.name }}</option>
            </select></label>
            <label>Categoria do extrato<select v-model="filterDraft.categoryId">
              <option value="">Todas as categorias</option>
              <option v-for="item in categories" :key="item.id" :value="item.id">{{ item.name }}</option>
            </select></label>
            <label>Situação<select v-model="filterDraft.status">
              <option value="">Todas as situações</option><option value="posted">Efetivados</option><option value="reversed">Estornados</option>
            </select></label>
            <label>Buscar descrição ou observação<input v-model="filterDraft.q" type="search" maxlength="120"></label>
          </div>
          <p v-if="formError.filter" class="finance-error" role="alert">{{ formError.filter }}</p>
          <div class="finance-actions">
            <button type="submit">Aplicar filtros</button>
            <button class="finance-secondary" type="button" @click="clearFilters">Limpar filtros</button>
          </div>
        </fieldset>
      </form>
    </details>

    <dl class="finance-totals" aria-label="Totais realizados conforme os filtros">
      <div><dt>Receitas realizadas</dt><dd>{{ formatCents(page.totals.incomeCents) }}</dd></div>
      <div><dt>Despesas realizadas</dt><dd>{{ formatCents(page.totals.expenseCents) }}</dd></div>
    </dl>

    <form v-if="reversing" class="finance-form finance-review" aria-label="Confirmar estorno" @submit.prevent="confirmReversal">
      <fieldset :disabled="disabled">
        <legend>Estornar {{ reversing.description }}</legend>
        <p v-if="reversing.kind === 'transfer' || reversing.kind === 'fee'">
          O estorno afeta as duas contas e também a tarifa, quando houver.
        </p>
        <p v-else>O lançamento ficará no extrato como estornado e deixará de compor os saldos e totais.</p>
        <label>Motivo do estorno<input ref="reasonInput" v-model="reversalReason" maxlength="500" required></label>
        <p v-if="formError.reversal" class="finance-error" role="alert">{{ formError.reversal }}</p>
        <div class="finance-actions">
          <button type="submit">Confirmar estorno</button>
          <button class="finance-secondary" type="button" @click="reversing = undefined">Cancelar</button>
        </div>
      </fieldset>
    </form>

    <p v-if="!page.movements.length" class="finance-muted">Nenhum lançamento corresponde aos filtros atuais.</p>
    <ul v-else class="finance-list">
      <li v-for="item in page.movements" :key="item.id" class="finance-row finance-movement">
        <div>
          <strong>{{ item.description }}</strong>
          <small>{{ item.date.split('-').reverse().join('/') }} · {{ accountNames.get(item.accountId) ?? 'Conta indisponível' }}</small>
          <small>{{ movementLabels[item.kind] }}<template v-if="item.categoryId && categoryNames.has(item.categoryId)"> · {{ categoryNames.get(item.categoryId) }}</template></small>
          <small v-if="item.note">{{ item.note }}</small>
        </div>
        <div class="finance-row-total">
          <strong>{{ formatCents(item.direction === 'out' ? `-${item.amountCents}` : item.amountCents) }}</strong>
          <small>{{ item.status === 'reversed' ? 'Estornado' : 'Efetivado' }}</small>
        </div>
        <div v-if="item.status === 'posted'" class="finance-actions">
          <button v-if="item.kind !== 'transfer' && item.kind !== 'fee'" class="finance-secondary" type="button" :disabled="disabled || !activeAccounts.length"
            :aria-label="`Corrigir ${item.description}`" @click="selectCorrection(item)">Corrigir</button>
          <button class="finance-secondary" type="button" :disabled="disabled"
            :aria-label="`Estornar ${item.description}`" @click="selectReversal(item)">Estornar</button>
        </div>
      </li>
    </ul>
    <button v-if="page.nextCursor" class="finance-secondary" type="button" :disabled="disabled" @click="more">Mostrar mais lançamentos</button>
  </section>
</template>
