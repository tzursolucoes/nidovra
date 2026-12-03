import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createSSRApp, h, type Component } from 'vue';
import { renderToString } from 'vue/server-renderer';

let server: ViteDevServer;

beforeAll(async () => {
  server = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)), appType: 'custom',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, watch: null },
  });
}, 30_000);

afterAll(async () => { await server?.close(); });

async function render(componentPath: string, props: object = {}, slots: Record<string, () => unknown> = {}) {
  const { default: component } = await server.ssrLoadModule('/src/features/settings/' + componentPath);
  return renderToString(createSSRApp({ render: () => h(component as Component, props, slots) }));
}

it('usa a composição aprovada na entrada antes de consultar a sessão', async () => {
  const html = await render('FamilySettings.vue');
  expect(html).toContain('id="nauth"');
  expect(html).toContain('Suas finanças.');
  expect(html).toContain('Uma visão completa.');
  expect(html).toContain('Dados ilustrativos');
  expect(html).toContain('Alternar tema');
  expect(html).toContain('Acesse sua conta');
  expect(html).toContain('Tentar carregar sessão');
}, 30_000);

it.each([
  ['login', 'Bem-vindo de volta.'], ['register', 'Crie sua conta'],
  ['recover', 'Recuperar acesso'], ['verify', 'Confirme seu e-mail'], ['reset', 'Redefinir senha'],
])('dá ao estado %s o título do Finance Studio e conserva o formulário vinculado', async (mode, title) => {
  const html = await render('AuthStudio.vue', { mode, theme: 'dark' }, { default: () => h('form') });
  expect(html).toContain('class="dark"');
  expect(html).toContain(title);
  expect(html).toContain('<form');
  expect(html.includes('Voltar ao login')).toBe(mode !== 'login');
}, 30_000);
