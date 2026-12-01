BEGIN;

DO $$
DECLARE
  tabela text;
BEGIN
  IF current_database() <> 'nidovra_test' THEN
    RAISE EXCEPTION 'O teste exige o banco descartável nidovra_test.';
  END IF;
  FOREACH tabela IN ARRAY ARRAY['alocacoes_liquidacao_cartao', 'revisoes_encargo_fatura_cartao'] LOOP
    IF to_regclass('public.' || tabela) IS NULL THEN
      RAISE EXCEPTION 'Tabela de alocação ou revisão ausente: %.', tabela;
    END IF;
    IF obj_description(to_regclass('public.' || tabela), 'pg_class') IS NULL OR EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid = to_regclass('public.' || tabela) AND attnum > 0 AND NOT attisdropped
        AND col_description(attrelid, attnum) IS NULL
    ) THEN
      RAISE EXCEPTION 'Comentários de tabela ou coluna ausentes em %.', tabela;
    END IF;
    IF NOT has_table_privilege('nidovra_app', 'public.' || tabela, 'SELECT')
      OR NOT has_table_privilege('nidovra_app', 'public.' || tabela, 'INSERT')
      OR has_any_column_privilege('nidovra_app', 'public.' || tabela, 'UPDATE')
      OR has_table_privilege('nidovra_app', 'public.' || tabela, 'DELETE') THEN
      RAISE EXCEPTION 'Privilégios operacionais incompatíveis em %.', tabela;
    END IF;
  END LOOP;
END;
$$;

-- Os IDs fixos e o rollback evitam afetar outras fixtures do banco isolado.
INSERT INTO households (id, name, owner_auth_user_id)
VALUES ('40000000-0000-0000-0000-000000000001', 'Família de revisão', 'cartao-revisao');
INSERT INTO memberships (household_id, auth_user_id, role)
VALUES ('40000000-0000-0000-0000-000000000001', 'cartao-revisao', 'admin');
INSERT INTO accounts (id, household_id, name, kind)
VALUES ('41000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', 'Conta da revisão', 'bank');
INSERT INTO cartoes (id, familia_id, nome, dia_fechamento, dia_vencimento)
VALUES ('42000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', 'Cartão de revisão', 8, 15);
INSERT INTO faturas_cartao (id, familia_id, cartao_id, abertura, fechamento, vencimento) VALUES
  ('43000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001',
   '42000000-0000-0000-0000-000000000001', '2026-10-09', '2026-11-08', '2026-11-15'),
  ('43000000-0000-0000-0000-000000000002', '40000000-0000-0000-0000-000000000001',
   '42000000-0000-0000-0000-000000000001', '2026-11-09', '2026-12-08', '2026-12-15');
INSERT INTO itens_fatura_cartao (id, familia_id, cartao_id, fatura_id, tipo, valor_centavos) VALUES
  ('44000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001',
   '42000000-0000-0000-0000-000000000001', '43000000-0000-0000-0000-000000000001', 'juros', 80),
  ('44000000-0000-0000-0000-000000000002', '40000000-0000-0000-0000-000000000001',
   '42000000-0000-0000-0000-000000000001', '43000000-0000-0000-0000-000000000001', 'tarifa', 40),
  ('44000000-0000-0000-0000-000000000003', '40000000-0000-0000-0000-000000000001',
   '42000000-0000-0000-0000-000000000001', '43000000-0000-0000-0000-000000000002', 'juros', 30);
INSERT INTO cash_movements (id, household_id, account_id, direction, amount_cents, date, kind, description) VALUES
  ('45000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001',
   '41000000-0000-0000-0000-000000000001', 'out', 100, '2026-11-10', 'expense', 'Pagamento parcial'),
  ('45000000-0000-0000-0000-000000000002', '40000000-0000-0000-0000-000000000001',
   '41000000-0000-0000-0000-000000000001', 'out', 20, '2026-11-11', 'expense', 'Complemento'),
  ('45000000-0000-0000-0000-000000000003', '40000000-0000-0000-0000-000000000001',
   '41000000-0000-0000-0000-000000000001', 'out', 66, '2026-11-12', 'expense', 'Acima do total revisado'),
  ('45000000-0000-0000-0000-000000000004', '40000000-0000-0000-0000-000000000001',
   '41000000-0000-0000-0000-000000000001', 'out', 65, '2026-11-13', 'expense', 'Total revisado');

GRANT SELECT, UPDATE ON households TO nidovra_app;
GRANT SELECT ON memberships TO nidovra_app;
SET ROLE nidovra_app;
INSERT INTO liquidacoes_fatura_cartao (familia_id, fatura_id, movimento_id, valor_centavos) VALUES
  ('40000000-0000-0000-0000-000000000001', '43000000-0000-0000-0000-000000000001',
   '45000000-0000-0000-0000-000000000001', 100),
  ('40000000-0000-0000-0000-000000000001', '43000000-0000-0000-0000-000000000001',
   '45000000-0000-0000-0000-000000000002', 20);

DO $$
DECLARE
  familia constant uuid := '40000000-0000-0000-0000-000000000001';
  fatura constant uuid := '43000000-0000-0000-0000-000000000001';
  juros constant uuid := '44000000-0000-0000-0000-000000000001';
  tarifa constant uuid := '44000000-0000-0000-0000-000000000002';
  item_de_outra_fatura constant uuid := '44000000-0000-0000-0000-000000000003';
  pagamento constant uuid := '45000000-0000-0000-0000-000000000001';
  complemento constant uuid := '45000000-0000-0000-0000-000000000002';
  novo_pagamento constant uuid := '45000000-0000-0000-0000-000000000004';
  autor constant text := 'cartao-revisao';
  restricao text;
