<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue';
import { PhArrowDownLeft, PhArrowRight, PhArrowUpRight, PhCreditCard, PhListBullets, PhTrendUp, PhWallet } from '@phosphor-icons/vue';
import type { Account, Category, Movement } from './finance-client';
import { formatCents } from './money';
import { cardPaymentParts, describeShare, graphPortion, summarizeBalances, type MonthOverview } from './overview';

const OverviewChart = defineAsyncComponent(() => import('./OverviewChart.vue'));
const props = defineProps<{ accounts: Account[]; categories: Category[]; month: MonthOverview | null; theme: 'light' | 'dark' }>();
const emit = defineEmits<{ category: [id: string]; accounts: []; ledger: [] }>();
const balance = computed(() => summarizeBalances(props.accounts));
const bandIndex = ref(0);
const bandPreview = ref<number | null>(null);
const categoryIndex = ref<number>();
const categoryPreview = ref<number | null>(null);
const accountDetail = ref<string>();
watch(() => props.month, (month) => {
  bandPreview.value = null;
  categoryIndex.value = undefined;
  categoryPreview.value = null;
  bandIndex.value = month?.bands.findLastIndex((band) => band.incomeCents !== '0' || band.expenseCents !== '0') ?? 0;
  if (bandIndex.value < 0) bandIndex.value = 0;
}, { immediate: true });
const band = computed(() => props.month?.bands[bandPreview.value ?? bandIndex.value]);
const bandNet = computed(() => band.value
  ? (BigInt(band.value.incomeCents) - BigInt(band.value.expenseCents)).toString() : null);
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
const activeCategory = computed(() => series.value[categoryPreview.value ?? categoryIndex.value ?? -1]);
const categoryShare = computed(() => activeCategory.value && props.month
  ? describeShare(activeCategory.value.amountCents, props.month.totals.expenseCents) : '');
const bars = computed(() => {
  const amounts = balance.value.accounts.map((account) => {
    const signed = BigInt(account.balanceCents ?? '0');
    return { account, magnitude: signed < 0n ? -signed : signed, negative: signed < 0n };
  });
  const largest = amounts.reduce((max, row) => row.magnitude > max ? row.magnitude : max, 0n);
  return amounts.map((row) => ({ ...row, size: graphPortion(row.magnitude, largest) }));
});
const dates = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: 'short', timeZone: 'UTC' });

function selectBand(index: number) {
  bandPreview.value = null;
  bandIndex.value = index;
}

