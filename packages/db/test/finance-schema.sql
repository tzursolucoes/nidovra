BEGIN;

DO $$
BEGIN
  IF current_database() <> 'nidovra_test' THEN
    RAISE EXCEPTION 'O teste exige o banco descartável nidovra_test.';
  END IF;
END;
$$;

INSERT INTO households (id, name, owner_auth_user_id) VALUES
  ('20000000-0000-0000-0000-000000000001', 'Família financeira A', 'finance-a'),
  ('20000000-0000-0000-0000-000000000002', 'Família financeira B', 'finance-b');
INSERT INTO memberships (household_id, auth_user_id, role) VALUES
  ('20000000-0000-0000-0000-000000000001', 'finance-a', 'admin'),
  ('20000000-0000-0000-0000-000000000002', 'finance-b', 'admin');
DO $$
BEGIN
  IF (SELECT count(*) FROM categories WHERE household_id = '20000000-0000-0000-0000-000000000001' AND active) <> 6
    OR (SELECT count(*) FROM categories WHERE household_id = '20000000-0000-0000-0000-000000000002' AND active) <> 6 THEN
    RAISE EXCEPTION 'Cada família nova deve ter um catálogo de categorias próprio com seis categorias.';
  END IF;
END;
$$;
INSERT INTO accounts (id, household_id, name, kind) VALUES
  ('21000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', 'Banco A', 'bank'),
  ('21000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000001', 'Carteira A', 'cash'),
  ('21000000-0000-0000-0000-000000000003', '20000000-0000-0000-0000-000000000002', 'Banco B', 'bank');
INSERT INTO categories (id, household_id, name, kind) VALUES
  ('22000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', 'Tarifas', 'expense'),
  ('22000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000002', 'Salário de teste', 'income');

