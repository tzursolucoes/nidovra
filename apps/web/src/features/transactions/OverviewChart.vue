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
  groups?: { key: string; amountCents: string; color: string }[];
  selected?: number;
  theme: 'light' | 'dark';
}>();
const emit = defineEmits<{ preview: [index: number | null]; select: [index: number] }>();
const host = ref<HTMLDivElement>();
const reducedMotion = ref(false);
let chart: EChartsType | undefined;
let resize: ResizeObserver | undefined;
let motion: MediaQueryList | undefined;
let active: number | undefined;

const settings = computed<EChartsCoreOption>(() => {
  const palette = props.theme === 'dark'
    ? { income: '#a6c6db', expense: '#e9a876', line: '#41454d' }
    : { income: '#476c84', expense: '#a15c33', line: '#dedad2' };
  if (props.variant === 'expenses') {
    const groups = props.groups ?? [];
    const total = groups.reduce((sum, item) => sum + BigInt(item.amountCents), 0n);
    return {
      series: [{
        type: 'pie', radius: ['72%', '93%'], label: { show: false },
        emphasis: { scaleSize: 3, focus: 'self', blurScope: 'series' },
        blur: { itemStyle: { opacity: .42 } },
        itemStyle: { borderRadius: 4, borderColor: palette.line, borderWidth: 1 },
        data: groups.map((item) => ({
          id: item.key, value: graphPortion(BigInt(item.amountCents), total), itemStyle: { color: item.color },
        })),
      }],
    };
  }
  const bands = props.bands ?? [];
  const scale = bands.reduce((max, band) => [band.incomeCents, band.expenseCents]
    .reduce((high, amount) => BigInt(amount) > high ? BigInt(amount) : high, max), 0n);
  return {
    grid: { top: 12, right: 10, bottom: 8, left: 10 },
    xAxis: { type: 'category', data: bands.map(({ label }) => label), boundaryGap: false, show: false },
    yAxis: {
      type: 'value', min: 0, max: 105, splitNumber: 4,
      axisLabel: { show: false }, splitLine: { lineStyle: { color: palette.line, type: 'dashed' } },
    },
    series: (['incomeCents', 'expenseCents'] as const).map((field, index) => {
      const color = index === 0 ? palette.income : palette.expense;
      return {
        id: field, type: 'line', smooth: .24, silent: true, color, symbol: 'circle',
        symbolSize: 6, emphasis: { scale: 1.6 },
        lineStyle: { width: 2.5, type: index === 0 ? 'solid' : 'dashed' },
        areaStyle: { opacity: index === 0 ? .20 : .12 },
        data: bands.map((band) => ({
          value: graphPortion(BigInt(band[field]), scale),
        })),
      };
    }),
  };
});

function highlight(index = props.selected) {
  const seriesIndex = props.variant === 'flow' ? [0, 1] : 0;
  if (active !== undefined) chart?.dispatchAction({ type: 'downplay', seriesIndex, dataIndex: active });
  if (index !== undefined) chart?.dispatchAction({ type: 'highlight', seriesIndex, dataIndex: index });
  active = index;
}

function draw() {
  chart?.setOption({
    ...settings.value, animation: !reducedMotion.value, animationDuration: 290, animationDurationUpdate: 220,
    animationEasing: 'cubicOut', animationEasingUpdate: 'cubicInOut',
    stateAnimation: { duration: reducedMotion.value ? 0 : 120 },
  });
  highlight();
}

function syncMotion() { reducedMotion.value = motion?.matches ?? false; }

function flowIndex(event: { offsetX: number; offsetY: number }) {
  const point = [event.offsetX, event.offsetY];
  if (!chart?.containPixel({ gridIndex: 0 }, point)) return null;
  const index: unknown = chart.convertFromPixel({ xAxisIndex: 0 }, event.offsetX);
  return typeof index === 'number' && Number.isInteger(index) && props.bands?.[index] ? index : null;
}

onMounted(() => {
  if (!host.value) return;
  motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  syncMotion();
  motion.addEventListener('change', syncMotion);
  chart = init(host.value, undefined, { renderer: 'canvas' });
  const surface = chart.getZr();
  surface.on('globalout', () => emit('preview', null));
  if (props.variant === 'flow') {
    surface.on('mousemove', (event) => emit('preview', flowIndex(event)));
    surface.on('click', (event) => {
      const index = flowIndex(event);
      if (index !== null) emit('select', index);
    });
  } else {
    chart.on('mouseover', { seriesIndex: 0 }, ({ dataIndex }) => {
      if (typeof dataIndex === 'number') emit('preview', dataIndex);
    });
    chart.on('mouseout', { seriesIndex: 0 }, () => emit('preview', null));
    chart.on('click', { seriesIndex: 0 }, ({ dataIndex }) => {
      if (typeof dataIndex === 'number') emit('select', dataIndex);
    });
  }
  draw();
  if (typeof ResizeObserver === 'function') {
    resize = new ResizeObserver(() => chart?.resize());
    resize.observe(host.value);
  }
});
watch([settings, reducedMotion], draw);
watch(() => props.selected, (index) => highlight(index));
onUnmounted(() => {
  motion?.removeEventListener('change', syncMotion);
  resize?.disconnect();
  chart?.dispose();
});
</script>

<template>
  <div ref="host" class="finance-chart" :data-variant="variant" aria-hidden="true"></div>
</template>
