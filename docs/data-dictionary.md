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
