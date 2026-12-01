<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue';
import { PhArrowDownLeft, PhArrowRight, PhArrowUpRight, PhListBullets, PhTrendUp, PhWallet } from '@phosphor-icons/vue';
import type { Account, Category, Movement } from './finance-client';
import { formatCents } from './money';
import { graphPortion, summarizeBalances, type MonthOverview } from './overview';

const OverviewChart = defineAsyncComponent(() => import('./OverviewChart.vue'));
const props = defineProps<{ accounts: Account[]; categories: Category[]; month: MonthOverview | null; theme: 'light' | 'dark' }>();
const emit = defineEmits<{ category: [id: string]; accounts: []; ledger: [] }>();
const balance = computed(() => summarizeBalances(props.accounts));
const bandIndex = ref(0);
watch(() => props.month, (month) => {
  bandIndex.value = month?.bands.findLastIndex((band) => band.incomeCents !== '0' || band.expenseCents !== '0') ?? 0;
  if (bandIndex.value < 0) bandIndex.value = 0;
}, { immediate: true });
const band = computed(() => props.month?.bands[bandIndex.value]);
const net = computed(() => props.month
  ? (BigInt(props.month.totals.incomeCents) - BigInt(props.month.totals.expenseCents)).toString() : null);
const metrics = computed(() => [
  { name: 'Receitas', amount: props.month?.totals.incomeCents ?? null, detail: 'Entradas efetivadas', icon: PhArrowDownLeft, kind: 'income' },
  { name: 'Despesas', amount: props.month?.totals.expenseCents ?? null, detail: 'Saídas efetivadas', icon: PhArrowUpRight, kind: 'expense' },
  { name: 'Resultado', amount: net.value, detail: 'Receitas menos despesas', icon: PhTrendUp, kind: 'result' },
]);
const labels = computed(() => new Map(props.categories.map((item) => [item.id, item.name])));
const accounts = computed(() => new Map(props.accounts.map((item) => [item.id, item.name])));
const series = computed(() => {
  const expenses = props.month?.expenses ?? [];
  const colors = props.theme === 'dark'
    ? ['#a6c6db', '#e9a876', '#aebcc7', '#c9af87', '#a4a9b4']
    : ['#476c84', '#a6633f', '#7b8895', '#a38862', '#525b68'];
  const rows = expenses.slice(0, expenses.length > 5 ? 4 : 5).map((item, i) => ({
    ...item, key: item.id ?? 'uncategorized', name: item.id ? labels.value.get(item.id) ?? 'Categoria indisponível' : 'Sem categoria', color: colors[i]!,
  }));
  if (expenses.length > 5) {
    const remaining = expenses.slice(4).reduce((sum, item) => sum + BigInt(item.amountCents), 0n);
    rows.push({ id: null, key: 'remaining', name: 'Outras categorias', amountCents: remaining.toString(), color: colors[4]! });
  }
  return rows;
});
const bars = computed(() => {
  const amounts = balance.value.accounts.map((account) => {
    const signed = BigInt(account.balanceCents ?? '0');
    return { account, magnitude: signed < 0n ? -signed : signed, negative: signed < 0n };
  });
  const largest = amounts.reduce((max, row) => row.magnitude > max ? row.magnitude : max, 0n);
  return amounts.map((row) => ({ ...row, size: graphPortion(row.magnitude, largest) }));
});
const dates = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: 'short', timeZone: 'UTC' });

function movementLabel(item: Movement) {
  return item.categoryId ? labels.value.get(item.categoryId) : ({
    transfer: 'Transferência', adjustment: 'Ajuste', fee: 'Tarifa', income: 'Receita', expense: 'Despesa',
  }[item.kind]);
}
</script>

