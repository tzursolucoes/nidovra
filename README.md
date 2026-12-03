# Nidovra

O Nidovra é uma aplicação de finanças familiares, extratos e aquisições. O workspace contém a aplicação Web, a API e as migrations do banco.

O endereço de produção é [nidovra.pages.dev](https://nidovra.pages.dev). Use `main` para a continuidade do projeto.

## Executar localmente

Use Node.js 24 e pnpm 11.25.0. Na raiz, execute `pnpm install --frozen-lockfile` e `pnpm dev`. O frontend responde em `http://localhost:5173` e a sonda da API em `http://127.0.0.1:3001/api/v1/health`.

Execute `pnpm test`, `pnpm typecheck` e `pnpm build` para verificar o workspace. Consulte [Operação](docs/operations.md) para configuração e isolamento.

## Começar (Windows / VS Code)
1. Extraia o ZIP em uma pasta nova, por exemplo `D:\Projetos\Nidovra`, preservando pastas ocultas `.codex` e `.agents`.
2. Abra a pasta raiz no VS Code ou Codex CLI. Confie no workspace somente após revisar o conteúdo. Use uma versão atual do Codex com agentes e skills.
3. Envie: `Leia PROMPT_MASTER.md e execute as instruções, começando pela primeira tarefa pendente.`
4. Para retomar, envie: `Leia docs/STATUS.md e continue a próxima tarefa conforme AGENTS.md e PROMPT_MASTER.md.`

## Conteúdo
- `AGENTS.md`: regras permanentes; `PROMPT_MASTER.md`: entrada de execução.
- [Especificação v1.3](2026-11-30-nidovra-v13-design.md) e [plano v1.3](2026-11-30-nidovra-v13-implementation.md) para acompanhar requisitos, backlog e testes.
- [HTML normativo do Finance Studio v4 revisado](docs/design/nidovra-layout.html) e [guia oficial](docs/design/finance-studio-v4.md) para a implementação visual.
- [Finance Studio v4 na raiz](nidovra-finance-studio-v4.html) é a versão demonstrativa preliminar, preservada como histórico.
- `.codex/agents/`: oito agentes nativos; `.agents/skills/`: sete skills locais próprias.
- `docs/STATUS.md`: checkpoint; `docs/`: modelos de documentação viva.
- `.env.example`: variáveis sem segredos; `.gitignore`: proteção básica.

## Limites
Consulte as entregas publicadas, as validações e as pendências em [Estado do projeto](docs/STATUS.md). As skills locais complementam as ferramentas de desenvolvimento.
