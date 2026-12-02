BEGIN;

DO $$
DECLARE
  tabela regclass;
BEGIN
  IF current_database() <> 'nidovra_test' THEN
    RAISE EXCEPTION 'O teste exige o banco descartável nidovra_test.';
  END IF;
  tabela := to_regclass('public.revisoes_parcela_cartao');
  IF tabela IS NULL THEN
    RAISE EXCEPTION 'A tabela de revisões da agenda está ausente.';
  END IF;
  IF obj_description(tabela, 'pg_class') IS NULL OR EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = tabela AND attnum > 0 AND NOT attisdropped AND col_description(attrelid, attnum) IS NULL
  ) THEN
    RAISE EXCEPTION 'Faltam comentários no catálogo da revisão de agenda.';
  END IF;
  IF NOT has_table_privilege('nidovra_app', tabela, 'SELECT')
    OR NOT has_table_privilege('nidovra_app', tabela, 'INSERT')
    OR has_table_privilege('nidovra_app', tabela, 'UPDATE')
    OR has_table_privilege('nidovra_app', tabela, 'DELETE')
    OR EXISTS (SELECT 1 FROM pg_class AS c CROSS JOIN LATERAL aclexplode(c.relacl) AS acl WHERE c.oid = tabela AND acl.grantee = 0)
  THEN
    RAISE EXCEPTION 'Privilégios incompatíveis para histórico da agenda.';
  END IF;
END;
$$;

