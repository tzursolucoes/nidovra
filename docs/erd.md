# Diagrama do banco de dados

O diagrama representa as tabelas da migration `001_identity.sql` verificadas em PostgreSQL 18. Consulte o [dicionário de dados](data-dictionary.md) para tipos, índices e restrições.

```mermaid
erDiagram
    HOUSEHOLDS ||--|{ MEMBERSHIPS : autoriza
    HOUSEHOLDS ||--o{ INVITATIONS : emite
    MEMBERSHIPS ||--o| HOUSEHOLDS : titulariza

    HOUSEHOLDS {
        uuid id PK
        text name
        text status
        text owner_auth_user_id FK
        boolean owner_is_active_admin FK
        timestamptz created_at
        timestamptz updated_at
    }
    MEMBERSHIPS {
        uuid id PK
        uuid household_id FK
        text auth_user_id
        text role
        text status
        boolean is_active_admin
        timestamptz created_at
        timestamptz updated_at
    }
    INVITATIONS {
        uuid id PK
        uuid household_id FK
        text email
        text token_hash UK
        timestamptz expires_at
        timestamptz consumed_at
        timestamptz created_at
    }
    IDENTITY_IDEMPOTENCY {
        text actor_auth_user_id PK
        text operation PK
        uuid key PK
        text payload_hash
        jsonb result
        timestamptz created_at
    }
```

`households.id` participa também da FK composta do titular. A FK assegura que cada família tenha um titular ativo e administrador dentro de seus próprios vínculos. Um vínculo pode titularizar sua própria família. A validação ocorre no fim da transação por padrão, com `NO ACTION` em atualização e exclusão. As FKs de família em `memberships` e `invitations` usam `RESTRICT` em atualização e exclusão.

Os IDs do provedor de identidade são referências lógicas. Uma identidade pode ter vários vínculos históricos, com no máximo um ativo pelo índice parcial de `001a_identity_single_family.sql`. `identity_idempotency` tem chave independente por ator, operação e UUID do cliente, inclusive para comandos que criam uma família. Nenhuma dessas relações exige alterar objetos do provedor de identidade.

Na listagem, `listar_integrantes_familia` resolve o nome atual por associação lógica opcional entre `memberships.auth_user_id` e `neon_auth."user".id`. O vínculo continua visível quando o nome está indisponível. A função restringe a leitura à família ativa do solicitante.

## Núcleo financeiro

```mermaid
erDiagram
    HOUSEHOLDS ||--o{ ACCOUNTS : possui
    HOUSEHOLDS ||--o{ CATEGORIES : organiza
    ACCOUNTS ||--o{ BALANCE_ANCHORS : referencia
    ACCOUNTS ||--o{ CASH_MOVEMENTS : movimenta
    CATEGORIES o|--o{ CASH_MOVEMENTS : classifica
    CASH_MOVEMENTS ||--o| TRANSFERS : origina
    CASH_MOVEMENTS ||--o| TRANSFERS : destina
    CASH_MOVEMENTS o|--o| TRANSFERS : tarifa
    MEMBERSHIPS ||--o{ FINANCE_COMMANDS : solicita
    MEMBERSHIPS ||--o{ CASH_MOVEMENT_REVISIONS : registra
    CASH_MOVEMENTS ||--o{ CASH_MOVEMENT_REVISIONS : historiza

    ACCOUNTS {
        uuid id PK
        uuid household_id FK
        text kind
        text currency
        timestamptz archived_at
    }
    CATEGORIES {
        uuid id PK
        uuid household_id FK
        text kind
        boolean active
    }
    BALANCE_ANCHORS {
        uuid id PK
        uuid household_id FK
        uuid account_id FK
        date effective_date
        bigint amount_cents
        text source
        text status
    }
    CASH_MOVEMENTS {
        uuid id PK
        uuid household_id FK
        uuid account_id FK
        uuid category_id FK
        text category_kind FK
        date date
        bigint amount_cents
        text direction
        text kind
        text status
        integer version
    }
    TRANSFERS {
        uuid id PK
        uuid household_id FK
        uuid outgoing_id FK
        uuid incoming_id FK
        uuid fee_id FK
    }
    FINANCE_COMMANDS {
        uuid household_id PK, FK
        text actor_id PK, FK
        uuid command_key PK
        text request_hash
        jsonb response
    }
    CASH_MOVEMENT_REVISIONS {
        uuid id PK
        uuid household_id FK
        uuid movement_id FK
        text actor_id FK
        text action
        jsonb previous
    }
```