-- Cada erro precisa vir da restrição esperada, inclusive quando diferida até o commit.
CREATE FUNCTION pg_temp.exigir_rejeicao(comando text, codigo text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE comando;
  SET CONSTRAINTS ALL IMMEDIATE;
  RAISE EXCEPTION 'O schema aceitou o comando que deveria falhar: %', comando;
EXCEPTION WHEN OTHERS THEN
  IF SQLSTATE <> codigo THEN RAISE; END IF;
END;
$$;

SELECT pg_temp.exigir_rejeicao($test$
  INSERT INTO accounts (household_id, name, kind, currency)
  VALUES ('20000000-0000-0000-0000-000000000001', 'Moeda alheia', 'bank', 'USD')
$test$, '23514');

INSERT INTO balance_anchors (household_id, account_id, effective_date, amount_cents, source, status, confirmed_at) VALUES
  ('20000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000001', '2026-11-01', -101, 'opening', 'confirmed', now()),
  ('20000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000001', '2026-11-02', 200, 'statement', 'pending', NULL);
SELECT pg_temp.exigir_rejeicao($test$
  INSERT INTO balance_anchors (household_id, account_id, effective_date, amount_cents, source, status, confirmed_at)
  VALUES ('20000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000001', '2026-11-01', 200, 'statement', 'confirmed', now())
$test$, '23505');
SELECT pg_temp.exigir_rejeicao($test$
  INSERT INTO balance_anchors (household_id, account_id, effective_date, amount_cents, source, status, confirmed_at)
  VALUES ('20000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000003', '2026-11-03', 200, 'statement', 'confirmed', now())
$test$, '23503');

INSERT INTO cash_movements (id, household_id, account_id, direction, amount_cents, date, kind, description) VALUES
  ('23000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000001', 'out', 50000, '2026-11-03', 'transfer', 'Saída interna'),
  ('23000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000002', 'in', 50000, '2026-11-03', 'transfer', 'Entrada interna'),
  ('23000000-0000-0000-0000-000000000003', '20000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000001', 'out', 125, '2026-11-03', 'fee', 'Tarifa');
INSERT INTO transfers (id, household_id, outgoing_id, incoming_id, fee_id) VALUES
  ('24000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001',
  '23000000-0000-0000-0000-000000000001', '23000000-0000-0000-0000-000000000002', '23000000-0000-0000-0000-000000000003');
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

SELECT pg_temp.exigir_rejeicao($test$
  UPDATE cash_movements SET amount_cents = 40000 WHERE id = '23000000-0000-0000-0000-000000000002'
$test$, '23514');
SELECT pg_temp.exigir_rejeicao($test$
  UPDATE cash_movements SET account_id = '21000000-0000-0000-0000-000000000001' WHERE id = '23000000-0000-0000-0000-000000000002'
$test$, '23514');
SELECT pg_temp.exigir_rejeicao($test$
  UPDATE cash_movements SET account_id = '21000000-0000-0000-0000-000000000002' WHERE id = '23000000-0000-0000-0000-000000000003'
$test$, '23514');
SELECT pg_temp.exigir_rejeicao($test$
  INSERT INTO cash_movements (household_id, account_id, direction, amount_cents, date, kind, description)
  VALUES ('20000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000001', 'in', 50000, '2026-11-03', 'transfer', 'Perna sem par')
$test$, '23514');
SELECT pg_temp.exigir_rejeicao($test$
  DELETE FROM transfers WHERE id = '24000000-0000-0000-0000-000000000001'
$test$, '23514');
SELECT pg_temp.exigir_rejeicao($test$
  INSERT INTO cash_movements (household_id, account_id, direction, amount_cents, date, kind, description, category_id)
  VALUES ('20000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000001', 'in', 50000, '2026-11-03', 'income', 'Receita cruzada', '22000000-0000-0000-0000-000000000002')
$test$, '23503');
SELECT pg_temp.exigir_rejeicao($test$
  INSERT INTO cash_movements (household_id, account_id, direction, amount_cents, date, kind, description, category_id)
  VALUES ('20000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000001', 'in', 50000, '2026-11-03', 'income', 'Categoria incompatível', '22000000-0000-0000-0000-000000000001')
$test$, '23503');

INSERT INTO finance_commands (household_id, actor_id, command_key, operation, request_hash)
VALUES ('20000000-0000-0000-0000-000000000001', 'finance-a', '25000000-0000-0000-0000-000000000001', 'test', repeat('a', 64));
SELECT pg_temp.exigir_rejeicao($test$
  INSERT INTO finance_commands (household_id, actor_id, command_key, operation, request_hash)
  VALUES ('20000000-0000-0000-0000-000000000001', 'finance-a', '25000000-0000-0000-0000-000000000001', 'other-test', repeat('b', 64))
$test$, '23505');
SELECT pg_temp.exigir_rejeicao($test$
  INSERT INTO cash_movement_revisions (household_id, movement_id, actor_id, action, previous)
  VALUES ('20000000-0000-0000-0000-000000000001', '23000000-0000-0000-0000-000000000001', 'finance-b', 'correct', '{}')
$test$, '23503');

-- O procedimento operacional existente de identidade habilita a role a gravar a família e o vínculo.
GRANT SELECT, INSERT, UPDATE ON households TO nidovra_app;
GRANT INSERT ON memberships TO nidovra_app;
DO $$
BEGIN
  IF has_table_privilege('nidovra_app', 'cash_movements', 'DELETE')
    OR has_table_privilege('nidovra_app', 'cash_movement_revisions', 'UPDATE')
    OR has_column_privilege('nidovra_app', 'cash_movements', 'id', 'UPDATE')
    OR NOT has_column_privilege('nidovra_app', 'balance_anchors', 'confirmed_at', 'UPDATE')
    OR NOT has_column_privilege('nidovra_app', 'finance_commands', 'response', 'UPDATE') THEN
    RAISE EXCEPTION 'A role de runtime recebeu privilégios incompatíveis com as operações.';
  END IF;
END;
$$;

SET ROLE nidovra_app;
INSERT INTO households (id, name, owner_auth_user_id)
VALUES ('20000000-0000-0000-0000-000000000003', 'Família financeira criada pela role', 'finance-c');
INSERT INTO memberships (household_id, auth_user_id, role)
VALUES ('20000000-0000-0000-0000-000000000003', 'finance-c', 'admin');
SELECT id FROM households WHERE id = '20000000-0000-0000-0000-000000000003' FOR UPDATE;

-- Estornar a operação inteira sob a mesma role que grava movimentos em produção.
UPDATE cash_movements SET status = 'reversed', reversed_at = now(), version = version + 1
WHERE household_id = '20000000-0000-0000-0000-000000000001' AND kind IN ('transfer', 'fee');
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

DO $$
BEGIN
  IF (SELECT count(*) FROM categories WHERE household_id = '20000000-0000-0000-0000-000000000003' AND active) <> 6
    OR (SELECT count(*) FROM cash_movements WHERE household_id = '20000000-0000-0000-0000-000000000001' AND status = 'reversed') <> 3 THEN
    RAISE EXCEPTION 'A role de runtime precisa conseguir semear categorias e estornar a transferência em conjunto.';
  END IF;
END;
$$;

ROLLBACK;
