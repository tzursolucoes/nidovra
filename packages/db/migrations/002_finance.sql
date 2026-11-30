BEGIN;

CREATE TABLE public.accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES public.households (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  institution text CHECK (char_length(btrim(institution)) BETWEEN 1 AND 120),
  kind text NOT NULL CHECK (kind IN ('bank', 'cash', 'other')),
  currency text NOT NULL DEFAULT 'BRL' CHECK (currency = 'BRL'),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id)
);

CREATE TABLE public.categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES public.households (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  kind text NOT NULL CHECK (kind IN ('income', 'expense')),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (household_id, id, kind)
);

CREATE UNIQUE INDEX categories_household_kind_name_uidx ON public.categories (household_id, kind, lower(btrim(name)));

CREATE TABLE public.balance_anchors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL,
  account_id uuid NOT NULL,
  effective_date date NOT NULL CHECK (isfinite(effective_date)),
  amount_cents bigint NOT NULL,
  source text NOT NULL CHECK (source IN ('opening', 'statement')),
  status text NOT NULL CHECK (status IN ('confirmed', 'pending')),
  created_at timestamptz NOT NULL DEFAULT now(),
  confirmed_at timestamptz,
  FOREIGN KEY (household_id, account_id) REFERENCES public.accounts (household_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK ((status = 'confirmed') = (confirmed_at IS NOT NULL)),
  CHECK (source <> 'opening' OR status = 'confirmed')
);

CREATE INDEX balance_anchors_account_idx ON public.balance_anchors (household_id, account_id);
CREATE UNIQUE INDEX balance_anchors_confirmed_date_uidx ON public.balance_anchors (household_id, account_id, effective_date)
  WHERE status = 'confirmed';
CREATE UNIQUE INDEX balance_anchors_opening_uidx ON public.balance_anchors (household_id, account_id) WHERE source = 'opening';

CREATE TABLE public.cash_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL,
  account_id uuid NOT NULL,
  category_id uuid,
  direction text NOT NULL CHECK (direction IN ('in', 'out')),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  date date NOT NULL CHECK (isfinite(date)),
  kind text NOT NULL CHECK (kind IN ('income', 'expense', 'adjustment', 'transfer', 'fee')),
  category_kind text GENERATED ALWAYS AS (CASE WHEN kind = 'fee' THEN 'expense' ELSE kind END) STORED NOT NULL,
  status text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed')),
  description text NOT NULL CHECK (char_length(btrim(description)) BETWEEN 1 AND 240),
  note text CHECK (char_length(note) <= 1000),
  source text NOT NULL DEFAULT 'manual' CHECK (source = 'manual'),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  reversed_at timestamptz,
  UNIQUE (household_id, id),
  FOREIGN KEY (household_id, account_id) REFERENCES public.accounts (household_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (household_id, category_id, category_kind) REFERENCES public.categories (household_id, id, kind)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK ((status = 'reversed') = (reversed_at IS NOT NULL)),
  CHECK (kind <> 'income' OR direction = 'in'),
  CHECK (kind NOT IN ('expense', 'fee') OR direction = 'out'),
  CHECK (kind NOT IN ('adjustment', 'transfer') OR category_id IS NULL)
);

CREATE INDEX cash_movements_household_date_idx ON public.cash_movements (household_id, date DESC, id DESC);
CREATE INDEX cash_movements_account_date_idx ON public.cash_movements (household_id, account_id, date DESC, id DESC);
CREATE INDEX cash_movements_category_date_idx ON public.cash_movements (household_id, category_id, date DESC, id DESC)
  WHERE category_id IS NOT NULL;

