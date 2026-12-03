BEGIN;

DO $$
DECLARE
  fila regclass := to_regclass('public.objetos_importacao_retidos');
  documentos regclass := to_regclass('public.documentos_importacao');
BEGIN
  IF current_database() <> 'nidovra_test' THEN
    RAISE EXCEPTION 'O teste exige o banco descartável nidovra_test.';
  END IF;
  IF fila IS NULL OR documentos IS NULL OR obj_description(fila, 'pg_class') IS NULL OR EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid=fila AND attnum > 0 AND NOT attisdropped AND col_description(attrelid, attnum) IS NULL
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_attribute WHERE attrelid=documentos AND attname='ultimo_envio_em'
      AND NOT attisdropped AND NOT attnotnull AND atthasdef AND col_description(attrelid, attnum) IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'O schema e os comentários da limpeza de importação estão incompletos.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid=fila AND confrelid=documentos
      AND conname='objetos_importacao_retidos_documento_fk' AND convalidated
      AND confdeltype='r' AND confupdtype='r' AND cardinality(conkey)=2
  ) THEN
    RAISE EXCEPTION 'A fila deve preservar a relação composta com a reserva por família.';
  END IF;
  IF NOT has_table_privilege('nidovra_app', fila, 'SELECT')
    OR NOT has_table_privilege('nidovra_app', fila, 'INSERT')
    OR NOT has_column_privilege('nidovra_app', fila, 'ultima_tentativa_em', 'UPDATE')
    OR NOT has_column_privilege('nidovra_app', fila, 'limpo_em', 'UPDATE')
    OR NOT has_column_privilege('nidovra_app', documentos, 'ultimo_envio_em', 'UPDATE')
    OR NOT has_column_privilege('nidovra_app', documentos, 'chave_objeto', 'UPDATE')
    OR has_column_privilege('nidovra_app', documentos, 'sha256', 'UPDATE')
    OR has_column_privilege('nidovra_app', fila, 'chave_objeto', 'UPDATE')
    OR has_table_privilege('nidovra_app', fila, 'DELETE')
    OR has_table_privilege('nidovra_app', fila, 'TRUNCATE')
    OR EXISTS (SELECT 1 FROM pg_class AS c CROSS JOIN LATERAL aclexplode(c.relacl) AS acl WHERE c.oid=fila AND acl.grantee=0)
  THEN
    RAISE EXCEPTION 'Os privilégios da limpeza de importação divergem do acesso mínimo.';
  END IF;
END;
$$;

ROLLBACK;