BEGIN
  INSERT INTO alocacoes_liquidacao_cartao (familia_id, id, fatura_id, movimento_id, item_id, valor_centavos, registrado_por)
  VALUES (familia, gen_random_uuid(), fatura, pagamento, juros, 80, autor),
    (familia, gen_random_uuid(), fatura, pagamento, tarifa, 10, autor);
  BEGIN
    INSERT INTO alocacoes_liquidacao_cartao (familia_id, id, fatura_id, movimento_id, item_id, valor_centavos, registrado_por)
    VALUES (familia, gen_random_uuid(), fatura, pagamento, tarifa, 11, autor);
    RAISE EXCEPTION 'A alocação excedente do movimento foi aceita.';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS restricao = CONSTRAINT_NAME;
    IF restricao <> 'cartoes_alocacao_limite_pagamento' THEN RAISE; END IF;
  END;
  BEGIN
    INSERT INTO alocacoes_liquidacao_cartao (familia_id, id, fatura_id, movimento_id, item_id, valor_centavos, registrado_por)
    VALUES (familia, gen_random_uuid(), fatura, complemento, juros, 1, autor);
    RAISE EXCEPTION 'A alocação excedente do item foi aceita.';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS restricao = CONSTRAINT_NAME;
    IF restricao <> 'cartoes_alocacao_limite_item' THEN RAISE; END IF;
  END;
  BEGIN
    INSERT INTO alocacoes_liquidacao_cartao (familia_id, id, fatura_id, movimento_id, item_id, valor_centavos, registrado_por)
    VALUES (familia, gen_random_uuid(), fatura, complemento, item_de_outra_fatura, 1, autor);
    RAISE EXCEPTION 'O item de outra fatura foi aceito.';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO revisoes_encargo_fatura_cartao (familia_id, id, fatura_id, item_id, versao,
      valor_anterior_centavos, valor_novo_centavos, motivo, registrado_por)
    VALUES (familia, gen_random_uuid(), fatura, juros, 1, 80, 30, 'Valor informado incorretamente', autor);
    RAISE EXCEPTION 'A revisão de fatura com pagamento ativo foi aceita.';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS restricao = CONSTRAINT_NAME;
    IF restricao <> 'cartoes_revisao_pagamento_ativo' THEN RAISE; END IF;
  END;

  UPDATE cash_movements SET status = 'reversed', reversed_at = now(), version = version + 1
  WHERE id IN (pagamento, complemento);
  BEGIN
    INSERT INTO alocacoes_liquidacao_cartao (familia_id, id, fatura_id, movimento_id, item_id, valor_centavos, registrado_por)
    VALUES (familia, gen_random_uuid(), fatura, complemento, tarifa, 1, autor);
    RAISE EXCEPTION 'A alocação de pagamento estornado foi aceita.';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS restricao = CONSTRAINT_NAME;
    IF restricao <> 'cartoes_alocacao_pagamento_ativo' THEN RAISE; END IF;
  END;

  INSERT INTO revisoes_encargo_fatura_cartao (familia_id, id, fatura_id, item_id, versao,
    valor_anterior_centavos, valor_novo_centavos, motivo, registrado_por)
  VALUES (familia, gen_random_uuid(), fatura, juros, 1, 80, 30, 'Valor informado incorretamente', autor);
  BEGIN
    INSERT INTO revisoes_encargo_fatura_cartao (familia_id, id, fatura_id, item_id, versao,
      valor_anterior_centavos, valor_novo_centavos, motivo, registrado_por)
    VALUES (familia, gen_random_uuid(), fatura, juros, 3, 30, 25, 'Versão pulada', autor);
    RAISE EXCEPTION 'A revisão com salto de versão foi aceita.';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS restricao = CONSTRAINT_NAME;
    IF restricao <> 'cartoes_revisao_vigente' THEN RAISE; END IF;
  END;
  INSERT INTO revisoes_encargo_fatura_cartao (familia_id, id, fatura_id, item_id, versao,
    valor_anterior_centavos, valor_novo_centavos, motivo, registrado_por)
  VALUES (familia, gen_random_uuid(), fatura, juros, 2, 30, 25, 'Correção final do encargo', autor);
  IF public.cartoes_valor_item_vigente(familia, fatura, juros, 80) <> 25
    OR (SELECT valor_centavos FROM itens_fatura_cartao WHERE id = juros) <> 80 THEN
    RAISE EXCEPTION 'A revisão não preservou o original e o valor vigente.';
  END IF;
  BEGIN
    INSERT INTO liquidacoes_fatura_cartao (familia_id, fatura_id, movimento_id, valor_centavos)
    VALUES (familia, fatura, '45000000-0000-0000-0000-000000000003', 66);
    RAISE EXCEPTION 'A liquidação acima do total revisado foi aceita.';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  INSERT INTO liquidacoes_fatura_cartao (familia_id, fatura_id, movimento_id, valor_centavos)
  VALUES (familia, fatura, novo_pagamento, 65);
  INSERT INTO alocacoes_liquidacao_cartao (familia_id, id, fatura_id, movimento_id, item_id, valor_centavos, registrado_por)
  VALUES (familia, gen_random_uuid(), fatura, novo_pagamento, juros, 25, autor);
END;
$$;
RESET ROLE;

ROLLBACK;
