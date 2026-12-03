# Dicionário de dados

`packages/db/migrations/001_identity.sql` cria quatro tabelas no schema `public` para FAM-02 a FAM-04. Todos os instantes usam `timestamptz`. Os identificadores externos de identidade são strings opacas do provedor. O Nidovra não define chaves estrangeiras para tabelas gerenciadas pelo Neon Auth.

## `households`

| Coluna | Tipo | Nula | Padrão ou geração | Significado |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | Não | `gen_random_uuid()` | Identificador interno e chave do escopo familiar. |
| `name` | `text` | Não | — | Nome da família para os integrantes autorizados. |
| `status` | `text` | Não | `active` | `active` para ativa e `closed` para encerrada. |
| `owner_auth_user_id` | `text` | Não | — | Identidade externa do titular administrativo. |
| `owner_is_active_admin` | `boolean` | Não | `true`, gerado | Componente técnico da chave estrangeira do titular. |
| `created_at` | `timestamptz` | Não | `now()` | Criação da família. |
| `updated_at` | `timestamptz` | Não | `now()` | Última alteração, mantida pela aplicação. |

- PK `households_pkey` sobre `id`, com índice único associado.
- FK `households_owner_fkey` de `(id, owner_auth_user_id, owner_is_active_admin)` para `memberships(household_id, auth_user_id, is_active_admin)`. Exige exatamente um titular ativo e administrador da própria família. A ação é `NO ACTION` nas atualizações e exclusões. A validação diferida permite criar a família e o vínculo ou transferir a titularidade em uma única transação.
- `households_name_check`, `households_status_check` e `households_owner_auth_user_id_check` exigem nome e titular preenchidos e limitam os estados da família.

## `memberships`

| Coluna | Tipo | Nula | Padrão ou geração | Significado |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | Não | `gen_random_uuid()` | Identificador interno do vínculo. |
| `household_id` | `uuid` | Não | — | Família à qual o vínculo pertence. |
| `auth_user_id` | `text` | Não | — | Identidade externa autorizada pelo vínculo. |
| `role` | `text` | Não | — | `admin` para administrador ou `member` para integrante. |
| `status` | `text` | Não | `active` | `active` para ativo ou `revoked` para revogado. |
| `is_active_admin` | `boolean` | Não | Gerado de `role` e `status` | Verdadeiro apenas para vínculo administrativo vigente. |
| `created_at` | `timestamptz` | Não | `now()` | Criação do vínculo original. |
| `updated_at` | `timestamptz` | Não | `now()` | Última alteração, mantida pela aplicação. |

- PK `memberships_pkey` sobre `id`, com índice único associado.
- FK `memberships_household_fkey` sobre `household_id` para `households.id`, com `ON DELETE RESTRICT` e `ON UPDATE RESTRICT`. Cada família tem um ou mais vínculos e cada vínculo pertence a exatamente uma família.
- Chave única `memberships_household_user_key` sobre `(household_id, auth_user_id)`. A revogação preserva o vínculo e uma reativação atualiza a mesma linha.
- Chave única `memberships_owner_target_key` sobre `(household_id, auth_user_id, is_active_admin)`, alvo da FK do titular.
- Índice parcial `memberships_auth_user_index` em `(auth_user_id, household_id)` para consultar vínculos ativos de uma identidade.
- Índice único parcial `memberships_one_active_per_user_uidx` em `auth_user_id` para linhas com `status = 'active'`. A migration `001a_identity_single_family.sql` garante um vínculo ativo por identidade e conserva os revogados.
- `memberships_auth_user_id_check`, `memberships_role_check` e `memberships_status_check` validam identidade, papel e estado. As operações de leitura e escrita da aplicação devem consultar vínculo e família ativos.
- `listar_integrantes_familia(familia uuid, solicitante text)` retorna ID do vínculo, identidade externa, papel e nome de exibição opcional. A função `STABLE SECURITY DEFINER` revalida no mesmo snapshot a família e o vínculo do solicitante. Consulta apenas `id` e `name` de `neon_auth."user"`, com `search_path` fixo e `EXECUTE` concedido à role da aplicação. Nenhum objeto ou privilégio do provedor é alterado.

## `invitations`

| Coluna | Tipo | Nula | Padrão ou geração | Significado |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | Não | `gen_random_uuid()` | Identificador interno do convite. |
| `household_id` | `uuid` | Não | — | Família para a qual o convite concede vínculo. |
| `email` | `text` | Não | — | E-mail normalizado do destinatário, dado pessoal. |
| `token_hash` | `text` | Não | — | SHA-256 do token, em 64 caracteres hexadecimais minúsculos. A aplicação mantém o token original fora do banco. |
| `expires_at` | `timestamptz` | Não | — | Fim exclusivo da validade. |
| `consumed_at` | `timestamptz` | Sim | — | Aceitação do convite. |
| `created_at` | `timestamptz` | Não | `now()` | Emissão do convite. |

