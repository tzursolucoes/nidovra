<script setup lang="ts">
import { computed, ref } from 'vue';
import { PhArrowDownLeft, PhArrowUpRight, PhPencilSimple, PhPlus, PhTag, PhX } from '@phosphor-icons/vue';
import type { Category, CategoryKind } from './finance-client';
import './finance-management.css';

const props = defineProps<{
  categories: Category[];
  disabled: boolean;
  create: (name: string, kind: CategoryKind) => Promise<boolean>;
  update: (id: string, fields: { name?: string; active?: boolean }) => Promise<boolean>;
}>();

const name = ref('');
const kind = ref<CategoryKind>('expense');
const editing = ref<Category>();
const formError = ref('');
const dialog = ref<HTMLDialogElement>();
const groups = computed(() => ([
  { id: 'income', title: 'Categorias de receita', icon: PhArrowDownLeft },
  { id: 'expense', title: 'Categorias de despesa', icon: PhArrowUpRight },
] as const).map((group) => ({ ...group, items: [
  ...props.categories.filter((item) => item.kind === group.id && item.active),
  ...props.categories.filter((item) => item.kind === group.id && !item.active),
] })));

function openCategory(category?: Category) {
  editing.value = category;
  name.value = category?.name ?? '';
  kind.value = category?.kind ?? 'expense';
  formError.value = '';
  dialog.value?.showModal();
}

async function saveCategory() {
  formError.value = '';
  const value = name.value.trim();
  if (!value) {
    formError.value = 'Informe o nome da categoria.';
    return;
  }
  const item = editing.value;
  const saved = item ? await props.update(item.id, { name: value }) : await props.create(value, kind.value);
  if (saved) dialog.value?.close();
  else formError.value = 'Não foi possível salvar a categoria. Confira os dados e tente novamente.';
}

async function changeCategoryStatus() {
  const item = editing.value;
  if (!item) return;
  formError.value = '';
  if (await props.update(item.id, { active: !item.active })) dialog.value?.close();
  else formError.value = 'Não foi possível alterar a situação da categoria. Tente novamente.';
}
</script>

<template>
  <section class="finance-section managed-section" aria-labelledby="finance-categories-heading">
    <header class="managed-heading">
      <div>
        <h3 id="finance-categories-heading">Categorias</h3>
        <p>Organize as entradas e saídas da casa.</p>
      </div>
      <button type="button" :disabled="disabled" @click="openCategory()">
        <PhPlus :size="18" aria-hidden="true" /> Nova categoria
      </button>
    </header>
    <div class="managed-category-grid">
      <section v-for="group in groups" :key="group.id" class="managed-category-card"
        :data-kind="group.id" :aria-labelledby="`categories-${group.id}-heading`">
        <div class="managed-category-heading">
          <span class="managed-category-icon"><component :is="group.icon" :size="22" aria-hidden="true" /></span>
          <h4 :id="`categories-${group.id}-heading`">{{ group.title }}</h4>
        </div>
        <p v-if="!group.items.length" class="managed-category-empty">Nenhuma categoria cadastrada.</p>
        <ul v-else class="managed-category-list">
          <li v-for="item in group.items" :key="item.id">
            <span class="managed-category-icon"><PhTag :size="17" aria-hidden="true" /></span>
            <div class="managed-category-name">
              <strong>{{ item.name }}</strong>
              <small v-if="!item.active">Desativada</small>
            </div>
            <button class="managed-icon-button" type="button" :disabled="disabled" :aria-label="`Editar categoria ${item.name}`"
              @click="openCategory(item)">
              <PhPencilSimple :size="18" aria-hidden="true" />
            </button>
          </li>
        </ul>
      </section>
    </div>

    <dialog ref="dialog" class="managed-dialog" aria-labelledby="category-editor-heading">
      <div class="managed-dialog-content">
        <div class="managed-heading">
          <h4 id="category-editor-heading">{{ editing ? 'Editar categoria' : 'Nova categoria' }}</h4>
          <button class="managed-icon-button" type="button" aria-label="Fechar categoria" @click="dialog?.close()">
            <PhX :size="20" aria-hidden="true" />
          </button>
        </div>
        <form class="finance-form" @submit.prevent="saveCategory">
          <fieldset :disabled="disabled">
            <label>Nome<input v-model="name" required maxlength="120" autofocus></label>
            <label v-if="!editing">Tipo<select v-model="kind">
              <option value="expense">Despesa</option>
              <option value="income">Receita</option>
            </select></label>
            <p v-if="formError" class="finance-error" role="alert">{{ formError }}</p>
            <div class="finance-actions">
              <button type="submit">{{ editing ? 'Salvar categoria' : 'Cadastrar categoria' }}</button>
              <button v-if="editing" class="finance-secondary" type="button"
                :aria-label="`${editing.active ? 'Desativar' : 'Reativar'} categoria ${editing.name}`"
                @click="changeCategoryStatus">{{ editing.active ? 'Desativar' : 'Reativar' }}</button>
            </div>
          </fieldset>
        </form>
      </div>
    </dialog>
  </section>
</template>
