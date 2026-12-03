# Finance Studio v4 revisado — padrão oficial

Aprovado pelo proprietário em 02/12/2026.

Padrão visual obrigatório: Finance Studio v4 revisado, aprovado pelo proprietário em 02/12/2026. A fonte normativa visual e comportamental é `docs/design/nidovra-layout.html`, complementada por `docs/design/finance-studio-v4.md`. Esta decisão substitui Aurora Finance Glass e tokens visuais anteriores conflitantes, sem alterar regras financeiras ou escopo. Reproduzir fielmente disposição, ícones, tipografia, espaçamentos, cards, gráficos, infográficos, navegação, temas e interações. Não reinterpretar, simplificar ou substituir elementos sem autorização do proprietário. Card principal verde #407B12 com texto branco. Dados simulados não são contratos de produção.

## Referência executável

[Abrir HTML aprovado](nidovra-layout.html). O CSS, SVG e JavaScript desse arquivo definem os detalhes exatos. Preservar o HTML como referência, não como código de produção.

## Identidade e comportamento

- Card principal #407B12, texto #FFFFFF e informações secundárias em branco suave. Verde de destaque #539716; fundo #F9F9F9; contraste #080807; areia #D9CFB3; oliva #575843; dourado #C7A238; vermelho #B94E43; neutro #A7A7A7. Tema escuro conforme CSS do HTML.
- Inter/system-ui e títulos Georgia conforme referência; ícones SVG lineares com geometria, tamanho e espessura preservados. Bibliotecas de produção podem ser usadas somente se reproduzirem fielmente a aparência.
- Dashboard: saldo, resultado, taxa de economia, ações rápidas, quatro indicadores, fluxo financeiro alternável, rosca por categoria, orçamento, calendário clicável, contas/cartões e movimentações recentes, na ordem do HTML.
- Sete módulos, navegação lateral desktop e inferior mobile, seleção de período, privacidade, temas, filtros, formulários e diálogos conforme referência.
- Preservar funções existentes e previstas na especificação financeira, inclusive as não demonstradas no HTML. Dados reais, centavos inteiros, isolamento familiar, estados indisponíveis e sem duplicidade. Não copiar cálculos fictícios ou limitações do protótipo para produção.
- Validar por análise estática e testes de componentes, sem navegador automatizado. Aprovação visual exclusivamente pelo proprietário.

## Estado

Aprovação do padrão, não da implementação em produção. HTML demonstrativo sem persistência ou backend. Nenhum código de aplicação, infraestrutura ou banco alterado por esta decisão.


## Autenticação — padrão aprovado

Autenticação Finance Studio v4 aprovada pelo proprietário em 03/12/2026: `docs/design/nidovra-auth.html` é a referência visual obrigatória para login, cadastro e recuperação de acesso. Preservar composição desktop em duas colunas, prévia financeira verde com texto branco, formulário mobile centralizado, ícones SVG, tipografia, temas e interações. Não alterar os contratos de autenticação existentes nem usar dados fictícios como dados reais. O HTML é demonstrativo, não envia credenciais; lembrar e-mail é apenas controle visual no protótipo. Estados adicionais de autenticação devem seguir a mesma identidade, sem inventar funcionalidades.
