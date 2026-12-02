# Cartões, compras e faturas

Módulo Vue da família selecionada. **Cartões** aparece no menu lateral e em **Mais** no celular. O conteúdo é carregado na primeira visita e seus dados e formulários pertencem à sessão e à família ativas.

## Fluxos

- **Cartões.** Cadastro com nome, fechamento, vencimento, conta pagadora opcional e limite informado em reais.
- **Compras.** A agenda registra os vencimentos fornecidos. Compras parceladas aceitam valores diferentes ou confirmação de parcelas iguais. A consulta preserva o contrato original e mostra a agenda vigente. A antecipação e o cancelamento exigem confirmação, versão, motivo e referência da evidência.
- **Faturas.** A consulta apresenta ciclo, itens identificados por compra e parcela, total contratado, saldo em aberto, pagamentos efetivados e crédito sem alocação. A criação de ciclo, o vínculo de parcelas, a inclusão e revisão de encargos e a alocação de crédito são comandos distintos. A tela usa o vínculo da parcela e o histórico de liquidações para habilitar ações compatíveis com o estado da fatura.
- **Liquidação.** O pagamento usa uma saída bancária efetivada já existente. O servidor valida o tipo, a família, o estado, o saldo em aberto e a exclusividade do vínculo. O estorno da evidência é feito no Extrato. A classificação aparece na Visão geral e na linha do próprio movimento.

## Contratos

O módulo consome as [rotas de cartões](../../../../api/src/modules/cards/README.md#contrato-http) e lê pagamentos na API de Movimentações. As escritas enviam `X-Household-Id`, cookie de sessão e chave de idempotência. Valores são strings decimais de centavos e datas de calendário seguem o contrato HTTP. A confirmação de uma escrita invalida a apresentação do extrato e da visão geral quando necessário.

CAR-02, CAR-03 e CAR-04 orientam a agenda, a evidência e os limites. A compra representa um compromisso. O valor realizado depende de uma saída confirmada. Somente alocações explícitas classificam um pagamento parcial. Não há gravação offline. A referência de evidência na revisão é textual e uma parcela já vinculada a fatura exige tratamento no próprio ciclo.

## Validação

Os testes Web cobrem navegação, escopo, reenvio, entrada em centavos e regras de apresentação. A execução usa Vitest, renderização simulada e typecheck, em conjunto com os contratos de API e a integração PostgreSQL. A avaliação visual fica a cargo do proprietário.
