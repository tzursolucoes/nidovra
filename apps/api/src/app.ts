import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { loadConfig } from './config.ts';
import { createIdentityRoutes } from './modules/identity/routes.ts';
import type { IdentityDependencies } from './modules/identity/contracts.ts';
import { createFinanceRoutes } from './modules/finance/routes.ts';
import type { FinanceStore } from './modules/finance/contracts.ts';
import { createCardsRoutes } from './modules/cards/routes.ts';
import { createImportRoutes } from './modules/imports/routes.ts';
import type { ImportStore } from './modules/imports/contracts.ts';
import type { BatchStore } from './modules/imports/batch-contracts.ts';

export function createApp(
  config: ReturnType<typeof loadConfig>, identity?: IdentityDependencies, finance?: FinanceStore,
  cards?: Parameters<typeof createCardsRoutes>[2], imports?: ImportStore, batches?: BatchStore,
) {
  const app = new Hono();
  app.use('/api/v1/*', cors({
    origin: config.allowedOrigins,
    credentials: true,
    allowHeaders: ['Content-Type', 'Idempotency-Key', 'X-Household-Id', 'X-Filename'],
    allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  }));
  // A sonda mede a disponibilidade HTTP, sem consultar banco nem expor configuração.
  app.get('/api/v1/health', (context) => {
    context.header('Cache-Control', 'no-store');
    return context.json({ status: 'ok' });
  });
  app.route('/api/v1', createIdentityRoutes(config.allowedOrigins, identity));
  app.route('/api/v1', createFinanceRoutes(config.allowedOrigins, identity, finance));
  app.route('/api/v1', createCardsRoutes(config.allowedOrigins, identity, cards));
  app.route('/api/v1', createImportRoutes(config.allowedOrigins, identity, imports, batches));
  return app;
}