function selectCategory(index: number) {
  categoryPreview.value = null;
  categoryIndex.value = categoryIndex.value === index ? undefined : index;
}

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
        <small v-if="balance.known && balance.known < balance.active">Cobertura parcial · {{ balance.known }} de {{ balance.active }} com saldo informado</small>
        <small v-else-if="balance.active && !balance.known">Informe uma referência nas contas</small>
        <small v-else-if="balance.known">{{ balance.known }} com saldo informado</small>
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
          <div class="finance-chart-values" :data-preview="bandPreview !== null" aria-live="polite">
            <strong>Dias {{ band.label }}</strong>
            <span>Receitas {{ formatCents(band.incomeCents) }}</span>
            <span>Despesas {{ formatCents(band.expenseCents) }}</span>
            <span>Resultado {{ formatCents(bandNet) }}</span>
          </div>
          <div class="finance-flow-plot">
            <OverviewChart variant="flow" :theme="theme" :bands="month.bands" :selected="bandPreview ?? bandIndex"
              @preview="bandPreview = $event" @select="selectBand" />
            <div v-if="month.bands.length > 1" class="finance-flow-guide" aria-hidden="true">
              <span :style="{ insetInlineStart: (bandPreview ?? bandIndex) / (month.bands.length - 1) * 100 + '%' }"></span>
            </div>
          </div>
          <div class="finance-chart-ranges" role="group" aria-label="Consultar intervalo do mês">
            <button v-for="(item, index) in month.bands" :key="item.label" type="button"
              :aria-pressed="index === bandIndex" :data-preview="index === bandPreview"
              :aria-label="'Dias ' + item.label" @focus="bandPreview = index" @blur="bandPreview = null"
              @pointerenter="bandPreview = index" @pointerleave="bandPreview = null"
              @click="selectBand(index)">{{ item.label }}</button>
          </div>
        </template>
        <p v-else class="finance-empty">{{ month ? 'Sem receitas ou despesas no período.' : 'Fluxo indisponível.' }}</p>
      </section>

      <section class="finance-surface" aria-labelledby="overview-expenses">
        <header class="finance-section-bar"><h3 id="overview-expenses">Despesas por categoria</h3></header>
        <div v-if="series.length" class="finance-donut">
          <div class="finance-donut-plot">
            <OverviewChart variant="expenses" :theme="theme" :groups="series" :selected="categoryPreview ?? categoryIndex"
              @preview="categoryPreview = $event" @select="selectCategory" />
            <div aria-live="polite">
              <strong>{{ formatCents(activeCategory?.amountCents ?? month?.totals.expenseCents ?? '0') }}</strong>
              <small>{{ activeCategory ? categoryShare : 'no mês' }}</small>
              <span v-if="activeCategory" class="finance-chart-reader">{{ activeCategory.name }}</span>
            </div>
          </div>
          <ul class="finance-legend">
            <li v-for="(group, index) in series" :key="group.key" :data-active="activeCategory?.key === group.key"
              @pointerenter="categoryPreview = index" @pointerleave="categoryPreview = null"
              @focusin="categoryPreview = index" @focusout="categoryPreview = null">
              <button v-if="group.id" type="button" :aria-label="'Ver ' + group.name + ' no extrato'" @click="emit('category', group.id)">
                <span><i :style="{ background: group.color }"></i>{{ group.name }}</span><b>{{ formatCents(group.amountCents) }}</b>
              </button>
              <button v-else type="button" :aria-pressed="categoryIndex === index" @click="selectCategory(index)">
                <span><i :style="{ background: group.color }"></i>{{ group.name }}</span><b>{{ formatCents(group.amountCents) }}</b>
              </button>
            </li>
          </ul>
        </div>
        <p v-else class="finance-empty">{{ month ? 'Sem despesas no período.' : 'Distribuição indisponível.' }}</p>
        <section v-if="month?.cardPayments" class="finance-card-summary" aria-labelledby="overview-card-payments">
          <header class="finance-section-bar">
            <div>
              <h4 id="overview-card-payments">Composição dos pagamentos de faturas</h4>
              <p>Incluídos nas despesas do período · classificação conforme a situação atual das faturas</p>
            </div>
            <strong>{{ formatCents(month.cardPayments.totalCents) }}</strong>
          </header>
          <dl v-if="month.cardPayments.breakdown" class="finance-card-composition">
            <div v-for="{ field, label } in cardPaymentParts" :key="field">
              <dt>{{ label }}</dt><dd>{{ formatCents(month.cardPayments.breakdown[field]) }}</dd>
            </div>
          </dl>
          <p v-else class="finance-muted">Detalhamento indisponível neste período.</p>
        </section>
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
              <PhCreditCard v-if="item.cardInvoiceId" :size="18" aria-hidden="true" />
              <PhArrowDownLeft v-else-if="item.direction === 'in'" :size="18" aria-hidden="true" />
              <PhArrowUpRight v-else :size="18" aria-hidden="true" />
            </span>
            <div><strong>{{ item.description }}</strong><small>{{ accounts.get(item.accountId) ?? 'Conta indisponível' }} · {{ item.cardInvoiceId ? 'Pagamento de fatura' : movementLabel(item) }}</small></div>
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
          <li v-for="{ account, size, negative } in bars" :key="account.id" class="finance-account-bar"
            :data-expanded="accountDetail === account.id">
            <button type="button" :aria-expanded="accountDetail === account.id"
              :aria-controls="'overview-balance-' + account.id" :aria-describedby="'overview-balance-' + account.id"
              @click="accountDetail = accountDetail === account.id ? undefined : account.id">
              <span>{{ account.name }}</span><b>{{ formatCents(account.balanceCents) }}</b>
              <span v-if="account.balanceCents !== null" class="finance-bar-rail" aria-hidden="true">
                <span :style="{ '--balance-ratio': size / 100 }" :data-negative="negative"></span>
              </span>
            </button>
            <small :id="'overview-balance-' + account.id" class="finance-bar-detail">
              {{ account.balanceCents === null ? 'Saldo sem referência' : negative ? 'Saldo negativo' : 'Saldo calculado' }}
              <template v-if="account.institution"> · {{ account.institution }}</template>
              <template v-if="account.anchorDate"> · Referência em {{ dates.format(new Date(account.anchorDate + 'T00:00:00Z')) }}</template>
            </small>
          </li>
        </ul>
        <p v-else class="finance-empty">Sem contas ativas.</p>
      </section>
    </div>
  </div>
</template>
