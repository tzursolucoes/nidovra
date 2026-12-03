<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import StudioIcon from '../../shared/StudioIcon.vue';
import StudioChart from './StudioChart.vue';
import type { Account, Category, Movement } from './finance-client';
import { formatCents } from './money';
import { cardPaymentParts, currentMonth, describeShare, graphPortion, monthRange, summarizeBalances,
  type MonthOverview, type StudioCardSummary, type StudioHistoryMonth } from './overview';

const props = defineProps<{
  accounts: Account[];
  categories: Category[];
  month: MonthOverview | null;
  theme: 'light' | 'dark';
  period?: string;
  history?: StudioHistoryMonth[];
  card?: StudioCardSummary | null;
  hidden?: boolean;
  budgetCents?: string | null;
}>();
const emit = defineEmits<{
  category: [id: string]; accounts: []; ledger: []; add: []; 'toggle-privacy': [];
  navigate: [view: 'cards' | 'planning' | 'transactions'];
}>();

const colors = ['#539716', '#d9cfb3', '#575843', '#c7a238', '#a7a7a7'];
const shortDate = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const signedPercent = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero' });
const wholePercent = new Intl.NumberFormat('pt-BR', { style: 'percent' });
const mode = ref<'Fluxo' | 'Resultado'>('Fluxo');
const selectedDay = ref<number>();
const selectedCategory = ref<string>();
const period = computed(() => props.period ?? props.month?.period ?? currentMonth());
watch(period, () => { selectedDay.value = undefined; selectedCategory.value = undefined; });

const range = computed(() => monthRange(period.value));
const balance = computed(() => summarizeBalances(props.accounts));
const primaryAccount = computed(() => balance.value.accounts[0]);
const income = computed(() => props.month ? BigInt(props.month.totals.incomeCents) : null);
const expenses = computed(() => props.month ? BigInt(props.month.totals.expenseCents) : null);
const net = computed(() => income.value === null || expenses.value === null ? null : income.value - expenses.value);
const budget = computed(() => props.budgetCents == null ? null : BigInt(props.budgetCents));
const freeBudget = computed(() => budget.value === null || expenses.value === null ? null : budget.value - expenses.value);
const savingsRate = computed(() => income.value && net.value !== null
  ? Number(net.value * 10_000n / income.value) / 10_000 : null);
const budgetUsage = computed(() => budget.value && expenses.value !== null
  ? graphPortion(expenses.value, budget.value) : null);
const history = computed(() => {
  const rows = (props.history ?? []).filter((item) => item.period !== period.value && monthRange(item.period));
  if (range.value) rows.push({ period: period.value,
    incomeCents: props.month?.totals.incomeCents ?? null, expenseCents: props.month?.totals.expenseCents ?? null });
  return rows.sort((a, b) => a.period.localeCompare(b.period)).slice(-6);
});
const previousIncome = computed(() => {
  if (!range.value) return null;
  const previous = new Date(range.value.from + 'T00:00:00Z');
  previous.setUTCDate(0);
  const key = previous.toISOString().slice(0, 7);
  return history.value.find((row) => row.period === key)?.incomeCents ?? null;
});
const incomeChange = computed(() => {
  const previous = previousIncome.value ? BigInt(previousIncome.value) : 0n;
  return previous && income.value !== null
    ? signedPercent.format(Number((income.value - previous) * 10_000n / previous) / 10_000) + ' vs. mês anterior'
    : 'Entradas efetivadas';
});
const metrics = computed(() => [
  { name: 'Receitas', value: income.value, icon: 'down', color: 'green', info: props.hidden ? 'Entradas efetivadas' : incomeChange.value },
  { name: 'Despesas', value: expenses.value, icon: 'up', color: 'red', info: 'Total realizado' },
  { name: 'Resultado', value: net.value, icon: 'chart', color: net.value !== null && net.value < 0n ? 'red' : 'green', info: 'Receitas menos despesas' },
  { name: 'Orçamento livre', value: freeBudget.value, icon: 'target', color: '', info: 'Limite mensal' },
]);
const labels = computed(() => new Map(props.categories.map((category) => [category.id, category.name])));
const accountsById = computed(() => new Map(props.accounts.map((account) => [account.id, account.name])));
const groups = computed(() => {
  const rows = props.month?.expenses ?? [];
  const categories = rows.slice(0, rows.length > 5 ? 4 : 5).map((row, index) => ({
    id: row.id, key: row.id ?? 'uncategorized', amount: BigInt(row.amountCents),
    name: row.id ? labels.value.get(row.id) ?? 'Categoria indisponível' : 'Sem categoria', color: colors[index]!,
  }));
  if (rows.length > 5) categories.push({ id: null, key: 'other',
    amount: rows.slice(4).reduce((sum, item) => sum + BigInt(item.amountCents), 0n),
    name: 'Outras categorias', color: colors[4]!,
  });
  return categories;
});
const activeCategory = computed(() => groups.value.find((group) => group.key === selectedCategory.value));
const donut = computed(() => {
  if (props.hidden || !expenses.value || !groups.value.length) return '#a7a7a7 0% 100%';
  let cumulative = 0n;
  return groups.value.map((group, index) => {
    const start = graphPortion(cumulative, expenses.value!);
    cumulative += group.amount;
    const end = index === groups.value.length - 1 ? 100 : graphPortion(cumulative, expenses.value!);
    return `${group.color} ${start}% ${end}%`;
  }).join(',');
});

