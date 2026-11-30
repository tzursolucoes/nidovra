import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { FinanceError, type CategoryKind, type FinanceCommand, type FinanceResult, type FinanceScope,
  type MovementInput, type MovementKind, type MovementStatus } from './contracts.ts';

function missing(resource: string): never {
  throw new FinanceError(404, 'RESOURCE_NOT_FOUND', `${resource} indisponível nesta família.`);
}

async function availableAccount(db: PoolClient, household: string, id: string) {
  const { rows: [account] } = await db.query<{ archived: boolean }>(
    'SELECT archived_at IS NOT NULL AS archived FROM public.accounts WHERE household_id=$1 AND id=$2', [household, id],
  );
  if (!account) return missing('Conta');
  if (account.archived) throw new FinanceError(409, 'ACCOUNT_ARCHIVED', 'A conta está arquivada.');
}

async function availableCategory(db: PoolClient, household: string, id: string | null, kind: CategoryKind) {
  if (!id) return;
  const { rowCount } = await db.query(
    'SELECT id FROM public.categories WHERE household_id=$1 AND id=$2 AND kind=$3 AND active', [household, id, kind],
  );
  if (!rowCount) return missing('Categoria');
}

async function insertMovement(
  db: PoolClient,
  household: string,
  input: Omit<MovementInput, 'kind'> & { kind: MovementKind },
): Promise<{ id: string; version: number }> {
  const id = randomUUID();
  await db.query(`
    INSERT INTO public.cash_movements (id,household_id,account_id,category_id,direction,amount_cents,date,kind,status,description,note,source)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'posted',$9,$10,'manual')`,
  [id, household, input.accountId, input.categoryId, input.direction, input.amountCents,
    input.date, input.kind, input.description, input.note]);
  return { id, version: 1 };
}

async function reconcileBalance(
  db: PoolClient, household: string, command: Extract<FinanceCommand, { type: 'reconcileBalance' }>,
): Promise<FinanceResult> {
  const { id: account, anchor: { date, amountCents }, confirm } = command;
  await availableAccount(db, household, account);
  const { rows: [known] } = await db.query<{ id: string; amount: string }>(`
    SELECT id, amount_cents::text AS amount FROM public.balance_anchors
    WHERE household_id=$1 AND account_id=$2 AND effective_date=$3 AND status='confirmed'`, [household, account, date]);
  if (known) {
    if (known.amount !== amountCents) {
      throw new FinanceError(409, 'ANCHOR_DATE_CONFLICT', 'Já há um saldo confirmado para esta conta e data.');
    }
    return { id: known.id, status: 'confirmed', expectedCents: known.amount };
  }

  const { rows: [baseline] } = await db.query<{ expected: string }>(`
    SELECT (a.amount_cents + COALESCE((SELECT SUM(CASE WHEN m.direction='in' THEN m.amount_cents ELSE -m.amount_cents END)
      FROM public.cash_movements AS m
      WHERE m.household_id=a.household_id AND m.account_id=a.account_id AND m.status='posted'
        AND m.date>a.effective_date AND m.date<=$3),0))::text AS expected
    FROM public.balance_anchors AS a
    WHERE a.household_id=$1 AND a.account_id=$2 AND a.status='confirmed' AND a.effective_date<$3
    ORDER BY a.effective_date DESC LIMIT 1`, [household, account, date]);
  const expectedCents = baseline?.expected ?? null;
  const { rows: [pending] } = await db.query<{ id: string }>(`
    SELECT id FROM public.balance_anchors WHERE household_id=$1 AND account_id=$2
      AND effective_date=$3 AND amount_cents=$4 AND status='pending'
    ORDER BY created_at DESC, id DESC LIMIT 1`, [household, account, date, amountCents]);
  // MOV-04: uma divergência precisa ter sido registrada antes da confirmação explícita.
  if (confirm && !pending) {
    throw new FinanceError(409, 'ANCHOR_REVIEW_REQUIRED', 'Registre a divergência para revisão antes de confirmar.');
  }
  if (confirm && command.reviewedCents !== expectedCents) {
    throw new FinanceError(409, 'ANCHOR_CHANGED', 'O saldo calculado mudou. Revise a divergência novamente.');
  }
  const status = confirm || expectedCents === amountCents ? 'confirmed' : 'pending';
  if (pending) {
    if (status === 'confirmed') {
      await db.query(`
        UPDATE public.balance_anchors SET status='confirmed',confirmed_at=CURRENT_TIMESTAMP
        WHERE household_id=$1 AND id=$2`, [household, pending.id]);
    }
    return { id: pending.id, status, expectedCents };
  }
  const id = randomUUID();
  await db.query(`
    INSERT INTO public.balance_anchors (id,household_id,account_id,effective_date,amount_cents,source,status,confirmed_at)
    VALUES ($1,$2,$3,$4,$5,'statement',$6,CASE WHEN $6='confirmed' THEN CURRENT_TIMESTAMP END)`,
  [id, household, account, date, amountCents, status]);
  return { id, status, expectedCents };
}