- PK `invitations_pkey` sobre `id`, com índice único associado.
- FK `invitations_household_fkey` sobre `household_id` para `households.id`, com `ON DELETE RESTRICT` e `ON UPDATE RESTRICT`. Cada família tem zero ou mais convites.
- Chave única `invitations_token_hash_key` sobre `token_hash`, utilizada na busca de convites.
- Índice `invitations_household_expiration_index` em `(household_id, expires_at)` para buscas por prazo dentro da família.
- `invitations_email_check`, `invitations_token_hash_check`, `invitations_expiry_check` e `invitations_consumed_at_check` validam representação, validade e instante de consumo.
- A aceitação usa atualização condicional por hash, e-mail verificado, validade e `consumed_at IS NULL`. O consumo e o vínculo ocorrem na mesma transação.

## `identity_idempotency`

| Coluna | Tipo | Nula | Padrão ou geração | Significado |
| --- | --- | --- | --- | --- |
| `actor_auth_user_id` | `text` | Não | — | Identidade autenticada que solicitou a operação. |
| `operation` | `text` | Não | — | Identificador estável do comando. |
| `key` | `uuid` | Não | — | Chave de idempotência fornecida pelo cliente. |
| `payload_hash` | `text` | Não | — | SHA-256 em hexadecimal minúsculo do payload canônico. |
| `result` | `jsonb` | Sim | — | Objeto sanitizado, preenchido na mesma transação que grava o resultado. |
| `created_at` | `timestamptz` | Não | `now()` | Reserva da chave. |

- PK composta `identity_idempotency_pkey` sobre `(actor_auth_user_id, operation, key)`, com índice único associado. O escopo por ator e operação também cobre comandos que criam uma família.
- `identity_idempotency_actor_check`, `identity_idempotency_operation_check`, `identity_idempotency_hash_check` e `identity_idempotency_result_check` validam chaves, hash e forma do resultado. O código da aplicação deve persistir somente os dados necessários à repetição do comando, sem tokens ou senhas.

## Núcleo financeiro

A migration `002_finance.sql` cria as tabelas de MOV-01 a MOV-04 no schema `public`. Dinheiro usa `bigint` em centavos de real. As datas de negócio são finitas e usam `date`. Instantes usam `timestamptz` e o padrão `now()` quando indicado. Todas as FKs a seguir usam `ON DELETE RESTRICT` e `ON UPDATE RESTRICT` para preservar o histórico. PKs e chaves únicas são sustentadas por índices B-tree, com comentários no catálogo.

### `accounts`

| Coluna | Tipo | Nula | Padrão | Significado |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | Não | `gen_random_uuid()` | Identificador da conta. |
| `household_id` | `uuid` | Não | — | Família proprietária. |
| `name` | `text` | Não | — | Nome da conta. |
| `institution` | `text` | Sim | — | Instituição informativa, sem dados de autenticação. |
| `kind` | `text` | Não | — | `bank` para bancária, `cash` para espécie e `other` para demais contas. |
| `currency` | `text` | Não | `BRL` | Moeda única dos lançamentos. |
| `archived_at` | `timestamptz` | Sim | — | Instante de arquivamento, nulo enquanto ativa. |
| `created_at` | `timestamptz` | Não | `now()` | Cadastro da conta. |

A PK é `id` e a chave única `(household_id, id)` sustenta as FKs compostas. Cada conta referencia uma família e cada família tem zero ou mais contas. Os campos de nome e instituição, quando informados, têm de 1 a 120 caracteres após aparar espaços. Restrições de tipo e moeda impedem tipos ou moedas fora do catálogo.

### `categories`

| Coluna | Tipo | Nula | Padrão | Significado |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | Não | `gen_random_uuid()` | Identificador da categoria. |
| `household_id` | `uuid` | Não | — | Família proprietária do catálogo. |
| `name` | `text` | Não | — | Nome de 1 a 120 caracteres após aparar espaços. |
| `kind` | `text` | Não | — | `income` para receitas ou `expense` para despesas. |
| `active` | `boolean` | Não | `true` | Disponível para novas classificações. |
| `created_at` | `timestamptz` | Não | `now()` | Cadastro da categoria. |

A PK é `id`. As chaves únicas `(household_id, id)` e `(household_id, id, kind)` permitem referenciar a categoria dentro da sua família e verificar o tipo do fluxo. Cada categoria pertence a uma família. O índice único `categories_household_kind_name_uidx` usa `(household_id, kind, lower(btrim(name)))`, inclusive para categorias inativas. A migration semeia o catálogo das famílias existentes. O trigger `finance_seed_new_household` faz a mesma operação ao criar família, por meio de `finance_seed_categories(uuid)`. Ambas as funções usam os privilégios do chamador.

