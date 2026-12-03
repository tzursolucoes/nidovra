import type { Pool, PoolClient } from 'pg';
import type { FinanceScope } from '../finance/contracts.ts';
import { withFinanceTransaction } from '../finance/postgres.ts';
import { ImportError } from './contracts.ts';

interface RetiredObjectStorage {
  /** A operação é idempotente. Um objeto já ausente deve ser tratado como removido. */
  remove(key: string): Promise<void>;
}

const batchSize = 25;

async function maintenanceTransaction<T>(
  pool: Pool, scope: FinanceScope, operation: (db: PoolClient) => Promise<T>,
) {
  return withFinanceTransaction(pool, scope, true, async (db) => {
    const { rowCount } = await db.query(`
      SELECT 1 FROM public.memberships
      WHERE household_id=$1 AND auth_user_id=$2 AND status='active' AND role='admin'`,
    [scope.householdId, scope.actorId]);
    if (!rowCount) throw new ImportError(403, 'IMPORT_MAINTENANCE_FORBIDDEN', 'A limpeza exige administração da família.');
    return operation(db);
  });
}

/** IMP-08. Entrada interna de manutenção. O chamador fornece o armazenamento e um administrador autorizado. */
export function createPostgresReservationCleanup(pool: Pool, storage: RetiredObjectStorage) {
  return {
    async run(scope: FinanceScope): Promise<{ retired: number; removed: number; failed: number }> {
      const { retired, targets } = await maintenanceTransaction(pool, scope, async (db) => {
        // A troca de chave e o tombstone são atômicos na mesma trava usada pelo PUT e pela finalização.
        const { rowCount } = await db.query(`
          WITH expired AS (
            SELECT id, chave_objeto FROM public.documentos_importacao AS d
            WHERE familia_id=$1 AND ultimo_envio_em<=now()-interval '24 hours'
              AND NOT EXISTS (
                SELECT 1 FROM public.lotes_importacao AS l
                WHERE l.familia_id=d.familia_id AND l.documento_id=d.id
              )
            ORDER BY ultimo_envio_em,id LIMIT $2
          ), rotated AS (
            UPDATE public.documentos_importacao AS d
            SET chave_objeto=gen_random_uuid(), ultimo_envio_em=NULL
            FROM expired AS e WHERE d.familia_id=$1 AND d.id=e.id
            RETURNING e.id,e.chave_objeto
          )
          INSERT INTO public.objetos_importacao_retidos (familia_id,documento_id,chave_objeto)
          SELECT $1,id,chave_objeto FROM rotated`, [scope.householdId, batchSize]);
        // Reexamina inclusive as chaves já removidas: um PUT tardio não volta a se tornar referência ativa.
        const { rows } = await db.query<{ key: string; attempt: string }>(`
          WITH due AS (
            SELECT o.chave_objeto FROM public.objetos_importacao_retidos AS o
            WHERE o.familia_id=$1 AND NOT EXISTS (
              SELECT 1 FROM public.documentos_importacao AS d WHERE d.chave_objeto=o.chave_objeto
            ) AND (
              ultima_tentativa_em IS NULL OR ultima_tentativa_em<=now()-
                CASE WHEN limpo_em>=ultima_tentativa_em THEN interval '24 hours' ELSE interval '1 hour' END
            )
            ORDER BY ultima_tentativa_em ASC NULLS FIRST,chave_objeto LIMIT $2
          )
          UPDATE public.objetos_importacao_retidos AS o SET ultima_tentativa_em=now()
          FROM due WHERE o.familia_id=$1 AND o.chave_objeto=due.chave_objeto
          RETURNING o.chave_objeto AS key,o.ultima_tentativa_em::text AS attempt`,
        [scope.householdId, batchSize]);
        return { retired: rowCount ?? 0, targets: rows };
      });

      const removed: string[] = [];
      for (const { key } of targets) {
        try {
          await storage.remove('imports/' + key);
          removed.push(key);
        } catch {
          // A reserva da tentativa já está persistida. A falha libera a chave após o intervalo de retry.
        }
      }
      const attempt = targets[0]?.attempt;
      if (attempt && removed.length) {
        await maintenanceTransaction(pool, scope, async (db) => {
          await db.query(`
            UPDATE public.objetos_importacao_retidos SET limpo_em=now()
            WHERE familia_id=$1 AND chave_objeto=ANY($2::uuid[]) AND ultima_tentativa_em=$3::timestamptz`,
          [scope.householdId, removed, attempt]);
        });
      }
      return { retired, removed: removed.length, failed: targets.length - removed.length };
    },
  };
}