const calendar = computed(() => {
  const sums = new Map(props.month?.days.map((day) => [day.day, day]));
  return Array.from({ length: range.value?.days ?? 0 }, (_, index) => {
    const day = index + 1;
    const entry = sums.get(day);
    const amount = entry ? BigInt(entry.incomeCents) - BigInt(entry.expenseCents) : null;
    return { day, amount, style: props.hidden || amount === null ? undefined : amount > 0n ? 'calendar-in' : 'calendar-out' };
  });
});
const daySummary = computed(() => selectedDay.value ? calendar.value[selectedDay.value - 1] : undefined);

function amount(value: string | bigint | null, fallback = 'Indisponível') {
  if (value === null) return fallback;
  return props.hidden ? '••••••' : formatCents(value.toString());
}

function detail(item: Movement) {
  if (item.cardInvoiceId) return 'Pagamento de fatura';
  if (item.categoryId) return labels.value.get(item.categoryId) ?? 'Categoria indisponível';
  return { transfer: 'Transferência', adjustment: 'Ajuste', fee: 'Tarifa', income: 'Receita', expense: 'Despesa' }[item.kind];
}

function icon(item: Movement) {
  if (item.cardInvoiceId) return 'card';
  const label = detail(item).toLocaleLowerCase('pt-BR');
  if (label === 'moradia') return 'home';
  if (label === 'alimentação') return 'food';
  if (label === 'transporte') return 'car';
  if (label === 'compras') return 'shop';
  return item.kind === 'income' ? 'down' : 'wallet';
}

function openLedger() {
  emit('ledger');
}
</script>

