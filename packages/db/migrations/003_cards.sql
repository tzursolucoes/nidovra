BEGIN;

CREATE TABLE public.cartoes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  familia_id uuid NOT NULL REFERENCES public.households (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  nome text NOT NULL CHECK (char_length(btrim(nome)) BETWEEN 1 AND 120),
  conta_pagadora_id uuid,
  dia_fechamento smallint NOT NULL CHECK (dia_fechamento BETWEEN 1 AND 31),
  dia_vencimento smallint NOT NULL CHECK (dia_vencimento BETWEEN 1 AND 31),
  limite_centavos bigint CHECK (limite_centavos >= 0),
  UNIQUE (familia_id, id),
  CONSTRAINT cartoes_conta_pagadora_fk FOREIGN KEY (familia_id, conta_pagadora_id)
    REFERENCES public.accounts (household_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX cartoes_conta_pagadora_idx ON public.cartoes (familia_id, conta_pagadora_id)
  WHERE conta_pagadora_id IS NOT NULL;

CREATE TABLE public.compras_cartao (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  familia_id uuid NOT NULL,
  cartao_id uuid NOT NULL,
  descricao text NOT NULL CHECK (char_length(btrim(descricao)) BETWEEN 1 AND 240),
  data_compra date NOT NULL CHECK (isfinite(data_compra)),
  valor_centavos bigint NOT NULL CHECK (valor_centavos > 0),
  UNIQUE (familia_id, cartao_id, id),
  CONSTRAINT compras_cartao_cartao_fk FOREIGN KEY (familia_id, cartao_id)
    REFERENCES public.cartoes (familia_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE public.parcelas_cartao (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  familia_id uuid NOT NULL,
  cartao_id uuid NOT NULL,
  compra_id uuid NOT NULL,
  numero integer NOT NULL CHECK (numero > 0),
  vencimento date NOT NULL CHECK (isfinite(vencimento)),
  valor_centavos bigint NOT NULL CHECK (valor_centavos > 0),
  UNIQUE (familia_id, compra_id, numero),
  UNIQUE (familia_id, cartao_id, id, valor_centavos),
  CONSTRAINT parcelas_cartao_compra_fk FOREIGN KEY (familia_id, cartao_id, compra_id)
    REFERENCES public.compras_cartao (familia_id, cartao_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE public.faturas_cartao (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  familia_id uuid NOT NULL,
  cartao_id uuid NOT NULL,
  abertura date NOT NULL,
  fechamento date NOT NULL,
  vencimento date NOT NULL,
  UNIQUE (familia_id, id),
  UNIQUE (familia_id, cartao_id, id),
  CONSTRAINT faturas_cartao_datas_check CHECK (
    isfinite(abertura) AND isfinite(fechamento) AND isfinite(vencimento)
    AND abertura <= fechamento AND fechamento <= vencimento
  ),
  CONSTRAINT faturas_cartao_cartao_fk FOREIGN KEY (familia_id, cartao_id)
    REFERENCES public.cartoes (familia_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX faturas_cartao_janela_idx ON public.faturas_cartao (familia_id, cartao_id, abertura, fechamento);

CREATE TABLE public.itens_fatura_cartao (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  familia_id uuid NOT NULL,
  cartao_id uuid NOT NULL,
  fatura_id uuid NOT NULL,
  parcela_id uuid,
  tipo text NOT NULL CHECK (tipo IN ('parcela', 'juros', 'tarifa')),
  valor_centavos bigint NOT NULL CHECK (valor_centavos > 0),
  UNIQUE (familia_id, parcela_id),
  CONSTRAINT itens_fatura_cartao_parcela_check CHECK ((tipo = 'parcela') = (parcela_id IS NOT NULL)),
  CONSTRAINT itens_fatura_cartao_fatura_fk FOREIGN KEY (familia_id, cartao_id, fatura_id)
    REFERENCES public.faturas_cartao (familia_id, cartao_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT itens_fatura_cartao_parcela_fk FOREIGN KEY (familia_id, cartao_id, parcela_id, valor_centavos)
    REFERENCES public.parcelas_cartao (familia_id, cartao_id, id, valor_centavos) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX itens_fatura_cartao_fatura_idx ON public.itens_fatura_cartao (familia_id, fatura_id, cartao_id);

CREATE TABLE public.liquidacoes_fatura_cartao (
  familia_id uuid NOT NULL,
  fatura_id uuid NOT NULL,
  movimento_id uuid NOT NULL,
  valor_centavos bigint NOT NULL CHECK (valor_centavos > 0),
  PRIMARY KEY (familia_id, movimento_id),
  CONSTRAINT liquidacoes_fatura_cartao_fatura_fk FOREIGN KEY (familia_id, fatura_id)
    REFERENCES public.faturas_cartao (familia_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT liquidacoes_fatura_cartao_movimento_fk FOREIGN KEY (familia_id, movimento_id)
    REFERENCES public.cash_movements (household_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX liquidacoes_fatura_cartao_fatura_idx ON public.liquidacoes_fatura_cartao (familia_id, fatura_id);

-- CAR-02: compra e agenda são gravadas juntas. O agregado usa numeric para não estourar bigint na soma.
CREATE FUNCTION public.cartoes_validar_agenda() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, public AS $$
DECLARE
  compra uuid;
  contratado bigint;
  agendado numeric;
BEGIN
  IF TG_TABLE_NAME = 'compras_cartao' THEN compra := NEW.id;
  ELSE compra := NEW.compra_id;
  END IF;
  SELECT valor_centavos INTO contratado
  FROM public.compras_cartao WHERE familia_id = NEW.familia_id AND id = compra;
  SELECT coalesce(sum(valor_centavos), 0) INTO agendado
  FROM public.parcelas_cartao WHERE familia_id = NEW.familia_id AND compra_id = compra;
  IF contratado IS DISTINCT FROM agendado THEN
    RAISE EXCEPTION 'A agenda deve corresponder ao valor contratado da compra.' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER compras_cartao_agenda_check AFTER INSERT ON public.compras_cartao
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.cartoes_validar_agenda();
CREATE CONSTRAINT TRIGGER parcelas_cartao_agenda_check AFTER INSERT ON public.parcelas_cartao
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.cartoes_validar_agenda();

-- CAR-02/03: usa a mesma trava de família dos comandos de caixa e de revogação de vínculos.
CREATE FUNCTION public.cartoes_validar_fatura() RETURNS trigger LANGUAGE plpgsql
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
    -- Trava a evidência até o fim da transação para impedir sua alteração no meio da conciliação.
    PERFORM id FROM public.cash_movements
    WHERE household_id = NEW.familia_id AND id = NEW.movimento_id AND status = 'posted'
      AND kind = 'expense' AND direction = 'out' AND amount_cents = NEW.valor_centavos
    FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Evidência de caixa incompatível com a liquidação da fatura.' USING ERRCODE = '23514';
    END IF;
    SELECT coalesce(sum(i.valor_centavos), 0) INTO contratado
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

CREATE TRIGGER faturas_cartao_validar_insert BEFORE INSERT ON public.faturas_cartao
  FOR EACH ROW EXECUTE FUNCTION public.cartoes_validar_fatura();
CREATE TRIGGER itens_fatura_cartao_validar_insert BEFORE INSERT ON public.itens_fatura_cartao
  FOR EACH ROW EXECUTE FUNCTION public.cartoes_validar_fatura();
CREATE TRIGGER liquidacoes_fatura_cartao_validar_insert BEFORE INSERT ON public.liquidacoes_fatura_cartao
  FOR EACH ROW EXECUTE FUNCTION public.cartoes_validar_fatura();

-- AC-11: a evidência conserva valor, conta, data, natureza e classificação. O estorno conserva o vínculo.
CREATE FUNCTION public.cartoes_proteger_evidencia() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, public AS $$
BEGIN
  IF (
    (OLD.account_id, OLD.category_id, OLD.direction, OLD.amount_cents, OLD.date, OLD.kind)
      IS DISTINCT FROM (NEW.account_id, NEW.category_id, NEW.direction, NEW.amount_cents, NEW.date, NEW.kind)
    OR (OLD.status = 'reversed' AND NEW.status <> 'reversed')
  ) AND EXISTS (
    SELECT 1 FROM public.liquidacoes_fatura_cartao
    WHERE familia_id = OLD.household_id AND movimento_id = OLD.id
  ) THEN
    RAISE EXCEPTION 'Alteração incompatível com evidência vinculada à fatura.'
      USING ERRCODE = '23514', CONSTRAINT = 'cash_movements_evidencia_cartao_check';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER cash_movements_proteger_evidencia_cartao BEFORE UPDATE ON public.cash_movements
  FOR EACH ROW EXECUTE FUNCTION public.cartoes_proteger_evidencia();

REVOKE ALL ON FUNCTION public.cartoes_validar_agenda(), public.cartoes_validar_fatura(),
  public.cartoes_proteger_evidencia() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nidovra_app') THEN
    GRANT SELECT, INSERT ON public.cartoes, public.compras_cartao, public.parcelas_cartao,
      public.faturas_cartao, public.itens_fatura_cartao, public.liquidacoes_fatura_cartao TO nidovra_app;
    GRANT EXECUTE ON FUNCTION public.cartoes_validar_agenda(), public.cartoes_validar_fatura(),
      public.cartoes_proteger_evidencia() TO nidovra_app;
  END IF;
END;
$$;


COMMENT ON TABLE public.cartoes IS 'Cadastro manual de cartões da família, com referência opcional de conta pagadora. CAR-01.';
COMMENT ON COLUMN public.cartoes.id IS 'Identificador interno do cartão.';
COMMENT ON COLUMN public.cartoes.familia_id IS 'Família titular do cartão.';
COMMENT ON COLUMN public.cartoes.nome IS 'Nome exibido; não guarda informação sensível do cartão.';
COMMENT ON COLUMN public.cartoes.conta_pagadora_id IS 'Conta familiar sugerida para pagamento, quando informada.';
COMMENT ON COLUMN public.cartoes.dia_fechamento IS 'Dia habitual de fechamento, entre 1 e 31. Os ciclos têm datas explícitas.';
COMMENT ON COLUMN public.cartoes.dia_vencimento IS 'Dia habitual de vencimento, entre 1 e 31. Os ciclos têm datas explícitas.';
COMMENT ON COLUMN public.cartoes.limite_centavos IS 'Limite em centavos informado pelo usuário, quando conhecido.';
COMMENT ON CONSTRAINT cartoes_pkey ON public.cartoes IS 'Chave primária do cartão.';
COMMENT ON CONSTRAINT cartoes_familia_id_fkey ON public.cartoes IS 'Restringe cadastro e histórico à família existente.';
COMMENT ON CONSTRAINT cartoes_nome_check ON public.cartoes IS 'Limita o nome após aparar espaços.';
COMMENT ON CONSTRAINT cartoes_dia_fechamento_check ON public.cartoes IS 'Limita o fechamento habitual ao intervalo de dias do mês.';
COMMENT ON CONSTRAINT cartoes_dia_vencimento_check ON public.cartoes IS 'Limita o vencimento habitual ao intervalo de dias do mês.';
COMMENT ON CONSTRAINT cartoes_limite_centavos_check ON public.cartoes IS 'Admite limite ausente ou valor informado não negativo.';
COMMENT ON CONSTRAINT cartoes_familia_id_id_key ON public.cartoes IS 'Chave composta para referências do cartão na própria família.';
COMMENT ON CONSTRAINT cartoes_conta_pagadora_fk ON public.cartoes IS 'Restringe a conta pagadora, se informada, à mesma família.';

COMMENT ON TABLE public.compras_cartao IS 'Compra canônica em cartão e valor contratado. Um registro de compra não prova pagamento. CAR-02 e AC-08.';
COMMENT ON COLUMN public.compras_cartao.id IS 'Identificador interno da compra.';
COMMENT ON COLUMN public.compras_cartao.familia_id IS 'Família titular do cartão e da compra.';
COMMENT ON COLUMN public.compras_cartao.cartao_id IS 'Cartão que contrata a compra.';
COMMENT ON COLUMN public.compras_cartao.descricao IS 'Descrição da compra, de 1 a 240 caracteres após aparar espaços.';
COMMENT ON COLUMN public.compras_cartao.data_compra IS 'Data civil informada da compra.';
COMMENT ON COLUMN public.compras_cartao.valor_centavos IS 'Valor contratado em centavos positivos.';
COMMENT ON CONSTRAINT compras_cartao_pkey ON public.compras_cartao IS 'Chave primária da compra.';
COMMENT ON CONSTRAINT compras_cartao_descricao_check ON public.compras_cartao IS 'Limita a descrição após aparar espaços.';
COMMENT ON CONSTRAINT compras_cartao_data_compra_check ON public.compras_cartao IS 'Exige data civil finita.';
COMMENT ON CONSTRAINT compras_cartao_valor_centavos_check ON public.compras_cartao IS 'Exige valor contratado positivo.';
COMMENT ON CONSTRAINT compras_cartao_familia_id_cartao_id_id_key ON public.compras_cartao IS 'Chave composta que identifica a compra no mesmo cartão e família.';
COMMENT ON CONSTRAINT compras_cartao_cartao_fk ON public.compras_cartao IS 'Restringe a compra a um cartão da mesma família.';
COMMENT ON CONSTRAINT compras_cartao_agenda_check ON public.compras_cartao IS 'Valida a soma da agenda no final da transação de criação.';

COMMENT ON TABLE public.parcelas_cartao IS 'Agenda explícita de vencimentos e valores da compra, sem inferência de pagamento. CAR-02.';
COMMENT ON COLUMN public.parcelas_cartao.id IS 'Identificador interno da parcela.';
COMMENT ON COLUMN public.parcelas_cartao.familia_id IS 'Família que contratou a compra.';
COMMENT ON COLUMN public.parcelas_cartao.cartao_id IS 'Cartão que contratou a compra.';
COMMENT ON COLUMN public.parcelas_cartao.compra_id IS 'Compra canônica da parcela.';
COMMENT ON COLUMN public.parcelas_cartao.numero IS 'Posição positiva da parcela na compra.';
COMMENT ON COLUMN public.parcelas_cartao.vencimento IS 'Vencimento informado da parcela.';
COMMENT ON COLUMN public.parcelas_cartao.valor_centavos IS 'Valor em centavos positivos, integrante do total contratado.';
COMMENT ON CONSTRAINT parcelas_cartao_pkey ON public.parcelas_cartao IS 'Chave primária da parcela.';
COMMENT ON CONSTRAINT parcelas_cartao_numero_check ON public.parcelas_cartao IS 'Exige posição positiva na compra.';
COMMENT ON CONSTRAINT parcelas_cartao_vencimento_check ON public.parcelas_cartao IS 'Exige data de vencimento finita.';
COMMENT ON CONSTRAINT parcelas_cartao_valor_centavos_check ON public.parcelas_cartao IS 'Exige valor positivo da parcela.';
COMMENT ON CONSTRAINT parcelas_cartao_familia_id_compra_id_numero_key ON public.parcelas_cartao IS 'Impede inserir outra parcela na mesma posição da compra.';
COMMENT ON CONSTRAINT parcelas_cartao_familia_id_cartao_id_id_valor_centavos_key ON public.parcelas_cartao IS 'Permite referência que preserva cartão, família e valor original.';
COMMENT ON CONSTRAINT parcelas_cartao_compra_fk ON public.parcelas_cartao IS 'Restringe a parcela à compra do mesmo cartão e família.';
COMMENT ON CONSTRAINT parcelas_cartao_agenda_check ON public.parcelas_cartao IS 'Valida a soma da agenda no final da transação de inserção.';

COMMENT ON TABLE public.faturas_cartao IS 'Ciclo informado de abertura, fechamento e vencimento de um cartão. CAR-02.';
COMMENT ON COLUMN public.faturas_cartao.id IS 'Identificador interno da fatura.';
COMMENT ON COLUMN public.faturas_cartao.familia_id IS 'Família titular do cartão.';
COMMENT ON COLUMN public.faturas_cartao.cartao_id IS 'Cartão ao qual o ciclo pertence.';
COMMENT ON COLUMN public.faturas_cartao.abertura IS 'Data inclusiva de início do ciclo.';
COMMENT ON COLUMN public.faturas_cartao.fechamento IS 'Última data inclusiva do ciclo.';
COMMENT ON COLUMN public.faturas_cartao.vencimento IS 'Data de vencimento informada para a fatura.';
COMMENT ON CONSTRAINT faturas_cartao_pkey ON public.faturas_cartao IS 'Chave primária da fatura.';
COMMENT ON CONSTRAINT faturas_cartao_familia_id_id_key ON public.faturas_cartao IS 'Chave composta para vincular evidências da mesma família à fatura.';
COMMENT ON CONSTRAINT faturas_cartao_familia_id_cartao_id_id_key ON public.faturas_cartao IS 'Chave composta para vincular itens do mesmo cartão e família à fatura.';
COMMENT ON CONSTRAINT faturas_cartao_datas_check ON public.faturas_cartao IS 'Exige datas finitas e ordem de abertura, fechamento e vencimento.';
COMMENT ON CONSTRAINT faturas_cartao_cartao_fk ON public.faturas_cartao IS 'Restringe o ciclo ao cartão da mesma família.';

COMMENT ON TABLE public.itens_fatura_cartao IS 'Obrigações de uma fatura: referência de parcela ou encargo discriminado. CAR-02/03.';
COMMENT ON COLUMN public.itens_fatura_cartao.id IS 'Identificador interno do item de fatura.';
COMMENT ON COLUMN public.itens_fatura_cartao.familia_id IS 'Família titular da fatura.';
COMMENT ON COLUMN public.itens_fatura_cartao.cartao_id IS 'Cartão comum à fatura e à parcela, quando vinculada.';
COMMENT ON COLUMN public.itens_fatura_cartao.fatura_id IS 'Fatura do item.';
COMMENT ON COLUMN public.itens_fatura_cartao.parcela_id IS 'Parcela canônica, exigida só para o tipo parcela.';
COMMENT ON COLUMN public.itens_fatura_cartao.tipo IS 'Discrimina parcela, juros e tarifa.';
COMMENT ON COLUMN public.itens_fatura_cartao.valor_centavos IS 'Valor positivo em centavos. Deve corresponder à parcela quando vinculada.';
COMMENT ON CONSTRAINT itens_fatura_cartao_pkey ON public.itens_fatura_cartao IS 'Chave primária do item de fatura.';
COMMENT ON CONSTRAINT itens_fatura_cartao_tipo_check ON public.itens_fatura_cartao IS 'Limita as obrigações aos tipos parcela, juros e tarifa.';
COMMENT ON CONSTRAINT itens_fatura_cartao_valor_centavos_check ON public.itens_fatura_cartao IS 'Exige valor positivo da obrigação.';
COMMENT ON CONSTRAINT itens_fatura_cartao_familia_id_parcela_id_key ON public.itens_fatura_cartao IS 'Impede vincular a mesma parcela a duas linhas ou faturas.';
COMMENT ON CONSTRAINT itens_fatura_cartao_parcela_check ON public.itens_fatura_cartao IS 'Exige parcela vinculada só em itens do tipo parcela.';
COMMENT ON CONSTRAINT itens_fatura_cartao_fatura_fk ON public.itens_fatura_cartao IS 'Restringe o item à fatura do mesmo cartão e família.';
COMMENT ON CONSTRAINT itens_fatura_cartao_parcela_fk ON public.itens_fatura_cartao IS 'Exige parcela do mesmo cartão e família com valor idêntico.';

COMMENT ON TABLE public.liquidacoes_fatura_cartao IS 'Vínculo de evidência de caixa já existente à fatura. CAR-03 e AC-10/11.';
COMMENT ON COLUMN public.liquidacoes_fatura_cartao.familia_id IS 'Família comum à fatura e à evidência de caixa.';
COMMENT ON COLUMN public.liquidacoes_fatura_cartao.fatura_id IS 'Fatura à qual o pagamento está vinculado.';
COMMENT ON COLUMN public.liquidacoes_fatura_cartao.movimento_id IS 'Saída de caixa confirmada e vinculada exclusivamente à fatura.';
COMMENT ON COLUMN public.liquidacoes_fatura_cartao.valor_centavos IS 'Valor positivo que coincide com a evidência no momento do vínculo.';
COMMENT ON CONSTRAINT liquidacoes_fatura_cartao_pkey ON public.liquidacoes_fatura_cartao IS 'Usa o movimento como identidade única da evidência dentro da família.';
COMMENT ON CONSTRAINT liquidacoes_fatura_cartao_valor_centavos_check ON public.liquidacoes_fatura_cartao IS 'Exige valor positivo de liquidação.';
COMMENT ON CONSTRAINT liquidacoes_fatura_cartao_fatura_fk ON public.liquidacoes_fatura_cartao IS 'Restringe a liquidação à fatura da própria família.';
COMMENT ON CONSTRAINT liquidacoes_fatura_cartao_movimento_fk ON public.liquidacoes_fatura_cartao IS 'Protege o movimento da família contra exclusão ou troca de chave.';

COMMENT ON INDEX public.cartoes_conta_pagadora_idx IS 'Apoia a busca por conta pagadora informada.';
COMMENT ON INDEX public.faturas_cartao_janela_idx IS 'Apoia consulta por cartão e detecção de ciclos sobrepostos.';
COMMENT ON INDEX public.itens_fatura_cartao_fatura_idx IS 'Localiza e totaliza as obrigações de uma fatura.';
COMMENT ON INDEX public.liquidacoes_fatura_cartao_fatura_idx IS 'Localiza e totaliza os pagamentos de uma fatura.';
COMMENT ON FUNCTION public.cartoes_validar_agenda() IS 'Exige que a soma agendada seja igual ao valor contratado ao concluir a transação.';
COMMENT ON FUNCTION public.cartoes_validar_fatura() IS 'Serializa a gravação e protege janela, estabilidade de itens e vínculos de caixa.';
COMMENT ON FUNCTION public.cartoes_proteger_evidencia() IS 'Impede corrigir o fato econômico vinculado sem alteração auditável do vínculo. Permite estorno.';
COMMENT ON TRIGGER faturas_cartao_validar_insert ON public.faturas_cartao IS 'Rejeita ciclos inclusivos sobrepostos do mesmo cartão.';
COMMENT ON TRIGGER itens_fatura_cartao_validar_insert ON public.itens_fatura_cartao IS 'Mantém os itens estáveis após o primeiro vínculo de pagamento.';
COMMENT ON TRIGGER liquidacoes_fatura_cartao_validar_insert ON public.liquidacoes_fatura_cartao IS 'Exige evidência elegível e limita o valor ativo ao total da fatura.';
COMMENT ON TRIGGER cash_movements_proteger_evidencia_cartao ON public.cash_movements IS 'Preserva as características econômicas dos movimentos ligados a uma fatura.';

COMMIT;
