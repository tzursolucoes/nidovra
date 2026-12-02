<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, ref, watch } from 'vue';
import {
  PhArrowRight, PhCreditCard, PhDotsThree, PhHouse, PhListBullets, PhMoon, PhPlus,
  PhPencilSimple, PhSignOut, PhSun, PhTag, PhUsersThree, PhWallet, PhX,
} from '@phosphor-icons/vue';
import {
  createIdentityClient, IdentityError, type HouseholdMember, type SessionContext,
} from './identity-client';

const FinancePanel = defineAsyncComponent(() => import('../transactions/FinancePanel.vue'));
let client: ReturnType<typeof createIdentityClient> | undefined;
let sessionRevision = 0;
let keysActor: string | undefined;
let verificationLogin: { address: string; password: string } | undefined;
let nextField: 'code' | 'password' | undefined;
const session = ref<SessionContext>();
const members = ref<HouseholdMember[]>([]);
const membersLoaded = ref(false);
const householdId = ref('');
const name = ref('');
const renameDraft = ref<string | null>(null);
const renameInput = ref<HTMLInputElement | null>(null);
const managementDialog = ref<HTMLDialogElement | null>(null);
const managementAction = ref<'rename' | 'invite'>();
const inviteEmailInput = ref<HTMLInputElement | null>(null);
const email = ref('');
const invitation = ref('');
const inviteToken = ref('');
const inviteRecipient = ref('');
const inviteTokenInput = ref<HTMLInputElement | null>(null);
const copyStatus = ref('');
const familyHeading = ref<HTMLHeadingElement | null>(null);
const authMode = ref<'login' | 'register' | 'verify' | 'connecting' | 'recover' | 'reset'>('connecting');
const accountName = ref('');
const accountEmail = ref('');
const accountPassword = ref('');
const verifiedAddress = ref<string>();
const emailVerified = computed(() => verifiedAddress.value === accountEmail.value.trim().toLowerCase());
const verificationCode = ref('');
const passwordInput = ref<HTMLInputElement | null>(null);
const codeInput = ref<HTMLInputElement | null>(null);
const registering = computed(() => authMode.value === 'register');
const error = ref('');
const notice = ref('');
const pending = ref(false);
const keys = new Map<string, string>();
const selected = computed(() => session.value?.memberships.find((item) => item.householdId === householdId.value));
const financeViews = {
  overview: { label: 'Início', icon: PhHouse },
  ledger: { label: 'Extrato', icon: PhListBullets },
  accounts: { label: 'Contas', icon: PhWallet },
  cards: { label: 'Cartões', icon: PhCreditCard },
  categories: { label: 'Categorias', icon: PhTag },
} as const;
type FinanceView = keyof typeof financeViews;
type WorkspaceView = FinanceView | 'family' | 'more';
const railViews = { ...financeViews, family: { label: 'Família', icon: PhUsersThree } } as const;
const workspaceView = ref<WorkspaceView>('overview');
const workspaceTitle = computed(() => workspaceView.value === 'more' ? 'Mais' : railViews[workspaceView.value].label);
const familyInitials = computed(() => (selected.value?.householdName ?? 'N').trim().split(/\s+/u)
  .slice(0, 2).map((word) => Array.from(word)[0] ?? '').join('').toLocaleUpperCase('pt-BR'));
const financeView = computed<FinanceView | null>(() => {
  const view = workspaceView.value;
  return view === 'family' || view === 'more' ? null : view;
});
const inFinance = computed(() => financeView.value !== null);
const actionRequest = ref(0);
const theme = ref<'light' | 'dark'>('light');
const themeKey = 'nidovra-theme';

watch([() => session.value?.user.id, householdId], resetWorkspace);

function resetWorkspace() {
  workspaceView.value = 'overview';
  actionRequest.value = 0;
  closeManagement();
  managementAction.value = undefined;
}

function navigate(view: WorkspaceView, moveFocus = true) {
  if (workspaceView.value === view) return;
  workspaceView.value = view;
  if (moveFocus) void nextTick(() => familyHeading.value?.focus());
}

function requestMovement() {
  navigate('ledger', false);
  actionRequest.value += 1;
}

function restoreTheme() {
  try {
    if (globalThis.localStorage?.getItem(themeKey) === 'dark') theme.value = 'dark';
  } catch {
    // A preferência da sessão segue disponível quando o navegador restringe armazenamento.
  }
}

function toggleTheme() {
  theme.value = theme.value === 'light' ? 'dark' : 'light';
  try {
    globalThis.localStorage?.setItem(themeKey, theme.value);
  } catch {
    // Mantém a nova aparência na sessão atual.
  }
}

const errors: Record<number, string> = {
  401: 'Entre na sua conta para acessar sua família.',
  403: 'Sua conta não pode realizar esta operação.',
  404: 'O registro não está disponível para sua conta.',
  409: 'A operação não está mais disponível. Atualize a página e tente novamente.',
  422: 'Confira os dados informados e tente novamente.',
  429: 'Aguarde um pouco antes de tentar novamente.',
  503: 'Serviço temporariamente indisponível. Tente novamente em instantes.',
};

function idempotencyKey(operation: string) {
  const previous = keys.get(operation);
  if (previous) return previous;
  const key = crypto.randomUUID();
  keys.set(operation, key);
  return key;
}

function api() {
  return client ??= createIdentityClient(fetch, import.meta.env.VITE_API_BASE_URL);
}

