# Movimentações

O módulo executa operações de caixa da família. Registra contas e categorias, receitas, despesas, ajustes justificados, transferências, estornos e referências de saldo. A fonte atual são comandos manuais. Importações, cartões, compromissos futuros e exportação de relatórios pertencem às etapas correspondentes do plano.

## Contrato e autorização

As rotas usam o prefixo `/api/v1` e exigem sessão verificada e o cabeçalho `X-Household-Id` com UUID de família. A API valida o vínculo ativo antes de acessar o repositório. O repositório confirma novamente o vínculo na transação e usa o mesmo bloqueio de família que as mutações de identidade. Administradores e integrantes ativos podem consultar e registrar dados financeiros.

Escritas aceitam JSON de até 8 KiB, origem autorizada e `Idempotency-Key` UUID. Repetir a mesma chave e os mesmos dados devolve o resultado anterior. Uma chave já usada com operação ou dados diferentes retorna `409`. Respostas privadas usam `Cache-Control: no-store`. Falhas retornam `{ code, message, requestId }`, com `401` para ausência de sessão, `403` para origem ou verificação de e-mail, `404` para recurso fora do escopo, `409` para conflito e `422` para entrada inválida.

Valores em `amountCents` são strings decimais de centavos. Saldos e totais também voltam como strings e podem exceder o intervalo do BIGINT individual. Datas efetivas usam `AAAA-MM-DD` até o dia de negócio em São Paulo.

| Rota | Entrada ou filtros | Resultado |
| --- | --- | --- |
| `GET /accounts` | Família selecionada | `{ accounts }` com `balanceCents`, `anchorDate` e `coverage`. Saldo indisponível é `null`. |
| `POST /accounts` | `name`, `kind` (`bank`, `cash`, `other`), `institution` opcional e `opening: { date, amountCents }` opcional | `201` com `{ id }`. A única moeda é BRL. |
| `PATCH /accounts/:id` | `{ archived: boolean }` | `200`. Arquivar mantém os lançamentos e impede novos registros na conta. |
| `POST /accounts/:id/anchors` | `{ date, amountCents }`. Confirmação explícita usa `confirm: true` e `reviewedCents` igual ao saldo apresentado, inclusive `null`. | `200` com `{ id, status, expectedCents }`. Se a projeção mudou, a API retorna `409` para nova revisão. |
| `GET /categories` | Família selecionada | `{ categories }` com as opções padrão editáveis e as adicionais. |
| `POST /categories` | `{ name, kind }`, com `income` ou `expense` | `201` com `{ id }`. |
| `PATCH /categories/:id` | `name`, `active` ou ambos | `200`. Desativar mantém o histórico. |
| `GET /movements` | `from`, `to`, `accountId`, `categoryId`, `status`, `q` e `cursor` opcionais | `{ movements, nextCursor, totals }`. Até 50 itens por página, na ordem decrescente de data e ID. Os totais abrangem o filtro completo. Uma saída vinculada a fatura mantém o mesmo movimento e inclui `cardInvoiceId` e a classificação `cardPayment` quando ativa. |
| `POST /movements` | `accountId`, `categoryId` opcional, `direction`, `kind`, `amountCents`, `date`, `description` e `note` | `201` com `{ id, version }`. Ajuste exige justificativa em `note`. |
| `PATCH /movements/:id` | Campos do lançamento e `version` | `200` com a nova versão. Operações de transferência são corrigidas por estorno seguido de novo registro. |
| `POST /movements/:id/reverse` | `{ version, reason }` | `200` com a nova versão. Uma perna ou tarifa estorna o conjunto vinculado. |
| `POST /transfers` | `fromAccountId`, `toAccountId`, `date`, `amountCents`, `description` e `fee: { amountCents, categoryId? }` opcional | `201` com `{ id }`. |

## Regras e persistência

- MOV-01/02. As contas e categorias são vinculadas à família. Um saldo inicial é uma referência, com valor no encerramento da data. Ajustes pedem justificativa. Lançamentos previstos ficam fora do caixa efetivo.
- MOV-03 e AC-03. A transferência registra saída e entrada de igual valor em contas distintas na mesma transação. A tarifa opcional é uma despesa separada. O estorno abrange as duas pernas e a tarifa vinculada. Correções e estornos exigem a versão atual e registram a imagem anterior, o autor e o motivo quando aplicável.
- MOV-04 e AC-14. O saldo usa a última âncora confirmada e soma os movimentos efetivos posteriores. Movimentos retroativos podem compor o extrato e os indicadores do período. Uma divergência permanece pendente até revisão explícita. A cobertura de caixas manuais é parcial quando há âncora e desconhecida quando falta referência.
- AC-10/11. O pagamento de fatura entra no total uma vez, pelo movimento efetivado. `cardPayment` detalha o mesmo valor em parcelas, juros, tarifas e crédito sem alocação. Em um movimento estornado, o vínculo permanece no histórico e o valor fica fora dos totais realizados. [Contrato de cartões](../cards/README.md)
- O PostgreSQL mantém `accounts`, `categories`, `balance_anchors`, `cash_movements`, `transfers`, `finance_commands` e `cash_movement_revisions`. As FKs compostas impedem vínculos cruzados e os gatilhos diferidos verificam o conjunto da transferência no commit.

## Testes

`apps/api/test/finance.test.ts` cobre os contratos HTTP. `apps/api/test/finance-db.test.ts` cobre projeção, centavos exatos, idempotência concorrente, rollback, concorrência de versão, auditoria e autorização entre famílias usando PostgreSQL isolado. O runner `apps/api/test/run-identity-db.sh` aplica as migrations e executa as integrações da API. `packages/db/test/run-schema.sh` verifica o catálogo e as invariantes do banco descartável.
