BEGIN;

CREATE TABLE public.documentos_importacao (
  familia_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  sha256 text NOT NULL,
  nome text NOT NULL,
  formato text NOT NULL,
  tamanho_bytes integer NOT NULL,
  chave_objeto uuid NOT NULL DEFAULT gen_random_uuid(),
  registrado_por text NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT documentos_importacao_pkey PRIMARY KEY (familia_id, id),
  CONSTRAINT documentos_importacao_familia_hash_key UNIQUE (familia_id, sha256),
  CONSTRAINT documentos_importacao_objeto_key UNIQUE (chave_objeto),
  CONSTRAINT documentos_importacao_proveniencia_key UNIQUE (familia_id, id, registrado_por),
  CONSTRAINT documentos_importacao_hash_check CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT documentos_importacao_nome_check CHECK (
    char_length(nome) BETWEEN 1 AND 255 AND nome = btrim(nome) AND nome !~ '[[:cntrl:]]'
  ),
  CONSTRAINT documentos_importacao_formato_check CHECK (formato IN ('ofx', 'csv', 'pdf', 'fiscal_xml')),
  CONSTRAINT documentos_importacao_tamanho_check CHECK (tamanho_bytes BETWEEN 1 AND 20971520),
  CONSTRAINT documentos_importacao_autor_fk FOREIGN KEY (familia_id, registrado_por)
    REFERENCES public.memberships (household_id, auth_user_id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX documentos_importacao_autor_idx ON public.documentos_importacao (familia_id, registrado_por);

CREATE TABLE public.lotes_importacao (
  familia_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  documento_id uuid NOT NULL,
  estado text NOT NULL DEFAULT 'uploaded',
  registrado_por text NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT lotes_importacao_pkey PRIMARY KEY (familia_id, id),
  CONSTRAINT lotes_importacao_documento_key UNIQUE (familia_id, documento_id),
  CONSTRAINT lotes_importacao_estado_check CHECK (estado = 'uploaded'),
  CONSTRAINT lotes_importacao_documento_fk FOREIGN KEY (familia_id, documento_id, registrado_por)
    REFERENCES public.documentos_importacao (familia_id, id, registrado_por) ON DELETE RESTRICT ON UPDATE RESTRICT
);

REVOKE ALL ON public.documentos_importacao, public.lotes_importacao FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nidovra_app') THEN
    GRANT SELECT, INSERT ON public.documentos_importacao, public.lotes_importacao TO nidovra_app;
  END IF;
END;
$$;

COMMENT ON TABLE public.documentos_importacao IS 'Reserva imutável do original privado antes da gravação no armazenamento. IMP-04 e IMP-08.';
COMMENT ON COLUMN public.documentos_importacao.familia_id IS 'Família que pode acessar o documento.';
COMMENT ON COLUMN public.documentos_importacao.id IS 'Identificador do documento dentro da família.';
COMMENT ON COLUMN public.documentos_importacao.sha256 IS 'Hash SHA-256 dos bytes efetivos, em hexadecimal minúsculo.';
COMMENT ON COLUMN public.documentos_importacao.nome IS 'Nome original sanitizado para apresentação e download.';
COMMENT ON COLUMN public.documentos_importacao.formato IS 'Formato detectado no conteúdo original.';
COMMENT ON COLUMN public.documentos_importacao.tamanho_bytes IS 'Quantidade de bytes do conteúdo original.';
COMMENT ON COLUMN public.documentos_importacao.chave_objeto IS 'Identificador opaco usado na chave do objeto privado.';
COMMENT ON COLUMN public.documentos_importacao.registrado_por IS 'Integrante da família que iniciou a recepção.';
COMMENT ON COLUMN public.documentos_importacao.criado_em IS 'Instante da reserva anterior à gravação do objeto.';
COMMENT ON CONSTRAINT documentos_importacao_pkey ON public.documentos_importacao IS 'Identifica o documento no escopo da família.';
COMMENT ON CONSTRAINT documentos_importacao_familia_hash_key ON public.documentos_importacao IS 'Deduplica o arquivo idêntico somente dentro da família.';
COMMENT ON CONSTRAINT documentos_importacao_objeto_key ON public.documentos_importacao IS 'Impede compartilhar a mesma chave de objeto entre reservas.';
COMMENT ON CONSTRAINT documentos_importacao_proveniencia_key ON public.documentos_importacao IS 'Permite o vínculo composto que conserva a autoria original do lote.';
COMMENT ON CONSTRAINT documentos_importacao_hash_check ON public.documentos_importacao IS 'Exige a representação hexadecimal minúscula do SHA-256.';
COMMENT ON CONSTRAINT documentos_importacao_nome_check ON public.documentos_importacao IS 'Limita o nome de exibição e veda caracteres de controle.';
COMMENT ON CONSTRAINT documentos_importacao_formato_check ON public.documentos_importacao IS 'Restringe o recebimento aos formatos reconhecidos.';
COMMENT ON CONSTRAINT documentos_importacao_tamanho_check ON public.documentos_importacao IS 'Aceita de um byte até 20 MiB.';
COMMENT ON CONSTRAINT documentos_importacao_autor_fk ON public.documentos_importacao IS 'Preserva o vínculo do autor à família mesmo após revogação.';
COMMENT ON INDEX public.documentos_importacao_pkey IS 'Localiza um documento no escopo da família.';
COMMENT ON INDEX public.documentos_importacao_familia_hash_key IS 'Localiza a reserva idempotente pelo hash familiar.';
COMMENT ON INDEX public.documentos_importacao_objeto_key IS 'Garante a exclusividade da chave usada no armazenamento.';
COMMENT ON INDEX public.documentos_importacao_proveniencia_key IS 'Sustenta o vínculo de proveniência do lote.';
COMMENT ON INDEX public.documentos_importacao_autor_idx IS 'Apoia a integridade referencial com o integrante autor.';

COMMENT ON TABLE public.lotes_importacao IS 'Proveniência inicial da importação após a gravação do original privado. IMP-04 e IMP-07.';
COMMENT ON COLUMN public.lotes_importacao.familia_id IS 'Família proprietária do lote e de seu original.';
COMMENT ON COLUMN public.lotes_importacao.id IS 'Identificador do lote dentro da família.';
COMMENT ON COLUMN public.lotes_importacao.documento_id IS 'Documento original que dá origem ao lote.';
COMMENT ON COLUMN public.lotes_importacao.estado IS 'Estado uploaded na etapa de recebimento concluído.';
COMMENT ON COLUMN public.lotes_importacao.registrado_por IS 'Autor da reserva original, preservado em reenvios.';
COMMENT ON COLUMN public.lotes_importacao.criado_em IS 'Instante em que a aplicação confirmou a gravação do objeto e registrou o lote.';
COMMENT ON CONSTRAINT lotes_importacao_pkey ON public.lotes_importacao IS 'Identifica o lote no escopo da família.';
COMMENT ON CONSTRAINT lotes_importacao_documento_key ON public.lotes_importacao IS 'Mantém um único lote inicial por documento original.';
COMMENT ON CONSTRAINT lotes_importacao_estado_check ON public.lotes_importacao IS 'Limita esta etapa ao recebimento concluído.';
COMMENT ON CONSTRAINT lotes_importacao_documento_fk ON public.lotes_importacao IS 'Preserva a família, o documento e o autor da reserva original.';
COMMENT ON INDEX public.lotes_importacao_pkey IS 'Localiza um lote no escopo da família.';
COMMENT ON INDEX public.lotes_importacao_documento_key IS 'Apoia a consulta e a finalização idempotente pelo documento.';

COMMIT;