CREATE FUNCTION pg_temp.agenda_exigir_rejeicao(comando text, codigo text, restricao text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  erro_restricao text;
BEGIN
  EXECUTE comando;
  RAISE EXCEPTION 'O schema aceitou um comando de agenda inválido.';
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS erro_restricao = CONSTRAINT_NAME;
  IF SQLSTATE <> codigo OR (restricao IS NOT NULL AND erro_restricao IS DISTINCT FROM restricao) THEN RAISE; END IF;
END;
$$;

INSERT INTO households (id, name, owner_auth_user_id)
VALUES ('70100000-0000-0000-0000-000000000001', 'Família agenda', 'agenda-a');
INSERT INTO memberships (household_id, auth_user_id, role)
VALUES ('70100000-0000-0000-0000-000000000001', 'agenda-a', 'admin');
INSERT INTO cartoes (id, familia_id, nome, dia_fechamento, dia_vencimento)
VALUES ('70200000-0000-0000-0000-000000000001', '70100000-0000-0000-0000-000000000001', 'Cartão', 10, 20);
INSERT INTO compras_cartao (id, familia_id, cartao_id, descricao, data_compra, valor_centavos) VALUES
  ('70300000-0000-0000-0000-000000000001', '70100000-0000-0000-0000-000000000001',
    '70200000-0000-0000-0000-000000000001', 'Compra revisada', '2026-11-05', 301),
  ('70300000-0000-0000-0000-000000000002', '70100000-0000-0000-0000-000000000001',
    '70200000-0000-0000-0000-000000000001', 'Outra compra', '2026-11-05', 100);
INSERT INTO parcelas_cartao (id, familia_id, cartao_id, compra_id, numero, vencimento, valor_centavos) VALUES
  ('70400000-0000-0000-0000-000000000001', '70100000-0000-0000-0000-000000000001',
    '70200000-0000-0000-0000-000000000001', '70300000-0000-0000-0000-000000000001', 1, '2026-11-20', 100),
  ('70400000-0000-0000-0000-000000000002', '70100000-0000-0000-0000-000000000001',
    '70200000-0000-0000-0000-000000000001', '70300000-0000-0000-0000-000000000001', 2, '2026-12-20', 201),
  ('70400000-0000-0000-0000-000000000003', '70100000-0000-0000-0000-000000000001',
    '70200000-0000-0000-0000-000000000001', '70300000-0000-0000-0000-000000000002', 1, '2026-11-20', 100);
INSERT INTO faturas_cartao (id, familia_id, cartao_id, abertura, fechamento, vencimento)
VALUES ('70500000-0000-0000-0000-000000000001', '70100000-0000-0000-0000-000000000001',
  '70200000-0000-0000-0000-000000000001', '2026-10-11', '2026-11-10', '2026-11-20');
INSERT INTO itens_fatura_cartao (familia_id, cartao_id, fatura_id, parcela_id, tipo, valor_centavos)
VALUES ('70100000-0000-0000-0000-000000000001', '70200000-0000-0000-0000-000000000001',
  '70500000-0000-0000-0000-000000000001', '70400000-0000-0000-0000-000000000001', 'parcela', 100);

SELECT pg_temp.agenda_exigir_rejeicao($test$
  INSERT INTO revisoes_parcela_cartao
    (familia_id, compra_id, parcela_id, acao, versao, vencimento_anterior, motivo, referencia_evidencia, registrado_por)
  VALUES ('70100000-0000-0000-0000-000000000001', '70300000-0000-0000-0000-000000000001',
    '70400000-0000-0000-0000-000000000001', 'cancelamento', 1, '2026-11-20', 'Cancelamento', 'Protocolo', 'agenda-a')
$test$, '23514', 'cartoes_revisao_parcela_vinculada');
SELECT pg_temp.agenda_exigir_rejeicao($test$
  INSERT INTO revisoes_parcela_cartao
    (familia_id, compra_id, parcela_id, acao, versao, vencimento_anterior, motivo, referencia_evidencia, registrado_por)
  VALUES ('70100000-0000-0000-0000-000000000001', '70300000-0000-0000-0000-000000000002',
    '70400000-0000-0000-0000-000000000002', 'cancelamento', 1, '2026-12-20', 'Cancelamento', 'Protocolo', 'agenda-a')
$test$, '23503', 'revisoes_parcela_cartao_parcela_fk');
SELECT pg_temp.agenda_exigir_rejeicao($test$
  INSERT INTO revisoes_parcela_cartao
    (familia_id, compra_id, parcela_id, acao, versao, vencimento_anterior, motivo, referencia_evidencia, registrado_por)
  VALUES ('70100000-0000-0000-0000-000000000001', '70300000-0000-0000-0000-000000000001',
    '70400000-0000-0000-0000-000000000002', 'cancelamento', 1, '2026-12-20', 'Cancelamento', 'Protocolo', 'autor-sem-vinculo')
$test$, '23514', 'cartoes_revisao_parcela_autoria_ativa');

INSERT INTO revisoes_parcela_cartao
  (familia_id, compra_id, parcela_id, acao, versao, vencimento_anterior, vencimento_novo, motivo, referencia_evidencia, registrado_por)
VALUES ('70100000-0000-0000-0000-000000000001', '70300000-0000-0000-0000-000000000001',
  '70400000-0000-0000-0000-000000000002', 'antecipacao', 1, '2026-12-20', '2026-11-20', 'Antecipação', 'Protocolo A', 'agenda-a');
SELECT pg_temp.agenda_exigir_rejeicao($test$
  INSERT INTO revisoes_parcela_cartao
    (familia_id, compra_id, parcela_id, acao, versao, vencimento_anterior, motivo, referencia_evidencia, registrado_por)
  VALUES ('70100000-0000-0000-0000-000000000001', '70300000-0000-0000-0000-000000000001',
    '70400000-0000-0000-0000-000000000002', 'cancelamento', 2, '2026-12-20', 'Cancelamento', 'Protocolo', 'agenda-a')
$test$, '23514', 'cartoes_revisao_parcela_vigente');
INSERT INTO revisoes_parcela_cartao
  (familia_id, compra_id, parcela_id, acao, versao, vencimento_anterior, motivo, referencia_evidencia, registrado_por)
VALUES ('70100000-0000-0000-0000-000000000001', '70300000-0000-0000-0000-000000000001',
  '70400000-0000-0000-0000-000000000002', 'cancelamento', 2, '2026-11-20', 'Cancelamento', 'Protocolo B', 'agenda-a');
SELECT pg_temp.agenda_exigir_rejeicao($test$
  INSERT INTO itens_fatura_cartao (familia_id, cartao_id, fatura_id, parcela_id, tipo, valor_centavos)
  VALUES ('70100000-0000-0000-0000-000000000001', '70200000-0000-0000-0000-000000000001',
    '70500000-0000-0000-0000-000000000001', '70400000-0000-0000-0000-000000000002', 'parcela', 201)
$test$, '23514', 'cartoes_vinculo_parcela_cancelada');

SET CONSTRAINTS ALL IMMEDIATE;
ROLLBACK;

-- A trava familiar não pode ser usada com um snapshot antigo para gravar revisões concorrentes.
BEGIN ISOLATION LEVEL REPEATABLE READ;
DO $$
BEGIN
  BEGIN
    INSERT INTO revisoes_parcela_cartao
      (familia_id, compra_id, parcela_id, acao, versao, vencimento_anterior, motivo, referencia_evidencia, registrado_por)
    VALUES ('70100000-0000-0000-0000-000000000001', '70300000-0000-0000-0000-000000000001',
      '70400000-0000-0000-0000-000000000002', 'cancelamento', 1, '2026-12-20', 'Cancelamento', 'Protocolo', 'agenda-a');
    RAISE EXCEPTION 'O schema aceitou revisar agenda em REPEATABLE READ.';
  EXCEPTION WHEN SQLSTATE '25000' THEN NULL;
  END;
  BEGIN
    INSERT INTO itens_fatura_cartao (familia_id, cartao_id, fatura_id, parcela_id, tipo, valor_centavos)
    VALUES ('70100000-0000-0000-0000-000000000001', '70200000-0000-0000-0000-000000000001',
      '70500000-0000-0000-0000-000000000001', '70400000-0000-0000-0000-000000000002', 'parcela', 201);
    RAISE EXCEPTION 'O schema aceitou vincular parcela em REPEATABLE READ.';
  EXCEPTION WHEN SQLSTATE '25000' THEN NULL;
  END;
END;
$$;
ROLLBACK;