### `balance_anchors`

| Coluna | Tipo | Nula | Padrão | Significado |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | Não | `gen_random_uuid()` | Identificador da referência de saldo. |
| `household_id` | `uuid` | Não | — | Família da conta. |
| `account_id` | `uuid` | Não | — | Conta familiar de referência. |
| `effective_date` | `date` | Não | — | Dia do saldo informado. |
| `amount_cents` | `bigint` | Não | — | Saldo exato, inclusive zero ou negativo. |
| `source` | `text` | Não | — | `opening` para abertura ou `statement` para extrato. |
| `status` | `text` | Não | — | `confirmed` para confirmada ou `pending` para pendência. |
| `created_at` | `timestamptz` | Não | `now()` | Registro da referência. |
| `confirmed_at` | `timestamptz` | Sim | — | Confirmação, exigida somente no estado `confirmed`. |

A PK é `id`. A FK composta `(household_id, account_id)` aponta para `accounts(household_id, id)`. Uma conta pode ter várias referências, com apenas uma abertura e apenas uma referência confirmada por data. `balance_anchors_account_idx` localiza as referências da conta. `balance_anchors_confirmed_date_uidx` e `balance_anchors_opening_uidx` impõem as respectivas unicidades com predicados de status e origem. A abertura deve ser confirmada. Referências pendentes ficam fora do saldo efetivo.

### `cash_movements`

| Coluna | Tipo | Nula | Padrão ou geração | Significado |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | Não | `gen_random_uuid()` | Identificador do lançamento. |
| `household_id` | `uuid` | Não | — | Família do lançamento. |
| `account_id` | `uuid` | Não | — | Conta que recebe o efeito de caixa. |
| `category_id` | `uuid` | Sim | — | Categoria familiar compatível com a natureza do fluxo. |
| `direction` | `text` | Não | — | `in` para entrada ou `out` para saída. |
| `amount_cents` | `bigint` | Não | — | Magnitude positiva em centavos. |
| `date` | `date` | Não | — | Dia de negócio. |
| `kind` | `text` | Não | — | `income`, `expense`, `adjustment`, `transfer` ou `fee`. |
| `category_kind` | `text` | Não | Gerado de `kind` | Tipo exigido da categoria. `fee` utiliza `expense`. |
| `status` | `text` | Não | `posted` | `posted` para efetivo ou `reversed` para estornado. |
| `description` | `text` | Não | — | Descrição ou justificativa do ajuste, de 1 a 240 caracteres após aparar espaços. |
| `note` | `text` | Sim | — | Observação de até 1.000 caracteres. |
| `source` | `text` | Não | `manual` | Origem dos lançamentos do estágio atual. |
| `version` | `integer` | Não | `1` | Versão positiva para controle concorrente. |
| `created_at` | `timestamptz` | Não | `now()` | Registro do lançamento. |
| `updated_at` | `timestamptz` | Não | `now()` | Última alteração, mantida pela aplicação. |
| `reversed_at` | `timestamptz` | Sim | — | Instante exigido somente no estado estornado. |

A PK é `id` e a chave única `(household_id, id)` permite referenciar o lançamento no seu escopo. As FKs exigem uma conta da própria família e, quando houver categoria, verificam `(household_id, category_id, category_kind)` contra `categories(household_id, id, kind)`. Uma conta ou categoria pode aparecer em vários movimentos. Receitas são entradas, despesas e tarifas são saídas, e ajustes ou transferências não admitem categoria. Os índices `cash_movements_household_date_idx`, `cash_movements_account_date_idx` e `cash_movements_category_date_idx` ordenam os respectivos extratos por `date DESC, id DESC`, com o último restrito a linhas categorizadas. A aplicação filtra por estado e usa a versão esperada ao corrigir ou estornar.

### `transfers`

| Coluna | Tipo | Nula | Padrão | Significado |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | Não | `gen_random_uuid()` | Identificador da transferência. |
| `household_id` | `uuid` | Não | — | Família compartilhada pelas duas contas. |
| `outgoing_id` | `uuid` | Não | — | Perna de saída da conta de origem. |
| `incoming_id` | `uuid` | Não | — | Perna de entrada na conta de destino. |
| `fee_id` | `uuid` | Sim | — | Tarifa separada debitada na conta de origem. |
| `created_at` | `timestamptz` | Não | `now()` | Registro da operação. |