function returnToLogin() {
  sessionRevision += 1;
  session.value = undefined;
  resetWorkspace();
  members.value = [];
  membersLoaded.value = false;
  inviteToken.value = '';
  inviteRecipient.value = '';
  renameDraft.value = null;
  authMode.value = 'login';
}

async function run(operation: () => Promise<unknown>) {
  if (pending.value) return;
  pending.value = true;
  error.value = '';
  notice.value = '';
  try {
    await operation();
  } catch (failure) {
    const status = failure instanceof IdentityError ? failure.status : undefined;
    if (status === 401) returnToLogin();
    if (failure instanceof IdentityError && failure.code === 'ACTIVE_FAMILY_EXISTS') {
      error.value = 'Esta conta já participa de uma família ativa. Atualize a página para carregar sua família.';
    } else {
      error.value = status === 503 && authMode.value === 'connecting' && !session.value
        ? 'Não foi possível carregar sua sessão agora. Tente novamente em instantes.'
        : errors[status ?? 0] ?? 'Não foi possível concluir a operação. Tente novamente.';
    }
  } finally {
    pending.value = false;
    if (nextField) {
      const field = nextField === 'code' ? codeInput : passwordInput;
      nextField = undefined;
      await nextTick();
      field.value?.focus();
    }
  }
}

async function loadMembers() {
  const revision = sessionRevision;
  const id = householdId.value;
  members.value = [];
  membersLoaded.value = false;
  inviteToken.value = '';
  inviteRecipient.value = '';
  if (!id) return;
  const result = await api().members(id);
  if (revision !== sessionRevision || id !== householdId.value) return;
  members.value = result.members;
  membersLoaded.value = true;
}

async function loadSession(preferredId = householdId.value) {
  const revision = sessionRevision;
  const context = await api().session();
  if (revision === sessionRevision) await applySession(context, preferredId);
}

async function applySession(context: SessionContext, preferredId = householdId.value) {
  // Uma falha temporária preserva as chaves e a troca confirmada de ator as descarta.
  if (keysActor !== context.user.id) {
    keys.clear();
    name.value = '';
    email.value = '';
    invitation.value = '';
    keysActor = context.user.id;
  }
  session.value = context;
  accountPassword.value = '';
  verificationLogin = undefined;
  householdId.value = context.memberships.find((item) => item.householdId === preferredId)?.householdId
    ?? context.memberships[0]?.householdId ?? '';
  await loadMembers();
}

function switchAuthMode(mode: 'login' | 'register' | 'recover' = authMode.value === 'login' ? 'register' : 'login') {
  authMode.value = mode;
  accountPassword.value = '';
  verificationCode.value = '';
  verificationLogin = undefined;
  verifiedAddress.value = undefined;
  error.value = '';
  notice.value = '';
}

function requestPasswordReset() {
  return run(async () => {
    accountEmail.value = accountEmail.value.trim();
    await api().requestPasswordReset(accountEmail.value);
    verificationCode.value = '';
    authMode.value = 'reset';
    notice.value = 'Se houver uma conta com esse e-mail, você receberá um código.';
    nextField = 'code';
  });
}

function resetPassword() {
  return run(async () => {
    const password = accountPassword.value;
    accountPassword.value = '';
    try {
      await api().resetPassword(accountEmail.value, verificationCode.value.trim(), password);
    } catch (failure) {
      if (failure instanceof IdentityError && [400, 401, 403, 404, 422].includes(failure.status)) {
        error.value = 'Confira o código e a nova senha. Se o código expirou, peça um novo.';
        return;
      }
      throw failure;
    }
    switchAuthMode('login');
    notice.value = 'Senha redefinida. Entre com a nova senha.';
    nextField = 'password';
  });
}

function requestVerification(address: string, password: string) {
  accountEmail.value = address;
  verificationLogin = { address, password };
  authMode.value = 'verify';
  nextField = 'code';
}

async function checkSession() {
  try {
    await loadSession();
    return null;
  } catch (failure) {
    if (!(failure instanceof IdentityError && [401, 403].includes(failure.status))) throw failure;
    returnToLogin();
    if (emailVerified.value) nextField = 'password';
    return failure.status;
  }
}

async function connectVerifiedSession(address: string, password?: string) {
  const context = await api().sessionAfterVerification(address, password);
  if (context) {
    await applySession(context);
  } else {
    returnToLogin();
    nextField = 'password';
  }
}

function retrySession() {
  return run(emailVerified.value ? () => connectVerifiedSession(accountEmail.value.trim()) : checkSession);
}

function submitAuth() {
  return run(async () => {
    const password = accountPassword.value;
    accountPassword.value = '';
    const address = accountEmail.value.trim();
    if (registering.value) {
      await api().signUp(accountName.value.trim(), address, password);
      accountName.value = '';
      requestVerification(address, password);
      return;
    }
    try {
      await api().signIn(address, password);
    } catch (failure) {
      if (failure instanceof IdentityError && failure.status === 401) {
        error.value = 'E-mail ou senha incorretos.';
        return;
      }
      if (failure instanceof IdentityError && failure.status === 403) {
        requestVerification(address, password);
        return;
      }
      throw failure;
    }
    authMode.value = 'connecting';
    if (emailVerified.value) {
      await connectVerifiedSession(address);
      return;
    }
    const status = await checkSession();
    if (status === 403) {
      requestVerification(address, password);
    } else if (status === 401) {
      error.value = 'A sessão não iniciou. Tente entrar novamente.';
      nextField = 'password';
    }
  });
}

