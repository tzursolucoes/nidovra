<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import StudioIcon from './StudioIcon.vue';
import { studioMonths } from './studio-period';
import './studio.css';

const pages = [
  { id: 'overview', label: 'Visão geral', icon: 'home' },
  { id: 'ledger', label: 'Movimentações', icon: 'swap' },
  { id: 'cards', label: 'Cartões', icon: 'card' },
  { id: 'acquisitions', label: 'Aquisições', icon: 'box' },
  { id: 'planning', label: 'Planejamento', icon: 'plan' },
  { id: 'imports', label: 'Importações', icon: 'upload' },
  { id: 'family', label: 'Configurações', icon: 'settings' },
] as const;
type Page = typeof pages[number]['id'];
type Dialog = 'menu' | 'period' | 'alerts';
const props = defineProps<{ view: string; period: string; latest: string; theme: 'light' | 'dark' }>();
const emit = defineEmits<{ navigate: [page: Page | 'accounts' | 'categories']; add: []; theme: []; period: [value: string] }>();
const dialog = ref<HTMLDialogElement>();
const main = ref<HTMLElement>();
const panel = ref<Dialog>();
const year = ref(0);
const yearOf = (value: string) => Number(value.slice(0, 4));
const periodLabel = computed(() => `${studioMonths[Number(props.period.slice(5)) - 1]} ${yearOf(props.period)}`);
const maxYear = computed(() => yearOf(props.latest));
const title = computed(() => panel.value && ({ menu: 'Navegação', period: 'Selecionar período', alerts: 'Central de atenção' })[panel.value]);
const mobile = [
  { id: 'overview', label: 'Início', icon: 'home' }, { id: 'ledger', label: 'Extrato', icon: 'swap' },
] as const;

watch(() => props.view, async () => {
  window.scrollTo(0, 0);
  await nextTick();
  const heading = [...(main.value?.querySelectorAll<HTMLElement>('h1[tabindex="-1"]') ?? [])]
    .find((item) => !item.closest('[style*="display: none"]'));
  (heading ?? main.value)?.focus({ preventScroll: true });
});

async function open(next: Dialog) {
  panel.value = next;
  year.value = yearOf(props.period);
  await nextTick();
  if (dialog.value && !dialog.value.open) dialog.value.showModal();
}

function navigate(view: Page | 'accounts' | 'categories') {
  dialog.value?.close();
  emit('navigate', view);
}

function targetMonth(index: number) {
  return `${String(year.value).padStart(4, '0')}-${String(index + 1).padStart(2, '0')}`;
}

function canSelect(index: number) {
  return Number.isInteger(year.value) && year.value >= 1 && year.value <= maxYear.value && targetMonth(index) <= props.latest;
}

function selectMonth(index: number) {
  if (!canSelect(index)) return;
  dialog.value?.close();
  emit('period', targetMonth(index));
}
</script>

<template>
  <div class="studio" :class="{ dark: theme === 'dark' }">
    <div class="layout">
      <aside class="studio-rail">
        <div class="logo" aria-label="Nidovra">nidovra<b>.</b></div>
        <p class="muted studio-rail-label">ESPAÇO FAMILIAR</p>
        <nav aria-label="Menu principal">
          <button v-for="item in pages" :key="item.id" type="button" class="nav" :class="{ on: view === item.id }"
            :aria-current="view === item.id ? 'page' : undefined" @click="navigate(item.id)">
            <StudioIcon :name="item.icon" />{{ item.label }}
          </button>
        </nav>
      </aside>
      <main ref="main" class="studio-main" tabindex="-1">
        <header class="between studio-toolbar">
          <div class="logo studio-top-logo" aria-label="Nidovra">nidovra<b>.</b></div>
          <div class="row studio-toolbar-actions">
            <button type="button" class="iconbtn" aria-label="Alternar tema" :aria-pressed="theme === 'dark'" @click="emit('theme')">
              <StudioIcon :name="theme === 'dark' ? 'sun' : 'moon'" />
            </button>
            <button type="button" class="iconbtn" aria-label="Notificações" @click="open('alerts')"><StudioIcon name="bell" /></button>
            <button type="button" class="pill" aria-label="Selecionar período" @click="open('period')">{{ periodLabel }} ▾</button>
          </div>
        </header>
        <slot />
      </main>
    </div>
    <nav class="bottom" aria-label="Navegação móvel">
      <button v-for="item in mobile" :key="item.id" type="button" :class="{ green: view === item.id }"
        :aria-current="view === item.id ? 'page' : undefined" @click="navigate(item.id)">
        <StudioIcon :name="item.icon" />{{ item.label }}
      </button>
      <button type="button" class="plus" aria-label="Nova movimentação" @click="emit('add')"><StudioIcon name="plus" /></button>
      <button type="button" :class="{ green: view === 'cards' }" :aria-current="view === 'cards' ? 'page' : undefined" @click="navigate('cards')">
        <StudioIcon name="card" />Cartões
      </button>
      <button type="button" @click="open('menu')"><StudioIcon name="menu" />Mais</button>
    </nav>
    <dialog ref="dialog" class="dialog studio-dialog" aria-labelledby="studio-dialog-title" @close="panel = undefined">
      <header class="between studio-dialog-title">
        <h2 id="studio-dialog-title">{{ title }}</h2>
        <button type="button" aria-label="Fechar" @click="dialog?.close()"><StudioIcon name="close" /></button>
      </header>
      <nav v-if="panel === 'menu'" aria-label="Telas do Nidovra">
        <button v-for="item in pages" :key="item.id" type="button" class="nav" :class="{ on: view === item.id }" @click="navigate(item.id)">
          <StudioIcon :name="item.icon" />{{ item.label }}
        </button>
        <button class="nav" type="button" @click="navigate('accounts')"><StudioIcon name="wallet" />Contas</button>
        <button class="nav" type="button" @click="navigate('categories')"><StudioIcon name="target" />Categorias</button>
      </nav>
      <div v-else-if="panel === 'period'">
        <label>Ano<input v-model.number="year" type="number" min="1" :max="maxYear" step="1"></label>
        <div class="studio-period-options">
          <button v-for="(name, index) in studioMonths" :key="name" type="button" class="pill"
            :aria-pressed="targetMonth(index) === period" :disabled="!canSelect(index)" @click="selectMonth(index)">{{ name }}</button>
        </div>
      </div>
      <template v-else-if="panel === 'alerts'">
        <div class="entry"><StudioIcon name="card" /><div class="grow">Faturas</div>
          <button class="pill" type="button" @click="navigate('cards')">Consultar</button>
        </div>
        <div class="entry"><StudioIcon name="target" /><div class="grow">Orçamento mensal</div>
          <button class="pill" type="button" @click="navigate('planning')">Consultar</button>
        </div>
      </template>
    </dialog>
  </div>
</template>
