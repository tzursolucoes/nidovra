import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { createServer } from 'vite';
import { expect, it } from 'vitest';
import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';

it('reproduz a navegação Finance Studio v4 e mantém o conteúdo no painel', async () => {
  const server = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)), appType: 'custom',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, watch: null },
  });
  try {
    const { default: Frame } = await server.ssrLoadModule('/src/shared/StudioFrame.vue');
    const html = await renderToString(createSSRApp({ render: () => h(Frame,
      { view: 'cards', period: '2026-12', latest: '2026-12', theme: 'dark' },
      { default: () => h('h1', 'Painel da família') }) }));
    expect(html).toMatch(/Visão geral.*Movimentações.*Cartões.*Aquisições.*Planejamento.*Importações.*Configurações/s);
    expect(html).toMatch(/Início.*Extrato.*Nova movimentação.*Cartões.*Mais/s);
    expect(html).toContain('class="studio dark"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('Dez 2026');
    expect(html).toContain('Painel da família');
    expect(html).not.toContain('ambiente demonstrativo');
  } finally {
    await server.close();
  }
}, 30_000);

it('mantém o breakpoint do HTML e adapta o conteúdo à largura restante ao lado do menu', () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const css = read('../src/shared/studio.css');
  const app = read('../index.html');
  expect(css).toMatch(/@media\s*\(max-width:\s*650px\)/);
  expect(css).toMatch(/container-type:\s*inline-size/);
  expect(css).toMatch(/@container studio-content[^\n]+\{\s*\.studio \.grid4\s*\{\s*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  expect(css).toMatch(/@container studio-content[^}]+\.finance-movement\s*\{/s);
  expect(css).toMatch(/\.bottom \{[^}]+repeat\(5,\s*minmax\(0,\s*1fr\)\)/);
  expect(css).toContain('env(safe-area-inset-bottom)');
  expect(app).toContain('viewport-fit=cover');
});