<template>
  <div class="finance-overview">
    <section class="finance-metrics" aria-label="Indicadores financeiros">
      <article class="finance-metric finance-balance">
        <p><span class="finance-mark"><PhWallet :size="18" aria-hidden="true" /></span>Saldo em contas</p>
        <strong>{{ balance.active ? formatCents(balance.total) : 'Sem contas ativas' }}</strong>
        <small v-if="balance.known">Cobertura parcial · {{ balance.known }} de {{ balance.active }} com saldo informado</small>
        <small v-else-if="balance.active">Informe uma referência nas contas</small>
      </article>
      <article v-for="item in metrics" :key="item.kind" class="finance-metric" :data-kind="item.kind">
        <p><span class="finance-mark"><component :is="item.icon" :size="18" aria-hidden="true" /></span>{{ item.name }}</p>
        <strong>{{ item.amount === null ? 'Indisponível' : formatCents(item.amount) }}</strong>
        <small>{{ item.detail }}</small>
      </article>
    </section>

    <div class="finance-overview-grid">
      <section class="finance-surface finance-flow" aria-labelledby="overview-flow">
        <header class="finance-section-bar">
          <div><h3 id="overview-flow">Fluxo do mês</h3><p>Valores efetivados em reais</p></div>
          <div v-if="band" class="finance-chart-key"><span>Receitas</span><span>Despesas</span></div>
        </header>
        <template v-if="month && band && (month.totals.incomeCents !== '0' || month.totals.expenseCents !== '0')">
          <div class="finance-chart-values" aria-live="polite">
            <strong>Dias {{ band.label }}</strong>
            <span>Receitas {{ formatCents(band.incomeCents) }}</span>
            <span>Despesas {{ formatCents(band.expenseCents) }}</span>
          </div>
          <OverviewChart variant="flow" :theme="theme" :bands="month.bands" :selected="bandIndex" />
          <div class="finance-chart-ranges" role="group" aria-label="Consultar intervalo do mês">
            <button v-for="(item, index) in month.bands" :key="item.label" type="button"
              :aria-pressed="index === bandIndex" :aria-label="'Dias ' + item.label" @click="bandIndex = index">{{ item.label }}</button>
          </div>
        </template>
        <p v-else class="finance-empty">{{ month ? 'Sem receitas ou despesas no período.' : 'Fluxo indisponível.' }}</p>
      </section>

      <section class="finance-surface" aria-labelledby="overview-expenses">
        <header class="finance-section-bar"><h3 id="overview-expenses">Despesas por categoria</h3></header>
        <div v-if="series.length" class="finance-donut">
          <div class="finance-donut-plot">
            <OverviewChart variant="expenses" :theme="theme" :groups="series" />
            <div>{{ formatCents(month?.totals.expenseCents ?? '0') }}<small>no mês</small></div>
          </div>
          <ul class="finance-legend">
            <li v-for="group in series" :key="group.key">
              <button v-if="group.id" type="button" :aria-label="'Ver ' + group.name + ' no extrato'" @click="emit('category', group.id)">
                <span><i :style="{ background: group.color }"></i>{{ group.name }}</span><b>{{ formatCents(group.amountCents) }}</b>
              </button>
              <div v-else><span><i :style="{ background: group.color }"></i>{{ group.name }}</span><b>{{ formatCents(group.amountCents) }}</b></div>
            </li>
          </ul>
        </div>
        <p v-else class="finance-empty">{{ month ? 'Sem despesas no período.' : 'Distribuição indisponível.' }}</p>
      </section>
    </div>

    <div class="finance-overview-grid">
      <section class="finance-surface" aria-labelledby="overview-recent">
        <header class="finance-section-bar">
          <h3 id="overview-recent">Movimentações recentes</h3>
          <button type="button" class="finance-text-button" @click="emit('ledger')">Abrir extrato <PhArrowRight :size="16" aria-hidden="true" /></button>
        </header>
        <ul v-if="month?.recent.length" class="finance-list">
          <li v-for="item in month.recent" :key="item.id" class="finance-overview-row" :data-kind="item.kind">
            <span class="finance-mark">
              <PhArrowDownLeft v-if="item.direction === 'in'" :size="18" aria-hidden="true" />
              <PhArrowUpRight v-else :size="18" aria-hidden="true" />
            </span>
            <div><strong>{{ item.description }}</strong><small>{{ accounts.get(item.accountId) ?? 'Conta indisponível' }} · {{ movementLabel(item) }}</small></div>
            <div class="finance-overview-amount">
              <strong>{{ formatCents(item.direction === 'out' ? '-' + item.amountCents : item.amountCents) }}</strong>
              <small>{{ dates.format(new Date(item.date + 'T00:00:00Z')) }}</small>
            </div>
          </li>
        </ul>
        <div v-else class="finance-empty"><PhListBullets :size="26" aria-hidden="true" /><p>{{ month ? 'Nenhum lançamento efetivado neste período.' : 'Movimentações indisponíveis.' }}</p></div>
      </section>

      <section class="finance-surface" aria-labelledby="overview-accounts">
        <header class="finance-section-bar">
          <div><h3 id="overview-accounts">Saldo por conta</h3><p>Contas ativas · posição atual</p></div>
          <button type="button" class="finance-text-button" @click="emit('accounts')">Ver contas <PhArrowRight :size="16" aria-hidden="true" /></button>
        </header>
        <ul v-if="bars.length" class="finance-account-bars">
          <li v-for="{ account, size, negative } in bars" :key="account.id">
            <div><span>{{ account.name }}</span><b>{{ formatCents(account.balanceCents) }}</b></div>
            <div v-if="account.balanceCents !== null" class="finance-bar-rail" aria-hidden="true">
              <span :style="{ inlineSize: size + '%' }" :data-negative="negative"></span>
            </div>
          </li>
        </ul>
        <p v-else class="finance-empty">Sem contas ativas.</p>
      </section>
    </div>
  </div>
</template>