async function transferFunds(
  db: PoolClient, household: string, command: Extract<FinanceCommand, { type: 'transferFunds' }>,
) {
  const { fromAccountId, toAccountId, amountCents, date, description, fee } = command;
  await availableAccount(db, household, fromAccountId);
  await availableAccount(db, household, toAccountId);
  await availableCategory(db, household, fee?.categoryId ?? null, 'expense');
  const details = { amountCents, date, description, kind: 'transfer', categoryId: null, note: null } as const;
  const outgoing = await insertMovement(db, household, { ...details, accountId: fromAccountId, direction: 'out' });
  const incoming = await insertMovement(db, household, { ...details, accountId: toAccountId, direction: 'in' });
  const charge = fee && await insertMovement(db, household, {
    ...details, ...fee, accountId: fromAccountId, direction: 'out', kind: 'fee', description: 'Tarifa de transferência',
  });
  const id = randomUUID();
  await db.query('INSERT INTO public.transfers (id,household_id,outgoing_id,incoming_id,fee_id) VALUES ($1,$2,$3,$4,$5)',
    [id, household, outgoing.id, incoming.id, charge?.id ?? null]);
  return { id };
}

async function reviseMovement(
  db: PoolClient, scope: FinanceScope, command: Extract<FinanceCommand, { type: 'correctMovement' | 'reverseMovement' }>,
) {
  const { id, version } = command;
  const household = scope.householdId;
  const { rows: [current] } = await db.query<{
    account_id: string; category_id: string | null; kind: MovementKind; status: MovementStatus; version: number;
  }>(
    'SELECT account_id,category_id,kind,status,version FROM public.cash_movements WHERE household_id=$1 AND id=$2',
    [household, id],
  );
  if (!current) return missing('Lançamento');
  if (current.version !== version || current.status !== 'posted') {
    throw new FinanceError(409, 'MOVEMENT_CHANGED', 'O lançamento mudou. Atualize o extrato antes de continuar.');
  }
  const linked = current.kind === 'transfer' || current.kind === 'fee';
  if (linked && command.type === 'correctMovement') {
    throw new FinanceError(409, 'TRANSFER_LINKED', 'Estorne a transferência antes de registrá-la novamente.');
  }
  let ids = [id];
  if (linked) {
    const { rows: [transfer] } = await db.query<{ outgoing_id: string; incoming_id: string; fee_id: string | null }>(`
      SELECT outgoing_id,incoming_id,fee_id FROM public.transfers
      WHERE household_id=$1 AND $2::uuid IN (outgoing_id,incoming_id,fee_id)`, [household, id]);
    if (!transfer) throw new Error('Movimento de transferência sem vínculo.');
    ids = [transfer.outgoing_id, transfer.incoming_id, ...(transfer.fee_id ? [transfer.fee_id] : [])];
  }
  const reversing = command.type === 'reverseMovement';
  // MOV-03: registra a imagem anterior e o motivo dentro da mesma transação da alteração.
  await db.query(`
    INSERT INTO public.cash_movement_revisions (id,household_id,movement_id,actor_id,action,previous)
    SELECT gen_random_uuid(),household_id,id,$3,$4,jsonb_build_object('movimento',to_jsonb(m),'motivo',$5::text)
    FROM public.cash_movements AS m WHERE household_id=$1 AND id=ANY($2::uuid[])`,
  [household, ids, scope.actorId, reversing ? 'reverse' : 'correct', reversing ? command.reason : null]);
  if (reversing) {
    await db.query(`
      UPDATE public.cash_movements SET status='reversed',reversed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP,version=version+1
      WHERE household_id=$1 AND id=ANY($2::uuid[])`, [household, ids]);
  } else {
    const movement = command.movement;
    // MOV-01/02: vínculos históricos podem ser mantidos em correções após arquivar ou desativar.
    if (movement.accountId !== current.account_id) await availableAccount(db, household, movement.accountId);
    if (movement.categoryId !== current.category_id || movement.kind !== current.kind) {
      await availableCategory(db, household, movement.categoryId, movement.kind === 'income' ? 'income' : 'expense');
    }
    await db.query(`
      UPDATE public.cash_movements SET account_id=$3,category_id=$4,direction=$5,amount_cents=$6,date=$7,kind=$8,
        description=$9,note=$10,updated_at=CURRENT_TIMESTAMP,version=version+1
      WHERE household_id=$1 AND id=$2`, [household, id, movement.accountId, movement.categoryId, movement.direction,
      movement.amountCents, movement.date, movement.kind, movement.description, movement.note]);
  }
  return { id, version: version + 1 };
}

