# Recebimento privado de documentos

O módulo recebe arquivos originais e registra a proveniência inicial da importação. A API usa o Garage para os bytes, e o PostgreSQL mantém a família, a reserva e o lote inicial. Os adaptadores de extrato e documentos fiscais serão conectados nas etapas correspondentes do plano.

## Contrato HTTP

As rotas em `/api/v1` exigem sessão verificada e `X-Household-Id`. O servidor verifica a família na API e nas transações. Respostas usam `Cache-Control: no-store`. As escritas também exigem uma origem autorizada.

| Rota | Contrato |
| --- | --- |
| `POST /imports/documents` | Corpo binário original, `X-Filename` com o nome base codificado por `encodeURIComponent` e tipo declarado compatível. Responde `201` na criação do lote ou `200` ao reenviar um original já concluído. Retorna `{ document: { id, name, format, sha256, sizeBytes, createdAt }, duplicate }`. `createdAt` registra o instante da reserva. |
| `GET /imports/documents/:id` | Entrega o original por streaming como anexo, `application/octet-stream` e `X-Content-Type-Options: nosniff`. O ID é opaco. A chave S3 é interna e o download de uma reserva incompleta responde `404`. |

O limite é 20 MiB. A API confere o tamanho real, a extensão e a assinatura preliminar do conteúdo. São reconhecidos CSV delimitado, OFX, PDF e XML fiscal UTF-8 conforme as assinaturas testadas. O recebimento rejeita XML com DTD ou declaração de entidade, nomes com caminhos ou controles e codificação HTTP de conteúdo comprimido. A detecção inicial não valida layouts bancários, semântica fiscal ou autenticidade do documento. Nenhuma biblioteca executa conteúdo nesta etapa. Rejeições incluem `400` para nome ou tamanho inválido, `408` para interrupção da leitura, `413` acima do limite, `415` para tipo incompatível e `503` para armazenamento indisponível ou isolado ocupado.

## Persistência

A migration `004_imports.sql` cria `documentos_importacao` e `lotes_importacao`. A reserva ocorre antes do PUT e deduplica o SHA-256 por família. A chave do objeto é aleatória. Repetir o arquivo usa a reserva e a chave já registradas. O lote `uploaded` fica disponível somente depois de o PUT responder e a API revalidar o vínculo. A reserva permanece rastreável se a gravação ou a finalização falhar. Uma versão futura fará a limpeza com coordenação entre banco e bucket. Esta etapa conserva a autoria original e não cria movimentações de caixa.

O Worker recebe e limita o corpo antes de assinar o PUT e envia o download em fluxo. Até dois uploads podem ocupar buffers por isolado. A avaliação operacional deve medir o arquivo de 20 MiB e concorrência no destino real antes da ativação. [Limites do Cloudflare Workers](https://developers.cloudflare.com/workers/platform/limits/)

## Validação

`imports.test.ts` verifica autorização, tipo, limites, conteúdo e download em memória. `imports-db.test.ts` verifica deduplicação, falha e reenvio, revogação e escopo familiar com PostgreSQL isolado e role limitada. `storage.test.ts` valida a assinatura e o transporte Garage simulados. O proxy Pages é testado em `apps/web/test/import-proxy.test.ts`.