A PK é `id`. Cada perna, e a tarifa quando informada, referencia um movimento por FK composta `(household_id, identificador_da_perna)` e tem chave única nesse mesmo escopo. As três referências são distintas. Os triggers diferidos `finance_movement_link_check` e `finance_transfer_link_check` verificam os vínculos no estado final da transação. As funções `finance_assert_transfer` e `finance_assert_movement_link` exigem valor, data e estado coincidentes nas duas pernas, contas distintas, sentidos opostos e tarifa da conta de origem na mesma data e estado. O estorno muda todas as linhas efetivas juntas. O estado da transferência acompanha os seus lançamentos.

### `finance_commands`

| Coluna | Tipo | Nula | Padrão | Significado |
| --- | --- | --- | --- | --- |
| `household_id` | `uuid` | Não | — | Família do comando. |
| `actor_id` | `text` | Não | — | Identidade externa do autor. |
| `command_key` | `uuid` | Não | — | Chave de idempotência do cliente. |
| `operation` | `text` | Não | — | Operação de 1 a 120 caracteres após aparar espaços. |
| `request_hash` | `text` | Não | — | SHA-256 hexadecimal minúsculo do comando canônico. |
| `response` | `jsonb` | Sim | — | Objeto privado necessário para repetir a resposta. Nulo durante a reserva. |
| `created_at` | `timestamptz` | Não | `now()` | Reserva da chave. |

A PK `(household_id, actor_id, command_key)` serializa reenvios. A FK de `(household_id, actor_id)` referencia `memberships(household_id, auth_user_id)`, preservando vários comandos por vínculo histórico. A aplicação verifica vínculo ativo antes de operar e grava o resultado na mesma transação dos fatos do comando.

### `cash_movement_revisions`

| Coluna | Tipo | Nula | Padrão | Significado |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | Não | `gen_random_uuid()` | Identificador do evento. |
| `household_id` | `uuid` | Não | — | Família do lançamento e do autor. |
| `movement_id` | `uuid` | Não | — | Lançamento revisado. |
| `actor_id` | `text` | Não | — | Identidade externa do autor. |
| `action` | `text` | Não | — | `correct` para correção ou `reverse` para estorno. |
| `previous` | `jsonb` | Não | — | Objeto com o estado anterior do lançamento. |
| `created_at` | `timestamptz` | Não | `now()` | Registro da revisão. |

A PK é `id`. As FKs de lançamento e autor são compostas por família, com zero ou mais revisões por lançamento ou vínculo histórico. `cash_movement_revisions_movement_idx` organiza a trilha por família, lançamento, data e identificador. `cash_movement_revisions_actor_idx` apoia a verificação referencial de ator.

A migration conserva os grants de identidade. Quando a role `nidovra_app` existe, recebe leitura e inserção nas tabelas financeiras, alteração só nas colunas necessárias e execução das funções do módulo. O histórico de revisões é apenas inserível pela role de aplicação. Os testes de catálogo usam PostgreSQL isolado para provar restrições, comentários e permissões, com `finance-schema.sql` incluído em `run-schema.sh`.

## Cartões e faturas · `003_cards.sql`

Todas as FKs próprias usam `RESTRICT` para atualização e exclusão da chave referenciada. As FKs de escopo incluem a família e as referências entre compra, parcela e fatura também preservam o cartão. As tabelas operacionais são somente para inserção e consulta pela role `nidovra_app`, quando provisionada. Os UUIDs das PKs simples têm padrão `gen_random_uuid()`. As demais colunas não têm valor padrão.

### `cartoes`

| Coluna | Tipo | Nula | Significado |
| --- | --- | --- | --- |
| `id` | `uuid` | Não | Identificador interno e PK. |
| `familia_id` | `uuid` | Não | Titular. FK para `households(id)`. |
| `nome` | `text` | Não | Nome de 1 a 120 caracteres após aparar espaços. |
| `conta_pagadora_id` | `uuid` | Sim | Conta sugerida. FK composta com a família para `accounts(household_id, id)`. |
| `dia_fechamento` | `smallint` | Não | Dia habitual de fechamento, de 1 a 31. |
| `dia_vencimento` | `smallint` | Não | Dia habitual de vencimento, de 1 a 31. |
| `limite_centavos` | `bigint` | Sim | Limite informado, não negativo quando conhecido. |

A chave única `(familia_id, id)` permite o vínculo ao cartão da própria família. Uma família ou conta pagadora pode estar associada a vários cartões. `cartoes_conta_pagadora_idx` indexa a referência quando preenchida.

### `compras_cartao`

| Coluna | Tipo | Nula | Significado |
| --- | --- | --- | --- |
| `id` | `uuid` | Não | Identificador interno e PK. |
| `familia_id` | `uuid` | Não | Titular do cartão e da compra. |
| `cartao_id` | `uuid` | Não | Cartão da compra. FK com a família para `cartoes(familia_id, id)`. |
| `descricao` | `text` | Não | Descrição de 1 a 240 caracteres após aparar espaços. |
| `data_compra` | `date` | Não | Data civil informada e finita. |
| `valor_centavos` | `bigint` | Não | Valor contratado positivo em centavos. |

