BEGIN;

ALTER TABLE public.itens_fatura_cartao ADD CONSTRAINT itens_fatura_cartao_familia_fatura_id_key
  UNIQUE (familia_id, fatura_id, id);
ALTER TABLE public.liquidacoes_fatura_cartao ADD CONSTRAINT liquidacoes_cartao_familia_fatura_movimento_key
  UNIQUE (familia_id, fatura_id, movimento_id);

CREATE TABLE public.alocacoes_liquidacao_cartao (
  familia_id uuid NOT NULL,
  id uuid NOT NULL,
  fatura_id uuid NOT NULL,
  movimento_id uuid NOT NULL,
  item_id uuid NOT NULL,
  valor_centavos bigint NOT NULL CHECK (valor_centavos > 0),
  registrado_por text NOT NULL,
  registrado_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (familia_id, id),
  CONSTRAINT alocacoes_liquidacao_cartao_pagamento_fk FOREIGN KEY (familia_id, fatura_id, movimento_id)
    REFERENCES public.liquidacoes_fatura_cartao (familia_id, fatura_id, movimento_id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT alocacoes_liquidacao_cartao_item_fk FOREIGN KEY (familia_id, fatura_id, item_id)
    REFERENCES public.itens_fatura_cartao (familia_id, fatura_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT alocacoes_liquidacao_cartao_autor_fk FOREIGN KEY (familia_id, registrado_por)
    REFERENCES public.memberships (household_id, auth_user_id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE public.revisoes_encargo_fatura_cartao (
  familia_id uuid NOT NULL,
  id uuid NOT NULL,
  fatura_id uuid NOT NULL,
  item_id uuid NOT NULL,
  versao integer NOT NULL CHECK (versao > 0),
  valor_anterior_centavos bigint NOT NULL CHECK (valor_anterior_centavos > 0),
  valor_novo_centavos bigint NOT NULL CHECK (valor_novo_centavos > 0),
  motivo text NOT NULL CHECK (char_length(btrim(motivo)) BETWEEN 1 AND 300),
  registrado_por text NOT NULL,
  registrado_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (familia_id, id),
  UNIQUE (familia_id, item_id, versao),
  CONSTRAINT revisoes_encargo_fatura_cartao_valores_check CHECK (valor_anterior_centavos <> valor_novo_centavos),
  CONSTRAINT revisoes_encargo_fatura_cartao_item_fk FOREIGN KEY (familia_id, fatura_id, item_id)
    REFERENCES public.itens_fatura_cartao (familia_id, fatura_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT revisoes_encargo_fatura_cartao_autor_fk FOREIGN KEY (familia_id, registrado_por)
    REFERENCES public.memberships (household_id, auth_user_id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX alocacoes_liquidacao_cartao_pagamento_idx
  ON public.alocacoes_liquidacao_cartao (familia_id, fatura_id, movimento_id);
CREATE INDEX alocacoes_liquidacao_cartao_item_idx
  ON public.alocacoes_liquidacao_cartao (familia_id, fatura_id, item_id);
CREATE INDEX alocacoes_liquidacao_cartao_autor_idx
  ON public.alocacoes_liquidacao_cartao (familia_id, registrado_por);
CREATE INDEX revisoes_encargo_fatura_cartao_autor_idx
  ON public.revisoes_encargo_fatura_cartao (familia_id, registrado_por);

CREATE FUNCTION public.cartoes_valor_item_vigente(p_familia uuid, p_fatura uuid, p_item uuid, p_original bigint)
RETURNS bigint LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT coalesce((
    SELECT r.valor_novo_centavos
    FROM public.revisoes_encargo_fatura_cartao AS r
    WHERE r.familia_id = p_familia AND r.fatura_id = p_fatura AND r.item_id = p_item
    ORDER BY r.versao DESC LIMIT 1
  ), p_original);
$$;

-- CAR-03/04: a trava é compartilhada com liquidação, estorno e revogação de vínculo.
CREATE FUNCTION public.cartoes_validar_alteracao_liquidacao() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, public AS $$
DECLARE
  item_tipo text;
  item_original bigint;
  item_vigente bigint;
  ultima_versao integer;
  valor_pagamento bigint;
  valor_alocado numeric;
BEGIN
  PERFORM id FROM public.households WHERE id = NEW.familia_id AND status = 'active' FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (
    SELECT 1 FROM public.memberships
    WHERE household_id = NEW.familia_id AND auth_user_id = NEW.registrado_por AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'O autor precisa ter vínculo ativo com a família.'
      USING ERRCODE = '23514', CONSTRAINT = 'cartoes_autoria_ativa';
  END IF;

  SELECT i.tipo, i.valor_centavos INTO item_tipo, item_original
  FROM public.itens_fatura_cartao AS i
  WHERE i.familia_id = NEW.familia_id AND i.fatura_id = NEW.fatura_id AND i.id = NEW.item_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'O item precisa pertencer à fatura da família.' USING ERRCODE = '23503';
  END IF;

  IF TG_TABLE_NAME = 'alocacoes_liquidacao_cartao' THEN
    SELECT l.valor_centavos INTO valor_pagamento
    FROM public.liquidacoes_fatura_cartao AS l
    JOIN public.cash_movements AS m ON m.household_id = l.familia_id AND m.id = l.movimento_id
    WHERE l.familia_id = NEW.familia_id AND l.fatura_id = NEW.fatura_id AND l.movimento_id = NEW.movimento_id
      AND m.status = 'posted'
    FOR SHARE OF m;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'A alocação exige um pagamento ativo da mesma fatura.'
        USING ERRCODE = '23514', CONSTRAINT = 'cartoes_alocacao_pagamento_ativo';
    END IF;
    SELECT coalesce(sum(a.valor_centavos), 0) INTO valor_alocado
    FROM public.alocacoes_liquidacao_cartao AS a
    WHERE a.familia_id = NEW.familia_id AND a.fatura_id = NEW.fatura_id AND a.movimento_id = NEW.movimento_id;
    IF valor_alocado + NEW.valor_centavos > valor_pagamento THEN
      RAISE EXCEPTION 'A alocação excede o crédito do pagamento.'
        USING ERRCODE = '23514', CONSTRAINT = 'cartoes_alocacao_limite_pagamento';
    END IF;

    item_vigente := public.cartoes_valor_item_vigente(NEW.familia_id, NEW.fatura_id, NEW.item_id, item_original);
    SELECT coalesce(sum(a.valor_centavos), 0) INTO valor_alocado
    FROM public.alocacoes_liquidacao_cartao AS a
    JOIN public.cash_movements AS m ON m.household_id = a.familia_id AND m.id = a.movimento_id AND m.status = 'posted'
    WHERE a.familia_id = NEW.familia_id AND a.fatura_id = NEW.fatura_id AND a.item_id = NEW.item_id;
    IF valor_alocado + NEW.valor_centavos > item_vigente THEN
      RAISE EXCEPTION 'A alocação excede o valor vigente do item.'
        USING ERRCODE = '23514', CONSTRAINT = 'cartoes_alocacao_limite_item';
    END IF;
  ELSE
    IF item_tipo NOT IN ('juros', 'tarifa') THEN
      RAISE EXCEPTION 'Somente juros e tarifas podem ser corrigidos neste histórico.'
        USING ERRCODE = '23514', CONSTRAINT = 'cartoes_revisao_encargo_tipo';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.liquidacoes_fatura_cartao AS l
      JOIN public.cash_movements AS m ON m.household_id = l.familia_id AND m.id = l.movimento_id AND m.status = 'posted'
      WHERE l.familia_id = NEW.familia_id AND l.fatura_id = NEW.fatura_id
    ) THEN
      RAISE EXCEPTION 'Estorne os pagamentos ativos antes de corrigir um encargo.'
        USING ERRCODE = '23514', CONSTRAINT = 'cartoes_revisao_pagamento_ativo';
    END IF;
    SELECT r.versao, r.valor_novo_centavos INTO ultima_versao, item_vigente
    FROM public.revisoes_encargo_fatura_cartao AS r
    WHERE r.familia_id = NEW.familia_id AND r.fatura_id = NEW.fatura_id AND r.item_id = NEW.item_id
    ORDER BY r.versao DESC LIMIT 1;
    IF NEW.versao <> coalesce(ultima_versao, 0)::bigint + 1
      OR NEW.valor_anterior_centavos <> coalesce(item_vigente, item_original) THEN
      RAISE EXCEPTION 'A revisão deve suceder a versão e o valor vigentes do encargo.'
        USING ERRCODE = '23514', CONSTRAINT = 'cartoes_revisao_vigente';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER alocacoes_liquidacao_cartao_validar_insert BEFORE INSERT ON public.alocacoes_liquidacao_cartao
  FOR EACH ROW EXECUTE FUNCTION public.cartoes_validar_alteracao_liquidacao();
CREATE TRIGGER revisoes_encargo_fatura_cartao_validar_insert BEFORE INSERT ON public.revisoes_encargo_fatura_cartao
  FOR EACH ROW EXECUTE FUNCTION public.cartoes_validar_alteracao_liquidacao();

-- Conserva as guardas de 003. A liquidação passa a somar o valor vigente de cada item.
CREATE OR REPLACE FUNCTION public.cartoes_validar_fatura() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, public AS $$
DECLARE
  contratado numeric;
  pago numeric;
BEGIN
  PERFORM id FROM public.households WHERE id = NEW.familia_id FOR UPDATE;

  IF TG_TABLE_NAME = 'faturas_cartao' THEN
    IF EXISTS (
      SELECT 1 FROM public.faturas_cartao AS f
      WHERE f.familia_id = NEW.familia_id AND f.cartao_id = NEW.cartao_id
        AND f.abertura <= NEW.fechamento AND f.fechamento >= NEW.abertura
    ) THEN
      RAISE EXCEPTION 'Ciclos de fatura sobrepostos.' USING ERRCODE = '23514';
    END IF;
  ELSIF TG_TABLE_NAME = 'itens_fatura_cartao' THEN
    IF EXISTS (
      SELECT 1 FROM public.liquidacoes_fatura_cartao AS l
      WHERE l.familia_id = NEW.familia_id AND l.fatura_id = NEW.fatura_id
    ) THEN
      RAISE EXCEPTION 'Fatura com histórico de liquidação não aceita novos itens.' USING ERRCODE = '23514';
    END IF;
  ELSE
    PERFORM id FROM public.cash_movements
    WHERE household_id = NEW.familia_id AND id = NEW.movimento_id AND status = 'posted'
      AND kind = 'expense' AND direction = 'out' AND amount_cents = NEW.valor_centavos
    FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Evidência de caixa incompatível com a liquidação da fatura.' USING ERRCODE = '23514';
    END IF;
    SELECT coalesce(sum(public.cartoes_valor_item_vigente(i.familia_id, i.fatura_id, i.id, i.valor_centavos)), 0) INTO contratado
    FROM public.itens_fatura_cartao AS i
    WHERE i.familia_id = NEW.familia_id AND i.fatura_id = NEW.fatura_id;
    SELECT coalesce(sum(l.valor_centavos), 0) INTO pago
    FROM public.liquidacoes_fatura_cartao AS l
    JOIN public.cash_movements AS m ON m.household_id = l.familia_id AND m.id = l.movimento_id AND m.status = 'posted'
    WHERE l.familia_id = NEW.familia_id AND l.fatura_id = NEW.fatura_id;
    IF pago + NEW.valor_centavos > contratado THEN
      RAISE EXCEPTION 'Liquidação excede o saldo da fatura.' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.cartoes_valor_item_vigente(uuid, uuid, uuid, bigint),
  public.cartoes_validar_alteracao_liquidacao() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nidovra_app') THEN
    GRANT SELECT, INSERT ON public.alocacoes_liquidacao_cartao, public.revisoes_encargo_fatura_cartao TO nidovra_app;
    GRANT EXECUTE ON FUNCTION public.cartoes_valor_item_vigente(uuid, uuid, uuid, bigint),
      public.cartoes_validar_alteracao_liquidacao() TO nidovra_app;
  END IF;
END;
$$;

COMMENT ON TABLE public.alocacoes_liquidacao_cartao IS 'Histórico de classificação explícita do crédito de pagamento de fatura. CAR-03 e AC-10/11.';
COMMENT ON COLUMN public.alocacoes_liquidacao_cartao.familia_id IS 'Família comum à evidência, à fatura, ao item e ao autor.';
COMMENT ON COLUMN public.alocacoes_liquidacao_cartao.id IS 'Chave de idempotência informada para a atribuição de crédito.';
COMMENT ON COLUMN public.alocacoes_liquidacao_cartao.fatura_id IS 'Fatura comum ao item e à evidência.';
COMMENT ON COLUMN public.alocacoes_liquidacao_cartao.movimento_id IS 'Movimento de caixa vinculado que fornece o crédito.';
COMMENT ON COLUMN public.alocacoes_liquidacao_cartao.item_id IS 'Obrigação da fatura à qual foram atribuídos os centavos.';
COMMENT ON COLUMN public.alocacoes_liquidacao_cartao.valor_centavos IS 'Montante positivo de crédito classificado no item.';
COMMENT ON COLUMN public.alocacoes_liquidacao_cartao.registrado_por IS 'Identificador do integrante ativo que registrou a alocação.';
COMMENT ON COLUMN public.alocacoes_liquidacao_cartao.registrado_em IS 'Instante de inclusão da alocação no histórico.';
COMMENT ON CONSTRAINT alocacoes_liquidacao_cartao_pkey ON public.alocacoes_liquidacao_cartao IS 'Uma alocação por chave de idempotência dentro da família.';
COMMENT ON CONSTRAINT alocacoes_liquidacao_cartao_valor_centavos_check ON public.alocacoes_liquidacao_cartao IS 'Exige montante positivo em centavos inteiros.';
COMMENT ON CONSTRAINT alocacoes_liquidacao_cartao_pagamento_fk ON public.alocacoes_liquidacao_cartao IS 'Restringe o crédito ao movimento liquidado na mesma fatura e família.';
COMMENT ON CONSTRAINT alocacoes_liquidacao_cartao_item_fk ON public.alocacoes_liquidacao_cartao IS 'Restringe a obrigação à mesma fatura e família da evidência.';
COMMENT ON CONSTRAINT alocacoes_liquidacao_cartao_autor_fk ON public.alocacoes_liquidacao_cartao IS 'Preserva a autoria mesmo após a revogação do vínculo.';
COMMENT ON INDEX public.alocacoes_liquidacao_cartao_pagamento_idx IS 'Apoia a soma de alocações por pagamento e a chave estrangeira correspondente.';
COMMENT ON INDEX public.alocacoes_liquidacao_cartao_item_idx IS 'Apoia a soma do crédito classificado por item e a leitura da fatura.';
COMMENT ON INDEX public.alocacoes_liquidacao_cartao_autor_idx IS 'Apoia a chave estrangeira do vínculo do autor.';

COMMENT ON TABLE public.revisoes_encargo_fatura_cartao IS 'Histórico versionado dos valores de juros e tarifas. Conserva o item original.';
COMMENT ON COLUMN public.revisoes_encargo_fatura_cartao.familia_id IS 'Família comum ao encargo revisado e ao autor.';
COMMENT ON COLUMN public.revisoes_encargo_fatura_cartao.id IS 'Chave de idempotência informada para a revisão.';
COMMENT ON COLUMN public.revisoes_encargo_fatura_cartao.fatura_id IS 'Fatura que contém o encargo.';
COMMENT ON COLUMN public.revisoes_encargo_fatura_cartao.item_id IS 'Encargo original preservado, de juros ou tarifa.';
COMMENT ON COLUMN public.revisoes_encargo_fatura_cartao.versao IS 'Sequência de revisões do encargo iniciada em um.';
COMMENT ON COLUMN public.revisoes_encargo_fatura_cartao.valor_anterior_centavos IS 'Valor vigente em centavos antes da revisão.';
COMMENT ON COLUMN public.revisoes_encargo_fatura_cartao.valor_novo_centavos IS 'Novo valor vigente positivo em centavos.';
COMMENT ON COLUMN public.revisoes_encargo_fatura_cartao.motivo IS 'Justificativa da revisão, com até 300 caracteres.';
COMMENT ON COLUMN public.revisoes_encargo_fatura_cartao.registrado_por IS 'Identificador do integrante ativo que registrou a revisão.';
COMMENT ON COLUMN public.revisoes_encargo_fatura_cartao.registrado_em IS 'Instante de inclusão da revisão no histórico.';
COMMENT ON CONSTRAINT revisoes_encargo_fatura_cartao_pkey ON public.revisoes_encargo_fatura_cartao IS 'Uma revisão por chave de idempotência dentro da família.';
COMMENT ON CONSTRAINT revisoes_encargo_fatura_cartao_familia_id_item_id_versao_key ON public.revisoes_encargo_fatura_cartao IS 'Uma revisão por posição na sequência do encargo.';
COMMENT ON CONSTRAINT revisoes_encargo_fatura_cartao_versao_check ON public.revisoes_encargo_fatura_cartao IS 'Admite apenas versões positivas.';
COMMENT ON CONSTRAINT revisoes_encargo_fatura_cartao_valor_anterior_centavos_check ON public.revisoes_encargo_fatura_cartao IS 'Exige valor anterior positivo.';
COMMENT ON CONSTRAINT revisoes_encargo_fatura_cartao_valor_novo_centavos_check ON public.revisoes_encargo_fatura_cartao IS 'Exige valor novo positivo.';
COMMENT ON CONSTRAINT revisoes_encargo_fatura_cartao_motivo_check ON public.revisoes_encargo_fatura_cartao IS 'Exige justificativa de um a 300 caracteres após aparar espaços.';
COMMENT ON CONSTRAINT revisoes_encargo_fatura_cartao_valores_check ON public.revisoes_encargo_fatura_cartao IS 'Exige alteração efetiva do valor.';
COMMENT ON CONSTRAINT revisoes_encargo_fatura_cartao_item_fk ON public.revisoes_encargo_fatura_cartao IS 'Restringe a revisão ao encargo na mesma fatura e família.';
COMMENT ON CONSTRAINT revisoes_encargo_fatura_cartao_autor_fk ON public.revisoes_encargo_fatura_cartao IS 'Preserva a autoria mesmo após a revogação do vínculo.';
COMMENT ON INDEX public.revisoes_encargo_fatura_cartao_autor_idx IS 'Apoia a chave estrangeira do vínculo do autor.';
COMMENT ON CONSTRAINT itens_fatura_cartao_familia_fatura_id_key ON public.itens_fatura_cartao IS 'Permite referências de alocações e revisões com escopo de fatura.';
COMMENT ON CONSTRAINT liquidacoes_cartao_familia_fatura_movimento_key ON public.liquidacoes_fatura_cartao IS 'Permite referência de alocação ao pagamento da mesma fatura.';
COMMENT ON FUNCTION public.cartoes_valor_item_vigente(uuid, uuid, uuid, bigint) IS 'Retorna o valor da última revisão de encargo ou o original do item.';
COMMENT ON FUNCTION public.cartoes_validar_alteracao_liquidacao() IS 'Serializa alocações e revisões pela família, verifica autoria, tetos e consecutividade.';
COMMENT ON TRIGGER alocacoes_liquidacao_cartao_validar_insert ON public.alocacoes_liquidacao_cartao IS 'Valida a evidência ativa e os tetos do pagamento e do item.';
COMMENT ON TRIGGER revisoes_encargo_fatura_cartao_validar_insert ON public.revisoes_encargo_fatura_cartao IS 'Valida a nova versão do encargo sem pagamento ativo na fatura.';
COMMENT ON TRIGGER liquidacoes_fatura_cartao_validar_insert ON public.liquidacoes_fatura_cartao IS 'Exige evidência elegível e limita o valor ativo ao total vigente da fatura.';

COMMIT;