function resendVerification() {
  return run(async () => {
    await api().sendVerificationCode(accountEmail.value.trim());
    verificationCode.value = '';
    notice.value = 'Confira sua caixa de entrada para receber o código.';
  });
}

function verifyEmail() {
  return run(async () => {
    const address = accountEmail.value.trim();
    try {
      await api().verifyEmail(address, verificationCode.value.trim());
    } catch (failure) {
      if (failure instanceof IdentityError && [400, 401, 422].includes(failure.status)) {
        error.value = 'Código inválido ou expirado. Confira o código ou peça um novo.';
        return;
      }
      throw failure;
    }
    verificationCode.value = '';
    verifiedAddress.value = address.toLowerCase();
    authMode.value = 'connecting';
    const password = verificationLogin?.address === address ? verificationLogin.password : undefined;
    verificationLogin = undefined;
    await connectVerifiedSession(address, password);
  });
}

function signOut() {
  return run(async () => {
    await api().signOut();
    returnToLogin();
    verifiedAddress.value = undefined;
    accountPassword.value = '';
    verificationLogin = undefined;
    householdId.value = '';
    name.value = '';
    email.value = '';
    invitation.value = '';
    keys.clear();
    keysActor = undefined;
    notice.value = 'Sessão encerrada.';
  });
}

function createHousehold() {
  return run(async () => {
    const revision = sessionRevision;
    const operation = `criar:${name.value.trim()}`;
    const result = await api().createHousehold(name.value.trim(), idempotencyKey(operation));
    keys.delete(operation);
    if (revision !== sessionRevision) return;
    name.value = '';
    notice.value = 'Família criada.';
    await loadSession(result.id);
    await nextTick();
    familyHeading.value?.focus();
  });
}

function changeHousehold() {
  renameDraft.value = null;
  return run(loadMembers);
}

async function openRename() {
  if (selected.value?.role !== 'admin') return;
  renameDraft.value = selected.value.householdName;
  managementAction.value = 'rename';
  error.value = '';
  await nextTick();
  managementDialog.value?.showModal();
  renameInput.value?.focus();
  renameInput.value?.select();
}

async function openInvitation() {
  if (selected.value?.role !== 'admin') return;
  managementAction.value = 'invite';
  error.value = '';
  await nextTick();
  managementDialog.value?.showModal();
  inviteEmailInput.value?.focus();
}

function closeManagement() {
  managementDialog.value?.close();
}

function resetManagement() {
  managementAction.value = undefined;
  renameDraft.value = null;
}

function renameHousehold() {
  return run(async () => {
    const context = session.value;
    const household = selected.value;
    const newName = renameDraft.value?.trim();
    if (!context || household?.role !== 'admin') return;
    if (!newName) {
      error.value = 'Digite um nome para a família.';
      return;
    }
    const renamed = await api().renameHousehold(household.householdId, newName);
    if (session.value !== context || householdId.value !== household.householdId) return;
    session.value = {
      ...context,
      memberships: context.memberships.map((membership) => membership.householdId === renamed.id
        ? { ...membership, householdName: renamed.name } : membership),
    };
    closeManagement();
    notice.value = 'Nome da família atualizado.';
    await nextTick();
    familyHeading.value?.focus();
  });
}

function createInvitation() {
  return run(async () => {
    const revision = sessionRevision;
    const id = householdId.value;
    inviteToken.value = '';
    inviteRecipient.value = '';
    copyStatus.value = '';
    const address = email.value.trim();
    const operation = `convidar:${id}:${address}`;
    const result = await api().invite(id, address, idempotencyKey(operation));
    keys.delete(operation);
    if (revision !== sessionRevision || id !== householdId.value) return;
    email.value = '';
    inviteRecipient.value = address;
    inviteToken.value = result.token;
    await nextTick();
    inviteTokenInput.value?.focus();
  });
}

async function copyInvitation() {
  const token = inviteToken.value;
  if (!token) return;
  copyStatus.value = '';
  try {
    await navigator.clipboard.writeText(token);
    if (inviteToken.value === token) copyStatus.value = 'Código copiado.';
  } catch {
    if (inviteToken.value !== token) return;
    inviteTokenInput.value?.focus();
    inviteTokenInput.value?.select();
    copyStatus.value = 'Código selecionado para copiar manualmente.';
  }
}

function acceptInvitation() {
  return run(async () => {
    const revision = sessionRevision;
    const result = await api().accept(invitation.value.trim());
    if (revision !== sessionRevision) return;
    invitation.value = '';
    notice.value = 'Convite aceito.';
    await loadSession(result.householdId);
    await nextTick();
    familyHeading.value?.focus();
  });
}

function revokeMembership(member: HouseholdMember, position: number) {
  if (!window.confirm(`Remover o acesso de Integrante ${position} a esta família?`)) return;
  void run(async () => {
    await api().revoke(householdId.value, member.id);
    notice.value = 'Acesso removido.';
    await loadMembers();
  });
}

onMounted(() => {
  restoreTheme();
  void run(checkSession);
});
</script>

