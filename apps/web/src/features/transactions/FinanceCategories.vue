<script setup lang="ts">
import { nextTick, ref } from 'vue';
import type { Category, CategoryKind } from './finance-client';

const props = defineProps<{
  categories: Category[];
  disabled: boolean;
  create: (name: string, kind: CategoryKind) => Promise<boolean>;
  update: (id: string, fields: { name?: string; active?: boolean }) => Promise<boolean>;
}>();

const name = ref('');
const kind = ref<CategoryKind>('expense');
const editing = ref<{ id: string; name: string }>();
const editInput = ref<HTMLInputElement>();

async function createCategory() {
  if (name.value.trim() && await props.create(name.value.trim(), kind.value)) name.value = '';
}

async function editCategory(category: Category) {
  editing.value = { id: category.id, name: category.name };
  await nextTick();
  editInput.value?.focus();
}

async function commitEdit() {
  const value = editing.value;
  if (value?.name.trim() && await props.update(value.id, { name: value.name.trim() })) editing.value = undefined;
}
</script>

<template>
  <section class="finance-section" aria-labelledby="finance-categories-heading">
    <h3 id="finance-categories-heading">Categorias</h3>
    <p v-if="!categories.length" class="finance-muted">Nenhuma categoria cadastrada.</p>
    <ul v-else class="finance-list">
      <li v-for="item in categories" :key="item.id" class="finance-row">
        <div>
          <strong>{{ item.name }}</strong>
          <small>{{ item.kind === 'income' ? 'Receita' : 'Despesa' }}<template v-if="!item.active"> · Desativada</template></small>
        </div>
        <div class="finance-actions">
          <button class="finance-secondary" type="button" :disabled="disabled" :aria-label="`Editar categoria ${item.name}`"
            @click="editCategory(item)">Editar</button>
          <button class="finance-secondary" type="button" :disabled="disabled"
            :aria-label="`${item.active ? 'Desativar' : 'Reativar'} categoria ${item.name}`"
            @click="update(item.id, { active: !item.active })">{{ item.active ? 'Desativar' : 'Reativar' }}</button>
        </div>
      </li>
    </ul>
    <form v-if="editing" class="finance-form finance-box" aria-label="Editar categoria" @submit.prevent="commitEdit">
      <fieldset :disabled="disabled">
        <label>Editar nome da categoria<input ref="editInput" v-model="editing.name" required maxlength="120"></label>
        <div class="finance-actions">
          <button type="submit">Salvar categoria</button>
          <button class="finance-secondary" type="button" @click="editing = undefined">Cancelar</button>
        </div>
      </fieldset>
    </form>
    <form class="finance-form finance-box" aria-label="Nova categoria" @submit.prevent="createCategory">
      <fieldset :disabled="disabled">
        <legend>Nova categoria</legend>
        <label>Nome<input v-model="name" required maxlength="120"></label>
        <label>Tipo<select v-model="kind">
          <option value="expense">Despesa</option>
          <option value="income">Receita</option>
        </select></label>
        <button type="submit">Cadastrar categoria</button>
      </fieldset>
    </form>
  </section>
</template>