<template>
  <div class="studio-overview">
    <h1 id="finance-heading" tabindex="-1">Visão geral</h1>
    <small>Seu patrimônio, suas escolhas, seu futuro.</small>

    <section class="hero" aria-label="Saldo em contas">
      <div class="between">
        <span class="row"><StudioIcon name="wallet" /> Saldo disponível</span>
        <button type="button" :aria-label="hidden ? 'Mostrar valores' : 'Ocultar valores'" :aria-pressed="Boolean(hidden)" @click="emit('toggle-privacy')">
          <StudioIcon name="eye" />
        </button>
      </div>
      <div class="big">{{ amount(balance.total, 'Saldo indisponível') }}</div>
      <div v-if="balance.known && (balance.known < balance.active || balance.accounts.some((account) => account.coverage === 'partial'))" class="studio-balance-note">
        <small>Cobertura parcial · {{ balance.known }} de {{ balance.active }} contas com saldo</small>
      </div>
      <div class="mini between">
        <div><small>Resultado do mês</small><strong>{{ amount(net) }}</strong></div>
        <div><small>Taxa de economia</small><strong>{{ savingsRate === null ? 'Indisponível' : hidden ? '••••••' : wholePercent.format(savingsRate) }}</strong></div>
        <button type="button" aria-label="Ver movimentações" @click="openLedger"><StudioIcon name="chev" /></button>
      </div>
    </section>

    <div class="quick">
      <button type="button" class="pill" @click="emit('add')"><StudioIcon name="plus" /> Lançamento</button>
      <button type="button" class="pill" @click="emit('navigate', 'cards')"><StudioIcon name="card" /> Faturas</button>
      <button type="button" class="pill" @click="emit('navigate', 'planning')"><StudioIcon name="target" /> Orçamento</button>
    </div>

    <section class="grid4" aria-label="Indicadores financeiros">
      <div v-for="metric in metrics" :key="metric.name" class="card">
        <div class="between"><small>{{ metric.name }}</small><span :class="metric.color"><StudioIcon :name="metric.icon" /></span></div>
        <div class="metric" :class="metric.color">{{ amount(metric.value) }}</div><small>{{ metric.info }}</small>
      </div>
    </section>

    <div class="grid2 wide">
      <section class="card" aria-labelledby="overview-flow">
        <div class="between">
          <h2 id="overview-flow">Fluxo financeiro</h2>
          <button type="button" class="pill" aria-label="Alternar entre fluxo e resultado" :aria-pressed="mode === 'Resultado'"
            @click="mode = mode === 'Fluxo' ? 'Resultado' : 'Fluxo'">{{ mode }} ▾</button>
        </div>
        <StudioChart :history="history" :mode="mode" :hidden="Boolean(hidden)" />
        <div class="row">
          <i class="dot studio-revenue-dot"></i><small>{{ mode === 'Fluxo' ? 'Receitas' : 'Resultado' }}</small>
          <template v-if="mode === 'Fluxo'"><i class="dot studio-expense-dot"></i><small>Despesas</small></template>
        </div>
        <p v-if="!month && !history.some((row) => row.incomeCents !== null)" class="muted">Fluxo indisponível.</p>
      </section>

      <section class="card" aria-labelledby="overview-expenses">
        <h2 id="overview-expenses">Despesas por categoria</h2>
        <div class="donut" :style="{ background: 'conic-gradient(' + donut + ')' }">
          <div class="center" aria-live="polite">
            <small>{{ activeCategory?.name ?? 'Total' }}</small><strong>{{ amount(activeCategory?.amount ?? expenses) }}</strong>
          </div>
        </div>
        <div v-for="group in groups" :key="group.key" class="between studio-category">
          <button type="button" class="row studio-link"
            :aria-label="group.id ? 'Ver ' + group.name + ' no extrato' : group.name"
            :aria-pressed="group.id ? undefined : selectedCategory === group.key"
            @focus="selectedCategory = group.key" @blur="selectedCategory = undefined"
            @pointerenter="selectedCategory = group.key" @pointerleave="selectedCategory = undefined"
            @click="group.id ? emit('category', group.id) : selectedCategory = group.key">
            <i class="dot" :style="{ background: group.color }"></i><small>{{ group.name }}</small>
          </button>
          <strong>{{ hidden ? '••' : describeShare(group.amount.toString(), expenses!.toString()) }}</strong>
        </div>
        <p v-if="!groups.length" class="muted">{{ month ? 'Sem despesas no período.' : 'Distribuição indisponível.' }}</p>
        <details v-if="month?.cardPayments" class="studio-card-breakdown">
          <summary>Composição dos pagamentos de faturas</summary>
          <p class="muted">Incluídos nas despesas do período · classificação conforme a situação atual das faturas</p>
          <strong>{{ amount(month.cardPayments.totalCents) }}</strong>
          <dl v-if="month.cardPayments.breakdown">
            <div v-for="{ field, label } in cardPaymentParts" :key="field" class="between">
              <dt>{{ label }}</dt><dd>{{ amount(month.cardPayments.breakdown[field]) }}</dd>
            </div>
          </dl>
          <p v-else class="muted">Detalhamento indisponível neste período.</p>
        </details>
      </section>
    </div>

    <div class="grid2 wide">
      <section class="card" aria-labelledby="overview-budget">
        <div class="between"><h2 id="overview-budget">Controle do orçamento</h2><StudioIcon name="target" /></div>
        <div class="metric">{{ budgetUsage === null ? 'Indisponível' : hidden ? '••••••' : Math.round(budgetUsage) + '%' }}</div>
        <div class="progress" aria-hidden="true">
          <i v-if="!hidden && budgetUsage !== null" :style="{ width: Math.min(budgetUsage, 100) + '%', background: budgetUsage > 100 ? 'var(--red)' : 'var(--green)' }"></i>
        </div>
        <div class="between"><small>{{ amount(expenses) }} utilizado</small><small>{{ amount(budget) }} limite</small></div>
        <div v-if="groups.length" class="studio-budget-groups">
          <template v-for="group in groups.slice(0, 3)" :key="group.key">
            <div class="between"><small>{{ group.name }}</small><small>{{ amount(group.amount) }}</small></div>
            <div class="progress" aria-hidden="true"><i v-if="!hidden" :style="{ width: graphPortion(group.amount, expenses!) + '%', background: group.color }"></i></div>
          </template>
        </div>
      </section>

      <section class="card" aria-labelledby="overview-calendar">
        <div class="between"><h2 id="overview-calendar">Calendário financeiro</h2><StudioIcon name="plan" /></div>
        <small>Selecione um dia para ver lançamentos.</small>
        <div class="heat" role="group" aria-label="Dias do mês">
          <button v-for="item in calendar" :key="item.day" type="button"
            :class="[item.style, { selected: selectedDay === item.day }]" :aria-pressed="selectedDay === item.day"
            :aria-label="'Dia ' + item.day" @click="selectedDay = item.day">{{ item.day }}</button>
        </div>
        <small aria-live="polite">
          <template v-if="daySummary">{{ daySummary.day }} · {{ !month ? 'Dados indisponíveis.' : daySummary.amount === null ? 'Sem receitas ou despesas.' : amount(daySummary.amount) }}</template>
          <template v-else>Verde: resultado positivo · Areia: resultado não positivo</template>
        </small>
      </section>
    </div>

    <div class="section between"><h2>Contas e cartões</h2>
      <button type="button" class="green" @click="emit('navigate', 'cards')">Ver cartões <StudioIcon name="chev" /></button>
    </div>
    <div class="grid2">
      <section class="card" aria-label="Saldo da conta">
        <div class="bubble"><StudioIcon name="wallet" /></div>
        <div class="metric">{{ amount(primaryAccount?.balanceCents ?? null, 'Saldo indisponível') }}</div>
        <button type="button" class="studio-link" @click="emit('accounts')"><small>{{ primaryAccount?.name ?? 'Ver contas' }}</small></button>
        <small v-if="primaryAccount?.anchorDate" class="studio-account-date">Referência em {{ shortDate.format(new Date(primaryAccount.anchorDate + 'T00:00:00Z')) }}</small>
        <small v-else-if="primaryAccount"> · Saldo sem referência</small>
      </section>
      <section class="bank" aria-label="Fatura e cartão">
        <div class="between"><small>{{ card?.name ?? 'Cartão principal' }}</small><StudioIcon name="card" /></div>
        <div class="metric">{{ amount(card?.invoiceCents ?? null) }}</div>
        <small>{{ period === currentMonth() ? 'Fatura atual' : 'Fatura do período' }}<span v-if="card?.suffix"> · •••• {{ card.suffix }}</span></small>
      </section>
    </div>

    <div class="section between"><h2>Movimentações recentes</h2>
      <button type="button" class="green" @click="openLedger">Ver todas <StudioIcon name="chev" /></button>
    </div>
    <section class="card" aria-label="Movimentações recentes">
      <div v-for="item in month?.recent" :key="item.id" class="entry">
        <span class="bubble" :class="{ red: item.direction === 'out' }"><StudioIcon :name="icon(item)" /></span>
        <div class="grow"><strong>{{ item.description }}</strong><br><small>{{ detail(item) }} · {{ shortDate.format(new Date(item.date + 'T00:00:00Z')) }}</small></div>
        <strong :class="{ green: item.direction === 'in' }" :title="accountsById.get(item.accountId)">{{ amount(item.direction === 'out' ? '-' + item.amountCents : item.amountCents) }}</strong>
      </div>
      <p v-if="!month?.recent.length" class="muted">{{ month ? 'Nenhum lançamento efetivado neste período.' : 'Movimentações indisponíveis.' }}</p>
    </section>
  </div>
</template>

<style scoped>
.metric, .big, .mini strong, .center strong, .entry strong { overflow-wrap: anywhere; }
.studio-balance-note { margin: -10px 0 10px; }
.studio-category { margin: 9px 0; }
.studio-category strong { font-size: 11px; }
.studio-link { padding: 0; text-align: start; }
.studio-account-date { display: block; }
.studio-budget-groups { margin-top: 16px; }
.studio-revenue-dot { background: var(--green); }
.studio-expense-dot { background: var(--sand); }
.heat button.calendar-in { background: #539716; color: #080807; }
.heat button.calendar-out { background: #d9cfb3; color: #080807; }
.studio-card-breakdown { margin-top: 12px; }
.studio-card-breakdown summary { cursor: pointer; }
</style>
