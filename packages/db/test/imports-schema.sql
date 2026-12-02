BEGIN;

DO $$
DECLARE
  nome text;
  tabela regclass;
BEGIN
  IF current_database() <> 'nidovra_test' THEN
    RAISE EXCEPTION 'O teste exige o banco descartável nidovra_test.';
  END IF;
  FOREACH nome IN ARRAY ARRAY['documentos_importacao', 'lotes_importacao'] LOOP
    tabela := to_regclass('public.' || nome);
    IF tabela IS NULL THEN
      RAISE EXCEPTION 'A tabela de importação % está ausente.', nome;
    END IF;
    IF obj_description(tabela, 'pg_class') IS NULL OR EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid = tabela AND attnum > 0 AND NOT attisdropped AND col_description(attrelid, attnum) IS NULL
    ) THEN
      RAISE EXCEPTION 'Faltam comentários no catálogo de %.', nome;
    END IF;
    IF NOT has_table_privilege('nidovra_app', tabela, 'SELECT')
      OR NOT has_table_privilege('nidovra_app', tabela, 'INSERT')
      OR has_table_privilege('nidovra_app', tabela, 'UPDATE')
      OR has_table_privilege('nidovra_app', tabela, 'DELETE')
      OR has_table_privilege('nidovra_app', tabela, 'TRUNCATE')
      OR EXISTS (SELECT 1 FROM pg_class AS c CROSS JOIN LATERAL aclexplode(c.relacl) AS acl WHERE c.oid = tabela AND acl.grantee = 0)
    THEN
      RAISE EXCEPTION 'Privilégios incompatíveis para %.', nome;
    END IF;
  END LOOP;
END;
$$;

CREATE FUNCTION pg_temp.importacao_exigir_rejeicao(comando text, codigo text, restricao text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  erro_restricao text;
BEGIN
  EXECUTE comando;
  RAISE EXCEPTION 'O schema aceitou um comando inválido de importação.';
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS erro_restricao = CONSTRAINT_NAME;
  IF SQLSTATE <> codigo OR erro_restricao IS DISTINCT FROM restricao THEN RAISE; END IF;
END;
$$;

INSERT INTO public.households (id, name, owner_auth_user_id) VALUES
  ('72500000-0000-0000-0000-000000000001', 'Importação família A', 'importacao-a'),
  ('72500000-0000-0000-0000-000000000002', 'Importação família B', 'importacao-b');
INSERT INTO public.memberships (household_id, auth_user_id, role) VALUES
  ('72500000-0000-0000-0000-000000000001', 'importacao-a', 'admin'),
  ('72500000-0000-0000-0000-000000000001', 'importacao-membro-a', 'member'),
  ('72500000-0000-0000-0000-000000000002', 'importacao-b', 'admin');
INSERT INTO public.documentos_importacao (familia_id, id, sha256, nome, formato, tamanho_bytes, registrado_por) VALUES
  ('72500000-0000-0000-0000-000000000001', '72600000-0000-0000-0000-000000000001', repeat('a', 64), 'original.csv', 'csv', 18, 'importacao-a'),
  ('72500000-0000-0000-0000-000000000002', '72600000-0000-0000-0000-000000000002', repeat('a', 64), 'mesmo.csv', 'csv', 18, 'importacao-b');

SELECT pg_temp.importacao_exigir_rejeicao($cmd$
  INSERT INTO public.documentos_importacao (familia_id, sha256, nome, formato, tamanho_bytes, registrado_por)
  VALUES ('72500000-0000-0000-0000-000000000001', repeat('a', 64), 'reenvio.csv', 'csv', 18, 'importacao-a')
$cmd$, '23505', 'documentos_importacao_familia_hash_key');

SELECT pg_temp.importacao_exigir_rejeicao($cmd$
  INSERT INTO public.documentos_importacao (familia_id, sha256, nome, formato, tamanho_bytes, registrado_por)
  VALUES ('72500000-0000-0000-0000-000000000001', repeat('b', 64), 'grande.csv', 'csv', 20971521, 'importacao-a')
$cmd$, '23514', 'documentos_importacao_tamanho_check');

SELECT pg_temp.importacao_exigir_rejeicao($cmd$
  INSERT INTO public.lotes_importacao (familia_id, documento_id, registrado_por)
  VALUES ('72500000-0000-0000-0000-000000000002', '72600000-0000-0000-0000-000000000001', 'importacao-b')
$cmd$, '23503', 'lotes_importacao_documento_fk');

SELECT pg_temp.importacao_exigir_rejeicao($cmd$
  INSERT INTO public.lotes_importacao (familia_id, documento_id, registrado_por)
  VALUES ('72500000-0000-0000-0000-000000000001', '72600000-0000-0000-0000-000000000001', 'importacao-membro-a')
$cmd$, '23503', 'lotes_importacao_documento_fk');

INSERT INTO public.lotes_importacao (familia_id, documento_id, registrado_por)
VALUES ('72500000-0000-0000-0000-000000000001', '72600000-0000-0000-0000-000000000001', 'importacao-a');

SELECT pg_temp.importacao_exigir_rejeicao($cmd$
  INSERT INTO public.lotes_importacao (familia_id, documento_id, registrado_por)
  VALUES ('72500000-0000-0000-0000-000000000001', '72600000-0000-0000-0000-000000000001', 'importacao-a')
$cmd$, '23505', 'lotes_importacao_documento_key');

ROLLBACK;