Um cartão pode ter várias compras. `(familia_id, cartao_id, id)` identifica a compra no escopo de suas parcelas. A compra e a soma da agenda devem corresponder ao final da transação. Os triggers diferidos `compras_cartao_agenda_check` e `parcelas_cartao_agenda_check` executam `cartoes_validar_agenda()` para verificar essa igualdade.

### `parcelas_cartao`

| Coluna | Tipo | Nula | Significado |
| --- | --- | --- | --- |
| `id` | `uuid` | Não | Identificador interno e PK. |
| `familia_id` | `uuid` | Não | Titular da compra. |
| `cartao_id` | `uuid` | Não | Cartão da compra. |
| `compra_id` | `uuid` | Não | Compra. FK com família e cartão para `compras_cartao(familia_id, cartao_id, id)`. |
| `numero` | `integer` | Não | Posição positiva na agenda. |
| `vencimento` | `date` | Não | Vencimento informado e finito. |
| `valor_centavos` | `bigint` | Não | Valor positivo em centavos. |

Uma compra pode ter várias parcelas. A chave única `(familia_id, compra_id, numero)` protege cada posição e apoia a consulta da agenda. A chave `(familia_id, cartao_id, id, valor_centavos)` preserva o valor original na referência do item de fatura.

### `faturas_cartao`

| Coluna | Tipo | Nula | Significado |
| --- | --- | --- | --- |
| `id` | `uuid` | Não | Identificador interno e PK. |
| `familia_id` | `uuid` | Não | Titular do cartão. |
| `cartao_id` | `uuid` | Não | Cartão da fatura. FK com a família para `cartoes(familia_id, id)`. |
| `abertura` | `date` | Não | Primeiro dia do ciclo, inclusivo. |
| `fechamento` | `date` | Não | Último dia do ciclo, inclusivo. |
| `vencimento` | `date` | Não | Data informada para pagamento. |

Um cartão pode ter vários ciclos, com datas finitas e `abertura <= fechamento <= vencimento`. O trigger `faturas_cartao_validar_insert` rejeita sobreposição de ciclos do mesmo cartão. O índice `faturas_cartao_janela_idx` apoia a busca das janelas. As chaves únicas `(familia_id, id)` e `(familia_id, cartao_id, id)` permitem relacionar evidências e itens.

### `itens_fatura_cartao`

| Coluna | Tipo | Nula | Significado |
| --- | --- | --- | --- |
| `id` | `uuid` | Não | Identificador interno e PK. |
| `familia_id` | `uuid` | Não | Titular da fatura e da parcela, se houver. |
| `cartao_id` | `uuid` | Não | Cartão comum à fatura e à parcela, se houver. |
| `fatura_id` | `uuid` | Não | Fatura. FK com família e cartão para `faturas_cartao(familia_id, cartao_id, id)`. |
| `parcela_id` | `uuid` | Sim | Parcela. FK com família, cartão e valor para `parcelas_cartao(familia_id, cartao_id, id, valor_centavos)`. |
| `tipo` | `text` | Não | `parcela`, `juros` ou `tarifa`. Exige parcela somente no primeiro caso. |
| `valor_centavos` | `bigint` | Não | Valor positivo em centavos. |

Uma fatura agrupa vários itens. Cada parcela pode integrar um único item, pela chave única `(familia_id, parcela_id)`. Juros e tarifas podem ocorrer em vários itens. `itens_fatura_cartao_fatura_idx` apoia a leitura e a soma por fatura. `itens_fatura_cartao_validar_insert` protege o conjunto de obrigações após o primeiro pagamento vinculado, inclusive quando a evidência foi estornada.

### `liquidacoes_fatura_cartao`

| Coluna | Tipo | Nula | Significado |
| --- | --- | --- | --- |
| `familia_id` | `uuid` | Não | Titular da fatura e do movimento, parte da PK. |
| `fatura_id` | `uuid` | Não | Fatura. FK com a família para `faturas_cartao(familia_id, id)`. |
| `movimento_id` | `uuid` | Não | Evidência de caixa, parte da PK. FK com a família para `cash_movements(household_id, id)`. |
| `valor_centavos` | `bigint` | Não | Valor positivo em centavos que coincide com a evidência. |

A PK `(familia_id, movimento_id)` garante no máximo um vínculo por movimento, inclusive entre faturas. Uma fatura pode receber várias evidências. `liquidacoes_fatura_cartao_fatura_idx` apoia a consulta da soma por fatura. O trigger `liquidacoes_fatura_cartao_validar_insert` exige saída efetivada de despesa pelo mesmo valor e impede exceder o total da fatura. O trigger `cash_movements_proteger_evidencia_cartao` conserva os dados econômicos e impede reativar uma evidência estornada. O status efetivo é lido do movimento original.