As FKs de `002_finance.sql` usam `RESTRICT` na atualização e exclusão de chaves. Referências a conta, categoria, lançamento e vínculo histórico incorporam `household_id`. A FK de categoria inclui o tipo derivado do lançamento. Cada transferência tem duas pernas obrigatórias em contas diferentes e pode ter uma tarifa. Os triggers diferidos exigem vínculos completos e efeitos simétricos na mesma transação. A categoria e a tarifa podem estar ausentes de acordo com a natureza do lançamento. O dicionário detalha nulabilidade, índices, funções e restrições de cada tabela.

## Cartões e faturas

```mermaid
erDiagram
    HOUSEHOLDS ||--o{ CARTOES : possui
    ACCOUNTS o|--o{ CARTOES : sugere_pagamento
    CARTOES ||--o{ COMPRAS_CARTAO : registra
    COMPRAS_CARTAO ||--|{ PARCELAS_CARTAO : agenda
    CARTOES ||--o{ FATURAS_CARTAO : organiza
    FATURAS_CARTAO ||--o{ ITENS_FATURA_CARTAO : agrupa
    PARCELAS_CARTAO o|--o| ITENS_FATURA_CARTAO : vincula
    FATURAS_CARTAO ||--o{ LIQUIDACOES_FATURA_CARTAO : recebe
    CASH_MOVEMENTS ||--o| LIQUIDACOES_FATURA_CARTAO : evidencia
    LIQUIDACOES_FATURA_CARTAO ||--o{ ALOCACOES_LIQUIDACAO_CARTAO : financia
    ITENS_FATURA_CARTAO ||--o{ ALOCACOES_LIQUIDACAO_CARTAO : recebe_credito
    ITENS_FATURA_CARTAO ||--o{ REVISOES_ENCARGO_FATURA_CARTAO : conserva_revisoes
    PARCELAS_CARTAO ||--o{ REVISOES_PARCELA_CARTAO : conserva_agenda
    MEMBERSHIPS ||--o{ ALOCACOES_LIQUIDACAO_CARTAO : registra
    MEMBERSHIPS ||--o{ REVISOES_ENCARGO_FATURA_CARTAO : justifica
    MEMBERSHIPS ||--o{ REVISOES_PARCELA_CARTAO : confirma

    CARTOES {
        uuid id PK
        uuid familia_id FK
        text nome
        uuid conta_pagadora_id FK
        smallint dia_fechamento
        smallint dia_vencimento
        bigint limite_centavos
    }
    COMPRAS_CARTAO {
        uuid id PK
        uuid familia_id FK
        uuid cartao_id FK
        text descricao
        date data_compra
        bigint valor_centavos
    }
    PARCELAS_CARTAO {
        uuid id PK
        uuid familia_id FK
        uuid cartao_id FK
        uuid compra_id FK
        integer numero
        date vencimento
        bigint valor_centavos
    }
    FATURAS_CARTAO {
        uuid id PK
        uuid familia_id FK
        uuid cartao_id FK
        date abertura
        date fechamento
        date vencimento
    }
    ITENS_FATURA_CARTAO {
        uuid id PK
        uuid familia_id FK
        uuid cartao_id FK
        uuid fatura_id FK
        uuid parcela_id FK
        text tipo
        bigint valor_centavos
    }
    LIQUIDACOES_FATURA_CARTAO {
        uuid familia_id PK, FK
        uuid fatura_id FK
        uuid movimento_id PK, FK
        bigint valor_centavos
    }
    ALOCACOES_LIQUIDACAO_CARTAO {
        uuid familia_id PK, FK
        uuid id PK
        uuid fatura_id FK
        uuid movimento_id FK
        uuid item_id FK
        bigint valor_centavos
        text registrado_por FK
        timestamptz registrado_em
    }
    REVISOES_ENCARGO_FATURA_CARTAO {
        uuid familia_id PK, FK
        uuid id PK
        uuid fatura_id FK
        uuid item_id FK
        integer versao
        bigint valor_anterior_centavos
        bigint valor_novo_centavos
        text motivo
        text registrado_por FK
        timestamptz registrado_em
    }
    REVISOES_PARCELA_CARTAO {
        uuid familia_id PK, FK
        uuid id PK
        uuid compra_id FK
        uuid parcela_id FK
        text acao
        integer versao
        date vencimento_anterior
        date vencimento_novo
        text motivo
        text referencia_evidencia
        text registrado_por FK
        timestamptz registrado_em
    }
```

