---
name: nidovra-ui
description: "Construir ou revisar interface financeira Vue e PWA responsiva."
---
# nidovra-ui

Use o padrão visual vigente abaixo, ECharts sob demanda e valores reais/indisponíveis. Preserve a geometria dos ícones aprovados.

Padrão visual obrigatório: Finance Studio v4 revisado, aprovado pelo proprietário em 02/12/2026. A fonte normativa visual e comportamental é `docs/design/nidovra-layout.html`, complementada por `docs/design/finance-studio-v4.md`. Esta decisão substitui Aurora Finance Glass e tokens visuais anteriores conflitantes, sem alterar regras financeiras ou escopo. Reproduzir fielmente disposição, ícones, tipografia, espaçamentos, cards, gráficos, infográficos, navegação, temas e interações. Não reinterpretar, simplificar ou substituir elementos sem autorização do proprietário. Card principal verde #407B12 com texto branco. Dados simulados não são contratos de produção. Teste mobile/desktop, teclado, contraste e estados vazios. Não aprove visual por conta própria.

Respeite AGENTS.md. Retorne evidência, riscos e bloqueios.

Valide navegação, teclado, contraste e estados por componentes simulados e análise estática. Siga a proibição de testes em navegador, capturas e inspeção visual automatizada em AGENTS.md. A avaliação visual de mobile e desktop é exclusiva do proprietário.


## Autenticação — padrão aprovado

Autenticação Finance Studio v4 aprovada pelo proprietário em 03/12/2026: `docs/design/nidovra-auth.html` é a referência visual obrigatória para login, cadastro e recuperação de acesso. Preservar composição desktop em duas colunas, prévia financeira verde com texto branco, formulário mobile centralizado, ícones SVG, tipografia, temas e interações. Não alterar os contratos de autenticação existentes nem usar dados fictícios como dados reais. O HTML é demonstrativo, não envia credenciais; lembrar e-mail é apenas controle visual no protótipo. Estados adicionais de autenticação devem seguir a mesma identidade, sem inventar funcionalidades.
