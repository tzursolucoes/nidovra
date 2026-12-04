import type { Pool, PoolClient } from 'pg';
import { executeFinanceCommand } from '../finance/commands.ts';
import type { FinanceScope, MovementInput } from '../finance/contracts.ts';
import { invalid, parseCommand, text, uuid } from '../finance/input.ts';
import { withCommandReceipt, withFinanceTransaction } from '../finance/postgres.ts';
import { maximumBatchLines, type BatchHistoryEntry, type BatchState, type BatchStore,
  type BatchView, type ReviewBatchInput, type StageBatchInput } from './batch-contracts.ts';
import { ImportError, type DocumentFormat } from './contracts.ts';

type Line = BatchView['lines'][number] & { movementVersion: number | null; reviewed: boolean };
type Head = Pick<BatchView, 'id' | 'documentId' | 'state' | 'version'> & { source: string | null; format: DocumentFormat };
type Action = 'stage' | 'review' | 'confirm' | 'reverse';
type Fact = Pick<MovementInput, 'accountId' | 'direction' | 'date' | 'amountCents'>;
const reviewable: BatchState[] = ['preview', 'review'];
const historyPageSize = 50;

function conflict(code: string, message: string): never {
  throw new ImportError(409, code, message);
}

function integer(value: number, minimum: number, field: string) {
  if (!Number.isInteger(value) || value < minimum || value > 2_147_483_647) invalid(field);
  return value;
}

function uniquePositions<T extends { position: number }>(lines: T[]) {
  if (!Array.isArray(lines) || lines.length < 1 || lines.length > maximumBatchLines) invalid('linhas do lote');
  const positions = new Set(lines.map(({ position }) => integer(position, 1, 'posição da linha')));
  if (positions.size !== lines.length) invalid('posições duplicadas');
  return lines;
}

function validatedMovement(value: unknown) {
  const command = parseCommand('recordMovement', value);
  if (command.type !== 'recordMovement' || command.movement.kind === 'adjustment') invalid('tipo do movimento importado');
  return command.movement;
}

function requireCurrent(head: Head, version: number, allowed: BatchState[]) {
  if (head.version !== integer(version, 0, 'versão do lote')) {
    conflict('BATCH_VERSION_CONFLICT', 'O lote mudou. Atualize a prévia antes de continuar.');
  }
  if (!allowed.includes(head.state)) conflict('BATCH_STATE_CONFLICT', 'O estado atual do lote não permite esta operação.');
}

function view(head: Head, lines: Line[]): BatchView {
  const totals = { new: 0, linked: 0, duplicate: 0, pending: 0, rejected: 0 };
  return {
    id: head.id, documentId: head.documentId, state: head.state, version: head.version,
    lines: lines.map(({ movementVersion: _version, reviewed: _review, ...line }) => {
      totals[line.status]++;
      return line;
    }), totals,
  };
}

async function readHead(db: PoolClient, familyId: string, id: string): Promise<Head> {
  const { rows: [head] } = await db.query<Head>(`
    SELECT l.id,l.documento_id AS "documentId",l.estado AS state,l.versao AS version,r.fonte AS source,d.formato AS format
    FROM public.lotes_importacao AS l
    JOIN public.documentos_importacao AS d ON d.familia_id=l.familia_id AND d.id=l.documento_id
    LEFT JOIN public.revisoes_lote_importacao AS r ON r.familia_id=l.familia_id AND r.lote_id=l.id AND r.versao=l.versao
    WHERE l.familia_id=$1 AND l.id=$2`, [familyId, id]);
  if (!head) throw new ImportError(404, 'BATCH_NOT_FOUND', 'Lote indisponível nesta família.');
  return head;
}

async function readLines(db: PoolClient, familyId: string, head: Head) {
  const { rows } = await db.query<Line>(`
    SELECT posicao AS position,classificacao AS status,movimento AS movement,identificador_externo AS "externalId",
      motivo AS reason,movimento_id AS "movementId",versao_movimento AS "movementVersion",revisado AS reviewed
    FROM public.linhas_lote_importacao WHERE familia_id=$1 AND lote_id=$2 AND versao=$3 ORDER BY posicao`,
  [familyId, head.id, head.version]);
  return rows;
}

