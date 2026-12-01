BEGIN;

DO $$
DECLARE
  tabela text;
BEGIN
  IF current_database() <> 'nidovra_test' THEN
    RAISE EXCEPTION 'O teste exige o banco descartável nidovra_test.';
  END IF;
  FOREACH tabela IN ARRAY ARRAY['cartoes', 'compras_cartao', 'parcelas_cartao', 'faturas_cartao',
    'itens_fatura_cartao', 'liquidacoes_fatura_cartao'] LOOP
    IF to_regclass('public.' || tabela) IS NULL THEN
      RAISE EXCEPTION 'Tabela de cartões ausente: %.', tabela;
    END IF;
    IF obj_description(to_regclass('public.' || tabela), 'pg_class') IS NULL OR EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid = to_regclass('public.' || tabela) AND attnum > 0 AND NOT attisdropped
        AND col_description(attrelid, attnum) IS NULL
    ) THEN
      RAISE EXCEPTION 'Faltam comentários no catálogo de %.', tabela;
    END IF;
    IF NOT has_table_privilege('nidovra_app', 'public.' || tabela, 'SELECT')
      OR NOT has_table_privilege('nidovra_app', 'public.' || tabela, 'INSERT')
      OR has_table_privilege('nidovra_app', 'public.' || tabela, 'UPDATE')
      OR has_table_privilege('nidovra_app', 'public.' || tabela, 'DELETE') THEN
      RAISE EXCEPTION 'Privilégios de aplicação incompatíveis em %.', tabela;
    END IF;
  END LOOP;
END;
$$;

INSERT INTO households (id, name, owner_auth_user_id) VALUES
  ('30000000-0000-0000-0000-000000000001', 'Família cartão A', 'cartao-a'),
  ('30000000-0000-0000-0000-000000000002', 'Família cartão B', 'cartao-b');
INSERT INTO memberships (household_id, auth_user_id, role) VALUES
  ('30000000-0000-0000-0000-000000000001', 'cartao-a', 'admin'),
  ('30000000-0000-0000-0000-000000000002', 'cartao-b', 'admin');
INSERT INTO accounts (id, household_id, name, kind) VALUES
  ('31000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', 'Conta A', 'bank'),
  ('31000000-0000-0000-0000-000000000002', '30000000-0000-0000-0000-000000000002', 'Conta B', 'bank');

