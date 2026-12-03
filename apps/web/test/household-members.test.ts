import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { expect, it } from 'vitest';
import { createSSRApp, type ComponentOptions, type Ref } from 'vue';
import { renderToString } from 'vue/server-renderer';

it('identifica integrantes pelo nome e mantém o rótulo genérico para perfis sem nome', async () => {
  const server = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)), appType: 'custom',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, watch: null },
  });
  try {
    const { default: Panel } = await server.ssrLoadModule('/src/features/settings/FamilySettings.vue');
    const component: ComponentOptions = {
      ...Panel,
      setup(props, context) {
        // Prepara a tela de família antes da renderização. Os hooks de rede não executam no SSR.
        const state = Panel.setup(props, context) as Record<string, Ref<unknown>>;
        state.session!.value = {
          user: { id: 'owner', email: 'conta-propria@example.test' },
          memberships: [{ id: '1', householdId: 'family', householdName: 'Casa de Teste', role: 'admin' }],
        };
        state.householdId!.value = 'family';
        state.workspaceView!.value = 'family';
        state.members!.value = [
          { id: '1', authUserId: 'owner', role: 'admin', displayName: 'Álvaro Lima' },
          { id: '2', authUserId: 'guest', role: 'member', displayName: '  Lívia Souza  ' },
          { id: '3', authUserId: 'missing', role: 'member', displayName: null },
          { id: '4', authUserId: 'legacy', role: 'member' },
          { id: '5', authUserId: 'blank', role: 'member', displayName: '  ' },
        ];
        state.membersLoaded!.value = true;
        return state;
      },
    };
    const html = await renderToString(createSSRApp(component));
    expect(html).toContain('Álvaro Lima');
    expect(html).toContain('Você');
    expect(html).toMatch(/class="member-avatar"[^>]*>LS<\/span>/);
    expect(html).toContain('aria-label="Remover acesso de Lívia Souza"');
    expect(html).not.toContain('Remover acesso de Integrante 2');
    expect(html).not.toContain('Remover acesso de Álvaro Lima');
    expect(html).toContain('aria-label="Remover acesso de Integrante 3"');
    expect(html).toContain('aria-label="Remover acesso de Integrante 4"');
    expect(html).toContain('aria-label="Remover acesso de Integrante 5"');
  } finally {
    await server.close();
  }
}, 30_000);
