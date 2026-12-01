# Cartões e faturas

O módulo contém as regras de agenda e liquidação e seu adaptador PostgreSQL. Os métodos são contratos internos da API. As rotas HTTP e as telas seguem pendentes.

## Agenda contratada

- CAR-02 e AC-08. `scheduleInstallments` exige vencimentos válidos e informados. Preserva valores desiguais quando fornecidos. Use o rateio igual apenas quando houver confirmação dessa condição. Nesse caso, distribui os centavos restantes nas primeiras parcelas.
- `firstEligibleCycle` usa a abertura e o fechamento informados para um cartão, com ambos os dias inclusivos. Rejeita ciclos sobrepostos e retorna ausência de ciclo quando nenhuma faixa cobre a data de referência.

## Liquidação

- CAR-03, CAR-04 e AC-10/11. Uma compra ou parcela em fatura é um compromisso. `settleInvoice` recebe a evidência já confirmada de um movimento de caixa e registra seu vínculo. O reenvio da mesma evidência com o mesmo valor retorna o vínculo existente. Um valor maior que o saldo em aberto é rejeitado.
- `projectInvoice` distingue total contratado, caixa confirmado, crédito sem alocação e saldo a liquidar. Os pagamentos parciais permanecem sem alocação enquanto o caixa confirmado não cobre a fatura. Quando cobre o total, as parcelas, juros e tarifas ficam liquidados em suas linhas de origem. Ao remover uma evidência estornada da projeção, o saldo reabre. A soma das linhas liquidadas e do crédito sem alocação corresponde ao mesmo valor confirmado em caixa.
- `InvoiceLock` é o contrato interno de persistência. O adaptador deve revalidar vínculo familiar, conferir a evidência bancária, serializar a leitura e a gravação na mesma transação e impedir que um movimento liquide mais de uma fatura. A projeção pressupõe uma revisão estável dos itens já liquidados. A persistência deve preservar essa revisão. Encargos ou correções posteriores exigem registro auditável. O caso concorrente atual usa um adaptador serializado em memória.

## Persistência e integração

- `createCard` registra o cartão, os dias de fechamento e vencimento, a conta pagadora opcional e o limite informado. `createInvoice` recebe a janela real do ciclo. `createPurchase` grava a compra e a agenda em uma transação. As datas das parcelas são informadas pelo chamador.
- `attachInstallment` associa uma parcela da família e do cartão a uma única fatura. `addCharge` inclui juros ou tarifas separados. Após o primeiro vínculo de pagamento, os itens ficam estáveis para proteger a revisão liquidada.
- `settle` associa o ID de uma saída de caixa efetivada. O valor vem do movimento. `invoice` retorna a projeção com saldo e linhas, em centavos de representação decimal exata. O estorno auditado em Movimentações reabre o saldo da fatura sem apagar o vínculo. Correções econômicas de uma evidência vinculada retornam conflito `CARD_PAYMENT_LINKED`.
- A escrita usa `READ COMMITTED` e a mesma trava por família de Movimentações. Leituras da fatura usam um snapshot consistente e exigem vínculo familiar ativo. A role de runtime lê e insere nas tabelas de cartões. A migration `003_cards.sql` documenta as restrições, os gatilhos e os privilégios.

A alocação explícita de pagamentos parciais, a revisão auditável dos itens de fatura e a reclassificação do pagamento nos indicadores de caixa seguem pendentes. Os relatórios futuros devem contar a evidência de caixa uma vez e usar as linhas liquidadas apenas para classificar esse valor.

Os testes de domínio ficam em `apps/api/test/cards-domain.test.ts`. Os testes PostgreSQL estão em `apps/api/test/cards-db.test.ts` e `packages/db/test/cards-schema.sql`. O executor de integração `apps/api/test/run-identity-db.sh` usa banco descartável em loopback.