Os triggers de inserção de fatura, item e liquidação usam `cartoes_validar_fatura()` e a mesma trava de família dos comandos de caixa. `cartoes_proteger_evidencia()` protege atualizações de campos econômicos do movimento vinculado. As funções executam com privilégios do chamador e com `search_path` fixado. O teste `cards-schema.sql` valida essas restrições e o catálogo no PostgreSQL isolado.

## Alocações e revisões de cartões · `003a_cards_allocations.sql`

As duas tabelas têm PK composta `(familia_id, id)`, sem geração automática para `id`. O chamador informa a chave de idempotência. Toda FK usa `RESTRICT` em atualizações ou exclusões das chaves referenciadas. A role `nidovra_app`, quando provisionada, pode consultar e inserir os registros históricos.

### `alocacoes_liquidacao_cartao`

| Coluna | Tipo | Nula | Significado |
| --- | --- | --- | --- |
| `familia_id` | `uuid` | Não | Escopo de todas as referências, parte da PK. |
| `id` | `uuid` | Não | Identificador idempotente e parte da PK. |
| `fatura_id` | `uuid` | Não | Fatura comum ao pagamento e ao item. |
| `movimento_id` | `uuid` | Não | Evidência. FK com família e fatura para `liquidacoes_fatura_cartao(familia_id, fatura_id, movimento_id)`. |
| `item_id` | `uuid` | Não | Obrigação. FK com família e fatura para `itens_fatura_cartao(familia_id, fatura_id, id)`. |
| `valor_centavos` | `bigint` | Não | Quantia positiva classificada no item. |
| `registrado_por` | `text` | Não | Autor. FK com a família para `memberships(household_id, auth_user_id)`. |
| `registrado_em` | `timestamptz` | Não | Instante de registro, com padrão `now()`. |

Um pagamento e um item podem ter várias alocações. As chaves únicas adicionais nas tabelas de itens e liquidações asseguram que cada alocação liga referências da mesma fatura. Os índices `alocacoes_liquidacao_cartao_pagamento_idx`, `alocacoes_liquidacao_cartao_item_idx` e `alocacoes_liquidacao_cartao_autor_idx` apoiam os totais e as referências. A alocação exige um pagamento efetivado. A soma por pagamento não pode superar seu valor e a soma ativa por item não pode superar o valor vigente da obrigação. O estorno elimina o efeito das alocações do pagamento da projeção e mantém seu histórico.

### `revisoes_encargo_fatura_cartao`

| Coluna | Tipo | Nula | Significado |
| --- | --- | --- | --- |
| `familia_id` | `uuid` | Não | Escopo do encargo e do autor, parte da PK. |
| `id` | `uuid` | Não | Identificador idempotente e parte da PK. |
| `fatura_id` | `uuid` | Não | Fatura que contém o encargo. |
| `item_id` | `uuid` | Não | Encargo original. FK com família e fatura para `itens_fatura_cartao(familia_id, fatura_id, id)`. |
| `versao` | `integer` | Não | Posição consecutiva na revisão do encargo, a partir de um. |
| `valor_anterior_centavos` | `bigint` | Não | Valor vigente positivo antes da revisão. |
| `valor_novo_centavos` | `bigint` | Não | Valor vigente positivo e diferente do anterior. |
| `motivo` | `text` | Não | Justificativa entre um e 300 caracteres após aparar espaços. |
| `registrado_por` | `text` | Não | Autor. FK com a família para `memberships(household_id, auth_user_id)`. |
| `registrado_em` | `timestamptz` | Não | Instante de registro, com padrão `now()`. |

Um item de juros ou tarifa pode ter várias revisões. A chave única `(familia_id, item_id, versao)` protege a sequência e apoia a leitura de `cartoes_valor_item_vigente()`. O índice `revisoes_encargo_fatura_cartao_autor_idx` apoia a FK do autor. A revisão exige valor anterior e versão correspondentes ao histórico e fatura sem pagamentos ativos. As parcelas conservam seu vínculo com a agenda da compra. A liquidação soma o valor vigente dos itens com base na última revisão.

Os triggers de inserção das duas tabelas executam `cartoes_validar_alteracao_liquidacao()`. A função exige vínculo ativo do autor e usa a mesma trava de família dos comandos de caixa. A role de aplicação tem execução nas duas funções novas, que usam privilégios do chamador e `search_path` fixado. O teste `cards-allocations-schema.sql` verifica comentários, privilégios e invariantes em PostgreSQL isolado.

## Revisões da agenda de cartões · `003b_cards_schedule_revisions.sql`

### `revisoes_parcela_cartao`