<template>
  <main class="identity-page" :class="[session ? 'family-page' : 'access-page', { 'workspace-page': selected }]"
    :data-theme="selected ? theme : undefined">
    <div v-if="!session" class="access-layout">
      <div class="access-content">
        <header class="brand">
          <span class="brand-mark" aria-hidden="true">N</span>
          <p>Nidovra</p>
        </header>

        <p v-if="emailVerified" class="message success" role="status">
          E-mail confirmado.<template v-if="authMode === 'login'"> Entre com a sua senha.</template>
        </p>
        <p v-if="error" class="message failure" role="alert">{{ error }}</p>
        <p v-if="notice" class="message success" role="status">{{ notice }}</p>

        <section v-if="authMode === 'connecting'" class="access-form" aria-labelledby="session-heading">
          <h1 id="session-heading">Acesse sua conta</h1>
          <p v-if="pending" role="status">Carregando sua sessão…</p>
          <button v-else type="button" @click="retrySession">Tentar carregar sessão</button>
        </section>

        <form v-else-if="authMode === 'verify'" class="access-form" aria-labelledby="verify-heading"
          @submit.prevent="verifyEmail">
          <h1 id="verify-heading">Confirme seu e-mail</h1>
          <p>Informe o código de verificação enviado para <strong>{{ accountEmail }}</strong>.</p>
          <label for="verification-code">
            Código de verificação
            <input id="verification-code" ref="codeInput" v-model="verificationCode" inputmode="numeric"
              autocomplete="one-time-code" maxlength="32" required :disabled="pending">
          </label>
          <button type="submit" :disabled="pending">{{ pending ? 'Aguarde…' : 'Confirmar código' }}</button>
          <div class="access-actions">
            <button class="secondary" type="button" :disabled="pending" @click="resendVerification">Reenviar código</button>
            <button class="secondary" type="button" :disabled="pending" @click="switchAuthMode('login')">Voltar ao login</button>
          </div>
        </form>

        <form v-else-if="authMode === 'recover'" class="access-form" aria-labelledby="recovery-heading"
          @submit.prevent="requestPasswordReset">
          <h1 id="recovery-heading">Recuperar senha</h1>
          <label for="recovery-email">
            E-mail da conta
            <input id="recovery-email" v-model="accountEmail" type="email" autocomplete="username"
              maxlength="254" required :disabled="pending">
          </label>
          <button type="submit" :disabled="pending">{{ pending ? 'Aguarde…' : 'Solicitar código' }}</button>
          <button class="secondary" type="button" :disabled="pending" @click="switchAuthMode('login')">Voltar ao login</button>
        </form>

        <form v-else-if="authMode === 'reset'" class="access-form" aria-labelledby="reset-heading"
          @submit.prevent="resetPassword">
          <h1 id="reset-heading">Redefinir senha</h1>
          <p>Informe o código de recuperação para <strong>{{ accountEmail }}</strong>.</p>
          <label for="recovery-code">
            Código de recuperação
            <input id="recovery-code" ref="codeInput" v-model="verificationCode" inputmode="numeric"
              autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required :disabled="pending">
          </label>
          <label for="new-password">
            Nova senha
            <input id="new-password" v-model="accountPassword" type="password" autocomplete="new-password"
              minlength="8" maxlength="128" required :disabled="pending">
          </label>
          <button type="submit" :disabled="pending">{{ pending ? 'Aguarde…' : 'Redefinir senha' }}</button>
          <div class="access-actions">
            <button class="secondary" type="button" :disabled="pending" @click="requestPasswordReset">Reenviar código</button>
            <button class="secondary" type="button" :disabled="pending" @click="switchAuthMode('recover')">Alterar e-mail</button>
            <button class="secondary" type="button" :disabled="pending" @click="switchAuthMode('login')">Voltar ao login</button>
          </div>
        </form>

        <form v-else class="access-form" aria-labelledby="access-heading" @submit.prevent="submitAuth">
          <h1 id="access-heading">{{ registering ? 'Criar conta' : 'Entrar' }}</h1>
          <p>{{ registering ? 'Use um e-mail que você possa confirmar.' : 'Organize as finanças da sua casa.' }}</p>
          <label v-if="registering" for="account-name">
            Nome
            <input id="account-name" v-model="accountName" autocomplete="name" maxlength="120" required :disabled="pending">
          </label>
          <label for="account-email">
            E-mail
            <input id="account-email" v-model="accountEmail" type="email" autocomplete="username"
              maxlength="254" required :disabled="pending">
          </label>
          <label for="account-password">
            Senha
            <input id="account-password" ref="passwordInput" v-model="accountPassword" type="password"
              :autocomplete="registering ? 'new-password' : 'current-password'"
              :minlength="registering ? 8 : undefined" maxlength="128" required :disabled="pending">
          </label>
          <button type="submit" :disabled="pending">
            {{ pending ? 'Aguarde…' : registering ? 'Criar conta' : 'Entrar' }}
          </button>
          <button v-if="!registering" class="secondary" type="button" :disabled="pending"
            @click="switchAuthMode('recover')">Esqueci minha senha</button>
          <button class="secondary switch-mode" type="button" :disabled="pending" @click="switchAuthMode()">
            {{ registering ? 'Já tenho conta' : 'Criar uma conta' }}
          </button>
        </form>
      </div>
      <aside class="access-art" aria-hidden="true"></aside>
    </div>

    <div v-else class="family-shell" :class="{ 'workspace-shell': selected }">
      <aside v-if="selected" class="workspace-rail" aria-label="Menu principal">
        <span class="workspace-monogram" role="img" aria-label="Nidovra">N</span>
        <nav class="workspace-rail-nav" aria-label="Telas do Nidovra">
          <button v-for="(item, key) in railViews" :key="key" type="button"
            :aria-current="workspaceView === key ? 'page' : undefined" @click="navigate(key)">
            <component :is="item.icon" :size="21" :weight="workspaceView === key ? 'fill' : 'regular'" aria-hidden="true" />
            <span>{{ item.label }}</span>
          </button>
        </nav>
        <button type="button" class="workspace-avatar workspace-rail-avatar" aria-label="Abrir família"
          @click="navigate('family')">{{ familyInitials }}</button>
      </aside>

      <header v-if="selected" class="workspace-topbar">
        <div class="workspace-context">
          <span class="workspace-monogram workspace-mobile-brand" role="img" aria-label="Nidovra">N</span>
          <span class="workspace-context-icon" aria-hidden="true"><PhUsersThree :size="23" /></span>
          <h1 id="family-heading" ref="familyHeading" tabindex="-1"
            :aria-label="`${workspaceTitle} — ${selected.householdName}`" :title="selected.householdName">{{ selected.householdName }}</h1>
        </div>
        <div class="workspace-top-actions">
          <button class="workspace-theme" type="button" :aria-pressed="theme === 'dark'"
            aria-label="Tema escuro" @click="toggleTheme">
            <PhSun v-if="theme === 'dark'" :size="21" aria-hidden="true" />
            <PhMoon v-else :size="21" aria-hidden="true" />
          </button>
          <button type="button" class="workspace-avatar" aria-label="Abrir família"
            @click="navigate('family')">{{ familyInitials }}</button>
        </div>
      </header>

      <header v-else class="family-header">
        <div class="brand">
          <span class="brand-mark" aria-hidden="true">N</span>
          <p>Nidovra</p>
        </div>
        <div class="family-account">
          <span>{{ session.user.email }}</span>
          <button class="secondary" type="button" :disabled="pending" @click="signOut">Sair</button>
        </div>
      </header>

      <section v-if="!selected" class="family-hero" aria-labelledby="family-heading">
        <div class="family-hero-copy">
          <h1 id="family-heading" ref="familyHeading" tabindex="-1">Configure sua família</h1>
          <p>Crie seu próprio espaço familiar ou use o código de um convite que você recebeu.</p>
        </div>
        <div class="family-hero-art" aria-hidden="true"></div>
      </section>

      <div v-if="!managementAction && (pending || error || notice)" class="family-feedback">
        <p v-if="pending" role="status">Aguarde…</p>
        <p v-if="error" class="message failure" role="alert">{{ error }}</p>
        <p v-if="notice" class="message success" role="status">{{ notice }}</p>
      </div>

      <FinancePanel v-if="selected" v-show="inFinance" :key="`${session.user.id}:${selected.householdId}`"
        :household-id="selected.householdId" :view="financeView" :action-request="actionRequest" :theme="theme"
        @navigate="navigate" @session-expired="returnToLogin" />

      <section v-if="selected && workspaceView === 'more'" class="family-card workspace-more" aria-labelledby="more-heading">
        <h2 id="more-heading">Mais</h2>
        <button type="button" class="workspace-option" @click="navigate('cards')">
          <PhCreditCard :size="22" aria-hidden="true" />
          <span><strong>Cartões</strong><small>Compras, parcelas e faturas</small></span>
          <PhArrowRight :size="18" aria-hidden="true" />
        </button>
        <button type="button" class="workspace-option" @click="navigate('categories')">
          <PhTag :size="22" aria-hidden="true" />
          <span><strong>Categorias</strong><small>Organize receitas e despesas</small></span>
          <PhArrowRight :size="18" aria-hidden="true" />
        </button>
        <button type="button" class="workspace-option" @click="navigate('family')">
          <PhUsersThree :size="22" aria-hidden="true" />
          <span><strong>Família e conta</strong><small>Gerencie quem tem acesso</small></span>
          <PhArrowRight :size="18" aria-hidden="true" />
        </button>
      </section>

      <div v-if="!selected || workspaceView === 'family'" class="family-grid">
        <header v-if="selected" class="workspace-family-title">
          <div>
            <h2>Família</h2>
            <p>Gerencie quem tem acesso ao espaço.</p>
          </div>
          <button v-if="selected.role === 'admin'" type="button" :disabled="pending" @click="openInvitation">
            <PhPlus :size="18" aria-hidden="true" /> Convidar integrante
          </button>
        </header>
        <section v-if="selected" class="family-card people-card" aria-labelledby="people-heading">
          <header class="people-heading">
            <h2 id="people-heading">Integrantes</h2>
            <span v-if="membersLoaded" class="member-count">
              {{ members.length }} {{ members.length === 1 ? 'integrante' : 'integrantes' }}
            </span>
          </header>
          <template v-if="session.memberships.length > 1">
            <label class="family-field" for="household">
              Família com vínculo anterior
              <select id="household" v-model="householdId" :disabled="pending"
                aria-describedby="legacy-family-help" @change="changeHousehold">
                <option v-for="item in session.memberships" :key="item.householdId" :value="item.householdId">
                  {{ item.householdName }}
                </option>
              </select>
            </label>
            <p id="legacy-family-help" class="family-note">Esta conta tem vínculos anteriores em mais de uma família.</p>
          </template>
          <ul v-if="membersLoaded && members.length" class="member-list">
            <li v-for="(member, index) in members" :key="member.id" class="member-row">
              <span class="member-avatar" aria-hidden="true">{{ member.authUserId === session.user.id ? 'V' : 'I' }}</span>
              <span class="member-label">
                <strong>{{ member.authUserId === session.user.id ? 'Você' : `Integrante ${index + 1}` }}</strong>
                <small>{{ member.role === 'admin' ? 'Administrador' : 'Membro' }}</small>
              </span>
              <button v-if="selected.role === 'admin' && member.authUserId !== session.user.id"
                class="secondary remove-access" type="button" :disabled="pending"
                :aria-label="`Remover acesso de Integrante ${index + 1}`" @click="revokeMembership(member, index + 1)">
                Remover acesso
              </button>
            </li>
          </ul>
          <p v-else-if="membersLoaded">Nenhum integrante foi encontrado para esta família.</p>
          <button v-else-if="!pending" class="secondary" type="button" @click="run(loadMembers)">Tentar carregar integrantes</button>
        </section>

        <section v-if="selected" class="family-card workspace-family-space" aria-labelledby="space-heading">
          <header>
            <span aria-hidden="true"><PhUsersThree :size="20" /></span>
            <h2 id="space-heading">Espaço familiar</h2>
          </header>
          <b>{{ selected.householdName }}</b>
          <button v-if="selected.role === 'admin'" class="secondary" type="button"
            :disabled="pending" @click="openRename">
            <PhPencilSimple :size="18" aria-hidden="true" /> Editar nome da família
          </button>
        </section>

        <dialog v-if="selected?.role === 'admin'" ref="managementDialog" class="workspace-dialog"
          aria-labelledby="management-dialog-heading" @close="resetManagement">
          <header>
            <h2 id="management-dialog-heading">{{ managementAction === 'rename' ? 'Editar nome' : 'Convidar integrante' }}</h2>
            <button class="workspace-theme" type="button" aria-label="Fechar" @click="closeManagement">
              <PhX :size="20" aria-hidden="true" />
            </button>
          </header>
          <p v-if="error" class="message failure" role="alert">{{ error }}</p>
          <form v-if="managementAction === 'rename'" class="family-form" @submit.prevent="renameHousehold">
            <label class="family-field" for="rename-household">
              Nome da família
              <input id="rename-household" ref="renameInput" v-model="renameDraft" maxlength="120"
                required :disabled="pending">
            </label>
            <button type="submit" :disabled="pending">Salvar nome</button>
          </form>
          <template v-else-if="managementAction === 'invite'">
            <form class="family-form" @submit.prevent="createInvitation">
              <label class="family-field" for="invite-email">
                E-mail da pessoa convidada
                <input id="invite-email" ref="inviteEmailInput" v-model="email" type="email" maxlength="254" required :disabled="pending"
                  placeholder="nome@exemplo.com" aria-describedby="invite-help">
              </label>
              <p id="invite-help">Envie o código para a pessoa convidada. Ela pode aceitá-lo com esse e-mail se ainda estiver sem família ativa.</p>
              <button type="submit" :disabled="pending">Gerar código de convite</button>
            </form>
            <div v-if="inviteToken" class="issued-invite">
              <label class="family-field" for="invite-token">
                Código de uso único
                <input id="invite-token" ref="inviteTokenInput" :value="inviteToken" readonly autocomplete="off">
              </label>
              <p>Compartilhe somente com {{ inviteRecipient }}.</p>
              <button type="button" class="secondary" :disabled="pending" @click="copyInvitation">Copiar código</button>
              <p v-if="copyStatus" role="status">{{ copyStatus }}</p>
            </div>
          </template>
        </dialog>

        <section v-if="!selected" class="family-card next-card" aria-labelledby="next-heading">
          <h2 id="next-heading">Como começar</h2>
          <p>Escolha um nome para o espaço da casa. Se alguém já criou a família, use o código recebido.</p>
          <form class="family-form" @submit.prevent="createHousehold">
            <label class="family-field" for="household-name">
              Nome da família
              <input id="household-name" v-model="name" maxlength="120" required :disabled="pending" placeholder="Ex.: Casa Oliveira">
            </label>
            <button type="submit" :disabled="pending">Criar minha família</button>
          </form>
        </section>

        <section v-if="!selected" class="family-card family-options" aria-labelledby="options-heading">
          <h2 id="options-heading">Já recebeu um convite?</h2>
          <details>
            <summary>Aceitar convite</summary>
            <form class="family-form" @submit.prevent="acceptInvitation">
              <p id="accept-help">Entre com o e-mail para o qual o convite foi criado e cole o código recebido.</p>
              <label class="family-field" for="accept-token">
                Código do convite
                <input id="accept-token" v-model="invitation" autocomplete="off" spellcheck="false" required
                  :disabled="pending" aria-describedby="accept-help">
              </label>
              <button type="submit" :disabled="pending">Confirmar convite</button>
            </form>
          </details>
        </section>

        <section v-if="selected" class="family-card workspace-profile" aria-labelledby="profile-heading">
          <h2 id="profile-heading">Sua conta</h2>
          <p>{{ session.user.email }}</p>
          <button class="secondary" type="button" :disabled="pending" @click="signOut">
            <PhSignOut :size="20" aria-hidden="true" /> Sair
          </button>
        </section>
      </div>

      <footer v-if="!selected" class="family-footer">
        <p>As movimentações ficam disponíveis após criar uma família ou aceitar um convite.</p>
      </footer>

      <nav v-if="selected" class="workspace-dock" aria-label="Navegação móvel">
        <button type="button" :aria-current="workspaceView === 'overview' ? 'page' : undefined" @click="navigate('overview')">
          <PhHouse :size="21" :weight="workspaceView === 'overview' ? 'fill' : 'regular'" aria-hidden="true" />
          <span>Início</span>
        </button>
        <button type="button" :aria-current="workspaceView === 'ledger' ? 'page' : undefined" @click="navigate('ledger')">
          <PhListBullets :size="21" :weight="workspaceView === 'ledger' ? 'fill' : 'regular'" aria-hidden="true" />
          <span>Extrato</span>
        </button>
        <button type="button" class="workspace-dock-add" aria-label="Novo lançamento" @click="requestMovement">
          <PhPlus :size="24" weight="bold" aria-hidden="true" />
        </button>
        <button type="button" :aria-current="workspaceView === 'accounts' ? 'page' : undefined" @click="navigate('accounts')">
          <PhWallet :size="21" :weight="workspaceView === 'accounts' ? 'fill' : 'regular'" aria-hidden="true" />
          <span>Contas</span>
        </button>
        <button type="button" :aria-current="!inFinance || workspaceView === 'categories' || workspaceView === 'cards' ? 'page' : undefined"
          @click="navigate('more')">
          <PhDotsThree :size="23" weight="bold" aria-hidden="true" />
          <span>Mais</span>
        </button>
      </nav>
    </div>
  </main>
