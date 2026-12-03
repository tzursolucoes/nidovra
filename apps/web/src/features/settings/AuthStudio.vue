<script setup lang="ts">
import AuthIcon from './AuthIcon.vue';
import './auth-studio.css';

const props = defineProps<{
  mode: 'login' | 'register' | 'verify' | 'connecting' | 'recover' | 'reset';
  theme: 'light' | 'dark';
  pending?: boolean;
}>();
const emit = defineEmits<{ theme: []; back: [] }>();
const screen = {
  login: { title: 'Bem-vindo de volta.', description: 'Acesse seu espaço financeiro familiar.', icon: 'wallet' },
  register: { title: 'Crie sua conta', description: 'Comece a organizar suas finanças em um só lugar.', icon: 'user' },
  recover: { title: 'Recuperar acesso', description: 'Informe seu e-mail para recuperar sua senha.', icon: 'lock' },
  verify: { title: 'Confirme seu e-mail', description: '', icon: 'mail' },
  reset: { title: 'Redefinir senha', description: '', icon: 'lock' },
  connecting: { title: 'Acesse sua conta', description: '', icon: 'wallet' },
};
const bars = [45, 62, 50, 78, 65, 93];
const months = ['Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
</script>

<template>
  <main id="nauth" :class="{ dark: props.theme === 'dark' }" aria-labelledby="auth-heading">
    <div class="layout">
      <section class="showcase" aria-label="Prévia ilustrativa da Visão geral">
        <div class="logo">nidovra<b>.</b></div>
        <div>
          <h2>Suas finanças.<br>Uma visão completa.</h2>
          <p>Organize suas contas, acompanhe seus objetivos e planeje o futuro da sua família.</p>
          <div class="preview">
            <div class="between"><strong>Visão geral</strong><span class="caption">Dez 2026 · Dados ilustrativos</span></div>
            <div class="balance">
              <div class="row"><AuthIcon name="wallet" /><span class="caption">Saldo disponível</span></div>
              <div class="value">R$ 13.784,50</div>
              <div class="between result"><span class="caption">Resultado do mês</span><strong>+ R$ 4.170</strong></div>
            </div>
            <div class="tiles">
              <div class="tile"><span class="gain"><AuthIcon name="down" /></span><div class="caption">Receitas</div><strong>R$ 8.450</strong></div>
              <div class="tile"><span class="expense"><AuthIcon name="up" /></span><div class="caption">Despesas</div><strong>R$ 4.280</strong></div>
            </div>
            <div class="tile flow">
              <strong>Fluxo financeiro</strong>
              <div class="chart" aria-hidden="true">
                <div v-for="height in bars" :key="height"><i :style="{ height: `${height}%` }" /><i :style="{ height: `${height * 0.55}%` }" /></div>
              </div>
              <div class="between caption months" aria-hidden="true"><span v-for="month in months" :key="month">{{ month }}</span></div>
            </div>
          </div>
        </div>
        <div class="row caption"><AuthIcon name="shield" /> Seu espaço financeiro privado.</div>
      </section>

      <section class="formside">
        <header class="between">
          <div class="logo">nidovra<b>.</b></div>
          <button class="iconbtn" type="button" aria-label="Alternar tema" :aria-pressed="props.theme === 'dark'" @click="emit('theme')">
            <AuthIcon :name="props.theme === 'dark' ? 'sun' : 'moon'" />
          </button>
        </header>
        <div class="formarea">
          <button v-if="props.mode !== 'login' && props.mode !== 'connecting'" type="button" class="link row back"
            :disabled="props.pending" @click="emit('back')"><AuthIcon name="back" /> Voltar ao login</button>
          <div class="screen-icon"><AuthIcon :name="screen[props.mode].icon" /></div>
          <h1 id="auth-heading">{{ screen[props.mode].title }}</h1>
          <p v-if="screen[props.mode].description" class="muted">{{ screen[props.mode].description }}</p>
          <slot />
          <div class="row secure"><AuthIcon name="shield" /> Acesso ao seu ambiente privado</div>
        </div>
        <footer class="foot">Nidovra · Finance Studio</footer>
      </section>
    </div>
  </main>
</template>
