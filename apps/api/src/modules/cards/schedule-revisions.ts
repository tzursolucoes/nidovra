import type { PoolClient } from 'pg';
import { date, invalid, oneOf, record, text } from '../finance/input.ts';

export function parseInstallmentRevision(value: unknown) {
  const body = record(value);
  const { expectedVersion } = body;
  if (body.confirmed !== true) invalid('confirmação da revisão');
  if (typeof expectedVersion !== 'number' || !Number.isInteger(expectedVersion) ||
    expectedVersion < 0 || expectedVersion >= 2_147_483_647) invalid('versão vigente da parcela');
  const action = oneOf(body.action, ['anticipate', 'cancel'], 'ação de revisão');
  const confirmation = {
    confirmed: true as const, expectedVersion, reason: text(body.reason, 'motivo', 300),
    evidenceReference: text(body.evidenceReference, 'referência da evidência', 300),
  };
  if (action === 'anticipate') return { ...confirmation, action, dueOn: date(body.dueOn) };
  if (body.dueOn !== undefined) invalid('novo vencimento');
  return { ...confirmation, action };
}

export type InstallmentRevisionInput = ReturnType<typeof parseInstallmentRevision>;

export interface InstallmentRevision {
  id: string;
  action: InstallmentRevisionInput['action'];
  version: number;
  previousDueOn: string;
  dueOn: string | null;
  reason: string;
  evidenceReference: string;
  actorId: string;
  recordedAt: string;
}

/** Campos de auditoria retornados tanto no recibo quanto no histórico, inclusive UTC em formato estável. */
export const revisionColumns = `
  id,CASE acao WHEN 'antecipacao' THEN 'anticipate' ELSE 'cancel' END AS action,versao AS version,
  to_char(vencimento_anterior,'YYYY-MM-DD') AS "previousDueOn",to_char(vencimento_novo,'YYYY-MM-DD') AS "dueOn",
  motivo AS reason,referencia_evidencia AS "evidenceReference",registrado_por AS "actorId",
  to_char(registrado_em AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "recordedAt"`;

// Uma versão cancelada guarda uma data nova nula. COALESCE com a data original reabriria a agenda.
export const currentRevisionJoin = `
  LEFT JOIN LATERAL (
    SELECT acao,versao,vencimento_novo FROM public.revisoes_parcela_cartao
    WHERE familia_id=p.familia_id AND parcela_id=p.id ORDER BY versao DESC LIMIT 1
  ) AS r ON true`;
export const currentDueDate = 'CASE WHEN r.versao IS NULL THEN p.vencimento ELSE r.vencimento_novo END';

export async function readInstallmentSchedule(db: PoolClient, familyId: string, purchaseId: string, installmentId: string) {
  const { rows: [installment] } = await db.query<{
    currentDueOn: string | null; version: number; purchaseDate: string; attached: boolean;
  }>(`
    SELECT to_char(${currentDueDate},'YYYY-MM-DD') AS "currentDueOn",coalesce(r.versao,0) AS version,
      to_char(c.data_compra,'YYYY-MM-DD') AS "purchaseDate",
      EXISTS (SELECT 1 FROM public.itens_fatura_cartao WHERE familia_id=p.familia_id AND parcela_id=p.id) AS attached
    FROM public.parcelas_cartao AS p
    JOIN public.compras_cartao AS c ON c.familia_id=p.familia_id AND c.id=p.compra_id
    ${currentRevisionJoin}
    WHERE p.familia_id=$1 AND p.compra_id=$2 AND p.id=$3`, [familyId, purchaseId, installmentId]);
  return installment;
}
