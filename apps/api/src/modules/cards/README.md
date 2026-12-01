# Cartões e faturas

Esta etapa contém as regras de domínio para agenda de parcelas e liquidação. O módulo ainda não tem rotas HTTP, tabelas nem telas.

## Agenda contratada

- CAR-02 e AC-08. `scheduleInstallments` exige vencimentos válidos e informados. Preserva valores desiguais quando fornecidos. Use o rateio igual apenas quando houver confirmação dessa condição. Nesse caso, distribui os centavos restantes nas primeiras parcelas.
- `firstEligibleCycle` usa a abertura e o fechamento informados para um cartão, com ambos os dias inclusivos. Rejeita ciclos sobrepostos e retorna ausência de ciclo quando nenhuma faixa cobre a data de referência.

## Liquidação

- CAR-03, CAR-04 e AC-10/11. Uma compra ou parcela em fatura é um compromisso. `settleInvoice` recebe a evidência já confirmada de um movimento de caixa e registra seu vínculo. O reenvio da mesma evidência com o mesmo valor retorna o vínculo existente. Um valor maior que o saldo em aberto é rejeitado.
- `projectInvoice` distingue total contratado, caixa confirmado, crédito sem alocação e saldo a liquidar. Os pagamentos parciais permanecem sem alocação enquanto o caixa confirmado não cobre a fatura. Quando cobre o total, as parcelas, juros e tarifas ficam liquidados em suas linhas de origem. Ao remover uma evidência estornada da projeção, o saldo reabre. A soma das linhas liquidadas e do crédito sem alocação corresponde ao mesmo valor confirmado em caixa.
- `InvoiceLock` é o contrato interno de persistência. O adaptador deve revalidar vínculo familiar, conferir a evidência bancária, serializar a leitura e a gravação na mesma transação e impedir que um movimento liquide mais de uma fatura. A projeção pressupõe uma revisão estável dos itens já liquidados. A persistência deve preservar essa revisão. Encargos ou correções posteriores exigem registro auditável. O caso concorrente atual usa um adaptador serializado em memória.

A alocação explícita de pagamentos parciais, o comando de estorno auditável e a integração com o extrato aguardam a etapa de persistência. Os testes desta etapa vivem em `apps/api/test/cards-domain.test.ts`.
