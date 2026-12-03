<script setup lang="ts">
import { computed, ref } from 'vue';
import { formatCents } from './money';
import { graphPortion, type StudioHistoryMonth } from './overview';

const props = defineProps<{ history: StudioHistoryMonth[]; mode: 'Fluxo' | 'Resultado'; hidden: boolean }>();
const monthLabel = new Intl.DateTimeFormat('pt-BR', { month: 'short', timeZone: 'UTC' });
const tickLabel = new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 });
const points = computed(() => props.history.map(({ period, incomeCents, expenseCents }, index) => ({
  period,
  month: monthLabel.format(new Date(`${period}-01T00:00:00Z`)).replace('.', ''),
  x: 45 + index * 280 / props.history.length,
  income: incomeCents === null ? null : BigInt(incomeCents),
  expense: expenseCents === null ? null : BigInt(expenseCents),
  net: incomeCents === null || expenseCents === null ? null : BigInt(incomeCents) - BigInt(expenseCents),
})));
type Point = (typeof points.value)[number];
const focused = ref<string>();
const pointed = ref<string>();
const active = computed(() => points.value.find((point) => point.period === (pointed.value ?? focused.value)));

const scale = computed(() => {
  const values = points.value.flatMap((point) => props.mode === 'Fluxo'
    ? [point.income, point.expense] : [point.net]);
  return values.reduce<{ min: bigint; max: bigint }>((range, value) => {
    if (value === null) return range;
    if (value < range.min) range.min = value;
    if (value > range.max) range.max = value;
    return range;
  }, { min: 0n, max: 1n });
});
const ticks = computed(() => Array.from({ length: 5 }, (_, index) =>
  scale.value.min + (scale.value.max - scale.value.min) * BigInt(index) / 4n));
const line = computed(() => points.value.map((point, index) => point.net === null ? ''
  : `${points.value[index - 1]?.net != null ? 'L' : 'M'} ${point.x + 14} ${y(point.net)}`).join(' '));

/** MOV-01. O cálculo usa centavos inteiros. Somente as coordenadas e os rótulos do eixo são aproximados. */
function y(value: bigint) {
  return 125 - graphPortion(value - scale.value.min, scale.value.max - scale.value.min) * 1.05;
}

function amount(value: bigint | null) {
  return value === null ? 'Indisponível' : props.hidden ? '••••••' : formatCents(value.toString());
}

function description(point: Point) {
  return props.mode === 'Fluxo'
    ? `${point.month}, receitas ${amount(point.income)}, despesas ${amount(point.expense)}`
    : `${point.month}, resultado ${amount(point.net)}`;
}
</script>

<template>
  <div class="studio-plot">
  <svg class="chart" viewBox="0 0 340 160" role="group" :aria-label="mode === 'Fluxo' ? 'Fluxo financeiro' : 'Resultado mensal'">
    <g v-for="(tick, index) in ticks" :key="index" aria-hidden="true">
      <line x1="35" x2="335" :y1="125 - index * 26.25" :y2="125 - index * 26.25" stroke="var(--line)" stroke-dasharray="3 3" />
      <text x="0" :y="128 - index * 26.25" fill="var(--muted)" font-size="8">{{ hidden ? '••' : tickLabel.format(Number(tick) / 100) }}</text>
    </g>
    <path v-if="!hidden && mode === 'Resultado'" :d="line" fill="none" stroke="var(--green)" stroke-width="3" aria-hidden="true" />
    <g v-for="point in points" :key="point.period" tabindex="0" :aria-label="description(point)"
      @focus="focused = point.period" @blur="focused = undefined"
      @pointerenter="pointed = point.period" @pointerleave="pointed = undefined" @click="pointed = point.period">
      <title>{{ description(point) }}</title>
      <template v-if="!hidden && mode === 'Fluxo'">
        <rect v-if="point.income !== null" :x="point.x" :y="y(point.income)" width="15" :height="y(0n) - y(point.income)" rx="3" fill="var(--green)" />
        <rect v-if="point.expense !== null" :x="point.x + 18" :y="y(point.expense)" width="15" :height="y(0n) - y(point.expense)" rx="3" fill="var(--sand)" />
      </template>
      <circle v-else-if="!hidden && point.net !== null" :cx="point.x + 14" :cy="y(point.net)" r="4" fill="var(--green)" />
      <text :x="point.x + 14" y="145" text-anchor="middle" font-size="9" fill="var(--muted)">{{ point.month }}</text>
    </g>
  </svg>
  <output v-if="active" class="studio-chart-detail" aria-hidden="true">{{ description(active) }}</output>
  </div>
</template>

<style scoped>
.studio-plot { position: relative; }
.studio-chart-detail { position: absolute; top: 0; right: 0; max-width: 100%; padding: 5px 8px;
  border: 1px solid var(--line); border-radius: 9px; background: var(--card); pointer-events: none; }
g:focus-visible { outline: none; }
g:focus-visible text { text-decoration: underline; fill: var(--ink); }
</style>
