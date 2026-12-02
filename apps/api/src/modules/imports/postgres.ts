import type { Pool, PoolClient } from 'pg';
import { FinanceError, type FinanceScope } from '../finance/contracts.ts';
import { withFinanceTransaction } from '../finance/postgres.ts';
import { ImportError, type DocumentInput, type DocumentStorage, type ImportDocument, type ImportStore } from './contracts.ts';

interface DocumentRow extends ImportDocument {
  objectId: string;
  actorId: string;
}

const documentColumns = `
  id, nome AS name, formato AS format, sha256, tamanho_bytes AS "sizeBytes",
  to_char(criado_em AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",
  chave_objeto AS "objectId", registrado_por AS "actorId"`;

function metadata(row: DocumentRow): ImportDocument {
  const { id, name, format, sha256, sizeBytes, createdAt } = row;
  return { id, name, format, sha256, sizeBytes, createdAt };
}

function objectKey(row: DocumentRow) {
  return `imports/${row.objectId}`;
}

export function createPostgresImportStore(pool: Pool, storage: DocumentStorage): ImportStore {
  async function transaction<T>(scope: FinanceScope, write: boolean, operation: (db: PoolClient) => Promise<T>) {
    try {
      return await withFinanceTransaction(pool, scope, write, operation);
    } catch (failure) {
      if (failure instanceof FinanceError && failure.status === 404) {
        throw new ImportError(404, 'HOUSEHOLD_NOT_FOUND', failure.message);
      }
      throw failure;
    }
  }

  async function reserve(scope: FinanceScope, input: DocumentInput) {
    return transaction(scope, true, async (db) => {
      const { rows: [existing] } = await db.query<DocumentRow & { ready: boolean }>(`
        SELECT ${documentColumns}, EXISTS (
          SELECT 1 FROM public.lotes_importacao AS l
          WHERE l.familia_id = d.familia_id AND l.documento_id = d.id
        ) AS ready
        FROM public.documentos_importacao AS d WHERE familia_id = $1 AND sha256 = $2`,
      [scope.householdId, input.sha256]);
      if (existing) {
        if (existing.sizeBytes !== input.sizeBytes || existing.format !== input.format) {
          throw new ImportError(409, 'DOCUMENT_CONFLICT', 'Os metadados não correspondem à reserva do documento.');
        }
        return existing;
      }

      // IMP-04/08. A chave opaca é confirmada no PostgreSQL antes de qualquer acesso ao armazenamento.
      const { rows: [document] } = await db.query<DocumentRow & { ready: boolean }>(`
        INSERT INTO public.documentos_importacao (familia_id, sha256, nome, formato, tamanho_bytes, registrado_por)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${documentColumns}, false AS ready`,
      [scope.householdId, input.sha256, input.name, input.format, input.sizeBytes, scope.actorId]);
      return document!;
    });
  }

  return {
    async upload(scope, input) {
      // O chamador fornece o SHA-256 calculado sobre os bytes aceitos pela validação do recebimento.
      if (input.sizeBytes !== input.bytes.byteLength) {
        throw new ImportError(422, 'DOCUMENT_SIZE_MISMATCH', 'O tamanho do documento não corresponde ao conteúdo.');
      }
      const reserved = await reserve(scope, input);
      const document = metadata(reserved);
      if (reserved.ready) return { document, duplicate: true };

      // A mesma reserva pode receber PUTs idênticos em paralelo, sem segurar a trava familiar durante rede.
      try {
        await storage.put(objectKey(reserved), input.bytes);
      } catch {
        throw new ImportError(503, 'DOCUMENT_STORAGE_UNAVAILABLE', 'Não foi possível armazenar o documento. Reenvie o mesmo arquivo.');
      }

      // Quem recupera a reserva deve continuar autorizado. A proveniência conserva o autor do primeiro recebimento.
      const duplicate = await transaction(scope, true, async (db) => {
        const result = await db.query(`
          INSERT INTO public.lotes_importacao (familia_id, documento_id, registrado_por)
          VALUES ($1, $2, $3) ON CONFLICT (familia_id, documento_id) DO NOTHING`,
        [scope.householdId, reserved.id, reserved.actorId]);
        return result.rowCount === 0;
      });
      return { document, duplicate };
    },

    async download(scope, id) {
      const row = await transaction(scope, false, async (db) => {
        const { rows: [document] } = await db.query<DocumentRow>(`
          SELECT ${documentColumns} FROM public.documentos_importacao AS d
          WHERE familia_id = $1 AND id = $2 AND EXISTS (
            SELECT 1 FROM public.lotes_importacao AS l WHERE l.familia_id = d.familia_id AND l.documento_id = d.id
          )`, [scope.householdId, id]);
        if (!document) throw new ImportError(404, 'DOCUMENT_NOT_FOUND', 'Documento indisponível nesta família.');
        return document;
      });
      try {
        return { document: metadata(row), body: await storage.get(objectKey(row)) };
      } catch {
        throw new ImportError(503, 'DOCUMENT_STORAGE_UNAVAILABLE', 'Não foi possível ler o documento no armazenamento.');
      }
    },
  };
}