| Coluna | Tipo | Nula | Significado |
| --- | --- | --- | --- |
| `familia_id` | `uuid` | Não | Escopo de todas as referências e parte da PK. |
| `id` | `uuid` | Não | Identificador da revisão e parte da PK. |
| `compra_id` | `uuid` | Não | Compra original no escopo da FK para a parcela. |
| `parcela_id` | `uuid` | Não | Parcela original. FK com família e compra para `parcelas_cartao`. |
| `acao` | `text` | Não | Valores SQL `antecipacao` e `cancelamento`. |
| `versao` | `integer` | Não | Versão consecutiva da revisão, a partir de um. A agenda original tem versão zero. |
| `vencimento_anterior` | `date` | Não | Vencimento vigente antes da revisão. |
| `vencimento_novo` | `date` | Sim | Vencimento anterior ao vigente na antecipação. Nulo no cancelamento. |
| `motivo` | `text` | Não | Justificativa da alteração entre um e 300 caracteres. |
| `referencia_evidencia` | `text` | Não | Referência entre um e 300 caracteres para localizar a evidência da alteração. |
| `registrado_por` | `text` | Não | Autor da revisão. FK com família para `memberships(household_id, auth_user_id)`. |
| `registrado_em` | `timestamptz` | Não | Instante de registro da operação. |

As FKs preservam as referências com `RESTRICT` em atualização e exclusão. O PostgreSQL verifica o vínculo ativo do autor, a ordem das versões e a consistência do vencimento anterior. A revisão e o vínculo de parcela a fatura exigem `READ COMMITTED` e compartilham a trava familiar. Assim, uma transação que aguardou a trava consulta o estado já confirmado pela anterior. Parcelas faturadas ficam protegidas de qualquer alteração e parcelas canceladas não podem ser faturadas. A role `nidovra_app` lê e insere novas revisões. A agenda original permanece disponível para auditoria.

A PK é `(familia_id, id)`. O ID tem padrão `gen_random_uuid()` e `registrado_em` tem padrão `now()`. A FK `revisoes_parcela_cartao_parcela_fk` usa `(familia_id, compra_id, parcela_id)` e referencia a chave `parcelas_cartao_familia_compra_id_key`. A chave `revisoes_parcela_cartao_familia_parcela_versao_key` garante uma revisão por versão de cada parcela e apoia a leitura da versão vigente. O índice `revisoes_parcela_cartao_autor_idx` apoia a FK do autor. O trigger `revisoes_parcela_cartao_validar_insert` chama `cartoes_validar_revisao_parcela()`. O trigger `itens_fatura_cartao_proteger_parcela_cancelada` chama `cartoes_proteger_vinculo_parcela_cancelada()`. As funções usam privilégios do chamador e `search_path` fixado.

O teste `cards-schedule-schema.sql` verifica o catálogo e as invariantes no PostgreSQL isolado.

## Recebimento de documentos · `004_imports.sql`

### `documentos_importacao`

| Coluna | Tipo | Nula | Significado |
| --- | --- | --- | --- |
| `familia_id` | `uuid` | Não | Família proprietária e parte da PK. |
| `id` | `uuid` | Não | Identificador público opaco e parte da PK. Padrão `gen_random_uuid()`. |
| `sha256` | `text` | Não | Hash em 64 caracteres hexadecimais minúsculos. |
| `nome` | `text` | Não | Nome original de exibição limitado a 255 caracteres no banco. |
| `formato` | `text` | Não | `ofx`, `csv`, `pdf` ou `fiscal_xml`. |
| `tamanho_bytes` | `integer` | Não | Tamanho entre 1 byte e 20 MiB. |
| `chave_objeto` | `uuid` | Não | UUID aleatório usado como parte da chave privada. Padrão `gen_random_uuid()`. |
| `registrado_por` | `text` | Não | Autor da reserva. FK composta com a família para `memberships`. |
| `criado_em` | `timestamptz` | Não | Instante da reserva, com padrão `now()`. |

A PK é `(familia_id,id)`. A chave única `(familia_id,sha256)` protege a reserva idempotente. `chave_objeto` é única entre reservas. `(familia_id,id,registrado_por)` sustenta a referência de proveniência do lote. `documentos_importacao_autor_idx` apoia a FK para o integrante autor.

### `lotes_importacao`

| Coluna | Tipo | Nula | Significado |
| --- | --- | --- | --- |
| `familia_id` | `uuid` | Não | Mesma família do documento original e parte da PK. |
| `id` | `uuid` | Não | Identificador do lote e parte da PK. Padrão `gen_random_uuid()`. |
| `documento_id` | `uuid` | Não | Documento que originou o lote. |
| `estado` | `text` | Não | `uploaded` neste estágio. |
| `registrado_por` | `text` | Não | Mesmo autor da reserva. |
| `criado_em` | `timestamptz` | Não | Instante da confirmação do armazenamento, com padrão `now()`. |

