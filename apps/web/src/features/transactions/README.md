# Movimentações

O painel reúne contas, categorias e extrato da família selecionada. É carregado sob demanda após a sessão e o vínculo familiar serem confirmados. As ações disponíveis incluem lançamento de receitas, despesas e ajustes, correção com versão, estorno justificado, transferência entre contas, tarifa separada, arquivamento e conferência de saldo de referência.

## Contratos e estados

`finance-client.ts` usa a API Hono pelo prefixo `/api/v1`. A sessão segue em cookie e `X-Household-Id` identifica a família selecionada para autorização no servidor. Em mutações, `Idempotency-Key` mantém o UUID da solicitação enquanto a mesma operação tiver resposta incerta. A chave permanece em memória somente no componente associado à identidade e à família. Nenhum dado é guardado para gravação offline.

Contas e categorias são consultadas em `/accounts` e `/categories`. O extrato usa `/movements`, filtros de período, conta, categoria, situação e texto e paginação por cursor. Transferências são gravadas por `/transfers`. A tarifa integra a mesma operação atômica e aparece separadamente no extrato. O estorno de qualquer lançamento associado estorna o grupo da transferência. As correções propostas enviam a versão exibida de cada lançamento para que a API detecte alterações concorrentes.

O formulário converte reais para strings de centavos com `BigInt`. Os saldos e os totais realizados vêm da API. A interface apresenta saldo indisponível e cobertura parcial ou desconhecida conforme o contrato do servidor. Quando a conferência de uma referência exige revisão, ela mostra os valores calculado e informado. A confirmação envia o saldo calculado que a pessoa acabou de revisar. A API pode devolver conflito se outra operação mudou a projeção.

## Validação

`pnpm exec vitest run apps/web/test/finance-client.test.ts apps/web/test/finance-render.test.ts` verifica a conversão exata, o escopo familiar, a idempotência, a revisão da âncora e os estados e rótulos renderizados em memória. O typecheck usa `pnpm --filter @nidovra/web typecheck`. A avaliação visual fica a cargo do proprietário.
