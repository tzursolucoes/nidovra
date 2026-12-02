# Cartões e faturas

O módulo contém as regras de agenda e liquidação, as rotas HTTP e o adaptador PostgreSQL. As telas autenticadas consomem estes contratos.

## Contrato HTTP

Todas as rotas usam `/api/v1`, sessão verificada e o cabeçalho `X-Household-Id` com UUID de família. Cada transação revalida o vínculo. Respostas privadas usam `Cache-Control: no-store`. Escritas exigem origem autorizada, JSON de até 8 KiB e `Idempotency-Key` UUID. Um reenvio idêntico devolve o recibo original. Uma chave usada com outro conteúdo retorna `409`. Erros usam `{ code, message, requestId }`. Recursos de outra família retornam `404`.

As listas retornam até 50 registros com `nextCursor` para continuação. Cartões, compras e faturas usam ordenação por UUID. O histórico de revisão usa a versão da parcela. Datas usam `AAAA-MM-DD` e valores monetários são strings exatas em centavos.

| Rota | Campos e retorno |
| --- | --- |
| `GET /cards` | `cursor` opcional. Retorna `{ cards, nextCursor }` com nome, fechamento, vencimento, conta pagadora e limite informado. |
| `POST /cards` | `name`, `closingDay`, `dueDay`, `payerAccountId` e `limitCents` opcionais. Retorna `{ id }`. |
| `GET /purchases` | `cursor` e `cardId` opcionais. Retorna `{ purchases, nextCursor }` com os valores originais, o total vigente `currentAmountCents` e a agenda de cada compra em `installments`. Cada parcela tem `currentDueOn`, `currentAmountCents`, `version`, `scheduleStatus` (`scheduled` ou `cancelled`) e `invoiceId` nulo até ser faturada. |
| `POST /purchases` | `cardId`, `description`, `date`, `amountCents` e `dueDates`. Para várias parcelas, exige `installmentAmounts` ou confirmação `equalInstallments: true`. Retorna `{ id, installmentIds }`. |
| `GET /purchases/:id/installments/:installmentId/revisions` | `cursor` opcional com a última versão em formato decimal. Retorna `{ revisions, nextCursor }`, até 50 revisões em ordem crescente. |
| `POST /purchases/:id/installments/:installmentId/revisions` | `action` (`anticipate` ou `cancel`), `confirmed: true`, `expectedVersion`, `reason` e `evidenceReference`. `dueOn` é obrigatório para antecipar. Retorna a revisão com `id`, `version`, `action`, `previousDueOn`, `dueOn`, `reason`, `evidenceReference`, `actorId` e `recordedAt`. |
| `GET /cards/:id/invoices` | `cursor` opcional. Retorna `{ invoices, nextCursor }` com datas do ciclo e totais contratado, pago, sem alocação e em aberto. |
| `GET /invoices/:id` | Retorna `contractedCents`, `paidCents`, `unallocatedCents`, `outstandingCents` e `lines`, incluindo o valor vigente e a versão do item. A linha de parcela inclui `installment` com ID da parcela e da compra, descrição e número. `hasSettlementHistory` indica a existência de liquidações, inclusive estornadas. |
| `POST /invoices` | `cardId`, `opensOn`, `closesOn`, `dueOn`. Retorna `{ id }`. |
| `POST /invoices/:id/installments` | `installmentId`. Retorna o `{ id }` do item na fatura. |
| `POST /invoices/:id/charges` | `kind` (`interest` ou `fee`) e `amountCents`. Retorna `{ id }`. |
| `POST /invoices/:id/settlements` | `movementId` identifica uma saída efetivada no extrato. Retorna `{ id, amountCents, reversed }`. |
| `POST /settlements/:id/allocations` | O ID na rota é o ID da evidência de caixa. Aceita `itemId` e `amountCents`. Retorna `{ id }`. |
| `POST /invoices/:id/charge-revisions` | `itemId`, `amountCents`, `reason` e `expectedVersion`, com `0` para o valor original. Versão desatualizada retorna `409 VERSION_CONFLICT`. Retorna `{ id }`. |

Os POSTs retornam `201`. Exemplo de alocação explícita em `POST /settlements/:id/allocations` com uma evidência já vinculada e 125 centavos destinados a um item da mesma fatura.

```json
{ "itemId": "41acf309-7618-415d-9a75-e95fdd3a4ea5", "amountCents": "125" }
```

## Agenda contratada

- CAR-02 e AC-08. `scheduleInstallments` exige vencimentos válidos e informados. Preserva valores desiguais quando fornecidos. Use o rateio igual apenas quando houver confirmação dessa condição. Nesse caso, distribui os centavos restantes nas primeiras parcelas.
- `firstEligibleCycle` usa a abertura e o fechamento informados para um cartão, com ambos os dias inclusivos. Rejeita ciclos sobrepostos e retorna ausência de ciclo quando nenhuma faixa cobre a data de referência.
- CAR-04. A primeira revisão usa `expectedVersion: 0`. Cada nova revisão exige a versão vigente, confirma a decisão e guarda a referência declarada da evidência, como um protocolo da operadora. A antecipação exige uma data anterior ao vencimento vigente e igual ou posterior à data original da compra. O cancelamento torna o vencimento vigente nulo e o valor da obrigação zero. A evidência é registrada por referência textual. Os campos originais da compra e da parcela permanecem disponíveis no histórico.
- Revisões só se aplicam a parcelas ainda sem vínculo a fatura. A gravação de revisão e o vínculo à fatura compartilham a trava familiar. Uma parcela cancelada fica indisponível para faturamento. Os movimentos de caixa e o estado de quitação continuam determinados pela evidência de pagamento.

