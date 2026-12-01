<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { init, use, type EChartsType, type EChartsCoreOption } from 'echarts/core';
import { LineChart, PieChart } from 'echarts/charts';
import { GridComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { graphPortion, type MonthOverview } from './overview';

use([LineChart, PieChart, GridComponent, CanvasRenderer]);
const props = defineProps<{
  variant: 'flow' | 'expenses';
  bands?: MonthOverview['bands'];
  groups?: { amountCents: string; color: string }[];
  selected?: number;
  theme: 'light' | 'dark';
}>();
const host = ref<HTMLDivElement>();
let chart: EChartsType | undefined;
let resize: ResizeObserver | undefined;

const settings = computed<EChartsCoreOption>(() => {
  const palette = props.theme === 'dark'
    ? { income: '#a6c6db', expense: '#e9a876', line: '#41454d' }
    : { income: '#476c84', expense: '#a15c33', line: '#dedad2' };
  if (props.variant === 'expenses') {
    const groups = props.groups ?? [];
    const total = groups.reduce((sum, item) => sum + BigInt(item.amountCents), 0n);
    return {
      animation: false, series: [{
        type: 'pie', radius: ['70%', '99%'], silent: true, label: { show: false },
        itemStyle: { borderRadius: 4, borderColor: palette.line, borderWidth: 1 },
        data: groups.map((item) => ({
          value: graphPortion(BigInt(item.amountCents), total), itemStyle: { color: item.color },
        })),
      }],
    };
  }
  const bands = props.bands ?? [];
  const scale = bands.reduce((max, band) => [band.incomeCents, band.expenseCents]
    .reduce((high, amount) => BigInt(amount) > high ? BigInt(amount) : high, max), 0n);
  const current = bands[props.selected ?? 0];
  return {
    animation: false,
    grid: { top: 12, right: 10, bottom: 8, left: 10 },
    xAxis: { type: 'category', data: bands.map(({ label }) => label), boundaryGap: false, show: false },
    yAxis: {
      type: 'value', min: 0, max: 105, splitNumber: 4,
      axisLabel: { show: false }, splitLine: { lineStyle: { color: palette.line, type: 'dashed' } },
    },
    series: (['incomeCents', 'expenseCents'] as const).map((field, index) => {
      const color = index === 0 ? palette.income : palette.expense;
      return {
        type: 'line', smooth: true, silent: true, color, symbol: 'circle',
        lineStyle: { width: 2, type: index === 0 ? 'solid' : 'dashed' },
        areaStyle: { opacity: index === 0 ? .17 : .11 },
        data: bands.map((band) => ({
          value: graphPortion(BigInt(band[field]), scale),
          symbolSize: current === band ? 7 : 0,
        })),
      };
    }),
  };
});

function draw() { chart?.setOption(settings.value, { notMerge: true }); }
onMounted(() => {
  if (!host.value) return;
  chart = init(host.value, undefined, { renderer: 'canvas' });
  draw();
  if (typeof ResizeObserver === 'function') {
    resize = new ResizeObserver(() => chart?.resize());
    resize.observe(host.value);
  }
});
watch(settings, draw);
onUnmounted(() => {
  resize?.disconnect();
  chart?.dispose();
});
</script>

<template>
  <div ref="host" class="finance-chart" :data-variant="variant" aria-hidden="true"></div>
</template>