export async function executeFinanceCommand(db: PoolClient, scope: FinanceScope, command: FinanceCommand): Promise<FinanceResult> {
  const household = scope.householdId;
  switch (command.type) {
    case 'createAccount': {
      const id = randomUUID();
      await db.query(
        "INSERT INTO public.accounts (id,household_id,name,institution,kind,currency) VALUES ($1,$2,$3,$4,$5,'BRL')",
        [id, household, command.name, command.institution, command.kind],
      );
      if (command.opening) {
        await db.query(`
          INSERT INTO public.balance_anchors (id,household_id,account_id,effective_date,amount_cents,source,status,confirmed_at)
          VALUES ($1,$2,$3,$4,$5,'opening','confirmed',CURRENT_TIMESTAMP)`,
        [randomUUID(), household, id, command.opening.date, command.opening.amountCents]);
      }
      return { id };
    }
    case 'archiveAccount': {
      const { rowCount } = await db.query(`
        UPDATE public.accounts SET archived_at=CASE WHEN $3::boolean THEN COALESCE(archived_at,CURRENT_TIMESTAMP) ELSE NULL END
        WHERE household_id=$1 AND id=$2`, [household, command.id, command.archived]);
      return rowCount ? { id: command.id } : missing('Conta');
    }
    case 'createCategory': {
      const id = randomUUID();
      await db.query('INSERT INTO public.categories (id,household_id,name,kind) VALUES ($1,$2,$3,$4)',
        [id, household, command.name, command.kind]);
      return { id };
    }
    case 'updateCategory': {
      const { rowCount } = await db.query(`
        UPDATE public.categories SET name=COALESCE($3,name), active=COALESCE($4,active)
        WHERE household_id=$1 AND id=$2`, [household, command.id, command.name ?? null, command.active ?? null]);
      return rowCount ? { id: command.id } : missing('Categoria');
    }
    case 'reconcileBalance':
      return reconcileBalance(db, household, command);
    case 'recordMovement': {
      const movement = command.movement;
      await availableAccount(db, household, movement.accountId);
      await availableCategory(db, household, movement.categoryId, movement.kind === 'income' ? 'income' : 'expense');
      return insertMovement(db, household, movement);
    }
    case 'correctMovement':
    case 'reverseMovement':
      return reviseMovement(db, scope, command);
    case 'transferFunds':
      return transferFunds(db, household, command);
  }
}
