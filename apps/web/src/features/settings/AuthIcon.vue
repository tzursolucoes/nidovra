<script setup lang="ts">
import StudioIcon from '../../shared/StudioIcon.vue';

defineProps<{ name: string }>();
</script>

<template>
  <svg v-if="['mail', 'lock', 'hide', 'arrow', 'user', 'back'].includes(name)" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <template v-if="name === 'mail'"><rect x="3" y="5" width="18" height="14" rx="3" /><path d="m3 7 9 6 9-6" /></template>
    <template v-else-if="name === 'lock'"><rect x="5" y="10" width="14" height="11" rx="3" /><path d="M8 10V6a4 4 0 0 1 8 0v4M12 14v3" /></template>
    <path v-else-if="name === 'hide'" d="m3 3 18 18M10 5c7-1 12 7 12 7a20 20 0 0 1-3 4M6 6a20 20 0 0 0-4 6s4 7 10 7c2 0 3-.5 4-1" />
    <path v-else-if="name === 'arrow'" d="M4 12h16m-6-6 6 6-6 6" />
    <template v-else-if="name === 'user'"><circle cx="12" cy="7" r="4" /><path d="M4 22v-3a8 8 0 0 1 16 0v3" /></template>
    <path v-else d="M20 12H4m6-6-6 6 6 6" />
  </svg>
  <StudioIcon v-else :name="name" />
</template>