`003_cards.sql` usa `RESTRICT` para atualização e exclusão das chaves referenciadas. As relações preservam o escopo familiar, o cartão da compra e da fatura e o valor da parcela vinculada. A compra exige parcelas cuja soma corresponda ao valor contratado na mesma transação. Um movimento de caixa pode evidenciar apenas uma fatura por família e mantém o vínculo após estorno. A conta pagadora sugerida é opcional. Juros e tarifas são itens sem referência a parcela.

`003a_cards_allocations.sql` acrescenta o histórico de alocação de pagamentos e a revisão de encargos. As FKs compostas preservam a família e a fatura, com `RESTRICT` na atualização e na exclusão. A alocação vincula uma evidência ativa a um item e guarda o crédito explícito atribuído a ele. O estorno de caixa retira esse efeito da projeção e preserva os registros. Revisões guardam os valores anterior e novo, a versão, a justificativa e o autor. Elas se aplicam a juros e tarifas de faturas sem pagamentos ativos.

`003b_cards_schedule_revisions.sql` acrescenta o histórico de antecipações e cancelamentos. A referência à parcela inclui família e compra. O vínculo com o autor inclui família e identidade. Cada parcela aceita várias revisões consecutivas até eventual cancelamento. A projeção conserva a data e o valor originais e lê a versão vigente para calcular os compromissos. O vínculo a uma fatura e a alteração da agenda usam a mesma trava familiar.

## Recebimento de documentos

```mermaid
erDiagram
    MEMBERSHIPS ||--o{ DOCUMENTOS_IMPORTACAO : registra
    DOCUMENTOS_IMPORTACAO ||--o| LOTES_IMPORTACAO : origina
    DOCUMENTOS_IMPORTACAO {
        uuid familia_id PK, FK
        uuid id PK
        text sha256
        text nome
        text formato
        integer tamanho_bytes
        uuid chave_objeto
        text registrado_por FK
        timestamptz criado_em
    }
    LOTES_IMPORTACAO {
        uuid familia_id PK, FK
        uuid id PK
        uuid documento_id FK
        text estado
        text registrado_por FK
        timestamptz criado_em
    }
```

`004_imports.sql` preserva o escopo familiar e a proveniência da primeira reserva. A relação de lote é opcional até a confirmação do PUT. O PostgreSQL guarda os metadados. O Garage guarda os bytes privados sob uma chave opaca e única.

```mermaid
erDiagram
    LOTES_IMPORTACAO ||--o{ REVISOES_LOTE_IMPORTACAO : registra
    REVISOES_LOTE_IMPORTACAO ||--o{ LINHAS_LOTE_IMPORTACAO : detalha
    MEMBERSHIPS ||--o{ REVISOES_LOTE_IMPORTACAO : revisa
    ACCOUNTS o|--o{ LINHAS_LOTE_IMPORTACAO : delimita
    CASH_MOVEMENTS o|--o{ LINHAS_LOTE_IMPORTACAO : comprova
    DOCUMENTOS_IMPORTACAO ||--o{ OBJETOS_IMPORTACAO_RETIDOS : aposenta
```

`004a_import_batches.sql` registra trilhas versionadas, decisões por linha e vínculos financeiros no mesmo escopo familiar. `004b_import_reservation_cleanup.sql` relaciona as chaves antigas à reserva original. A manutenção aposenta somente chaves de originais sem lote e mantém histórico das tentativas de remoção.