</template>

<style scoped>
:global(body) { margin: 0; }

.identity-page:not(.workspace-page) {
  --canvas: #f6f7f3;
  --surface: #fff;
  --ink: #172b26;
  --muted: #52665c;
  --accent: #183e35;
  --line: #dfe6e0;
}

.identity-page {
  box-sizing: border-box;
  max-inline-size: 42rem;
  margin-inline: auto;
  padding: clamp(1rem, 5vw, 2rem);
  color: var(--ink);
  font-family: var(--body-font, Inter, system-ui, sans-serif);
  line-height: 1.5;
}

.access-page {
  display: grid;
  align-items: center;
  max-inline-size: none;
  min-block-size: 100svh;
  padding: clamp(1rem, 4vw, 3rem);
  background: var(--canvas);
}

.access-layout {
  display: grid;
  width: min(100%, 31rem);
  margin-inline: auto;
  border: 1px solid var(--line);
  border-radius: 1.25rem;
  background: var(--surface);
  box-shadow: 0 18px 64px #172b260d;
}

.access-content {
  box-sizing: border-box;
  min-inline-size: 0;
  align-self: center;
  padding: clamp(1rem, 5vw, 3.5rem);
}

.brand {
  display: flex;
  align-items: center;
  gap: .75rem;
  margin-block-end: clamp(1.5rem, 4vw, 3rem);
}