A PK é `(familia_id,id)`. A FK `(familia_id,documento_id,registrado_por)` preserva escopo e autoria. A chave única `(familia_id,documento_id)` permite no máximo um lote por documento. As FKs usam `RESTRICT` em atualização e exclusão. A role `nidovra_app` pode ler e inserir. A presença do lote diferencia uma reserva pendente de um original já disponível para download.

### Revisões e linhas do lote · `004a_import_batches.sql`

O lote ganha `versao integer NOT NULL DEFAULT 0`. O estado passa a aceitar `uploaded`, `preview`, `review`, `confirmed`, `reversed` ou `failed`. O trigger `lotes_importacao_avanco_check` exige uma revisão a cada avanço após o recebimento. A origem inicial fica na linha do lote.

| Coluna de `revisoes_lote_importacao` | Tipo | Nula | Significado |
| --- | --- | --- | --- |
| `familia_id` | `uuid` | Não | Família e parte da PK. |
| `lote_id` | `uuid` | Não | Lote de origem e parte da PK. |
| `versao` | `integer` | Não | Versão positiva e parte da PK. |
| `estado` | `text` | Não | Estado registrado na revisão. |
| `fonte` | `text` | Não | Identificador do adaptador, até 80 caracteres. |
| `acao` | `text` | Não | Preparação, revisão, confirmação ou reversão. |
| `motivo` | `text` | Sim | Justificativa, obrigatória na reversão e limitada a 500 caracteres. |
| `registrado_por` | `text` | Não | Autor com vínculo familiar preservado por FK. |
| `criado_em` | `timestamptz` | Não | Instante auditado, com padrão `now()`. |

| Coluna de `linhas_lote_importacao` | Tipo | Nula | Significado |
| --- | --- | --- | --- |
| `familia_id` | `uuid` | Não | Família e parte da PK. |
| `lote_id` | `uuid` | Não | Lote e parte da PK. |
| `versao` | `integer` | Não | Versão da revisão e parte da PK. |
| `posicao` | `integer` | Não | Posição da linha na origem e parte da PK. |
| `classificacao` | `text` | Não | `new`, `linked`, `duplicate`, `pending` ou `rejected`. |
| `conta_id` | `uuid` | Sim | Conta do movimento normalizado. |
| `movimento` | `jsonb` | Sim | Proposta de caixa normalizada. Pode estar ausente em uma linha rejeitada. |
| `identificador_externo` | `text` | Sim | Identidade forte da origem, até 160 caracteres. |
| `motivo` | `text` | Sim | Justificativa da classificação, até 500 caracteres. |
| `movimento_id` | `uuid` | Sim | Registro criado, vinculado ou identificado como duplicado. |
| `versao_movimento` | `integer` | Sim | Versão da evidência financeira quando vinculada. |
| `revisado` | `boolean` | Não | Indica decisão explícita, com padrão `false`. |

As FKs compostas preservam a mesma família no lote, autor, conta e movimento. As referências usam `RESTRICT` em alteração e exclusão. Os índices apoiam a consulta de autoria e os vínculos por conta, identificador externo e movimento. Revisões e linhas são registradas por inserção. A role de runtime pode atualizar estado e versão do lote. O PostgreSQL serializa confirmação e reversão pela trava familiar usada por Movimentações.

### Limpeza de reservas · `004b_import_reservation_cleanup.sql`

`documentos_importacao.ultimo_envio_em` é `timestamptz`, com padrão `now()`. A API renova o instante antes de tentar um PUT pendente. A rotação administrativa substitui a chave após 24 horas sem tentativa e sem lote. O instante da nova chave começa nulo e recebe uma data quando a chave é utilizada.

| Coluna de `objetos_importacao_retidos` | Tipo | Significado |
| --- | --- | --- |
| `familia_id` | `uuid` | Família proprietária do documento. |
| `documento_id` | `uuid` | Documento de origem. A FK conjunta com a família usa `RESTRICT`. |
| `chave_objeto` | `uuid` | Chave antiga, única e PK da fila. |
| `retirado_em` | `timestamptz` | Instante da troca da chave ativa, com padrão `now()`. |
| `ultima_tentativa_em` | `timestamptz` | Instante reservado para a última tentativa, nulo antes da primeira. |
| `limpo_em` | `timestamptz` | Última remoção confirmada, nula até confirmação. |

Os índices por família e tentativa atendem à fila, e as chaves antigas permanecem rastreáveis. A mudança de chave e a criação da entrada acontecem na mesma transação. O descarte é externo e pode ser repetido sem alterar o documento atual. Os comentários da migration detalham os índices, tempos e privilégios.
