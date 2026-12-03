BEGIN;

DO $$
DECLARE
  nome text;
  tabela regclass;
BEGIN
  IF current_database() <> 'nidovra_test' THEN
    RAISE EXCEPTION 'O teste exige o banco descartável nidovra_test.';
  END IF;
  FOREACH nome IN ARRAY ARRAY['revisoes_lote_importacao', 'linhas_lote_importacao'] LOOP
    tabela := to_regclass('public.' || nome);
    IF tabela IS NULL OR obj_description(tabela, 'pg_class') IS NULL OR EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid=tabela AND attnum>0 AND NOT attisdropped AND col_description(attrelid,attnum) IS NULL
    ) THEN
      RAISE EXCEPTION 'Faltam tabela ou comentários para %.', nome;
    END IF;
    IF NOT has_table_privilege('nidovra_app', tabela, 'SELECT')
      OR NOT has_table_privilege('nidovra_app', tabela, 'INSERT')
      OR has_table_privilege('nidovra_app', tabela, 'UPDATE,DELETE,TRUNCATE')
      OR EXISTS (
        SELECT 1 FROM pg_class AS c CROSS JOIN LATERAL aclexplode(c.relacl) AS acl
        WHERE c.oid=tabela AND acl.grantee=0
      ) THEN
      RAISE EXCEPTION 'Privilégios incompatíveis para %.', nome;
    END IF;
  END LOOP;
  IF NOT has_column_privilege('nidovra_app', 'public.lotes_importacao', 'estado', 'UPDATE')
    OR NOT has_column_privilege('nidovra_app', 'public.lotes_importacao', 'versao', 'UPDATE')
    OR has_column_privilege('nidovra_app', 'public.lotes_importacao', 'documento_id', 'UPDATE')
    OR has_table_privilege('nidovra_app', 'public.lotes_importacao', 'DELETE,TRUNCATE') THEN
    RAISE EXCEPTION 'A atualização do lote deve se limitar ao estado e à versão.';
  END IF;
END;
$$;

CREATE FUNCTION pg_temp.lote_exigir_rejeicao(comando text, codigo text, restricao text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  erro_restricao text;
BEGIN
  EXECUTE comando;
  RAISE EXCEPTION 'O schema aceitou um comando inválido do lote.';
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS erro_restricao = CONSTRAINT_NAME;
  IF SQLSTATE <> codigo OR erro_restricao IS DISTINCT FROM restricao THEN RAISE; END IF;
END;
$$;

INSERT INTO public.households (id,name,owner_auth_user_id) VALUES
  ('73500000-0000-0000-0000-000000000001','Lotes família A','lotes-schema-a'),
  ('73500000-0000-0000-0000-000000000002','Lotes família B','lotes-schema-b');
INSERT INTO public.memberships (household_id,auth_user_id,role) VALUES
  ('73500000-0000-0000-0000-000000000001','lotes-schema-a','admin'),
  ('73500000-0000-0000-0000-000000000002','lotes-schema-b','admin');
INSERT INTO public.accounts (id,household_id,name,kind,currency) VALUES
  ('73500000-0000-0000-0000-000000000004','73500000-0000-0000-0000-000000000002','Conta de outra família','bank','BRL');
INSERT INTO public.documentos_importacao (familia_id,id,sha256,nome,formato,tamanho_bytes,registrado_por) VALUES
  ('73500000-0000-0000-0000-000000000001','73500000-0000-0000-0000-000000000005',repeat('c',64),'extrato.ofx','ofx',20,'lotes-schema-a');
INSERT INTO public.lotes_importacao (familia_id,id,documento_id,registrado_por) VALUES
  ('73500000-0000-0000-0000-000000000001','73500000-0000-0000-0000-000000000006','73500000-0000-0000-0000-000000000005','lotes-schema-a');

SELECT pg_temp.lote_exigir_rejeicao($cmd$
  UPDATE public.lotes_importacao SET estado='confirmed',versao=1 WHERE id='73500000-0000-0000-0000-000000000006'
$cmd$, '23514', 'lotes_importacao_avanco_check');
SELECT pg_temp.lote_exigir_rejeicao($cmd$
  INSERT INTO public.revisoes_lote_importacao (familia_id,lote_id,versao,estado,fonte,acao,registrado_por) VALUES
  ('73500000-0000-0000-0000-000000000002','73500000-0000-0000-0000-000000000006',1,'preview','inter','stage','lotes-schema-b')
$cmd$, '23503', 'revisoes_lote_importacao_lote_fk');

INSERT INTO public.revisoes_lote_importacao (familia_id,lote_id,versao,estado,fonte,acao,registrado_por) VALUES
  ('73500000-0000-0000-0000-000000000001','73500000-0000-0000-0000-000000000006',1,'preview','inter','stage','lotes-schema-a');
SELECT pg_temp.lote_exigir_rejeicao($cmd$
  INSERT INTO public.linhas_lote_importacao (familia_id,lote_id,versao,posicao,classificacao,conta_id,movimento) VALUES
  ('73500000-0000-0000-0000-000000000001','73500000-0000-0000-0000-000000000006',1,1,'new',
   '73500000-0000-0000-0000-000000000004','{"accountId":"73500000-0000-0000-0000-000000000004"}')
$cmd$, '23503', 'linhas_lote_importacao_conta_fk');
UPDATE public.lotes_importacao SET estado='preview',versao=1 WHERE id='73500000-0000-0000-0000-000000000006';
SELECT pg_temp.lote_exigir_rejeicao($cmd$
  UPDATE public.lotes_importacao SET estado='uploaded',versao=0 WHERE id='73500000-0000-0000-0000-000000000006'
$cmd$, '23514', 'lotes_importacao_avanco_check');

ROLLBACK;