async function writeVersion(db: PoolClient, scope: FinanceScope, head: Head, state: BatchState,
  action: Action, source: string, lines: Line[], reason: string | null = null) {
  const version = head.version + 1;
  const familyId = scope.householdId;
  await db.query(`
    INSERT INTO public.revisoes_lote_importacao (familia_id,lote_id,versao,estado,fonte,acao,motivo,registrado_por)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [familyId, head.id, version, state, source, action, reason, scope.actorId]);
  await db.query(`
    INSERT INTO public.linhas_lote_importacao
      (familia_id,lote_id,versao,posicao,classificacao,conta_id,movimento,identificador_externo,motivo,
       movimento_id,versao_movimento,revisado)
    SELECT $1,$2,$3,position,status,(movement->>'accountId')::uuid,movement,"externalId",reason,
      "movementId","movementVersion",reviewed
    FROM jsonb_to_recordset($4::jsonb) AS line(position integer,status text,movement jsonb,"externalId" text,reason text,
      "movementId" uuid,"movementVersion" integer,reviewed boolean)`, [familyId, head.id, version, JSON.stringify(lines)]);
  await db.query('UPDATE public.lotes_importacao SET estado=$3,versao=$4 WHERE familia_id=$1 AND id=$2',
    [familyId, head.id, state, version]);
  return view({ ...head, state, version }, lines);
}

function factKey({ accountId, direction, date, amountCents }: Fact) {
  return JSON.stringify([accountId, direction, date, amountCents]);
}

function identityKey(accountId: string, externalId: string) {
  return JSON.stringify([accountId, externalId]);
}

async function activeIdentities(db: PoolClient, familyId: string, source: string, lines: Line[]) {
  const keys = lines.flatMap(({ movement, externalId }) => movement && externalId
    ? [{ account: movement.accountId, external: externalId, direction: movement.direction,
      day: movement.date, amount: movement.amountCents }] : []);
  if (!keys.length) return new Map<string, Pick<Line, 'movement' | 'movementId' | 'movementVersion'>>();
  // O exportador Nubank usa o mesmo UUID no CSV e no OFX. A chave continua restrita à conta local.
  const sources = source.startsWith('nubank-ofx:') ? [source, 'nubank-csv'] : [source];
  const nubank = source === 'nubank-csv' || source.startsWith('nubank-ofx:');
  const { rows } = await db.query<{
    account: string; destination: string; external: string; movement: MovementInput; movementId: string; movementVersion: number;
  }>(`
    SELECT i.conta_id AS account,k.account AS destination,i.identificador_externo AS external,i.movimento AS movement,
      i.movimento_id AS "movementId",i.versao_movimento AS "movementVersion"
    FROM jsonb_to_recordset($3::jsonb) AS k(account uuid,external text,direction text,day text,amount text)
    JOIN public.linhas_lote_importacao AS i ON i.familia_id=$1 AND i.identificador_externo=k.external
    JOIN public.lotes_importacao AS l ON l.familia_id=i.familia_id AND l.id=i.lote_id AND l.versao=i.versao
    JOIN public.revisoes_lote_importacao AS r ON r.familia_id=i.familia_id AND r.lote_id=i.lote_id AND r.versao=i.versao
    WHERE l.estado='confirmed' AND i.classificacao IN ('new','linked')
      AND (r.fonte=ANY($2::text[]) OR ($4::boolean AND r.fonte LIKE 'nubank-ofx:%'))
      AND (i.conta_id=k.account OR ($5::boolean AND i.movimento->>'direction'=k.direction
        AND i.movimento->>'date'=k.day AND i.movimento->>'amountCents'=k.amount
        AND EXISTS (SELECT 1 FROM public.cash_movements m
          WHERE m.household_id=i.familia_id AND m.id=i.movimento_id AND m.status='posted')))`,
    [familyId, sources, JSON.stringify(keys), source === 'nubank-csv', nubank]);
  if (rows.some(({ account, destination }) => account !== destination)) {
    conflict('NUBANK_STATEMENT_ACCOUNT_CONFLICT', 'Este lançamento do Nubank já está associado a outra conta da família.');
  }
  return new Map(rows.map(({ account, external, movement, movementId, movementVersion }) =>
    [identityKey(account, external), { movement, movementId, movementVersion }]));
}

function isBankStatement(source: string) {
  return /^(?:inter|nubank)-(?:ofx|csv|pdf)(?::|$)/.test(source);
}

/** A mesma identidade bancária dentro do formato não alimenta duas contas locais com lotes ativos. */
async function assertBankDestination(db: PoolClient, familyId: string, source: string, lines: Line[]) {
  if (!isBankStatement(source) || !source.includes(':')) return;
  const accountId = lines.find((line) => line.movement)?.movement?.accountId;
  if (!accountId) return;
  // Uma conta informada pelo leitor local de PDF não se torna referência para o CSV.
  const [format] = source.split(':', 1) as [string];
  const sources = [source];
  if (format === 'inter-pdf') sources.push(source.replace('inter-pdf:', 'inter-csv:'));
  if (format === 'nubank-pdf') sources.push(source.replace('nubank-pdf:', 'nubank-ofx:'));
  const { rowCount } = await db.query(`SELECT 1
    FROM public.revisoes_lote_importacao AS r
    JOIN public.lotes_importacao AS l ON l.familia_id=r.familia_id AND l.id=r.lote_id AND l.versao=r.versao
    JOIN public.linhas_lote_importacao AS i ON i.familia_id=r.familia_id AND i.lote_id=r.lote_id AND i.versao=r.versao
    WHERE r.familia_id=$1 AND r.fonte=ANY($2::text[]) AND l.estado='confirmed'
      AND (i.classificacao IN ('new','linked') OR ($4::boolean AND i.classificacao='duplicate'))
      AND i.conta_id<>$3 LIMIT 1`, [familyId, sources, accountId, format.startsWith('nubank-')]);
  if (rowCount) conflict(format.replace('-', '_').toUpperCase() + '_ACCOUNT_CONFLICT',
    'Este extrato bancário já está associado a outra conta da família.');
}

async function existingFacts(db: PoolClient, familyId: string, lines: Line[]) {
  const facts = lines.flatMap(({ movement }) => movement ? [{
    account: movement.accountId, direction: movement.direction, day: movement.date, amount: movement.amountCents,
  }] : []);
  if (!facts.length) return new Set<string>();
  const { rows } = await db.query<Fact>(`
    SELECT f.account AS "accountId",f.direction,to_char(f.day,'YYYY-MM-DD') AS date,f.amount::text AS "amountCents"
    FROM jsonb_to_recordset($2::jsonb) AS f(account uuid,direction text,day date,amount bigint)
    WHERE EXISTS (
      SELECT 1 FROM public.cash_movements AS m
      WHERE m.household_id=$1 AND m.account_id=f.account AND m.direction=f.direction
        AND m.date=f.day AND m.amount_cents=f.amount AND m.status='posted'
    )`, [familyId, JSON.stringify(facts)]);
  return new Set(rows.map(factKey));
}

interface RecordedFact extends Fact { id: string; version: number; status: 'posted' | 'reversed' }
async function movementFacts(db: PoolClient, familyId: string, ids: string[], includeReversed = false) {
  const { rows } = await db.query<RecordedFact>(`
    SELECT id,account_id AS "accountId",direction,to_char(date,'YYYY-MM-DD') AS date,
      amount_cents::text AS "amountCents",version,status FROM public.cash_movements
    WHERE household_id=$1 AND id=ANY($2::uuid[]) AND ($3::boolean OR status='posted')`, [familyId, ids, includeReversed]);
  return new Map(rows.map((movement) => [movement.id, movement]));
}

function assertValidLink(current: RecordedFact | undefined, expected: MovementInput, version?: number | null) {
  if (!current || factKey(current) !== factKey(expected) || (version !== undefined && current.version !== version)) {
    conflict('BATCH_LINK_CHANGED', 'O movimento vinculado não está efetivado com os dados revisados.');
  }
  return current;
}

function countBy<T>(items: T[], keyOf: (item: T) => string | null) {
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = keyOf(item);
    if (key !== null) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function lineIdentity(line: Line) {
  return line.movement && line.externalId ? identityKey(line.movement.accountId, line.externalId) : null;
}

function parseStage(input: StageBatchInput) {
  const source = text(input.source, 'origem da importação', 80).toLowerCase();
  if (!/^[a-z0-9][a-z0-9._:-]*$/.test(source)) invalid('origem da importação');
  const lines = uniquePositions(input.lines).map((line): Line => {
    const movement = line.movement === null ? null : validatedMovement(line.movement);
    const reason = line.reason === undefined ? null : text(line.reason, 'motivo da linha', 500);
    let status: Line['status'] = 'rejected';
    if (movement) status = line.requiresReview ? 'pending' : 'new';
    return { position: line.position, movement, status,
      externalId: line.externalId === undefined ? null : text(line.externalId, 'identificador externo', 160),
      reason: movement ? reason : reason ?? 'O adaptador não conseguiu normalizar a linha.',
      movementId: null, movementVersion: null, reviewed: false };
  });
  return { source, lines: lines.sort((a, b) => a.position - b.position) };
}

async function classify(db: PoolClient, familyId: string, source: string, lines: Line[]) {
  const ids = [...new Set(lines.flatMap(({ movement }) => movement ? [movement.accountId] : []))];
  const { rowCount } = await db.query(`SELECT id FROM public.accounts WHERE household_id=$1 AND id=ANY($2::uuid[])
    AND (NOT $3::boolean OR (kind='bank' AND archived_at IS NULL))`, [familyId, ids, isBankStatement(source)]);
  if (rowCount !== ids.length) throw new ImportError(404, 'IMPORT_ACCOUNT_NOT_FOUND', 'Conta indisponível nesta família.');
  await assertBankDestination(db, familyId, source, lines);
  const known = await activeIdentities(db, familyId, source, lines);
  const targets = await movementFacts(db, familyId, [...known.values()].flatMap(({ movementId }) => movementId ? [movementId] : []));
  const apparent = await existingFacts(db, familyId, lines);
  const repeatedIds = countBy(lines, lineIdentity);
  const repeatedFacts = countBy(lines, (line) => line.movement ? factKey(line.movement) : null);

  return lines.map((line): Line => {
    if (!line.movement) return line;
    const strong = lineIdentity(line);
    const same = factKey(line.movement);
    const previous = strong ? known.get(strong) : undefined;
    const target = previous?.movementId ? targets.get(previous.movementId) : undefined;
    if (target && target.version === previous?.movementVersion && factKey(target) === same &&
        previous.movement && factKey(previous.movement) === same) {
      return { ...line, status: 'duplicate', reason: 'Identidade confirmada na mesma conta e origem.',
        movementId: previous.movementId, movementVersion: previous.movementVersion };
    }
    if (previous || (strong && repeatedIds.get(strong)! > 1)) {
      return { ...line, status: 'pending', reason: 'Identificador externo repetido ou divergente.' };
    }
    if (apparent.has(same) || (!strong && repeatedFacts.get(same)! > 1)) {
      return { ...line, status: 'pending', reason: 'Há um possível movimento semelhante. Revise a linha.' };
    }
    return line;
  });
}

async function applyReview(db: PoolClient, familyId: string, lines: Line[], decisions: ReviewBatchInput['decisions']) {
  const byPosition = new Map(lines.map((line) => [line.position, line]));
  const affected = new Map(uniquePositions(decisions).map((decision) => {
    const line = byPosition.get(decision.position);
    if (!line || line.status === 'duplicate') invalid('linha revisável');
    if (!['new', 'link', 'reject'].includes(decision.action)) invalid('decisão de revisão');
    if (decision.action !== 'new' && decision.categoryId !== undefined) invalid('categoria da decisão');
    if (decision.action !== 'link' && decision.movementId !== undefined) invalid('vínculo da decisão');
    if (decision.action === 'link') decision = { ...decision, movementId: uuid(decision.movementId, 'movimento vinculado') };
    return [decision.position, decision] as const;
  }));
  const targets = await movementFacts(db, familyId, [...affected.values()].flatMap(({ movementId }) => movementId ? [movementId] : []));
  return lines.map((line): Line => {
    const decision = affected.get(line.position);
    if (!decision) return line;
    if (decision.action === 'reject') {
      return { ...line, status: 'rejected', movementId: null, movementVersion: null, reviewed: true,
        reason: 'Rejeitada na revisão do lote.' };
    }
    if (!line.movement) invalid('movimento da linha');
    if (decision.action === 'link') {
      const match = assertValidLink(targets.get(decision.movementId!), line.movement);
      return { ...line, status: 'linked', movementId: match.id, movementVersion: match.version, reviewed: true,
        reason: 'Vínculo confirmado na revisão.' };
    }
    const movement = decision.categoryId !== undefined
      ? validatedMovement({ ...line.movement, categoryId: decision.categoryId }) : line.movement;
    return { ...line, movement, status: 'new', movementId: null, movementVersion: null, reviewed: true,
      reason: 'Novo movimento confirmado na revisão.' };
  });
}

async function applyConfirmation(db: PoolClient, scope: FinanceScope, source: string, lines: Line[]) {
  if (lines.some(({ status }) => status === 'pending')) {
    conflict('BATCH_PENDING_REVIEW', 'Revise todas as linhas pendentes antes de confirmar.');
  }
  const familyId = scope.householdId;
  const known = await activeIdentities(db, familyId, source, lines);
  const apparent = await existingFacts(db, familyId, lines);
  const targets = await movementFacts(db, familyId, lines.flatMap((line) =>
    ['linked', 'duplicate'].includes(line.status) && line.movementId ? [line.movementId] : []));
  const confirmedIds = new Set<string>();
  const usedTargets = new Set<string>();
  const out: Line[] = [];
  // IMP-04/07. Reconfere identidades e vínculos sob a trava de família, antes do commit de todos os efeitos.
  for (const line of lines) {
    const strong = lineIdentity(line);
    const already = strong ? known.get(strong) : undefined;
    if (line.status === 'duplicate') {
      const target = line.movementId ? targets.get(line.movementId) : undefined;
      if (!already || already.movementId !== line.movementId || !target || target.version !== line.movementVersion ||
          !line.movement || factKey(target) !== factKey(line.movement)) {
        conflict('BATCH_PREVIEW_STALE', 'Uma duplicidade da prévia mudou. Prepare o lote novamente.');
      }
    }
    if (line.status === 'new' || line.status === 'linked') {
      if (strong) {
        if (already || confirmedIds.has(strong)) {
          conflict('BATCH_EXTERNAL_ID_CONFLICT', 'A identidade da origem já foi confirmada. Revise a prévia.');
        }
        confirmedIds.add(strong);
      }
      const movement = validatedMovement(line.movement);
      if (line.status === 'linked') {
        const target = assertValidLink(targets.get(line.movementId!), movement, line.movementVersion);
        if (usedTargets.has(target.id)) conflict('BATCH_LINK_CONFLICT', 'O mesmo movimento foi selecionado para mais de uma linha.');
        usedTargets.add(target.id);
      } else {
        const fact = factKey(movement);
        if (!line.reviewed && apparent.has(fact)) {
          conflict('BATCH_PREVIEW_STALE', 'Surgiu um movimento semelhante. Prepare o lote novamente.');
        }
        const { id, version } = await executeFinanceCommand(db, scope, { type: 'recordMovement', movement });
        if (version === undefined) throw new Error('Movimento criado sem versão.');
        out.push({ ...line, movementId: id, movementVersion: version });
        // IDs externos distintos não se anulam dentro do próprio arquivo.
        if (!strong) apparent.add(fact);
        continue;
      }
    }
    out.push(line);
  }
  return out;
}

async function reverseEffects(db: PoolClient, scope: FinanceScope, head: Head, lines: Line[], reason: string) {
  const created = lines.filter(({ status }) => status === 'new');
  const ids = created.map(({ movementId }) => movementId!);
  const familyId = scope.householdId;
  const movements = await movementFacts(db, familyId, ids, true);
  const pending: { id: string; version: number }[] = [];
  for (const { movementId, movementVersion, movement } of created) {
    const current = movements.get(movementId!);
    // AC-17. Um estorno simples incrementa a versão uma vez e conserva o fato financeiro original.
    if (!current || !movement || movementVersion === null || factKey(current) !== factKey(movement) ||
        current.version !== movementVersion + (current.status === 'reversed' ? 1 : 0)) {
      conflict('BATCH_REVERSE_DEPENDENCY', 'Um lançamento criado pelo lote foi alterado manualmente.');
    }
    if (current.status === 'posted') pending.push({ id: current.id, version: current.version });
  }
  const { rows: [dependency] } = await db.query<{ blocked: boolean }>(`
    SELECT EXISTS (
      SELECT 1 FROM public.liquidacoes_fatura_cartao WHERE familia_id=$1 AND movimento_id=ANY($3::uuid[])
    ) OR EXISTS (
      SELECT 1 FROM public.linhas_lote_importacao AS i
      JOIN public.lotes_importacao AS l ON l.familia_id=i.familia_id AND l.id=i.lote_id AND l.versao=i.versao
      WHERE l.familia_id=$1 AND l.id<>$2 AND l.estado='confirmed' AND i.classificacao IN ('linked','duplicate')
        AND i.movimento_id=ANY($3::uuid[])
    ) AS blocked`, [familyId, head.id, ids]);
  if (dependency?.blocked) conflict('BATCH_REVERSE_DEPENDENCY', 'Outro lote ou uma fatura depende de lançamento criado pelo lote.');
  // AC-17. Apenas efeitos próprios são estornados. Vínculos externos e histórico permanecem auditáveis.
  for (const { id, version } of pending) {
    await executeFinanceCommand(db, scope, { type: 'reverseMovement', id, version, reason });
  }
}

export function createPostgresImportBatchStore(pool: Pool): BatchStore {
  function command(scope: FinanceScope, id: string, key: string, action: Action, payload: object,
    run: (db: PoolClient, head: Head) => Promise<BatchView>) {
    const batchId = uuid(id, 'lote');
    const receipt = uuid(key, 'chave de idempotência');
    return withFinanceTransaction(pool, scope, true, (db) =>
      withCommandReceipt(db, scope, receipt, { type: 'importBatch.' + action, payload: { id: batchId, ...payload } }, async () =>
        run(db, await readHead(db, scope.householdId, batchId))));
  }

  return {
    batch(scope, id) {
      const batchId = uuid(id, 'lote');
      return withFinanceTransaction(pool, scope, false, async (db) => {
        const head = await readHead(db, scope.householdId, batchId);
        return view(head, await readLines(db, scope.householdId, head));
      });
    },
    history(scope, id, after = 0) {
      const batchId = uuid(id, 'lote');
      integer(after, 0, 'cursor de histórico');
      return withFinanceTransaction(pool, scope, false, async (db) => {
        await readHead(db, scope.householdId, batchId);
        const { rows } = await db.query<BatchHistoryEntry>(`
          SELECT versao AS version,estado AS state,acao AS action,motivo AS reason,registrado_por AS "actorId",
            to_char(criado_em AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt"
          FROM public.revisoes_lote_importacao WHERE familia_id=$1 AND lote_id=$2 AND versao>$3
          ORDER BY versao LIMIT $4`, [scope.householdId, batchId, after, historyPageSize + 1]);
        return { entries: rows.slice(0, historyPageSize),
          nextCursor: rows.length > historyPageSize ? String(rows[historyPageSize - 1]!.version) : null };
      });
    },
    stage(scope, id, key, input) {
      const { source, lines } = parseStage(input);
      return command(scope, id, key, 'stage', { version: input.version, source, lines }, async (db, head) => {
        requireCurrent(head, input.version, ['uploaded', 'preview', 'review', 'failed']);
        if (head.format === 'fiscal_xml') conflict('BATCH_FISCAL_REQUIRES_ADAPTER', 'Um documento fiscal não comprova caixa.');
        const classified = await classify(db, scope.householdId, source, lines);
        const failed = classified.every(({ status }) => status === 'rejected');
        return writeVersion(db, scope, head, failed ? 'failed' : 'preview', 'stage', source, classified,
          failed ? 'Nenhuma linha pôde ser normalizada.' : null);
      });
    },
    review(scope, id, key, input) {
      return command(scope, id, key, 'review', input, async (db, head) => {
        requireCurrent(head, input.version, reviewable);
        const lines = await applyReview(db, scope.householdId, await readLines(db, scope.householdId, head), input.decisions);
        return writeVersion(db, scope, head, 'review', 'review', head.source!, lines);
      });
    },
    confirm(scope, id, key, version) {
      return command(scope, id, key, 'confirm', { version }, async (db, head) => {
        requireCurrent(head, version, reviewable);
        const reviewed = await readLines(db, scope.householdId, head);
        await assertBankDestination(db, scope.householdId, head.source!, reviewed);
        const lines = await applyConfirmation(db, scope, head.source!, reviewed);
        return writeVersion(db, scope, head, 'confirmed', 'confirm', head.source!, lines);
      });
    },
    reverse(scope, id, key, version, reason) {
      const justification = text(reason, 'motivo da reversão', 500);
      return command(scope, id, key, 'reverse', { version, reason: justification }, async (db, head) => {
        requireCurrent(head, version, ['confirmed']);
        const lines = await readLines(db, scope.householdId, head);
        await reverseEffects(db, scope, head, lines, justification);
        return writeVersion(db, scope, head, 'reversed', 'reverse', head.source!, lines, justification);
      });
    },
  };
}
