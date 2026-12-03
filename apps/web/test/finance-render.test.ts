import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSSRApp, type Component } from 'vue';
import { renderToString } from 'vue/server-renderer';
import type { Account, Movement } from '../src/features/transactions/finance-client';
import { buildOverview, monthRange } from '../src/features/transactions/overview';

const samples: Account[] = [
  { id: 'carteira', name: 'Carteira', institution: null, kind: 'cash', currency: 'BRL', archivedAt: null, balanceCents: null, anchorDate: null, coverage: 'unknown' },
  { id: 'banco', name: 'Banco', institution: null, kind: 'bank', currency: 'BRL', archivedAt: null, balanceCents: '15000', anchorDate: '2026-11-01', coverage: 'partial' },
];

describe('renderização em memória de movimentações', () => {
  let server: ViteDevServer | undefined;
  let Accounts: Component;
  let Categories: Component;
  let Ledger: Component;
  let Overview: Component;
  const noop = async () => true;

  beforeAll(async () => {
    server = await createServer({
      root: fileURLToPath(new URL('..', import.meta.url)),
      configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
      appType: 'custom',
      optimizeDeps: { noDiscovery: true, include: [] },
      server: { middlewareMode: true, hmr: false, watch: null },
    });
    Accounts = (await server.ssrLoadModule('/src/features/transactions/FinanceAccounts.vue')).default;
    Categories = (await server.ssrLoadModule('/src/features/transactions/FinanceCategories.vue')).default;
    Ledger = (await server.ssrLoadModule('/src/features/transactions/FinanceLedger.vue')).default;
    Overview = (await server.ssrLoadModule('/src/features/transactions/FinanceOverview.vue')).default;
  }, 30_000);

  afterAll(() => server?.close());

  it('oferece leitura por teclado e relata saldo sem referência e resultado em centavos', async () => {
    const entry: Movement = {
      id: 'despesa', accountId: 'banco', date: '2026-11-10', categoryId: 'mercado',
      direction: 'out', kind: 'expense', amountCents: '1234', status: 'posted',
      version: 1, description: 'Mercado', note: null,
    };
    const html = await renderToString(createSSRApp(Overview, {
      accounts: samples, categories: [{ id: 'mercado', name: 'Mercado', kind: 'expense', active: true }],
      month: buildOverview(monthRange('2026-11')!, [entry]), theme: 'light',
    }));
    expect(html).toContain('aria-label="Dia 10"');
    expect(html).toMatch(/Resultado do mês<\/small><strong[^>]*>-R\$\s12,34/);
    expect(html).toContain('aria-label="Ver Mercado no extrato"');
    expect(html).toContain('Cobertura parcial');
    expect(html).toContain('Saldo sem referência');
    expect(html).toContain('Calendário financeiro');
    expect(html.indexOf('Controle do orçamento')).toBeLessThan(html.indexOf('Movimentações recentes'));
  });

  it('omite valores do HTML quando a privacidade está ativa e indica um orçamento sem configuração', async () => {
    const html = await renderToString(createSSRApp(Overview, {
      accounts: samples, categories: [], month: buildOverview(monthRange('2026-11')!, []), theme: 'light', hidden: true,
      card: { name: 'Cartão', invoiceCents: '1234' },
    }));
    expect(html).toContain('aria-label="Mostrar valores"');
    expect(html).toContain('••••••');
    expect(html).not.toMatch(/R\$\s(?:150,00|12,34)/);
    expect(html).toMatch(/Controle do orçamento[\s\S]*?<div class="metric"[^>]*>Indisponível/);
  });

  it('distingue saldo indisponível de cobertura parcial e identifica os campos e ações', async () => {
    const html = await renderToString(createSSRApp(Accounts, {
      accounts: samples, disabled: false, create: noop, archive: noop, reconcile: noop,
    }));
    expect(html).toContain('aria-labelledby="finance-accounts-heading"');
    expect(html).toContain('Saldo indisponível');
    expect(html).toContain('Cobertura parcial');
    expect(html).toContain('aria-label="Arquivar conta Carteira"');
    expect(html).toContain('aria-label="Ver extrato de Carteira"');
    expect(html).toMatch(/<dialog[^>]+aria-labelledby="new-account-heading"/);
    expect(html).toMatch(/<label>Data do saldo inicial<input[^>]+type="date"/);
  });

  it('separa categorias por fluxo e mantém a edição em diálogo', async () => {
    const html = await renderToString(createSSRApp(Categories, {
      categories: [
        { id: 'rec', name: 'Salário', kind: 'income', active: true },
        { id: 'des', name: 'Mercado', kind: 'expense', active: false },
      ],
      disabled: false, create: noop, update: noop,
    }));
    expect(html).toContain('Categorias de receita');
    expect(html).toContain('Categorias de despesa');
    expect(html).toContain('Desativada');
    expect(html).toContain('aria-label="Editar categoria Mercado"');
    expect(html).toMatch(/<dialog[^>]+aria-labelledby="category-editor-heading"/);
  });

  it('oferece filtro e ação de estorno nas transferências sem correção isolada', async () => {
    const entry: Movement = {
      id: 'm1', accountId: 'banco', date: '2026-11-10', categoryId: null,
      direction: 'out', kind: 'expense', amountCents: '200', status: 'posted',
      version: 1, description: 'Despesa avulsa', note: null,
    };
    const linked: Movement = { ...entry, id: 'm2', kind: 'transfer', description: 'Transferência interna' };
    const html = await renderToString(createSSRApp(Ledger, {
      accounts: samples, categories: [], page: {
        movements: [entry, linked], nextCursor: 'next-page', totals: { incomeCents: '0', expenseCents: '200' },
      }, disabled: false, activeFilters: { accountId: 'banco', from: '2026-11-01', to: '2026-11-30', q: 'Despesa' },
      filter: noop, more: noop, save: noop, reverse: noop, transfer: noop,
    }));
    expect(html).toContain('aria-label="Totais realizados conforme os filtros"');
    expect(html).toContain('aria-label="Corrigir Despesa avulsa"');
    expect(html).toContain('aria-label="Estornar Transferência interna"');
    expect(html).not.toContain('aria-label="Corrigir Transferência interna"');
    expect(html).toContain('Filtrar extrato');
    expect(html).toMatch(/aria-expanded="false" aria-controls="ledger-filters"/);
    expect(html).toContain('id="ledger-filters"');
    expect(html).toContain('class="finance-movement-list"');
    expect(html).toContain('aria-label="Ações para Despesa avulsa"');
    expect(html).toContain('Mostrar mais lançamentos');
    expect(html).toMatch(/<input[^>]+value="Despesa"/);
    expect(html).toMatch(/<input[^>]+value="2026-11-01"/);
    expect(html).toMatch(/<dialog[^>]+aria-labelledby="finance-action-title"/);
  });

  it('mostra uma saída por pagamento de fatura com composição e preserva o estorno no extrato', async () => {
    const active = {
      id: 'ativo', accountId: 'banco', date: '2026-11-10', categoryId: 'mercado',
      direction: 'out', kind: 'expense', amountCents: '1234', status: 'posted',
      version: 1, description: 'Saída única', note: null, cardInvoiceId: 'fatura',
      cardPayment: { installmentCents: '1000', interestCents: '30', feeCents: '4', unallocatedCents: '200' },
    } as const;
    const reversed: Movement = {
      ...active, id: 'estorno', description: 'Saída estornada', status: 'reversed', cardPayment: null,
    };
    const categories = [{ id: 'mercado', name: 'Mercado', kind: 'expense', active: true }];
    const html = await renderToString(createSSRApp(Ledger, {
      accounts: samples, categories, page: {
        movements: [active, reversed], nextCursor: null, totals: { incomeCents: '0', expenseCents: '1234' },
      }, disabled: false, filter: noop, more: noop, save: noop, reverse: noop, transfer: noop,
    }));
    expect(html.match(/class="finance-movement"/g)).toHaveLength(2);
    expect(html).toContain('Mercado');
    expect(html).toContain('Pagamento de fatura');
    expect(html).toContain('Vínculo histórico com fatura');
    expect(html.match(/aria-label="Composição do pagamento"/g)).toHaveLength(1);
    expect(html).toMatch(/<dt>Parcelas<\/dt><dd>R\$\s10,00<\/dd>/);
    expect(html).toMatch(/<dt>Juros<\/dt><dd>R\$\s0,30<\/dd>/);
    expect(html).toMatch(/<dt>Tarifas<\/dt><dd>R\$\s0,04<\/dd>/);
    expect(html).toMatch(/<dt>Crédito sem alocação<\/dt><dd>R\$\s2,00<\/dd>/);
    expect(html).toContain('Estornado');

    const overview = await renderToString(createSSRApp(Overview, {
      accounts: samples, categories, month: buildOverview(monthRange('2026-11')!, [active, reversed]), theme: 'dark',
    }));
    expect(overview).toContain('Composição dos pagamentos de faturas');
    expect(overview).toContain('Incluídos nas despesas do período');
    expect(overview).toContain('Pagamento de fatura');
    expect(overview).not.toContain('Saída estornada');
  });
});