Exemplo de antecipação confirmada da primeira versão de uma parcela.

```json
{
  "action": "anticipate",
  "confirmed": true,
  "expectedVersion": 0,
  "dueOn": "2027-01-10",
  "reason": "Antecipação confirmada pela operadora",
  "evidenceReference": "Protocolo fictício 123456"
}
```

## Liquidação

- CAR-03, CAR-04 e AC-10/11. Uma compra ou parcela em fatura é um compromisso. `settleInvoice` recebe a evidência já confirmada de um movimento de caixa e registra seu vínculo. O reenvio da mesma evidência com o mesmo valor retorna o vínculo existente. Um valor maior que o saldo em aberto é rejeitado.
- `projectInvoice` distingue total contratado, caixa confirmado, crédito sem alocação e saldo a liquidar. Em pagamentos parciais, apenas alocações explícitas classificam valores por item. Quando a evidência ativa cobre o total, as parcelas, juros e tarifas ficam liquidados em suas linhas de origem. Um estorno remove da projeção a evidência e suas alocações. A soma das linhas liquidadas e do crédito sem alocação corresponde ao mesmo valor confirmado em caixa.
- `InvoiceLock` é o contrato interno de persistência. O adaptador deve revalidar vínculo familiar, conferir a evidência bancária, serializar a leitura e a gravação na mesma transação e impedir que um movimento liquide mais de uma fatura. A projeção pressupõe uma revisão estável dos itens já liquidados. A persistência deve preservar essa revisão. Encargos ou correções posteriores exigem registro auditável. O caso concorrente atual usa um adaptador serializado em memória.

## Persistência e integração

- `createCard` registra o cartão, os dias de fechamento e vencimento, a conta pagadora opcional e o limite informado. `createInvoice` recebe a janela real do ciclo. `createPurchase` grava a compra e a agenda em uma transação. As datas das parcelas são informadas pelo chamador.
- `attachInstallment` associa uma parcela da família e do cartão a uma única fatura. `addCharge` inclui juros ou tarifas separados. Após o primeiro vínculo de pagamento, os itens ficam estáveis para proteger a revisão liquidada.
- `settle` associa o ID de uma saída de caixa efetivada. O valor vem do movimento. `invoice` retorna a projeção com saldo e linhas, em centavos de representação decimal exata. O estorno auditado em Movimentações reabre o saldo da fatura sem apagar o vínculo. Correções econômicas de uma evidência vinculada retornam conflito `CARD_PAYMENT_LINKED`.
- `allocateSettlement` aloca parte de um pagamento efetivado a um item da mesma fatura. A soma registrada respeita o crédito do movimento e o valor vigente do item. Reenvios com a mesma chave, autor e conteúdo retornam o recibo original, inclusive após estorno.
- `reviseCharge` registra um novo valor de juros ou tarifa, com valor anterior, motivo, autor e versão. A revisão exige ausência de pagamentos ativos. A agenda contratada da compra tem seu próprio fluxo e fica fora desta operação.
- A escrita usa `READ COMMITTED` e a mesma trava por família de Movimentações. Leituras da fatura usam um snapshot consistente e exigem vínculo familiar ativo. A role de runtime lê e insere nas tabelas de cartões. As migrations `003_cards.sql`, `003a_cards_allocations.sql` e `003b_cards_schedule_revisions.sql` documentam as restrições, os gatilhos e os privilégios.

O extrato mantém uma linha por evidência e informa `cardInvoiceId` e `cardPayment`. Uma evidência ativa pode ter valores em `installmentCents`, `interestCents`, `feeCents` e `unallocatedCents`. Em uma fatura parcialmente paga, somente a alocação explícita classifica o valor. Na quitação, o saldo ainda sem alocação é distribuído entre os movimentos por data e UUID, com os tipos percorridos na ordem parcelas, juros e tarifas. Essa classificação usa o estado vigente da fatura e preserva o valor e a data de cada saída. Um estorno mantém o vínculo para consulta histórica, torna `cardPayment` nulo nessa linha e recalcula as evidências ainda ativas. A composição gráfica dos indicadores segue para a integração Web.

Os testes de domínio ficam em `apps/api/test/cards-domain.test.ts` e os contratos HTTP em `apps/api/test/cards.test.ts`. A integração em `apps/api/test/cards-db.test.ts` usa banco descartável em loopback pelo executor `apps/api/test/run-identity-db.sh`. Os testes de schema em `packages/db/test` cobrem cartões, alocações e revisão de agenda.