.brand p {
  margin: 0;
  color: var(--accent);
  font-family: Georgia, serif;
  font-size: 1.375rem;
  font-weight: 700;
  letter-spacing: -.025em;
}

.brand-mark {
  display: grid;
  place-items: center;
  inline-size: 2.5rem;
  block-size: 2.5rem;
  border-radius: .75rem;
  color: #fff;
  background: var(--accent);
  font: 700 1.125rem Georgia, serif;
}

.access-art { display: none; }

h1, h2 {
  margin: 0;
  font-family: 'Plus Jakarta Sans', Inter, system-ui, sans-serif;
  font-weight: 750;
  line-height: 1.13;
  letter-spacing: -.045em;
}

.access-form h1 { font-size: clamp(1.75rem, 4vw, 2.75rem); }
.access-form > p { margin: 0; color: var(--muted); }
section, form { display: grid; gap: .75rem; margin-block: 1rem; }
.access-form { margin: 0; gap: 1rem; }
.access-form > label { display: grid; gap: .375rem; font-weight: 600; }
.access-content, .access-actions > p, li { overflow-wrap: anywhere; }

input, select, button {
  box-sizing: border-box;
  min-block-size: 44px;
  padding: .625rem .875rem;
  border-radius: .75rem;
  font: inherit;
}