CREATE TABLE public.transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL,
  outgoing_id uuid NOT NULL,
  incoming_id uuid NOT NULL,
  fee_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, outgoing_id),
  UNIQUE (household_id, incoming_id),
  UNIQUE (household_id, fee_id),
  FOREIGN KEY (household_id, outgoing_id) REFERENCES public.cash_movements (household_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (household_id, incoming_id) REFERENCES public.cash_movements (household_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (household_id, fee_id) REFERENCES public.cash_movements (household_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK (outgoing_id <> incoming_id AND fee_id IS DISTINCT FROM outgoing_id AND fee_id IS DISTINCT FROM incoming_id)
);

CREATE TABLE public.finance_commands (
  household_id uuid NOT NULL,
  actor_id text NOT NULL,
  command_key uuid NOT NULL,
  operation text NOT NULL CHECK (char_length(btrim(operation)) BETWEEN 1 AND 120),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  response jsonb CHECK (jsonb_typeof(response) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, actor_id, command_key),
  FOREIGN KEY (household_id, actor_id) REFERENCES public.memberships (household_id, auth_user_id)
    ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE public.cash_movement_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL,
  movement_id uuid NOT NULL,
  actor_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('correct', 'reverse')),
  previous jsonb NOT NULL CHECK (jsonb_typeof(previous) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (household_id, movement_id) REFERENCES public.cash_movements (household_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (household_id, actor_id) REFERENCES public.memberships (household_id, auth_user_id)
    ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX cash_movement_revisions_movement_idx ON public.cash_movement_revisions (household_id, movement_id, created_at, id);
CREATE INDEX cash_movement_revisions_actor_idx ON public.cash_movement_revisions (household_id, actor_id);

-- MOV-02: famílias existentes e novas recebem o mesmo catálogo inicial, isolado por família.
CREATE FUNCTION public.finance_seed_categories(family_id uuid) RETURNS void LANGUAGE sql SECURITY INVOKER
  SET search_path = pg_catalog, public AS $$
  INSERT INTO public.categories (household_id, name, kind)
  SELECT family_id, defaults.name, defaults.kind
  FROM (VALUES ('Salário', 'income'), ('Outras receitas', 'income'), ('Alimentação', 'expense'),
    ('Moradia', 'expense'), ('Transporte', 'expense'), ('Outras despesas', 'expense')) AS defaults(name, kind);
$$;

CREATE FUNCTION public.finance_seed_new_household() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.finance_seed_categories(NEW.id);
  RETURN NULL;
END;
$$;

SELECT public.finance_seed_categories(id) FROM public.households;

CREATE TRIGGER finance_seed_new_household AFTER INSERT ON public.households
  FOR EACH ROW EXECUTE FUNCTION public.finance_seed_new_household();

-- MOV-03 e AC-03: valide os lançamentos no estado final da transação, após gravar todas as pernas.
CREATE FUNCTION public.finance_assert_transfer(link public.transfers) RETURNS void LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog, public AS $$
DECLARE
  outgoing public.cash_movements;
  incoming public.cash_movements;
  fee public.cash_movements;
BEGIN
  SELECT * INTO STRICT outgoing FROM public.cash_movements WHERE (household_id, id) = (link.household_id, link.outgoing_id);
  SELECT * INTO STRICT incoming FROM public.cash_movements WHERE (household_id, id) = (link.household_id, link.incoming_id);
  IF outgoing.kind <> 'transfer' OR outgoing.direction <> 'out' OR incoming.kind <> 'transfer' OR incoming.direction <> 'in'
    OR outgoing.account_id = incoming.account_id OR outgoing.amount_cents <> incoming.amount_cents
    OR outgoing.date <> incoming.date OR outgoing.status <> incoming.status THEN
    RAISE EXCEPTION 'As pernas da transferência devem ter efeitos opostos e consistentes em contas distintas.'
      USING ERRCODE = '23514', CONSTRAINT = 'finance_transfer_pair_check';
  END IF;

  IF link.fee_id IS NOT NULL THEN
    SELECT * INTO STRICT fee FROM public.cash_movements WHERE (household_id, id) = (link.household_id, link.fee_id);
    IF fee.kind <> 'fee' OR fee.direction <> 'out' OR fee.account_id <> outgoing.account_id OR fee.date <> outgoing.date
      OR fee.status <> outgoing.status THEN
      RAISE EXCEPTION 'A tarifa deve ser uma saída separada da conta de origem e acompanhar a data e o estado da transferência.'
        USING ERRCODE = '23514', CONSTRAINT = 'finance_transfer_fee_check';
    END IF;
  END IF;
END;
$$;

CREATE FUNCTION public.finance_assert_movement_link(family_id uuid, movement_id uuid) RETURNS void LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog, public AS $$
DECLARE
  movement public.cash_movements;
  link public.transfers;
BEGIN
  IF movement_id IS NULL THEN RETURN; END IF;
  SELECT * INTO movement FROM public.cash_movements WHERE (household_id, id) = (family_id, movement_id);
  IF NOT FOUND THEN RETURN; END IF;

  SELECT * INTO link FROM public.transfers WHERE household_id = family_id
    AND (outgoing_id = movement_id OR incoming_id = movement_id OR fee_id = movement_id);
  IF FOUND THEN
    PERFORM public.finance_assert_transfer(link);
  ELSIF movement.kind IN ('transfer', 'fee') THEN
    RAISE EXCEPTION 'Uma perna ou tarifa de transferência precisa estar vinculada.'
      USING ERRCODE = '23514', CONSTRAINT = 'finance_transfer_link_check';
  END IF;
END;
$$;

CREATE FUNCTION public.finance_check_movement_link() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.finance_assert_movement_link(NEW.household_id, NEW.id);
  RETURN NULL;
END;
$$;

CREATE FUNCTION public.finance_check_transfer_link() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog, public AS $$
DECLARE
  link public.transfers;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    PERFORM public.finance_assert_movement_link(OLD.household_id, OLD.outgoing_id);
    PERFORM public.finance_assert_movement_link(OLD.household_id, OLD.incoming_id);
    PERFORM public.finance_assert_movement_link(OLD.household_id, OLD.fee_id);
  END IF;

  IF TG_OP <> 'DELETE' THEN
    SELECT * INTO link FROM public.transfers WHERE id = NEW.id;
    IF FOUND THEN PERFORM public.finance_assert_transfer(link); END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER finance_movement_link_check AFTER INSERT OR UPDATE ON public.cash_movements
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.finance_check_movement_link();

CREATE CONSTRAINT TRIGGER finance_transfer_link_check AFTER INSERT OR UPDATE OR DELETE ON public.transfers
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.finance_check_transfer_link();

REVOKE EXECUTE ON FUNCTION public.finance_seed_categories(uuid), public.finance_seed_new_household(),
  public.finance_assert_transfer(public.transfers), public.finance_assert_movement_link(uuid, uuid),
  public.finance_check_movement_link(), public.finance_check_transfer_link() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nidovra_app') THEN
    GRANT SELECT, INSERT ON public.accounts, public.categories, public.balance_anchors, public.cash_movements,
      public.transfers, public.finance_commands, public.cash_movement_revisions TO nidovra_app;
    GRANT UPDATE (name, institution, kind, archived_at) ON public.accounts TO nidovra_app;
    GRANT UPDATE (name, active) ON public.categories TO nidovra_app;
    GRANT UPDATE (status, confirmed_at) ON public.balance_anchors TO nidovra_app;
    GRANT UPDATE (account_id, category_id, direction, amount_cents, date, kind, status, description, note, version, updated_at, reversed_at)
      ON public.cash_movements TO nidovra_app;
    GRANT UPDATE (response) ON public.finance_commands TO nidovra_app;
    GRANT EXECUTE ON FUNCTION public.finance_seed_categories(uuid), public.finance_seed_new_household(),
      public.finance_assert_transfer(public.transfers), public.finance_assert_movement_link(uuid, uuid),
      public.finance_check_movement_link(), public.finance_check_transfer_link() TO nidovra_app;
  END IF;
END;
$$;

COMMENT ON TABLE public.accounts IS 'Contas manuais e carteiras da família em BRL. MOV-01.';
COMMENT ON COLUMN public.accounts.id IS 'Identificador interno da conta.';
COMMENT ON COLUMN public.accounts.household_id IS 'Família que pode consultar e movimentar a conta.';
COMMENT ON COLUMN public.accounts.name IS 'Nome exibido da conta.';
COMMENT ON COLUMN public.accounts.institution IS 'Instituição informativa opcional, sem credenciais bancárias.';
COMMENT ON COLUMN public.accounts.kind IS 'Tipo de conta: banco, dinheiro em espécie ou outra.';
COMMENT ON COLUMN public.accounts.currency IS 'Moeda da conta, limitada a BRL no módulo atual.';
COMMENT ON COLUMN public.accounts.archived_at IS 'Instante do arquivamento. Nulo enquanto ativa; o histórico é preservado.';
COMMENT ON COLUMN public.accounts.created_at IS 'Instante de cadastro da conta.';
COMMENT ON CONSTRAINT accounts_pkey ON public.accounts IS 'Chave primária global para a conta.';
COMMENT ON CONSTRAINT accounts_household_id_fkey ON public.accounts IS 'Exige família existente e impede remover ou trocar a chave familiar referenciada.';
COMMENT ON CONSTRAINT accounts_household_id_id_key ON public.accounts IS 'Chave composta que impede vincular âncoras e movimentos de outra família.';
COMMENT ON CONSTRAINT accounts_name_check ON public.accounts IS 'Exige nome de 1 a 120 caracteres após aparar espaços.';
COMMENT ON CONSTRAINT accounts_institution_check ON public.accounts IS 'Limita o comprimento da instituição quando informada.';
COMMENT ON CONSTRAINT accounts_kind_check ON public.accounts IS 'Limita os tipos operacionais da conta.';
COMMENT ON CONSTRAINT accounts_currency_check ON public.accounts IS 'Impede mistura de moedas nos fluxos em centavos de real.';

COMMENT ON TABLE public.categories IS 'Categorias editáveis de receita ou despesa, privadas da família. MOV-02.';
COMMENT ON COLUMN public.categories.id IS 'Identificador interno da categoria.';
COMMENT ON COLUMN public.categories.household_id IS 'Família proprietária do catálogo.';
COMMENT ON COLUMN public.categories.name IS 'Rótulo exibido da categoria.';
COMMENT ON COLUMN public.categories.kind IS 'Tipo do fluxo de caixa que pode usar a categoria: receita ou despesa.';
COMMENT ON COLUMN public.categories.active IS 'Disponibilidade para novas classificações; o histórico mantém a referência.';
COMMENT ON COLUMN public.categories.created_at IS 'Instante de cadastro da categoria.';
COMMENT ON CONSTRAINT categories_pkey ON public.categories IS 'Chave primária global para a categoria.';
COMMENT ON CONSTRAINT categories_household_id_fkey ON public.categories IS 'Exige família existente e protege a chave familiar referenciada.';
COMMENT ON CONSTRAINT categories_household_id_id_key ON public.categories IS 'Chave composta para referências genéricas à categoria da mesma família.';
COMMENT ON CONSTRAINT categories_household_id_id_kind_key ON public.categories IS 'Chave composta que também verifica o tipo do lançamento.';
COMMENT ON CONSTRAINT categories_name_check ON public.categories IS 'Exige nome de 1 a 120 caracteres após aparar espaços.';
COMMENT ON CONSTRAINT categories_kind_check ON public.categories IS 'Limita os tipos a receita ou despesa.';
COMMENT ON INDEX public.categories_household_kind_name_uidx IS 'Impede nomes repetidos por família e tipo, ignorando espaços nas pontas e caixa.';

COMMENT ON TABLE public.balance_anchors IS 'Saldos de referência informados ou em revisão, sem efeito sobre receita ou despesa. MOV-04.';
COMMENT ON COLUMN public.balance_anchors.id IS 'Identificador interno da âncora.';
COMMENT ON COLUMN public.balance_anchors.household_id IS 'Família da conta à qual a âncora se aplica.';
COMMENT ON COLUMN public.balance_anchors.account_id IS 'Conta da própria família cujo saldo é conhecido ou está em revisão.';
COMMENT ON COLUMN public.balance_anchors.effective_date IS 'Data de referência do saldo; movimentos posteriores compõem a projeção.';
COMMENT ON COLUMN public.balance_anchors.amount_cents IS 'Saldo exato em centavos de real, inclusive negativo ou zero.';
COMMENT ON COLUMN public.balance_anchors.source IS 'Origem: saldo de abertura ou referência de extrato.';
COMMENT ON COLUMN public.balance_anchors.status IS 'Indica saldo confirmado ou referência pendente de revisão.';
COMMENT ON COLUMN public.balance_anchors.created_at IS 'Instante do registro da referência.';
COMMENT ON COLUMN public.balance_anchors.confirmed_at IS 'Instante da confirmação; nulo enquanto pendente.';
COMMENT ON CONSTRAINT balance_anchors_pkey ON public.balance_anchors IS 'Chave primária global para a referência de saldo.';
COMMENT ON CONSTRAINT balance_anchors_household_id_account_id_fkey ON public.balance_anchors IS 'Impede usar a conta de outra família e restringe alteração de suas chaves.';
COMMENT ON CONSTRAINT balance_anchors_effective_date_check ON public.balance_anchors IS 'Rejeita datas infinitas sem dia de referência real.';
COMMENT ON CONSTRAINT balance_anchors_source_check ON public.balance_anchors IS 'Limita as origens conhecidas para a referência de saldo.';
COMMENT ON CONSTRAINT balance_anchors_status_check ON public.balance_anchors IS 'Limita os estados de revisão da referência.';
COMMENT ON CONSTRAINT balance_anchors_check ON public.balance_anchors IS 'Exige instante de confirmação somente no estado confirmado.';
COMMENT ON CONSTRAINT balance_anchors_check1 ON public.balance_anchors IS 'Trata o saldo de abertura como referência declarada e confirmada.';
COMMENT ON INDEX public.balance_anchors_account_idx IS 'Localiza referências confirmadas e pendentes da conta dentro da família.';
COMMENT ON INDEX public.balance_anchors_confirmed_date_uidx IS 'Garante uma referência confirmada por conta e data e apoia a busca pela mais recente.';
COMMENT ON INDEX public.balance_anchors_opening_uidx IS 'Garante uma única referência de abertura para cada conta.';

COMMENT ON TABLE public.cash_movements IS 'Fatos efetivos de caixa e histórico dos estornados, escopados pela conta familiar. MOV-02 e MOV-03.';
COMMENT ON COLUMN public.cash_movements.id IS 'Identificador interno do lançamento.';
COMMENT ON COLUMN public.cash_movements.household_id IS 'Família proprietária da conta e da categoria, quando informada.';
COMMENT ON COLUMN public.cash_movements.account_id IS 'Conta da própria família que recebe o efeito de caixa.';
COMMENT ON COLUMN public.cash_movements.category_id IS 'Categoria da mesma família compatível com o fluxo; classificação opcional.';
COMMENT ON COLUMN public.cash_movements.direction IS 'Sentido do caixa: entrada ou saída.';
COMMENT ON COLUMN public.cash_movements.amount_cents IS 'Magnitude positiva em centavos, com sinal definido pela direção.';
COMMENT ON COLUMN public.cash_movements.date IS 'Data de negócio do lançamento, sem componente de hora.';
COMMENT ON COLUMN public.cash_movements.kind IS 'Natureza financeira para separar receitas, despesas, ajustes, pernas internas e tarifas.';
COMMENT ON COLUMN public.cash_movements.category_kind IS 'Tipo calculado para a FK de categoria; tarifas usam categorias de despesa.';
COMMENT ON COLUMN public.cash_movements.status IS 'Indica caixa efetivo ou histórico estornado.';
COMMENT ON COLUMN public.cash_movements.description IS 'Descrição do lançamento ou justificativa do ajuste.';
COMMENT ON COLUMN public.cash_movements.note IS 'Observação opcional, restrita aos membros autorizados.';
COMMENT ON COLUMN public.cash_movements.source IS 'Origem manual dos lançamentos disponíveis neste módulo.';
COMMENT ON COLUMN public.cash_movements.version IS 'Versão positiva usada pela API para rejeitar alteração concorrente obsoleta.';
COMMENT ON COLUMN public.cash_movements.created_at IS 'Instante da criação do lançamento.';
COMMENT ON COLUMN public.cash_movements.updated_at IS 'Instante da última correção ou estorno registrado pela aplicação.';
COMMENT ON COLUMN public.cash_movements.reversed_at IS 'Instante do estorno; nulo quando o lançamento permanece efetivo.';
COMMENT ON CONSTRAINT cash_movements_pkey ON public.cash_movements IS 'Chave primária global do lançamento.';
COMMENT ON CONSTRAINT cash_movements_household_id_id_key ON public.cash_movements IS 'Chave composta para relacionar a movimentação apenas na sua família.';
COMMENT ON CONSTRAINT cash_movements_household_id_account_id_fkey ON public.cash_movements IS 'Impede postar o lançamento em conta de outra família.';
COMMENT ON CONSTRAINT cash_movements_household_id_category_id_category_kind_fkey ON public.cash_movements IS 'Valida a família e o tipo da categoria quando presente.';
COMMENT ON CONSTRAINT cash_movements_direction_check ON public.cash_movements IS 'Limita o sentido do dinheiro a entrada ou saída.';
COMMENT ON CONSTRAINT cash_movements_amount_cents_check ON public.cash_movements IS 'Exige magnitude estritamente positiva em centavos.';
COMMENT ON CONSTRAINT cash_movements_date_check ON public.cash_movements IS 'Rejeita datas de lançamento infinitas.';
COMMENT ON CONSTRAINT cash_movements_kind_check ON public.cash_movements IS 'Limita as naturezas financeiras reconhecidas.';
COMMENT ON CONSTRAINT cash_movements_status_check ON public.cash_movements IS 'Limita o estado do lançamento a efetivo ou estornado.';
COMMENT ON CONSTRAINT cash_movements_description_check ON public.cash_movements IS 'Exige descrição de 1 a 240 caracteres após aparar espaços.';
COMMENT ON CONSTRAINT cash_movements_note_check ON public.cash_movements IS 'Limita o comprimento da observação opcional.';
COMMENT ON CONSTRAINT cash_movements_source_check ON public.cash_movements IS 'Limita o módulo atual à origem manual.';
COMMENT ON CONSTRAINT cash_movements_version_check ON public.cash_movements IS 'Exige versão positiva.';
COMMENT ON CONSTRAINT cash_movements_check ON public.cash_movements IS 'Exige instante de estorno somente no estado estornado.';
COMMENT ON CONSTRAINT cash_movements_check1 ON public.cash_movements IS 'Receitas são sempre entradas de caixa.';
COMMENT ON CONSTRAINT cash_movements_check2 ON public.cash_movements IS 'Despesas e tarifas são sempre saídas de caixa.';
COMMENT ON CONSTRAINT cash_movements_check3 ON public.cash_movements IS 'Ajustes e pernas internas não usam categorias de receita ou despesa.';
COMMENT ON INDEX public.cash_movements_household_date_idx IS 'Ordena o extrato familiar de forma estável por data e identificador.';
COMMENT ON INDEX public.cash_movements_account_date_idx IS 'Localiza movimentos da conta por período, inclusive para projeção de saldo.';
COMMENT ON INDEX public.cash_movements_category_date_idx IS 'Restringe a busca por período às movimentações com a categoria indicada.';

COMMENT ON TABLE public.transfers IS 'Vínculo atômico entre duas pernas de caixa e uma eventual tarifa separada. MOV-03 e AC-03.';
COMMENT ON COLUMN public.transfers.id IS 'Identificador interno da operação de transferência.';
COMMENT ON COLUMN public.transfers.household_id IS 'Família compartilhada por todas as pernas e pela eventual tarifa.';
COMMENT ON COLUMN public.transfers.outgoing_id IS 'Lançamento efetivo ou estornado na conta de origem.';
COMMENT ON COLUMN public.transfers.incoming_id IS 'Lançamento simétrico em outra conta da mesma família.';
COMMENT ON COLUMN public.transfers.fee_id IS 'Tarifa opcional registrada separadamente na conta de origem.';
COMMENT ON COLUMN public.transfers.created_at IS 'Instante da criação da transferência.';
COMMENT ON CONSTRAINT transfers_pkey ON public.transfers IS 'Chave primária global da transferência.';
COMMENT ON CONSTRAINT transfers_household_id_outgoing_id_key ON public.transfers IS 'Uma perna de saída pertence a apenas uma transferência na família.';
COMMENT ON CONSTRAINT transfers_household_id_incoming_id_key ON public.transfers IS 'Uma perna de entrada pertence a apenas uma transferência na família.';
COMMENT ON CONSTRAINT transfers_household_id_fee_id_key ON public.transfers IS 'Cada tarifa informada pode ser vinculada apenas uma vez.';
COMMENT ON CONSTRAINT transfers_household_id_outgoing_id_fkey ON public.transfers IS 'Exige lançamento de origem na mesma família.';
COMMENT ON CONSTRAINT transfers_household_id_incoming_id_fkey ON public.transfers IS 'Exige lançamento de destino na mesma família.';
COMMENT ON CONSTRAINT transfers_household_id_fee_id_fkey ON public.transfers IS 'Quando presente, exige tarifa na mesma família.';
COMMENT ON CONSTRAINT transfers_check ON public.transfers IS 'As duas pernas e a tarifa opcional são lançamentos distintos.';

COMMENT ON TABLE public.finance_commands IS 'Reservas e resultados de comandos financeiros idempotentes, por família e ator.';
COMMENT ON COLUMN public.finance_commands.household_id IS 'Família à qual o comando se limita.';
COMMENT ON COLUMN public.finance_commands.actor_id IS 'Identidade externa opaca com vínculo histórico na própria família.';
COMMENT ON COLUMN public.finance_commands.command_key IS 'Chave UUID de idempotência fornecida pelo cliente.';
COMMENT ON COLUMN public.finance_commands.operation IS 'Operação financeira associada à chave; reuso com outra operação deve gerar conflito.';
COMMENT ON COLUMN public.finance_commands.request_hash IS 'SHA-256 hexadecimal do payload canônico usado para detectar reuso divergente.';
COMMENT ON COLUMN public.finance_commands.response IS 'Resposta JSON privada, preenchida na transação do comando; nula durante a reserva.';
COMMENT ON COLUMN public.finance_commands.created_at IS 'Instante da reserva da chave.';
COMMENT ON CONSTRAINT finance_commands_pkey ON public.finance_commands IS 'Serializa reenvios da chave no escopo da família e identidade.';
COMMENT ON CONSTRAINT finance_commands_household_id_actor_id_fkey ON public.finance_commands IS 'Vincula o ator a uma associação histórica da família, sem substituir a autorização de vínculo ativo.';
COMMENT ON CONSTRAINT finance_commands_operation_check ON public.finance_commands IS 'Exige operação preenchida e de comprimento limitado.';
COMMENT ON CONSTRAINT finance_commands_request_hash_check ON public.finance_commands IS 'Exige hash SHA-256 na representação hexadecimal minúscula.';
COMMENT ON CONSTRAINT finance_commands_response_check ON public.finance_commands IS 'Quando presente, a resposta deve ser um objeto JSON.';

COMMENT ON TABLE public.cash_movement_revisions IS 'Histórico de correções e estornos sem criar nova receita ou despesa. MOV-03.';
COMMENT ON COLUMN public.cash_movement_revisions.id IS 'Identificador interno do evento de revisão.';
COMMENT ON COLUMN public.cash_movement_revisions.household_id IS 'Família do lançamento e do ator que iniciou a revisão.';
COMMENT ON COLUMN public.cash_movement_revisions.movement_id IS 'Lançamento da mesma família cuja versão anterior é preservada.';
COMMENT ON COLUMN public.cash_movement_revisions.actor_id IS 'Identidade externa opaca do autor, vinculada à família.';
COMMENT ON COLUMN public.cash_movement_revisions.action IS 'Tipo de revisão: correção ou estorno.';
COMMENT ON COLUMN public.cash_movement_revisions.previous IS 'Representação JSON do lançamento imediatamente anterior à revisão.';
COMMENT ON COLUMN public.cash_movement_revisions.created_at IS 'Instante em que a revisão foi gravada.';
COMMENT ON CONSTRAINT cash_movement_revisions_pkey ON public.cash_movement_revisions IS 'Chave primária global do evento de revisão.';
COMMENT ON CONSTRAINT cash_movement_revisions_household_id_movement_id_fkey ON public.cash_movement_revisions IS 'Preserva o vínculo da revisão com lançamento da própria família.';
COMMENT ON CONSTRAINT cash_movement_revisions_household_id_actor_id_fkey ON public.cash_movement_revisions IS 'Preserva o autor por vínculo histórico da mesma família.';
COMMENT ON CONSTRAINT cash_movement_revisions_action_check ON public.cash_movement_revisions IS 'Limita o evento a correção ou estorno.';
COMMENT ON CONSTRAINT cash_movement_revisions_previous_check ON public.cash_movement_revisions IS 'Exige o estado anterior em objeto JSON.';
COMMENT ON INDEX public.cash_movement_revisions_movement_idx IS 'Localiza a trilha cronológica de um lançamento na família.';
COMMENT ON INDEX public.cash_movement_revisions_actor_idx IS 'Apoia a verificação da referência ao autor no histórico familiar.';

COMMENT ON INDEX public.accounts_pkey IS 'Localiza a conta pelo identificador global.';
COMMENT ON INDEX public.accounts_household_id_id_key IS 'Sustenta as referências compostas à conta e a busca por família.';
COMMENT ON INDEX public.categories_pkey IS 'Localiza a categoria pelo identificador global.';
COMMENT ON INDEX public.categories_household_id_id_key IS 'Sustenta a referência composta à categoria.';
COMMENT ON INDEX public.categories_household_id_id_kind_key IS 'Sustenta a referência composta à categoria com validação de tipo.';
COMMENT ON INDEX public.balance_anchors_pkey IS 'Localiza a referência de saldo pelo identificador global.';
COMMENT ON INDEX public.cash_movements_pkey IS 'Localiza o lançamento pelo identificador global.';
COMMENT ON INDEX public.cash_movements_household_id_id_key IS 'Sustenta as referências compostas de transferências e revisões.';
COMMENT ON INDEX public.transfers_pkey IS 'Localiza a operação de transferência pelo identificador global.';
COMMENT ON INDEX public.transfers_household_id_outgoing_id_key IS 'Localiza a transferência pela perna de saída no escopo familiar.';
COMMENT ON INDEX public.transfers_household_id_incoming_id_key IS 'Localiza a transferência pela perna de entrada no escopo familiar.';
COMMENT ON INDEX public.transfers_household_id_fee_id_key IS 'Localiza a transferência pela tarifa no escopo familiar.';
COMMENT ON INDEX public.finance_commands_pkey IS 'Localiza a reserva de idempotência pela família, identidade e chave de comando.';
COMMENT ON INDEX public.cash_movement_revisions_pkey IS 'Localiza o evento de revisão pelo identificador global.';

COMMENT ON FUNCTION public.finance_seed_categories(uuid) IS 'Cria as categorias iniciais de uma família com os privilégios do chamador.';
COMMENT ON FUNCTION public.finance_seed_new_household() IS 'Inclui categorias iniciais na mesma transação que cria a família.';
COMMENT ON TRIGGER finance_seed_new_household ON public.households IS 'Garante catálogo inicial em cada nova família, sem privilégios elevados.';
COMMENT ON FUNCTION public.finance_assert_transfer(public.transfers) IS 'Valida a simetria das pernas em contas distintas e a tarifa separada.';
COMMENT ON FUNCTION public.finance_assert_movement_link(uuid, uuid) IS 'Rejeita perna ou tarifa persistida sem transferência válida na própria família.';
COMMENT ON FUNCTION public.finance_check_movement_link() IS 'Revalida a transferência ao inserir ou atualizar um lançamento vinculado.';
COMMENT ON FUNCTION public.finance_check_transfer_link() IS 'Revalida o novo vínculo e evita que a mudança deixe pernas ou tarifa órfãs.';
COMMENT ON TRIGGER finance_movement_link_check ON public.cash_movements IS 'Valida a integridade da transferência no estado final da transação.';
COMMENT ON TRIGGER finance_transfer_link_check ON public.transfers IS 'Revalida a composição da operação e seus vínculos anteriores quando alterados.';

COMMIT;
