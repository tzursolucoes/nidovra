# Movimentações

O painel reúne Visão geral, Extrato, Contas, Cartões e Categorias da família selecionada. É carregado sob demanda após a sessão e o vínculo familiar serem confirmados. O trilho lateral do desktop e a barra inferior do celular alternam as telas. O botão de lançamento abre formulários em diálogo, com folha inferior no celular. As ações incluem lançamento de receitas, despesas e ajustes, correção com versão, estorno justificado, transferência entre contas, tarifa separada, arquivamento e conferência de saldo de referência. [Módulo de cartões](../cards/README.md)

## Visão geral

O total de saldo considera somente as contas ativas com referência informada. A tela informa quando a cobertura é parcial ou quando o saldo está indisponível. Receitas e despesas seguem o período selecionado e usam a API de Movimentações. A leitura percorre os cursores do mês, descarta páginas repetidas e confere as somas em centavos inteiros com os totais retornados. A agregação paginada detecta divergências monetárias, mas uma reclassificação concorrente com os mesmos valores pode exigir atualização. A consulta consolidada em um único snapshot continua na Task 9.

AC-10/11. A composição dos pagamentos de fatura no período apresenta parcelas, juros, tarifas e crédito sem alocação como partes da saída já incluída no total. O Extrato usa a mesma classificação na linha de caixa original. O estorno mantém o vínculo no histórico e retira o valor dos indicadores realizados.

O fluxo agrupa lançamentos em faixas de dias. Passe o ponteiro no gráfico ou use os botões de intervalo para consultar receitas, despesas e resultado. Clique ou toque no intervalo para manter a seleção. No gráfico de categorias, o setor ou a entrada da legenda revela o valor e a participação no mês. As categorias identificadas abrem o extrato filtrado pelo mesmo período. Cada barra de saldo revela os dados de referência da conta ao passar o ponteiro, focar ou tocar.

O ECharts usa valores normalizados somente para desenhar. Textos e valores monetários continuam derivados de strings de centavos e apresentados com formatação exata. O gráfico carrega sob demanda e respeita a preferência por movimento reduzido, assim como a animação das barras. Gráficos, formulários e navegação seguem a [referência aprovada](../../../../../docs/design/nidovra-layout.html).

## Contratos e estados

`finance-client.ts` usa a API Hono pelo prefixo `/api/v1`. A sessão segue em cookie e `X-Household-Id` identifica a família selecionada para autorização no servidor. Em mutações, `Idempotency-Key` mantém o UUID da solicitação enquanto a mesma operação tiver resposta incerta. A chave permanece em memória somente no componente associado à identidade e à família. Nenhum dado é guardado para gravação offline.

Contas e categorias são consultadas em `/accounts` e `/categories`. O extrato usa `/movements`, filtros de período, conta, categoria, situação e texto e paginação por cursor. Transferências são gravadas por `/transfers`. A tarifa integra a mesma operação atômica e aparece separadamente no extrato. O estorno de qualquer lançamento associado estorna o grupo da transferência. As correções propostas enviam a versão exibida de cada lançamento para que a API detecte alterações concorrentes.

O formulário converte reais para strings de centavos com `BigInt`. Os saldos e os totais realizados vêm da API. A interface apresenta saldo indisponível e cobertura parcial ou desconhecida conforme o contrato do servidor. Quando a conferência de uma referência exige revisão, ela mostra os valores calculado e informado. A confirmação envia o saldo calculado que a pessoa acabou de revisar. A API pode devolver conflito se outra operação mudou a projeção.

## Validação

`pnpm exec vitest run apps/web/test/finance-client.test.ts apps/web/test/finance-overview.test.ts apps/web/test/finance-render.test.ts` verifica a conversão exata, o escopo familiar, a idempotência, a revisão da âncora, a composição da Visão geral, a paginação e os rótulos renderizados em memória. O typecheck usa `pnpm --filter @nidovra/web typecheck`. A avaliação visual fica a cargo do proprietário.
