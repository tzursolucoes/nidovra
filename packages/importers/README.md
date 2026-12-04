# Leitura de extratos

O pacote fornece o contrato de texto posicionado e a extração de PDF em memória, sem persistência. A Web usa `inter-pdf-text` sob demanda em Web Worker. A API usa apenas `inter-pdf-contract` e mantém as regras financeiras no módulo de [importações](../../apps/api/src/modules/imports/README.md).

O PDF.js distribuído por `unpdf` lê a camada textual de um PDF de até 1 MiB e uma página, com limites de elementos e caracteres. O leitor não abre links, não carrega fontes externas e não renderiza páginas. A entrada deve ser tratada como não confiável. Os testes de extração, limites e conciliação estão em `apps/api/test/inter-pdf.test.ts` e `apps/api/test/import-flow-db.test.ts`.
