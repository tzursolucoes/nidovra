BEGIN;

ALTER TABLE public.parcelas_cartao ADD CONSTRAINT parcelas_cartao_familia_compra_id_key
  UNIQUE (familia_id, compra_id, id);

CREATE TABLE public.revisoes_parcela_cartao (
  familia_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  compra_id uuid NOT NULL,
  parcela_id uuid NOT NULL,
  acao text NOT NULL,
  versao integer NOT NULL CHECK (versao > 0),
  vencimento_anterior date NOT NULL CHECK (isfinite(vencimento_anterior)),
  vencimento_novo date,
  motivo text NOT NULL CHECK (motivo = btrim(motivo) AND char_length(motivo) BETWEEN 1 AND 300),
  referencia_evidencia text NOT NULL CHECK (
    referencia_evidencia = btrim(referencia_evidencia) AND char_length(referencia_evidencia) BETWEEN 1 AND 300
  ),
  registrado_por text NOT NULL,
  registrado_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (familia_id, id),
  CONSTRAINT revisoes_parcela_cartao_familia_parcela_versao_key UNIQUE (familia_id, parcela_id, versao),
  CONSTRAINT revisoes_parcela_cartao_acao_check CHECK (
    (acao = 'antecipacao' AND vencimento_novo IS NOT NULL AND isfinite(vencimento_novo)
      AND vencimento_novo < vencimento_anterior)
    OR (acao = 'cancelamento' AND vencimento_novo IS NULL)
  ),
  CONSTRAINT revisoes_parcela_cartao_parcela_fk FOREIGN KEY (familia_id, compra_id, parcela_id)
    REFERENCES public.parcelas_cartao (familia_id, compra_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT revisoes_parcela_cartao_autor_fk FOREIGN KEY (familia_id, registrado_por)
    REFERENCES public.memberships (household_id, auth_user_id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX revisoes_parcela_cartao_autor_idx ON public.revisoes_parcela_cartao (familia_id, registrado_por);

-- CAR-04: serializa revisões, vínculos em fatura e revogação de acesso pela mesma trava familiar.
CREATE FUNCTION public.cartoes_validar_revisao_parcela() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, public AS $$
DECLARE
  data_compra date;
  vencimento_original date;
  revisao_vigente public.revisoes_parcela_cartao%ROWTYPE;
BEGIN
  -- Após esperar pela trava, as consultas precisam enxergar o último commit da família.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'A revisão da agenda exige isolamento READ COMMITTED.' USING ERRCODE = '25000';
  END IF;
  PERFORM id FROM public.households WHERE id = NEW.familia_id AND status = 'active' FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (
    SELECT 1 FROM public.memberships
    WHERE household_id = NEW.familia_id AND auth_user_id = NEW.registrado_por AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'A revisão exige um autor com vínculo familiar ativo.'
      USING ERRCODE = '23514', CONSTRAINT = 'cartoes_revisao_parcela_autoria_ativa';
  END IF;

  SELECT c.data_compra, p.vencimento INTO data_compra, vencimento_original
  FROM public.parcelas_cartao AS p
  JOIN public.compras_cartao AS c ON c.familia_id = p.familia_id AND c.id = p.compra_id
  WHERE p.familia_id = NEW.familia_id AND p.compra_id = NEW.compra_id AND p.id = NEW.parcela_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A parcela precisa pertencer à compra da mesma família.'
      USING ERRCODE = '23503', CONSTRAINT = 'revisoes_parcela_cartao_parcela_fk';
  END IF;

  IF EXISTS (SELECT 1 FROM public.itens_fatura_cartao WHERE familia_id = NEW.familia_id AND parcela_id = NEW.parcela_id) THEN
    RAISE EXCEPTION 'A parcela já vinculada a uma fatura exige revisão da fatura.'
      USING ERRCODE = '23514', CONSTRAINT = 'cartoes_revisao_parcela_vinculada';
  END IF;

  SELECT r.* INTO revisao_vigente FROM public.revisoes_parcela_cartao AS r
  WHERE r.familia_id = NEW.familia_id AND r.parcela_id = NEW.parcela_id ORDER BY r.versao DESC LIMIT 1;
  IF revisao_vigente.acao = 'cancelamento'
    OR NEW.versao <> coalesce(revisao_vigente.versao, 0)::bigint + 1
    OR NEW.vencimento_anterior <> coalesce(revisao_vigente.vencimento_novo, vencimento_original) THEN
    RAISE EXCEPTION 'A revisão deve suceder a versão vigente de uma parcela em aberto.'
      USING ERRCODE = '23514', CONSTRAINT = 'cartoes_revisao_parcela_vigente';
  END IF;
  IF NEW.vencimento_novo < data_compra THEN
    RAISE EXCEPTION 'O novo vencimento não pode anteceder a compra.'
      USING ERRCODE = '23514', CONSTRAINT = 'cartoes_revisao_parcela_data_compra';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.cartoes_proteger_vinculo_parcela_cancelada() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.parcela_id IS NULL THEN RETURN NEW; END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'O vínculo da parcela exige isolamento READ COMMITTED.' USING ERRCODE = '25000';
  END IF;
  PERFORM id FROM public.households WHERE id = NEW.familia_id FOR UPDATE;
  -- Cancelamento encerra a agenda da parcela, portanto nunca pode ficar em uma revisão anterior.
  IF EXISTS (
    SELECT 1 FROM public.revisoes_parcela_cartao
    WHERE familia_id = NEW.familia_id AND parcela_id = NEW.parcela_id AND acao = 'cancelamento'
  ) THEN
    RAISE EXCEPTION 'Uma parcela cancelada não pode ser vinculada à fatura.'
      USING ERRCODE = '23514', CONSTRAINT = 'cartoes_vinculo_parcela_cancelada';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER revisoes_parcela_cartao_validar_insert BEFORE INSERT ON public.revisoes_parcela_cartao
  FOR EACH ROW EXECUTE FUNCTION public.cartoes_validar_revisao_parcela();
CREATE TRIGGER itens_fatura_cartao_proteger_parcela_cancelada BEFORE INSERT OR UPDATE OF familia_id, parcela_id
  ON public.itens_fatura_cartao FOR EACH ROW EXECUTE FUNCTION public.cartoes_proteger_vinculo_parcela_cancelada();

REVOKE ALL ON public.revisoes_parcela_cartao FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cartoes_validar_revisao_parcela(), public.cartoes_proteger_vinculo_parcela_cancelada() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nidovra_app') THEN
    GRANT SELECT, INSERT ON public.revisoes_parcela_cartao TO nidovra_app;
    GRANT EXECUTE ON FUNCTION public.cartoes_validar_revisao_parcela(),
      public.cartoes_proteger_vinculo_parcela_cancelada() TO nidovra_app;
  END IF;
END;
$$;

COMMENT ON CONSTRAINT parcelas_cartao_familia_compra_id_key ON public.parcelas_cartao
  IS 'Identifica a parcela dentro da família e da compra a que pertence.';
COMMENT ON TABLE public.revisoes_parcela_cartao IS 'Histórico de antecipação e cancelamento de parcelas com evidência e autoria. CAR-04.';
COMMENT ON COLUMN public.revisoes_parcela_cartao.familia_id IS 'Família comum à compra, à parcela e ao autor.';
COMMENT ON COLUMN public.revisoes_parcela_cartao.id IS 'Identificador da revisão dentro da família.';
COMMENT ON COLUMN public.revisoes_parcela_cartao.compra_id IS 'Compra canônica a que pertence a parcela revisada.';
COMMENT ON COLUMN public.revisoes_parcela_cartao.parcela_id IS 'Parcela contratada que recebe a revisão de agenda.';
COMMENT ON COLUMN public.revisoes_parcela_cartao.acao IS 'Alteração confirmada de agenda: antecipacao ou cancelamento.';
COMMENT ON COLUMN public.revisoes_parcela_cartao.versao IS 'Versão que sucede o estado anterior da parcela, iniciado em zero no contrato original.';
COMMENT ON COLUMN public.revisoes_parcela_cartao.vencimento_anterior IS 'Vencimento vigente imediatamente antes desta revisão.';
COMMENT ON COLUMN public.revisoes_parcela_cartao.vencimento_novo IS 'Data antecipada, ou nulo quando o compromisso foi cancelado.';
COMMENT ON COLUMN public.revisoes_parcela_cartao.motivo IS 'Motivo informado na confirmação da mudança.';
COMMENT ON COLUMN public.revisoes_parcela_cartao.referencia_evidencia IS 'Referência informada para localizar a confirmação da mudança de agenda.';
COMMENT ON COLUMN public.revisoes_parcela_cartao.registrado_por IS 'Identidade do integrante vinculado à família que registrou o fato.';
COMMENT ON COLUMN public.revisoes_parcela_cartao.registrado_em IS 'Instante do registro da revisão na transação.';
COMMENT ON CONSTRAINT revisoes_parcela_cartao_pkey ON public.revisoes_parcela_cartao
  IS 'Identifica uma revisão pelo par família e ID.';
COMMENT ON CONSTRAINT revisoes_parcela_cartao_familia_parcela_versao_key ON public.revisoes_parcela_cartao
  IS 'Impede repetir a versão de uma parcela e indexa seu histórico.';
COMMENT ON CONSTRAINT revisoes_parcela_cartao_versao_check ON public.revisoes_parcela_cartao
  IS 'Reserva a versão zero para a parcela contratada originalmente.';
COMMENT ON CONSTRAINT revisoes_parcela_cartao_vencimento_anterior_check ON public.revisoes_parcela_cartao
  IS 'Exige data finita para o vencimento substituído na revisão.';
COMMENT ON CONSTRAINT revisoes_parcela_cartao_acao_check ON public.revisoes_parcela_cartao
  IS 'Exige data finita anterior ao vencimento vigente ao antecipar e ausência de novo vencimento ao cancelar.';
COMMENT ON CONSTRAINT revisoes_parcela_cartao_motivo_check ON public.revisoes_parcela_cartao
  IS 'Requer motivo de 1 a 300 caracteres sem brancos externos.';
COMMENT ON CONSTRAINT revisoes_parcela_cartao_referencia_evidencia_check ON public.revisoes_parcela_cartao
  IS 'Requer referência de evidência de 1 a 300 caracteres sem brancos externos.';
COMMENT ON CONSTRAINT revisoes_parcela_cartao_parcela_fk ON public.revisoes_parcela_cartao
  IS 'Preserva a parcela de origem dentro da mesma família e compra.';
COMMENT ON CONSTRAINT revisoes_parcela_cartao_autor_fk ON public.revisoes_parcela_cartao
  IS 'Preserva a autoria vinculada à mesma família.';
COMMENT ON INDEX public.parcelas_cartao_familia_compra_id_key
  IS 'Sustenta a referência composta à parcela original da compra.';
COMMENT ON INDEX public.revisoes_parcela_cartao_pkey IS 'Localiza a revisão pela identidade da família.';
COMMENT ON INDEX public.revisoes_parcela_cartao_familia_parcela_versao_key
  IS 'Localiza a versão vigente e pagina o histórico da parcela.';
COMMENT ON INDEX public.revisoes_parcela_cartao_autor_idx IS 'Indexa o vínculo familiar do autor da revisão.';
COMMENT ON FUNCTION public.cartoes_validar_revisao_parcela()
  IS 'Valida autoria, sucessão, data e ausência de vínculo em fatura sob trava familiar.';
COMMENT ON FUNCTION public.cartoes_proteger_vinculo_parcela_cancelada()
  IS 'Impede incluir uma parcela cancelada na fatura sob a mesma trava familiar.';
COMMENT ON TRIGGER revisoes_parcela_cartao_validar_insert ON public.revisoes_parcela_cartao
  IS 'Protege as invariantes e a ordem das revisões da agenda.';
COMMENT ON TRIGGER itens_fatura_cartao_proteger_parcela_cancelada ON public.itens_fatura_cartao
  IS 'Protege a fatura contra vínculos com parcelas canceladas.';

COMMIT;