CREATE FUNCTION pg_temp.cartoes_exigir_rejeicao(comando text, codigo text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE comando;
  SET CONSTRAINTS ALL IMMEDIATE;
  RAISE EXCEPTION 'O schema de cartões aceitou o comando que deveria falhar: %', comando;
EXCEPTION WHEN OTHERS THEN
  IF SQLSTATE <> codigo THEN RAISE; END IF;
END;
$$;

SELECT pg_temp.cartoes_exigir_rejeicao($test$
  INSERT INTO cartoes (familia_id, nome, conta_pagadora_id, dia_fechamento, dia_vencimento)
  VALUES ('30000000-0000-0000-0000-000000000001', 'Conta cruzada', '31000000-0000-0000-0000-000000000002', 10, 20)
$test$, '23503');

INSERT INTO cartoes (id, familia_id, nome, conta_pagadora_id, dia_fechamento, dia_vencimento)
VALUES ('32000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001',
  'Cartão A', '31000000-0000-0000-0000-000000000001', 10, 20);
SELECT pg_temp.cartoes_exigir_rejeicao($test$
  INSERT INTO compras_cartao (familia_id, cartao_id, descricao, data_compra, valor_centavos)
  VALUES ('30000000-0000-0000-0000-000000000001', '32000000-0000-0000-0000-000000000001',
    'Sem agenda explícita', '2026-11-05', 100)
$test$, '23514');
INSERT INTO compras_cartao (id, familia_id, cartao_id, descricao, data_compra, valor_centavos)
VALUES ('33000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001',
  '32000000-0000-0000-0000-000000000001', 'Compra', '2026-11-05', 100);
INSERT INTO parcelas_cartao (id, familia_id, cartao_id, compra_id, numero, vencimento, valor_centavos)
VALUES ('34000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001',
  '32000000-0000-0000-0000-000000000001', '33000000-0000-0000-0000-000000000001', 1, '2026-11-20', 100);
INSERT INTO faturas_cartao (id, familia_id, cartao_id, abertura, fechamento, vencimento)
VALUES
  ('35000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001',
    '32000000-0000-0000-0000-000000000001', '2026-10-11', '2026-11-10', '2026-11-20'),
  ('35000000-0000-0000-0000-000000000002', '30000000-0000-0000-0000-000000000001',
    '32000000-0000-0000-0000-000000000001', '2026-11-11', '2026-12-10', '2026-12-20');
SELECT pg_temp.cartoes_exigir_rejeicao($test$
  INSERT INTO faturas_cartao (familia_id, cartao_id, abertura, fechamento, vencimento)
  VALUES ('30000000-0000-0000-0000-000000000001', '32000000-0000-0000-0000-000000000001',
    '2026-12-10', '2027-01-10', '2027-01-20')
$test$, '23514');

SELECT pg_temp.cartoes_exigir_rejeicao($test$
  INSERT INTO itens_fatura_cartao (familia_id, cartao_id, fatura_id, parcela_id, tipo, valor_centavos)
  VALUES ('30000000-0000-0000-0000-000000000001', '32000000-0000-0000-0000-000000000001',
    '35000000-0000-0000-0000-000000000001', '34000000-0000-0000-0000-000000000001', 'parcela', 101)
$test$, '23503');
INSERT INTO itens_fatura_cartao (familia_id, cartao_id, fatura_id, parcela_id, tipo, valor_centavos)
VALUES ('30000000-0000-0000-0000-000000000001', '32000000-0000-0000-0000-000000000001',
  '35000000-0000-0000-0000-000000000001', '34000000-0000-0000-0000-000000000001', 'parcela', 100);
SELECT pg_temp.cartoes_exigir_rejeicao($test$
  INSERT INTO itens_fatura_cartao (familia_id, cartao_id, fatura_id, parcela_id, tipo, valor_centavos)
  VALUES ('30000000-0000-0000-0000-000000000001', '32000000-0000-0000-0000-000000000001',
    '35000000-0000-0000-0000-000000000002', '34000000-0000-0000-0000-000000000001', 'parcela', 100)
$test$, '23505');

INSERT INTO cash_movements (id, household_id, account_id, direction, amount_cents, date, kind, description) VALUES
  ('36000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001',
    '31000000-0000-0000-0000-000000000001', 'out', 100, '2026-11-20', 'expense', 'Pagamento'),
  ('36000000-0000-0000-0000-000000000002', '30000000-0000-0000-0000-000000000001',
    '31000000-0000-0000-0000-000000000001', 'in', 100, '2026-11-20', 'income', 'Receita'),
  ('36000000-0000-0000-0000-000000000003', '30000000-0000-0000-0000-000000000001',
    '31000000-0000-0000-0000-000000000001', 'out', 1, '2026-11-20', 'expense', 'Saída excedente');
SELECT pg_temp.cartoes_exigir_rejeicao($test$
  INSERT INTO liquidacoes_fatura_cartao (familia_id, fatura_id, movimento_id, valor_centavos)
  VALUES ('30000000-0000-0000-0000-000000000001', '35000000-0000-0000-0000-000000000001',
    '36000000-0000-0000-0000-000000000002', 100)
$test$, '23514');
SELECT pg_temp.cartoes_exigir_rejeicao($test$
  INSERT INTO liquidacoes_fatura_cartao (familia_id, fatura_id, movimento_id, valor_centavos)
  VALUES ('30000000-0000-0000-0000-000000000001', '35000000-0000-0000-0000-000000000001',
    '36000000-0000-0000-0000-000000000001', 99)
$test$, '23514');

-- A role operacional de identidade já precisa poder bloquear a linha da família.
GRANT SELECT, UPDATE ON households TO nidovra_app;
SET ROLE nidovra_app;
INSERT INTO liquidacoes_fatura_cartao (familia_id, fatura_id, movimento_id, valor_centavos)
VALUES ('30000000-0000-0000-0000-000000000001', '35000000-0000-0000-0000-000000000001',
  '36000000-0000-0000-0000-000000000001', 100);
INSERT INTO itens_fatura_cartao (familia_id, cartao_id, fatura_id, tipo, valor_centavos)
VALUES ('30000000-0000-0000-0000-000000000001', '32000000-0000-0000-0000-000000000001',
  '35000000-0000-0000-0000-000000000002', 'tarifa', 100);
SELECT pg_temp.cartoes_exigir_rejeicao($test$
  INSERT INTO liquidacoes_fatura_cartao (familia_id, fatura_id, movimento_id, valor_centavos)
  VALUES ('30000000-0000-0000-0000-000000000001', '35000000-0000-0000-0000-000000000002',
    '36000000-0000-0000-0000-000000000001', 100)
$test$, '23505');
SELECT pg_temp.cartoes_exigir_rejeicao($test$
  INSERT INTO liquidacoes_fatura_cartao (familia_id, fatura_id, movimento_id, valor_centavos)
  VALUES ('30000000-0000-0000-0000-000000000001', '35000000-0000-0000-0000-000000000001',
    '36000000-0000-0000-0000-000000000003', 1)
$test$, '23514');
SELECT pg_temp.cartoes_exigir_rejeicao($test$
  INSERT INTO itens_fatura_cartao (familia_id, cartao_id, fatura_id, tipo, valor_centavos)
  VALUES ('30000000-0000-0000-0000-000000000001', '32000000-0000-0000-0000-000000000001',
    '35000000-0000-0000-0000-000000000001', 'juros', 1)
$test$, '23514');
SELECT pg_temp.cartoes_exigir_rejeicao($test$
  UPDATE cash_movements SET amount_cents = 99 WHERE id = '36000000-0000-0000-0000-000000000001'
$test$, '23514');
UPDATE cash_movements SET status = 'reversed', reversed_at = now(), version = version + 1
WHERE id = '36000000-0000-0000-0000-000000000001';
SELECT pg_temp.cartoes_exigir_rejeicao($test$
  UPDATE cash_movements SET status = 'posted', reversed_at = NULL WHERE id = '36000000-0000-0000-0000-000000000001'
$test$, '23514');
RESET ROLE;

ROLLBACK;
