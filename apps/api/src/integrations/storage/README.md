# Armazenamento de documentos no Garage

O adaptador implementa `DocumentStorage` para o módulo de importações. O módulo autoriza a família e seleciona a chave opaca persistida no PostgreSQL. O Garage recebe somente a chave e os bytes originais.

`createGarageStorage` recebe uma origem HTTPS sem caminho, bucket privado, região S3 configurada no Garage e uma chave de acesso dedicada a esse bucket. O Worker usa assinatura SigV4 no cabeçalho `Authorization` em requisições path-style. A região deve corresponder a `[s3_api].s3_region`. O proxy deve preservar o host, o caminho e os cabeçalhos assinados. [Configuração do Garage](https://garagehq.deuxfleurs.fr/documentation/reference-manual/configuration/) · [Compatibilidade S3](https://garagehq.deuxfleurs.fr/documentation/reference-manual/s3-compatibility/)

`put(key, bytes)` calcula o SHA-256 dos bytes e transmite o objeto em um PUT. A mesma chave admite reenvio com o mesmo conteúdo. `get(key)` devolve o stream de uma resposta HTTP 200. O adaptador desabilita cache, recusa redirecionamentos e aplica timeout de 30 segundos ao pedido. As falhas retornam erro genérico e as respostas do provedor mantêm seus cabeçalhos e corpo de erro privados. O módulo de importações define os cabeçalhos do download público e o tratamento de falhas.

O código usa `node:crypto` com a compatibilidade Node.js do Worker. Os testes em `apps/api/test/storage.test.ts` exercitam assinatura, bytes, respostas parciais, falhas de transporte, configuração e chaves opacas. A validação do bucket e a restauração de backup no VPS seguem o ADR 0002.
