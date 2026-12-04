# Movimentações

O painel reúne Visão geral, Extrato, Contas, Cartões e Categorias da família selecionada. É carregado sob demanda após a sessão e o vínculo familiar serem confirmados. O trilho lateral do desktop e a barra inferior do celular alternam as telas. O botão de lançamento abre formulários em diálogo, com folha inferior no celular. As ações incluem lançamento de receitas, despesas e ajustes, correção com versão, estorno justificado, transferência entre contas, tarifa separada, arquivamento e conferência de saldo de referência. [Módulo de cartões](../cards/README.md)

## Visão geral

O total de saldo considera somente as contas ativas com referência informada. A tela informa quando a cobertura é parcial ou quando o saldo está indisponível. Receitas e despesas seguem o período selecionado e usam a API de Movimentações. A leitura percorre os cursores do mês, descarta páginas repetidas e confere as somas em centavos inteiros com os totais retornados. A agregação paginada detecta divergências monetárias, mas uma reclassificação concorrente com os mesmos valores pode exigir atualização. A consulta consolidada em um único snapshot continua na Task 9.

AC-10/11. A composição dos pagamentos de fatura no período apresenta parcelas, juros, tarifas e crédito sem alocação como partes da saída já incluída no total. O Extrato usa a mesma classificação na linha de caixa original. O estorno mantém o vínculo no histórico e retira o valor dos indicadores realizados.

O Finance Studio v4 mostra o fluxo mensal em barras de receitas e despesas, com opção de alternar para a linha de resultado. Os pontos permitem consultar valores pelo ponteiro, teclado ou toque. O calendário detalha o resultado do dia com os mesmos movimentos efetivados do período. Transferências, ajustes e estornos ficam fora desses indicadores. A legenda da rosca permite consultar cada categoria e abrir o extrato filtrado pelo mesmo período.

As dimensões do SVG e as proporções da rosca derivam dos valores em centavos. As quantias dos rótulos usam a formatação exata. A referência de saldo continua identificada no cartão da conta. Um limite de orçamento ausente ou um saldo sem referência aparecem como indisponíveis. Gráficos, formulários e navegação seguem a [referência aprovada](../../../../../docs/design/nidovra-layout.html).

## Contratos e estados

`finance-client.ts` usa a API Hono pelo prefixo `/api/v1`. A sessão segue em cookie e `X-Household-Id` identifica a família selecionada para autorização no servidor. Em mutações, `Idempotency-Key` mantém o UUID da solicitação enquanto a mesma operação tiver resposta incerta. A chave permanece em memória somente no componente associado à identidade e à família. Nenhum dado é guardado para gravação offline.

Contas e categorias são consultadas em `/accounts` e `/categories`. O extrato usa `/movements`, filtros de período, conta, categoria, situação e texto e paginação por cursor. Transferências são gravadas por `/transfers`. A tarifa integra a mesma operação atômica e aparece separadamente no extrato. O estorno de qualquer lançamento associado estorna o grupo da transferência. As correções propostas enviam a versão exibida de cada lançamento para que a API detecte alterações concorrentes.

O formulário converte reais para strings de centavos com `BigInt`. Os saldos e os totais realizados vêm da API. A interface apresenta saldo indisponível e cobertura parcial ou desconhecida conforme o contrato do servidor. Quando a conferência de uma referência exige revisão, ela mostra os valores calculado e informado. A confirmação envia o saldo calculado que a pessoa acabou de revisar. A API pode devolver conflito se outra operação mudou a projeção.

## Importações

A tela consulta `GET /imports/documents/availability` antes de habilitar **Enviar arquivo** e revalida a disponibilidade quando a pessoa confirma o envio. Enquanto o recebimento estiver desativado, o original selecionado fica no dispositivo. O cliente usa sessão, escopo da família e corpo binário no `POST /imports/documents`. Ao sair da tela ou trocar de família, a seleção é descartada e as requisições pendentes são canceladas no cliente.

Para OFX e CSV de conta corrente do Inter, o recibo abre o lote no painel. Selecione uma conta bancária ativa e prepare a prévia. Ao importar o mesmo período nos dois formatos, selecione a mesma conta de destino para revisar coincidências. Compare entradas e saídas do extrato com as receitas e despesas a lançar. As linhas comuns já vêm classificadas. Revise as pendências, escolhendo criar, excluir ou vincular um movimento já registrado. A busca de vínculos usa a conta, a data, a direção e os centavos exatos. Salve eventuais ajustes e confirme a gravação em Movimentações. O saldo é informativo. Para retomar o lote e suas decisões, reenvie o mesmo original. Em prévias OFX antigas, use **Atualizar classificação**.

A confirmação distingue recebimento e reenvio pela resposta da API. O envio do original não gera lançamentos. A leitura e a revisão dos documentos dependem das etapas seguintes. [Contrato do módulo de importações](../../../../api/src/modules/imports/README.md)

## Validação

`pnpm exec vitest run apps/web/test/finance-client.test.ts apps/web/test/finance-overview.test.ts apps/web/test/finance-render.test.ts` verifica a conversão exata, o escopo familiar, a idempotência, a revisão da âncora, a composição da Visão geral, a paginação e os rótulos renderizados em memória. O typecheck usa `pnpm --filter @nidovra/web typecheck`. A avaliação visual fica a cargo do proprietário.
O extrato PDF textual de uma página do Inter segue o mesmo fluxo de prévia. Depois de enviar o original, o navegador usa a cópia local para extrair texto sob demanda, em Web Worker. Para retomar, selecione o mesmo original. Confira o período e os totais da prévia com o arquivo antes de confirmar. Faturas, PDFs digitalizados e multipágina ficam fora desse fluxo.
Em Importações, selecione Inter ou Nubank antes de preparar a prévia de OFX, CSV ou PDF. Use a mesma conta de destino ao reimportar o período em outro formato. O CSV Nubank não exibe saldo final. O PDF textual Nubank pode ter várias páginas, até o limite de dez. O PDF Inter continua restrito a uma página.
Quando o recibo identifica OFX de cartão, o painel abre a prévia específica. Confira o banco, período, débitos, indicações de parcela, pagamentos e créditos. **Abrir Cartões para conciliar** leva à aba Faturas. Nesse fluxo, use o ciclo correspondente, vincule as parcelas e escolha uma saída efetivada do extrato para o pagamento. O fluxo de Cartões também funciona sem OFX para o Inter.
