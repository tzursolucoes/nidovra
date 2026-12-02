import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { expect, it } from 'vitest';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';

it('define Cartões como uma tela financeira com título próprio', async () => {
  const server = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
    appType: 'custom',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, watch: null },
  });
  try {
    const { default: FinancePanel } = await server.ssrLoadModule('/src/features/transactions/FinancePanel.vue');
    const html = await renderToString(createSSRApp(FinancePanel, {
      householdId: 'familia-autorizada', view: 'cards', actionRequest: 0, theme: 'light',
    }));
    expect(html).toContain('<h2 id="finance-heading">Cartões</h2>');
    expect(html).not.toContain('Novo lançamento');
  } finally {
    await server.close();
  }
}, 30_000);