input, select {
  inline-size: 100%;
  min-inline-size: 0;
  border: 1px solid #829389;
  color: var(--ink);
  background: var(--surface);
}

button {
  inline-size: fit-content;
  max-inline-size: 100%;
  border: 1px solid var(--accent);
  color: #fff;
  background: var(--accent);
  font-weight: 650;
  white-space: normal;
  cursor: pointer;
}

button:disabled { opacity: .65; cursor: default; }
:is(input, select, button):focus-visible { outline: 3px solid #27866a; outline-offset: 3px; }
.access-form > button { inline-size: 100%; }
.access-actions { display: flex; align-items: center; flex-wrap: wrap; gap: .75rem; }
.access-actions > p { margin-block: .5rem; }
.secondary { color: var(--accent); background: transparent; }
.switch-mode { border-color: var(--line); }
.message { margin: 0 0 1rem; padding: .75rem; border: 1px solid; border-radius: .75rem; }
.failure { color: #8a3929; border-color: #e8c4bb; background: #fff5f2; }
.success { color: #235a47; border-color: #c5ded2; background: #eef7f1; }
li + li { margin-block-start: .5rem; }

.family-page:not(.workspace-page) {
  --canvas: #f4f2eb;
  --surface: #fffefa;
  --line: #dadfd4;
  padding: 0 clamp(1rem, 4vw, 3rem);
}

.family-page {
  max-inline-size: none;
  min-block-size: 100svh;
  background: var(--canvas);
}

.family-page.workspace-page { padding: 0; }

.family-shell { inline-size: min(100%, 74rem); margin-inline: auto; padding-block-end: 1.5rem; }

.family-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: .75rem 1.5rem;
  padding-block: 1rem;
}

.family-header .brand { margin: 0; }
.family-header .brand-mark { flex: none; }

.family-account {
  display: flex;
  flex: 0 1 auto;
  min-inline-size: 0;
  align-items: center;
  gap: .5rem 1rem;
  color: var(--muted);
  font-size: .875rem;
}

.family-account > span { overflow-wrap: anywhere; }
.family-account button { flex: none; border-color: #afbaab; }

.family-hero {
  position: relative;
  isolation: isolate;
  overflow: hidden;
  margin: 0;
  border-radius: 1.25rem;
  color: #fbf8ec;
  background: #203d35;
}

.family-hero-copy {
  position: relative;
  z-index: 1;
  display: grid;
  align-content: center;
  gap: .75rem;
  padding: clamp(1.25rem, 4vw, 3rem);
  min-inline-size: 0;
}

.family-hero h1 {
  font: 400 clamp(2.125rem, 5.4vw, 4rem)/1.02 Georgia, serif;
  overflow-wrap: anywhere;
}

.family-hero h1:focus-visible { outline: 2px solid #f2cf88; outline-offset: .375rem; }
.family-hero p { margin: 0; max-inline-size: 37ch; color: #e9ecdf; }
.family-hero .family-role { color: #f2cf88; font-size: .875rem; font-weight: 700; }
.family-hero-art { display: none; }

.family-feedback { margin-block: 1rem; }
.family-feedback > p { margin: .5rem 0; }

.family-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: start;
  gap: 1rem;
  margin-block-start: 1rem;
}

.family-card {
  min-inline-size: 0;
  margin: 0;
  padding: clamp(1rem, 3vw, 1.75rem);
  border: 1px solid var(--line);
  border-radius: 1rem;
  background: var(--surface);
}

.family-card h2 {
  font: 400 clamp(1.375rem, 3vw, 1.75rem)/1.12 Georgia, serif;
  color: var(--ink);
}

.family-card p { margin: 0; color: var(--muted); overflow-wrap: anywhere; }
.people-heading { display: flex; align-items: start; justify-content: space-between; flex-wrap: wrap; gap: .5rem 1rem; }
.people-heading p { margin-block-start: .375rem; }
.member-count {
  padding: .25rem .625rem;
  border-radius: 2rem;
  color: var(--accent);
  background: #e8efe3;
  font-size: .8125rem;
  font-weight: 700;
}

.member-list { display: grid; gap: .25rem; margin: 0; padding: 0; list-style: none; }
.member-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: .5rem .75rem;
  margin: 0;
  padding-block: .75rem;
  border-block-start: 1px solid var(--line);
}
.member-row:last-child { border-block-end: 1px solid var(--line); }
.member-avatar {
  display: grid;
  place-items: center;
  inline-size: 2.5rem;
  block-size: 2.5rem;
  border-radius: 50%;
  color: var(--accent);
  background: #e6ece1;
  font-weight: 700;
}
.member-label { display: grid; }
.member-label small { color: var(--muted); }
.remove-access { grid-column: 2; border-color: #a5b3a7; font-size: .875rem; }

.family-card .family-note {
  margin-block-start: .25rem;
  padding: .75rem;
  border-radius: .75rem;
  color: var(--accent);
  background: #edf2e8;
}

.family-form { gap: .625rem; margin-block: .25rem 0; }
.family-field { display: grid; gap: .375rem; font-weight: 650; }
.family-form p, .issued-invite p { font-size: .875rem; }
.issued-invite {
  display: grid;
  gap: .625rem;
  padding: .75rem;
  border: 1px solid #b9c9b6;
  border-radius: .75rem;
  background: #f1f5ee;
}
.issued-invite input { font-family: ui-monospace, monospace; }

.family-options { gap: .25rem; }
.family-options h2 { margin-block-end: .375rem; }
.family-options details {
  border-block-start: 1px solid var(--line);
  padding-block: .125rem;
}
.family-options summary {
  box-sizing: border-box;
  min-block-size: 44px;
  padding-block: .625rem;
  color: var(--accent);
  font-weight: 650;
  cursor: pointer;
}
.family-options summary:focus-visible { outline: 3px solid #27866a; outline-offset: 2px; border-radius: .25rem; }
.family-options .family-form { margin-block: .125rem .75rem; }
.family-footer { padding-block-start: 1rem; color: var(--muted); font-size: .875rem; }
.family-footer p { margin: 0; }

@media (min-width: 34rem) {
  .member-row { grid-template-columns: auto minmax(0, 1fr) auto; }
  .remove-access { grid-column: auto; }
}

@media (min-width: 58rem) {
  .access-layout {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr);
    width: min(100%, 72rem);
    min-block-size: clamp(34rem, 75svh, 48rem);
  }
  .access-content { padding-inline: clamp(2rem, 5vw, 5rem); }
  .access-art {
    display: block;
    margin: .5rem;
    border-radius: 1rem;
    background: #56604a url('/images/nidovra-login.webp') center 55% / cover no-repeat;
  }
  .family-header { padding-block: 1.25rem; }
  .family-hero {
    grid-template-columns: minmax(0, 1.05fr) minmax(0, 1fr);
    gap: 0;
    min-block-size: 16rem;
  }
  .family-hero-art {
    display: block;
    background:
      linear-gradient(90deg, #203d35, #203d3500 45%),
      url('/images/nidovra-login.webp') center 60% / cover;
  }
  .family-grid { grid-template-columns: minmax(0, 1.2fr) minmax(0, .9fr); }
}
</style>

<style scoped src="./workspace.css"></style>
