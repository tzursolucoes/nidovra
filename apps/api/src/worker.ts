import { Pool } from 'pg';
import { bodyLimit } from 'hono/body-limit';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { createPostgresFinanceStore } from './modules/finance/postgres.ts';
import { createPostgresCardsStore } from './modules/cards/postgres.ts';
import { createNeonAuth } from './modules/identity/neon-auth.ts';
import { createPostgresIdentityStore } from './modules/identity/postgres.ts';
import { createGarageStorage } from './integrations/storage/garage.ts';
import { createPostgresImportStore } from './modules/imports/postgres.ts';
import { createPostgresImportBatchStore } from './modules/imports/batches.ts';

interface WorkerBindings {
  APP_ENV?: string;
  ALLOWED_ORIGINS?: string;
  NEON_AUTH_BASE_URL?: string;
  DATABASE_URL?: string;
  INVITATION_TOKEN_SECRET?: string;
  IMPORT_DOCUMENTS_ENABLED?: string;
  GARAGE_S3_ENDPOINT?: string;
  GARAGE_S3_BUCKET?: string;
  GARAGE_S3_REGION?: string;
  GARAGE_S3_ACCESS_KEY_ID?: string;
  GARAGE_S3_SECRET_ACCESS_KEY?: string;
}

function configuredStorage(bindings: WorkerBindings) {
  const { IMPORT_DOCUMENTS_ENABLED, GARAGE_S3_ENDPOINT: endpoint, GARAGE_S3_BUCKET: bucket,
    GARAGE_S3_REGION: region, GARAGE_S3_ACCESS_KEY_ID: accessKeyId, GARAGE_S3_SECRET_ACCESS_KEY: secretAccessKey } = bindings;
  if (IMPORT_DOCUMENTS_ENABLED !== 'true' || !endpoint || !bucket || !region || !accessKeyId || !secretAccessKey) return;
  try { return createGarageStorage({ endpoint, bucket, region, accessKeyId, secretAccessKey }); } catch {
    // Configuração do armazenamento indisponível bloqueia só a importação.
    return undefined;
  }
}

export default {
  async fetch(request: Request, bindings: WorkerBindings) {
    const config = loadConfig({ APP_ENV: bindings.APP_ENV, ALLOWED_ORIGINS: bindings.ALLOWED_ORIGINS });
    const origin = config.allowedOrigins[0];
    const auth = origin && bindings.NEON_AUTH_BASE_URL
      ? createNeonAuth(bindings.NEON_AUTH_BASE_URL, origin) : undefined;
    const pool = bindings.DATABASE_URL && auth && new URL(request.url).pathname !== '/api/v1/health'
      ? new Pool({ connectionString: bindings.DATABASE_URL, max: 1, connectionTimeoutMillis: 5_000 }) : undefined;
    const storage = pool ? configuredStorage(bindings) : undefined;
    const app = createApp(config, pool && auth ? {
      resolveSession: auth.resolveSession,
      identityStore: createPostgresIdentityStore(pool),
      invitationTokenSecret: bindings.INVITATION_TOKEN_SECRET
        ? new TextEncoder().encode(bindings.INVITATION_TOKEN_SECRET) : undefined,
    } : undefined, pool ? createPostgresFinanceStore(pool) : undefined, pool ? createPostgresCardsStore(pool) : undefined,
    pool && storage ? createPostgresImportStore(pool, storage) : undefined,
    pool && storage ? createPostgresImportBatchStore(pool) : undefined);
    if (auth) {
      const prefix = '/api/v1/auth';
      app.use(prefix + '/*', bodyLimit({
        maxSize: 8192,
        onError: (context) => context.json({ error: { code: 'PAYLOAD_TOO_LARGE' } }, 413, { 'Cache-Control': 'no-store' }),
      }));
      for (const action of auth.actions) {
        app.post(prefix + '/' + action, (context) => auth.proxy(context.req.raw, action));
      }
    }
    try {
      return await app.fetch(request);
    } finally {
      await pool?.end();
    }
  },
};
