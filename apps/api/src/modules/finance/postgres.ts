import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { executeFinanceCommand } from './commands.ts';
import { readInvoiceLedgers } from '../cards/ledger.ts';
import { projectPaymentBreakdowns } from '../cards/settlement.ts';
import { FinanceError, movementPageSize, type AccountView, type CategoryView, type FinanceResult,
  type FinanceScope, type FinanceStore, type MovementFilters, type MovementPage, type MovementView } from './contracts.ts';

export async function withFinanceTransaction<T>(
  pool: Pool, scope: FinanceScope, write: boolean, operation: (db: PoolClient) => Promise<T>,
) {
  const db = await pool.connect();
  let rollbackError: Error | undefined;
  try {
    await db.query(write ? 'BEGIN ISOLATION LEVEL READ COMMITTED' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    if (write) {
      // MOV-03/FAM-03: sincroniza comandos e remoção de integrantes pela mesma linha familiar.
      await db.query('SELECT id FROM public.households WHERE id=$1 FOR UPDATE', [scope.householdId]);
    }
    const { rowCount } = await db.query(`
      SELECT 1 FROM public.memberships AS m JOIN public.households AS h ON h.id=m.household_id
      WHERE m.household_id=$1 AND m.auth_user_id=$2 AND m.status='active' AND h.status='active'`,
    [scope.householdId, scope.actorId]);
    if (!rowCount) throw new FinanceError(404, 'HOUSEHOLD_NOT_FOUND', 'Família indisponível.');
    const result = await operation(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await db.query('ROLLBACK');
    } catch (failure) {
      rollbackError = failure instanceof Error ? failure : new Error('Falha ao liberar transação financeira.');
    }
    if (typeof error === 'object' && error !== null && 'code' in error) {
      if (error.code === '23505') {
        throw new FinanceError(409, 'FINANCE_CONFLICT', 'Já existe um registro financeiro com esses dados.');
      }
      if (error.code === '23514' && 'constraint' in error && error.constraint === 'cash_movements_evidencia_cartao_check') {
        throw new FinanceError(409, 'CARD_PAYMENT_LINKED', 'O pagamento está vinculado a uma fatura. Estorne o movimento para desfazer o pagamento.');
      }
    }
    throw error;
  } finally {
    db.release(rollbackError);
  }
}

async function getAccounts(db: PoolClient, household: string) {
  const { rows } = await db.query<AccountView>(`
    SELECT a.id,a.name,a.institution,a.kind,a.currency,a.archived_at AS "archivedAt",
      to_char(anchor.effective_date,'YYYY-MM-DD') AS "anchorDate",
      CASE WHEN anchor.id IS NULL THEN 'unknown' ELSE 'partial' END AS coverage,
      (anchor.amount_cents + COALESCE(turnover.total,0))::text AS "balanceCents"
    FROM public.accounts AS a
    LEFT JOIN LATERAL (
      SELECT id,effective_date,amount_cents FROM public.balance_anchors
      WHERE household_id=a.household_id AND account_id=a.id AND status='confirmed'
        AND effective_date<=timezone('America/Sao_Paulo',CURRENT_TIMESTAMP)::date
      ORDER BY effective_date DESC LIMIT 1
    ) AS anchor ON true
    LEFT JOIN LATERAL (
      SELECT SUM(CASE WHEN direction='in' THEN amount_cents ELSE -amount_cents END) AS total
      FROM public.cash_movements
      WHERE household_id=a.household_id AND account_id=a.id AND status='posted'
        AND date>anchor.effective_date AND date<=timezone('America/Sao_Paulo',CURRENT_TIMESTAMP)::date
    ) AS turnover ON true
    WHERE a.household_id=$1 ORDER BY a.archived_at IS NOT NULL,lower(a.name),a.id`, [household]);
  return rows;
}

function movementConditions(household: string, filters: MovementFilters) {
  const conditions = ['household_id=$1'];
  const values = [household];
  function add(value: string | undefined, condition: (parameter: string) => string) {
    if (value !== undefined) {
      values.push(value);
      conditions.push(condition('$' + values.length));
    }
  }
  add(filters.from, (p) => `date>=${p}`);
  add(filters.to, (p) => `date<=${p}`);
  add(filters.accountId, (p) => `account_id=${p}`);
  add(filters.categoryId, (p) => `category_id=${p}`);
  add(filters.status, (p) => `status=${p}`);
  add(filters.q, (p) => `strpos(lower(description || ' ' || COALESCE(note,'')),lower(${p}))>0`);
  return { where: conditions.join(' AND '), values };
}

async function getMovements(db: PoolClient, household: string, filters: MovementFilters): Promise<MovementPage> {
  const { where, values } = movementConditions(household, filters);
  // MOV-03: transferência e ajustes não entram nos totais. Tarifas são despesas próprias.
  const { rows: [totals] } = await db.query<MovementPage['totals']>(`
    SELECT COALESCE(SUM(amount_cents) FILTER (WHERE kind='income' AND status='posted'),0)::text AS "incomeCents",
      COALESCE(SUM(amount_cents) FILTER (WHERE kind IN ('expense','fee') AND status='posted'),0)::text AS "expenseCents"
    FROM public.cash_movements WHERE ${where}`, values);
  if (!totals) throw new Error('Totais financeiros indisponíveis.');
  const page = filters.cursor
    ? ` AND (date,id)<($${values.length + 1}::date,$${values.length + 2}::uuid)` : '';
  const parameters = filters.cursor ? [...values, filters.cursor.date, filters.cursor.id] : values;
  // AC-10/11: o vínculo classifica a linha de caixa existente, inclusive no histórico de estornos.
  const { rows } = await db.query<Omit<MovementView, 'cardPayment'>>(`
    SELECT id,account_id AS "accountId",category_id AS "categoryId",direction,kind,amount_cents::text AS "amountCents",
      (SELECT l.fatura_id FROM public.liquidacoes_fatura_cartao AS l
        WHERE l.familia_id=m.household_id AND l.movimento_id=m.id) AS "cardInvoiceId",
      to_char(date,'YYYY-MM-DD') AS date,description,note,status,version
    FROM public.cash_movements AS m WHERE ${where}${page}
    ORDER BY date DESC,id DESC LIMIT ${movementPageSize + 1}`, parameters);
  const pageRows = rows.slice(0, movementPageSize);
  const ledgers = await readInvoiceLedgers(db, household, pageRows.flatMap(({ cardInvoiceId }) =>
    cardInvoiceId === null ? [] : [cardInvoiceId]));
  const breakdowns = new Map([...ledgers].map(([id, ledger]) => [id, projectPaymentBreakdowns(ledger)]));
  const movements = pageRows.map((movement) => ({
    ...movement,
    cardPayment: movement.cardInvoiceId === null ? null
      : breakdowns.get(movement.cardInvoiceId)?.get(movement.id) ?? null,
  }));
  const last = movements.at(-1);
  const nextCursor = rows.length > movementPageSize && last ? `${last.date}:${last.id}` : null;
  return { movements, nextCursor, totals };
}

export function createPostgresFinanceStore(pool: Pool): FinanceStore {
  return {
    accounts: (scope) => withFinanceTransaction(pool, scope, false, (db) => getAccounts(db, scope.householdId)),
    categories: (scope) => withFinanceTransaction(pool, scope, false, async (db) => {
      const { rows } = await db.query<CategoryView>(`
        SELECT id,name,kind,active FROM public.categories WHERE household_id=$1 ORDER BY kind,lower(name),id`,
      [scope.householdId]);
      return rows;
    }),
    movements: (scope, filters) => withFinanceTransaction(pool, scope, false, (db) => getMovements(db, scope.householdId, filters)),
    execute: (scope, key, command) => withFinanceTransaction(pool, scope, true, (db) =>
      withCommandReceipt<FinanceResult>(db, scope, key, command, () => executeFinanceCommand(db, scope, command))),
  };
}

/** Registra o recibo no mesmo commit do efeito. O chamador mantém a trava de escrita da família. */
export async function withCommandReceipt<T extends object>(
  db: PoolClient, scope: FinanceScope, key: string, command: { type: string; payload?: object }, operation: () => Promise<T>,
): Promise<T> {
  const hash = createHash('sha256').update(JSON.stringify(command)).digest('hex');
  const keyFields = [scope.householdId, scope.actorId, key];
  const { rows: [previous] } = await db.query<{ request_hash: string; response: T | null }>(`
    SELECT request_hash,response FROM public.finance_commands
    WHERE household_id=$1 AND actor_id=$2 AND command_key=$3`, keyFields);
  if (previous) {
    if (previous.request_hash !== hash || !previous.response) {
      throw new FinanceError(409, 'IDEMPOTENCY_CONFLICT', 'A chave já identifica outra solicitação.');
    }
    return previous.response;
  }
  const result = await operation();
  await db.query(`
    INSERT INTO public.finance_commands (household_id,actor_id,command_key,operation,request_hash,response)
    VALUES ($1,$2,$3,$4,$5,$6)`, [...keyFields, command.type, hash, JSON.stringify(result)]);
  return result;
}
