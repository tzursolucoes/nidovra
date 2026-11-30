import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import type { Account, Movement } from '../src/features/transactions/finance-client';

const samples: Account[] = [
  { id: 'carteira', name: 'Carteira', institution: null, kind: 'cash', currency: 'BRL', archivedAt: null, balanceCents: null, anchorDate: null, coverage: 'unknown' },
  { id: 'banco', name: 'Banco', institution: null, kind: 'bank', currency: 'BRL', archivedAt: null, balanceCents: '15000', anchorDate: '2026-11-01', coverage: 'partial' },
];

describe('renderização em memória de movimentações', () => {
  let server: ViteDevServer | undefined;
  const noop = async () => true;

  beforeAll(async () => {
    server = await createServer({
      root: fileURLToPath(new URL('..', import.meta.url)),
      configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
      appType: 'custom',
      server: { middlewareMode: true, hmr: false, watch: null },
    });
  }, 30_000);

  afterAll(() => server?.close());

  it('distingue saldo indisponível de cobertura parcial e identifica os campos e ações', async () => {
    const { default: Accounts } = await server!.ssrLoadModule('/src/features/transactions/FinanceAccounts.vue');
    const html = await renderToString(createSSRApp(Accounts, {
      accounts: samples, disabled: false, create: noop, archive: noop, reconcile: noop,
    }));
    expect(html).toContain('aria-labelledby="finance-accounts-heading"');
    expect(html).toContain('Saldo indisponível');
    expect(html).toContain('Cobertura parcial');
    expect(html).toContain('aria-label="Arquivar conta Carteira"');
    expect(html).toMatch(/<label>Data do saldo inicial<input[^>]+type="date"/);
  });

  it('oferece filtro e ação de estorno nas transferências sem correção isolada', async () => {
    const entry: Movement = {
      id: 'm1', accountId: 'banco', date: '2026-11-10', categoryId: null,
      direction: 'out', kind: 'expense', amountCents: '200', status: 'posted',
      version: 1, description: 'Despesa avulsa', note: null,
    };
    const linked: Movement = { ...entry, id: 'm2', kind: 'transfer', description: 'Transferência interna' };
    const { default: Ledger } = await server!.ssrLoadModule('/src/features/transactions/FinanceLedger.vue');
    const html = await renderToString(createSSRApp(Ledger, {
      accounts: samples, categories: [], page: {
        movements: [entry, linked], nextCursor: null, totals: { incomeCents: '0', expenseCents: '200' },
      }, disabled: false, filter: noop, more: noop, save: noop, reverse: noop, transfer: noop,
    }));
    expect(html).toContain('aria-label="Totais realizados conforme os filtros"');
    expect(html).toContain('aria-label="Corrigir Despesa avulsa"');
    expect(html).toContain('aria-label="Estornar Transferência interna"');
    expect(html).not.toContain('aria-label="Corrigir Transferência interna"');
    expect(html).toContain('Filtrar extrato');
  });
});
