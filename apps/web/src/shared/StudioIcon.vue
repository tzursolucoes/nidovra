<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{ name: string }>();
const paths: Record<string, [string, Record<string, string>][]> = {
  home: [["path",{"d":"m3 10 9-7 9 7v10H3zM9 20v-7h6v7"}]],
  swap: [["path",{"d":"M3 7h17l-4-4M21 17H4l4 4"}]],
  card: [["rect",{"x":"2","y":"5","width":"20","height":"14","rx":"3"}],["path",{"d":"M2 10h20M6 15h4"}]],
  box: [["path",{"d":"m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10"}]],
  plan: [["rect",{"x":"3","y":"5","width":"18","height":"16","rx":"3"}],["path",{"d":"M7 2v6M17 2v6M3 11h18M8 15h3M14 15h3"}]],
  upload: [["path",{"d":"M12 16V3m-5 5 5-5 5 5M3 15v5h18v-5"}]],
  settings: [["circle",{"cx":"12","cy":"12","r":"4"}],["path",{"d":"M12 2v4m0 12v4M2 12h4m12 0h4M5 5l3 3m8 8 3 3M5 19l3-3m8-8 3-3"}]],
  plus: [["path",{"d":"M12 4v16M4 12h16"}]],
  moon: [["path",{"d":"M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z"}]],
  sun: [["circle",{"cx":"12","cy":"12","r":"4"}],["path",{"d":"M12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2"}]],
  eye: [["path",{"d":"M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"}],["circle",{"cx":"12","cy":"12","r":"3"}]],
  bell: [["path",{"d":"M5 17h14l-2-4V8a5 5 0 0 0-10 0v5zM10 21h4"}]],
  up: [["path",{"d":"M5 19 19 5M8 5h11v11"}]],
  down: [["path",{"d":"M19 5 5 19M5 8v11h11"}]],
  wallet: [["rect",{"x":"3","y":"5","width":"18","height":"15","rx":"3"}],["path",{"d":"M21 10h-6v5h6M3 5l14-3"}]],
  target: [["circle",{"cx":"12","cy":"12","r":"9"}],["circle",{"cx":"12","cy":"12","r":"5"}],["circle",{"cx":"12","cy":"12","r":"1"}]],
  food: [["path",{"d":"M4 3v7q3 4 6 0V3M7 3v19M18 3q-5 5-3 11h3v8"}]],
  car: [["path",{"d":"m5 9 2-5h10l2 5M3 9h18v9H3zM5 18v3m14-3v3M6 13h2m8 0h2"}]],
  shop: [["path",{"d":"M3 8h18l-2 13H5zM8 9V5a4 4 0 0 1 8 0v4"}]],
  menu: [["path",{"d":"M4 6h16M4 12h16M4 18h16"}]],
  close: [["path",{"d":"m5 5 14 14M19 5 5 19"}]],
  chev: [["path",{"d":"m9 5 7 7-7 7"}]],
  chart: [["path",{"d":"M3 3v18h18M7 16l5-6 4 3 5-8"}]],
  shield: [["path",{"d":"m12 2 9 4v6c0 5-9 10-9 10S3 17 3 12V6zM8 12l3 3 5-6"}]],
};
const nodes = computed(() => paths[props.name] ?? paths.wallet);
</script>

<template>
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <component :is="shape[0]" v-for="(shape, index) in nodes" :key="index" v-bind="shape[1]" />
  </svg>
</template>
