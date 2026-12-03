BEGIN;

ALTER TABLE public.documentos_importacao
  ADD COLUMN ultimo_envio_em timestamptz DEFAULT now();

CREATE INDEX documentos_importacao_envio_idx ON public.documentos_importacao (familia_id, ultimo_envio_em, id)
  WHERE ultimo_envio_em IS NOT NULL;

CREATE TABLE public.objetos_importacao_retidos (
  familia_id uuid NOT NULL,
  documento_id uuid NOT NULL,
  chave_objeto uuid NOT NULL,
  retirado_em timestamptz NOT NULL DEFAULT now(),
  ultima_tentativa_em timestamptz,
  limpo_em timestamptz,
  CONSTRAINT objetos_importacao_retidos_pkey PRIMARY KEY (chave_objeto),
  CONSTRAINT objetos_importacao_retidos_documento_fk FOREIGN KEY (familia_id, documento_id)
    REFERENCES public.documentos_importacao (familia_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT objetos_importacao_retidos_tempos_check CHECK (
    (ultima_tentativa_em IS NULL OR ultima_tentativa_em >= retirado_em) AND
    (limpo_em IS NULL OR (ultima_tentativa_em IS NOT NULL AND limpo_em >= retirado_em))
  )
);

CREATE INDEX objetos_importacao_retidos_documento_idx ON public.objetos_importacao_retidos (familia_id, documento_id);
CREATE INDEX objetos_importacao_retidos_tentativa_idx
  ON public.objetos_importacao_retidos (familia_id, ultima_tentativa_em ASC NULLS FIRST, chave_objeto);

REVOKE ALL ON public.objetos_importacao_retidos FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nidovra_app') THEN
    GRANT UPDATE (ultimo_envio_em, chave_objeto) ON public.documentos_importacao TO nidovra_app;
    GRANT SELECT, INSERT ON public.objetos_importacao_retidos TO nidovra_app;
    GRANT UPDATE (ultima_tentativa_em, limpo_em) ON public.objetos_importacao_retidos TO nidovra_app;
  END IF;
END;
$$;

COMMENT ON TABLE public.documentos_importacao IS
  'Reserva do original privado. A proveniência é imutável e a chave ativa pode ser aposentada antes de existir lote. IMP-04 e IMP-08.';
COMMENT ON COLUMN public.documentos_importacao.ultimo_envio_em IS
  'Início do PUT mais recente da chave ativa. Nulo quando a chave recém-rotacionada ainda não foi usada.';
COMMENT ON INDEX public.documentos_importacao_envio_idx IS
  'Localiza as reservas com PUT antigo e ainda elegíveis à análise de limpeza na própria família.';

COMMENT ON TABLE public.objetos_importacao_retidos IS
  'Fila auditável de chaves aposentadas. Mantém a evidência após a remoção para reexaminar PUTs tardios. IMP-08.';
COMMENT ON COLUMN public.objetos_importacao_retidos.familia_id IS 'Família da reserva que originou a chave.';
COMMENT ON COLUMN public.objetos_importacao_retidos.documento_id IS 'Documento que conserva a proveniência da chave aposentada.';
COMMENT ON COLUMN public.objetos_importacao_retidos.chave_objeto IS 'Chave opaca aposentada e globalmente única na fila.';
COMMENT ON COLUMN public.objetos_importacao_retidos.retirado_em IS 'Instante da substituição da chave na reserva ativa.';
COMMENT ON COLUMN public.objetos_importacao_retidos.ultima_tentativa_em IS
  'Instante em que a última tentativa de exclusão foi reservada, inclusive quando ela falhou ou não terminou.';
COMMENT ON COLUMN public.objetos_importacao_retidos.limpo_em IS
  'Instante da última remoção confirmada, inclusive quando o objeto já estava ausente.';
COMMENT ON CONSTRAINT objetos_importacao_retidos_pkey ON public.objetos_importacao_retidos IS
  'Impede duplicar a evidência de uma chave já aposentada.';
COMMENT ON CONSTRAINT objetos_importacao_retidos_documento_fk ON public.objetos_importacao_retidos IS
  'Conserva a relação entre chave aposentada, documento e família, com RESTRICT nos dados de origem.';
COMMENT ON CONSTRAINT objetos_importacao_retidos_tempos_check ON public.objetos_importacao_retidos IS
  'Impede tentativas ou remoções anteriores ao instante em que a chave foi aposentada.';
COMMENT ON INDEX public.objetos_importacao_retidos_pkey IS 'Localiza a chave opaca globalmente única na fila.';
COMMENT ON INDEX public.objetos_importacao_retidos_documento_idx IS 'Apoia a referência composta ao documento de origem.';
COMMENT ON INDEX public.objetos_importacao_retidos_tentativa_idx IS
  'Ordena a fila da família pelas tentativas pendentes e pelas mais antigas.';

COMMIT;
