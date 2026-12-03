BEGIN;

ALTER TABLE public.lotes_importacao
  ADD COLUMN versao integer NOT NULL DEFAULT 0,
  DROP CONSTRAINT lotes_importacao_estado_check,
  ADD CONSTRAINT lotes_importacao_estado_check CHECK (
    (estado = 'uploaded' AND versao = 0)
    OR (estado IN ('preview', 'review', 'confirmed', 'reversed', 'failed') AND versao > 0)
  );

CREATE TABLE public.revisoes_lote_importacao (
  familia_id uuid NOT NULL,
  lote_id uuid NOT NULL,
  versao integer NOT NULL,
  estado text NOT NULL,
  fonte text NOT NULL,
  acao text NOT NULL,
  motivo text,
  registrado_por text NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT revisoes_lote_importacao_pkey PRIMARY KEY (familia_id, lote_id, versao),
  CONSTRAINT revisoes_lote_importacao_lote_fk FOREIGN KEY (familia_id, lote_id)
    REFERENCES public.lotes_importacao (familia_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT revisoes_lote_importacao_autor_fk FOREIGN KEY (familia_id, registrado_por)
    REFERENCES public.memberships (household_id, auth_user_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT revisoes_lote_importacao_campos_check CHECK (
    versao > 0 AND char_length(fonte) BETWEEN 1 AND 80
    AND (motivo IS NULL OR char_length(motivo) BETWEEN 1 AND 500)
    AND ((acao = 'stage' AND estado IN ('preview', 'failed'))
      OR (acao = 'review' AND estado = 'review')
      OR (acao = 'confirm' AND estado = 'confirmed')
      OR (acao = 'reverse' AND estado = 'reversed' AND motivo IS NOT NULL))
  )
);
CREATE INDEX revisoes_lote_importacao_autor_idx ON public.revisoes_lote_importacao (familia_id, registrado_por);

CREATE TABLE public.linhas_lote_importacao (
  familia_id uuid NOT NULL,
  lote_id uuid NOT NULL,
  versao integer NOT NULL,
  posicao integer NOT NULL,
  classificacao text NOT NULL,
  conta_id uuid,
  movimento jsonb,
  identificador_externo text,
  motivo text,
  movimento_id uuid,
  versao_movimento integer,
  revisado boolean NOT NULL DEFAULT false,
  CONSTRAINT linhas_lote_importacao_pkey PRIMARY KEY (familia_id, lote_id, versao, posicao),
  CONSTRAINT linhas_lote_importacao_revisao_fk FOREIGN KEY (familia_id, lote_id, versao)
    REFERENCES public.revisoes_lote_importacao (familia_id, lote_id, versao) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT linhas_lote_importacao_conta_fk FOREIGN KEY (familia_id, conta_id)
    REFERENCES public.accounts (household_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT linhas_lote_importacao_movimento_fk FOREIGN KEY (familia_id, movimento_id)
    REFERENCES public.cash_movements (household_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT linhas_lote_importacao_campos_check CHECK (
    posicao > 0 AND classificacao IN ('new', 'linked', 'duplicate', 'pending', 'rejected')
    AND ((movimento IS NULL AND conta_id IS NULL AND classificacao = 'rejected')
      OR (jsonb_typeof(movimento) = 'object' AND movimento->>'accountId' = conta_id::text) IS TRUE)
    AND (identificador_externo IS NULL OR char_length(identificador_externo) BETWEEN 1 AND 160)
    AND (motivo IS NULL OR char_length(motivo) BETWEEN 1 AND 500)
    AND ((movimento_id IS NULL AND versao_movimento IS NULL AND classificacao <> 'linked')
      OR (movimento_id IS NOT NULL AND versao_movimento > 0 AND classificacao IN ('new', 'linked', 'duplicate')) IS TRUE)
  )
);
CREATE INDEX linhas_lote_importacao_conta_idx ON public.linhas_lote_importacao
  (familia_id, conta_id, identificador_externo) WHERE conta_id IS NOT NULL;
CREATE INDEX linhas_lote_importacao_movimento_idx ON public.linhas_lote_importacao
  (familia_id, movimento_id) WHERE movimento_id IS NOT NULL;

-- IMP-07. O cabeçalho avança somente para uma revisão já gravada na mesma transação.
CREATE FUNCTION public.validar_avanco_lote_importacao() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT (NEW.versao = 0 AND NEW.estado = 'uploaded') THEN
      RAISE EXCEPTION 'O lote inicia como recebido e na versão zero.'
        USING ERRCODE = '23514', CONSTRAINT = 'lotes_importacao_avanco_check';
    END IF;
  ELSIF NEW.versao <> OLD.versao + 1
    OR NOT EXISTS (
      SELECT 1 FROM public.revisoes_lote_importacao AS r
      WHERE r.familia_id = OLD.familia_id AND r.lote_id = OLD.id AND r.versao = NEW.versao AND r.estado = NEW.estado
    )
    OR NOT ((OLD.estado IN ('uploaded', 'failed', 'preview', 'review') AND NEW.estado IN ('preview', 'failed'))
      OR (OLD.estado IN ('preview', 'review') AND NEW.estado IN ('review', 'confirmed'))
      OR (OLD.estado = 'confirmed' AND NEW.estado = 'reversed')) THEN
    RAISE EXCEPTION 'O estado do lote exige uma transição versionada.'
      USING ERRCODE = '23514', CONSTRAINT = 'lotes_importacao_avanco_check';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER lotes_importacao_avanco_check BEFORE INSERT OR UPDATE ON public.lotes_importacao
  FOR EACH ROW EXECUTE FUNCTION public.validar_avanco_lote_importacao();

REVOKE ALL ON public.revisoes_lote_importacao, public.linhas_lote_importacao FROM PUBLIC;
REVOKE ALL ON FUNCTION public.validar_avanco_lote_importacao() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nidovra_app') THEN
    GRANT SELECT, INSERT ON public.revisoes_lote_importacao, public.linhas_lote_importacao TO nidovra_app;
    GRANT UPDATE (estado, versao) ON public.lotes_importacao TO nidovra_app;
  END IF;
END;
$$;

COMMENT ON COLUMN public.lotes_importacao.versao IS 'Versão corrente da revisão do lote, iniciada em zero no recebimento.';
COMMENT ON COLUMN public.lotes_importacao.estado IS 'Estado corrente do lote, vinculado ao histórico de revisão após o recebimento.';
COMMENT ON CONSTRAINT lotes_importacao_estado_check ON public.lotes_importacao IS 'Restringe os estados e reserva a versão zero ao recebimento inicial.';
COMMENT ON FUNCTION public.validar_avanco_lote_importacao() IS 'Protege o recebimento inicial e exige revisão para cada mudança de estado do lote. IMP-07.';
COMMENT ON TRIGGER lotes_importacao_avanco_check ON public.lotes_importacao IS 'Valida os estados e o avanço sequencial do lote.';

COMMENT ON TABLE public.revisoes_lote_importacao IS 'Trilha imutável de prévia, decisões, confirmação e reversão de lotes.';
COMMENT ON COLUMN public.revisoes_lote_importacao.familia_id IS 'Família que detém o lote e acessa sua revisão.';
COMMENT ON COLUMN public.revisoes_lote_importacao.lote_id IS 'Lote do documento original.';
COMMENT ON COLUMN public.revisoes_lote_importacao.versao IS 'Posição sequencial da revisão do lote.';
COMMENT ON COLUMN public.revisoes_lote_importacao.estado IS 'Estado produzido pela ação registrada.';
COMMENT ON COLUMN public.revisoes_lote_importacao.fonte IS 'Origem estável declarada pelo adaptador para escopo da deduplicação por conta.';
COMMENT ON COLUMN public.revisoes_lote_importacao.acao IS 'Comando que produziu a revisão.';
COMMENT ON COLUMN public.revisoes_lote_importacao.motivo IS 'Motivo auditável, obrigatório em reversão.';
COMMENT ON COLUMN public.revisoes_lote_importacao.registrado_por IS 'Integrante identificado pela sessão que autorizou a ação.';
COMMENT ON COLUMN public.revisoes_lote_importacao.criado_em IS 'Instante de gravação da revisão.';
COMMENT ON CONSTRAINT revisoes_lote_importacao_pkey ON public.revisoes_lote_importacao IS 'Identifica a revisão dentro da família e do lote.';
COMMENT ON CONSTRAINT revisoes_lote_importacao_lote_fk ON public.revisoes_lote_importacao IS 'Preserva o lote original da revisão e seu escopo familiar.';
COMMENT ON CONSTRAINT revisoes_lote_importacao_autor_fk ON public.revisoes_lote_importacao IS 'Preserva a autoria familiar da revisão.';
COMMENT ON CONSTRAINT revisoes_lote_importacao_campos_check ON public.revisoes_lote_importacao IS 'Valida estado, comando, versão e textos da revisão.';
COMMENT ON INDEX public.revisoes_lote_importacao_pkey IS 'Ordena e localiza as revisões de um lote no seu escopo.';
COMMENT ON INDEX public.revisoes_lote_importacao_autor_idx IS 'Indexa a referência auditável ao integrante.';

COMMENT ON TABLE public.linhas_lote_importacao IS 'Linhas normalizadas e decisões preservadas em cada versão do lote.';
COMMENT ON COLUMN public.linhas_lote_importacao.familia_id IS 'Família proprietária da linha, da conta e do movimento.';
COMMENT ON COLUMN public.linhas_lote_importacao.lote_id IS 'Lote proprietário da linha normalizada.';
COMMENT ON COLUMN public.linhas_lote_importacao.versao IS 'Revisão imutável em que os dados da linha foram gravados.';
COMMENT ON COLUMN public.linhas_lote_importacao.posicao IS 'Identificador positivo da linha no original normalizado.';
COMMENT ON COLUMN public.linhas_lote_importacao.classificacao IS 'Classificação da linha como nova, vinculada, duplicada, pendente ou rejeitada.';
COMMENT ON COLUMN public.linhas_lote_importacao.conta_id IS 'Conta familiar na qual a evidência produziu ou correspondeu a um movimento.';
COMMENT ON COLUMN public.linhas_lote_importacao.movimento IS 'Proposta validada com moeda representada em centavos. Nula na ausência de normalização.';
COMMENT ON COLUMN public.linhas_lote_importacao.identificador_externo IS 'Identificador estável na origem, quando declarado pelo adaptador.';
COMMENT ON COLUMN public.linhas_lote_importacao.motivo IS 'Motivo da classificação ou da pendência.';
COMMENT ON COLUMN public.linhas_lote_importacao.movimento_id IS 'Movimento criado, vinculado ou reconhecido como duplicado.';
COMMENT ON COLUMN public.linhas_lote_importacao.versao_movimento IS 'Versão do movimento no momento da seleção ou da confirmação.';
COMMENT ON COLUMN public.linhas_lote_importacao.revisado IS 'Indica que uma pessoa tomou a decisão explícita para a linha.';
COMMENT ON CONSTRAINT linhas_lote_importacao_pkey ON public.linhas_lote_importacao IS 'Identifica a posição dentro de uma revisão familiar.';
COMMENT ON CONSTRAINT linhas_lote_importacao_revisao_fk ON public.linhas_lote_importacao IS 'Preserva a versão que contém a linha.';
COMMENT ON CONSTRAINT linhas_lote_importacao_conta_fk ON public.linhas_lote_importacao IS 'Limita a conta normalizada à mesma família.';
COMMENT ON CONSTRAINT linhas_lote_importacao_movimento_fk ON public.linhas_lote_importacao IS 'Limita o movimento registrado ou vinculado à mesma família.';
COMMENT ON CONSTRAINT linhas_lote_importacao_campos_check ON public.linhas_lote_importacao IS 'Valida a forma da linha e a presença dos dados requeridos pelo estado.';
COMMENT ON INDEX public.linhas_lote_importacao_pkey IS 'Ordena as linhas de uma versão pela posição na origem.';
COMMENT ON INDEX public.linhas_lote_importacao_conta_idx IS 'Apoia a integridade de conta e a consulta por identidade externa.';
COMMENT ON INDEX public.linhas_lote_importacao_movimento_idx IS 'Apoia a integridade do movimento e a detecção de dependências.';

COMMIT;
