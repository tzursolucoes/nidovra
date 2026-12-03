<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import StudioIcon from '../../shared/StudioIcon.vue';
import { useStudioMoney } from '../../shared/studio-privacy';
import type { Card, InvoiceSummary } from '../cards/cards-client';
import type { Category } from './finance-client';
import { graphPortion, type MonthOverview, type StudioHistoryMonth } from './overview';
import StudioChart from './StudioChart.vue';

const props = defineProps<{
  view: 'cards' | 'acquisitions' | 'planning' | 'imports'; period: string; hidden: boolean;
  month: MonthOverview | null; history: StudioHistoryMonth[]; categories: Category[];
  card: Card | null; invoices: InvoiceSummary[]; loading: boolean;
}>();
const emit = defineEmits<{ navigate: [view: 'cards'] }>();
const money = useStudioMoney();
const file = ref<File>();
const fileError = ref('');
watch(() => props.view, () => { file.value = undefined; fileError.value = ''; });

const outstanding = computed(() => {
  const matching = props.invoices.filter((item) => item.dueOn.startsWith(`${props.period}-`));
  return matching.length ? matching.reduce((sum, item) => sum + BigInt(item.outstandingCents), 0n).toString() : null;
});
const upcoming = computed(() => props.invoices.filter((item) => item.dueOn.slice(0, 7) >= props.period)
  .sort((a, b) => a.dueOn.localeCompare(b.dueOn)).slice(0, 3));
const invoiceLabel = new Intl.DateTimeFormat('pt-BR', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const groups = computed(() => (props.hidden ? [] : props.month?.expenses ?? []).map((category, index) => ({
  ...category,
  name: props.categories.find(({ id }) => id === category.id)?.name ?? (category.id ? 'Categoria indisponível' : 'Sem categoria'),
  color: ['#539716', '#d9cfb3', '#575843', '#c7a238', '#a7a7a7'][index % 5],
  portion: graphPortion(BigInt(category.amountCents), BigInt(props.month?.totals.expenseCents ?? '0')),
})));
const result = computed(() => [...props.history, { period: props.period,
  incomeCents: props.month?.totals.incomeCents ?? null, expenseCents: props.month?.totals.expenseCents ?? null }]);

function selectFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const selected = input.files?.[0];
  file.value = undefined;
  fileError.value = '';
  if (!selected) return;
  if (!/\.(?:ofx|csv|xml|pdf)$/i.test(selected.name) || !selected.size || selected.size > 20 * 1024 * 1024) {
    fileError.value = 'Selecione um OFX, CSV, XML ou PDF não vazio de até 20 MiB.';
    input.value = '';
    return;
  }
  file.value = selected;
}
</script>

<template>
  <template v-if="view === 'cards'">
    <small>Faturas, limites e compromissos.</small>
    <div class="bank studio-panel-lead">
      <div class="between"><span>nidovra.</span><StudioIcon name="card" /></div>
      <div class="metric">{{ outstanding !== null ? money(outstanding) : 'Indisponível' }}</div>
      <small>{{ card?.name ?? 'Cartão' }} · Fatura do período</small>
    </div>
    <div class="card studio-panel-space">
      <h2>Limite de crédito</h2>
      <div class="metric">{{ card?.limitCents != null ? money(card.limitCents) : 'Indisponível' }}</div>
      <div class="progress" aria-hidden="true"></div>
      <small>Limite informado · crédito disponível indisponível</small>
    </div>
    <div class="card studio-panel-space">
      <h2>Próximas faturas</h2>
      <small v-if="loading">Carregando faturas…</small>
      <small v-else-if="!upcoming.length">Nenhuma fatura disponível para o período.</small>
      <div v-for="invoice in upcoming" :key="invoice.id" class="entry">
        <span class="bubble"><StudioIcon name="plan" /></span>
        <div class="grow">{{ invoiceLabel.format(new Date(`${invoice.dueOn}T00:00:00Z`)) }}</div>
        <strong>{{ money(invoice.outstandingCents) }}</strong>
      </div>
    </div>
  </template>
  <template v-else-if="view === 'acquisitions'">
    <small>Projetos e patrimônio da família.</small>
    <div class="grid2">
      <div class="card"><div class="between"><small>Contratado</small><StudioIcon name="box" /></div><div class="metric">Indisponível</div><small>Total</small></div>
      <div class="card"><div class="between"><small>Pago</small><StudioIcon name="target" /></div><div class="metric">Indisponível</div><small>Realizado</small></div>
    </div>
    <div class="card studio-panel-space"><small>O cadastro de aquisições ainda está indisponível.</small></div>
    <div class="quick">
      <button class="primary" type="button" disabled><StudioIcon name="plus" /> Nova aquisição</button>
      <button class="pill" type="button" @click="emit('navigate', 'cards')"><StudioIcon name="card" /> Compras no cartão</button>
    </div>
  </template>
  <template v-else-if="view === 'planning'">
    <small>Planejamento financeiro da família.</small>
    <div class="hero">
      <small>Orçamento disponível</small><div class="big">Indisponível</div>
      <div class="between"><small>O cadastro do limite mensal ainda está indisponível.</small>
        <button type="button" disabled>Editar limite</button>
      </div>
    </div>
    <div class="card studio-panel-space">
      <h2>Distribuição das despesas</h2>
      <p v-if="!groups.length" class="muted">{{ hidden ? 'Valores ocultos' : 'Nenhuma despesa disponível no período.' }}</p>
      <template v-for="group in groups" :key="group.id ?? 'uncategorized'">
        <div class="between studio-panel-space"><span class="row"><StudioIcon name="wallet" />{{ group.name }}</span><strong>{{ money(group.amountCents) }}</strong></div>
        <div class="progress" aria-hidden="true"><i :style="{ width: `${group.portion}%`, background: group.color }"></i></div>
      </template>
    </div>
    <div class="card studio-panel-space"><h2>Resultado mensal</h2><StudioChart :history="result" mode="Resultado" :hidden="hidden" /></div>
  </template>
  <template v-else>
    <small>Central de arquivos financeiros.</small>
    <div class="card studio-panel-lead studio-upload">
      <span class="bubble"><StudioIcon name="upload" /></span>
      <h2><label for="studio-document">Selecionar extrato</label></h2>
      <input id="studio-document" type="file" accept=".ofx,.csv,.xml,.pdf" aria-describedby="studio-document-help" @change="selectFile">
      <p id="studio-document-help" class="muted">OFX, CSV, XML e PDF · envio indisponível</p>
      <p v-if="fileError" role="alert" class="red">{{ fileError }}</p>
    </div>
    <div class="card studio-panel-space">
      <h2>Arquivos selecionados</h2>
      <div v-if="file" class="entry"><StudioIcon name="upload" /><div class="grow studio-break">{{ file.name }}</div><span class="tag">Somente neste dispositivo</span></div>
      <p v-else class="muted">Nenhum arquivo selecionado.</p>
    </div>
  </template>
</template>
