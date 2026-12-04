# Recebimento privado de documentos

O módulo recebe arquivos originais e registra a proveniência inicial da importação. A API usa o Garage para os bytes, e o PostgreSQL mantém a família, a reserva e o lote inicial. Os adaptadores de extrato e documentos fiscais serão conectados nas etapas correspondentes do plano.

## Contrato HTTP

As rotas em `/api/v1` exigem sessão verificada e `X-Household-Id`. O servidor verifica a família na API e nas transações. Respostas usam `Cache-Control: no-store`. As escritas também exigem uma origem autorizada.

| Rota | Contrato |
| --- | --- |
| `GET /imports/documents/availability` | Retorna `{ enabled: boolean }` para membro ativo. Indica se o recebimento está habilitado no ambiente. A consulta não recebe arquivo nem acessa o armazenamento. |
| `POST /imports/documents` | Corpo binário original, `X-Filename` com o nome base codificado por `encodeURIComponent` e tipo declarado compatível. Responde `201` na criação do lote ou `200` ao reenviar um original já concluído. Retorna `{ document: { id, name, format, sha256, sizeBytes, createdAt }, batchId, duplicate }`. `createdAt` registra o instante da reserva. |
| `GET /imports/documents/:id` | Entrega o original por streaming como anexo, `application/octet-stream` e `X-Content-Type-Options: nosniff`. O ID é opaco. A chave S3 é interna e o download de uma reserva incompleta responde `404`. |

## Lotes

As rotas de lote também usam sessão e escopo familiar. Escritas exigem JSON, origem autorizada e `Idempotency-Key` UUID. Os comandos usam a versão lida do lote. Confirmar uma versão desatualizada retorna conflito. O mesmo comando, autor e chave retornam o recibo persistido após um reenvio.

| Rota | Contrato |
| --- | --- |
| `GET /imports/batches/:id` | Retorna `id`, `documentId`, `state`, `version`, `lines` e `totals`. |
| `POST /imports/batches/:id/prepare-inter-ofx` | Aceita `{ accountId, version? }` de uma conta bancária ativa da família. Omita a versão na primeira prévia e informe a versão atual para preparar novamente um lote não confirmado. Lê o OFX original, confere o SHA-256 e retorna o lote com `statement: { balanceCents, balanceDate }`. Reenvios com a mesma chave idempotente devolvem a resposta da preparação. |
| `POST /imports/batches/:id/prepare-inter-csv` | Mesmo contrato de conta, versão, integridade e resposta. Aceita o CSV de conta corrente do Inter. Formato incompatível retorna 415, tamanho acima de 1 MiB retorna 413 e dados ou saldo inconsistentes retornam 422. |
| `POST /imports/batches/:id/prepare-inter-pdf` | Aceita `{ accountId, version?, sha256, sheet }` e devolve a prévia e o saldo informativo. `sha256` identifica o original. `sheet` contém até 3.000 elementos `{ text, x, y, width }` e 32.000 caracteres extraídos no dispositivo. Comando até 256 KiB e original até 1 MiB. Hash divergente do original selecionado, estrutura desconhecida ou numerário inconsistente retornam 422. |
| `POST /imports/batches/:id/prepare-nubank-ofx` | Aceita `{ accountId, version? }`, lê o OFX privado e retorna saldo e data informativos. Suporta o layout SGML 1.02 de conta corrente em BRL com banco 0260 e UUID no FITID. |
| `POST /imports/batches/:id/prepare-nubank-csv` | Aceita `{ accountId, version? }` e o extrato UTF-8 com cabeçalho `Data,Valor,Identificador,Descrição`. Retorna `statement: null` porque esse layout não informa saldo. O identificador é o UUID usado no OFX. |
| `POST /imports/batches/:id/prepare-nubank-pdf` | Aceita `{ accountId, version?, sha256, sheet }`. A extração textual do dispositivo é uma lista de páginas no mesmo formato de elementos do PDF Inter, com os mesmos limites globais e até dez páginas. A API valida paginação, resumo, grupos de entradas e saídas e saldo final. |
| `POST /imports/batches/:id/preview-card-ofx` | Aceita `{ bank: "nubank" \| "inter" }` e lê o original privado de cartão. Confere o SHA-256 e retorna período, saldo de referência e linhas de débito, pagamento informado, estorno informado ou crédito a revisar. Omite `FITID` na resposta. Comando de conferência sem efeito financeiro, até 1 MiB e 500 linhas. |
| `GET /imports/batches/:id/history` | Retorna `entries` e `nextCursor` com as revisões auditadas em ordem crescente. O parâmetro `after` recebe a versão do cursor. |
| `POST /imports/batches/:id/review` | Aceita `{ version, decisions }`. Cada decisão tem `position` e `action` (`new`, `link` ou `reject`). `link` exige `movementId`. `new` aceita `categoryId`. |
| `POST /imports/batches/:id/confirm` | Aceita `{ version }`. A confirmação exige revisão das pendências. |
| `POST /imports/batches/:id/reverse` | Aceita `{ version, reason }`. Estorna somente os movimentos criados pelo lote e protege lançamentos modificados ou com dependências. |

Um adaptador do servidor prepara até 500 linhas normalizadas por prévia. O cliente consulta e revisa as linhas já registradas, sem alterar valor, direção ou data por esse contrato. As linhas são classificadas em novas, vinculadas, duplicadas, pendentes ou rejeitadas. Os testes automatizados usam fixtures sintéticas.

O adaptador do Inter usa a variante OFX SGML 1.02 observada em conta corrente BRL. Aceita até 1 MiB e 500 lançamentos. Usa centavos inteiros e FITID por conta de origem e de destino. Créditos e débitos comuns entram na prévia como receitas e despesas sugeridas. Indícios de transferência própria, pagamento de fatura, reversão ou investimento e conflitos de identidade ou semelhança exigem revisão. A confirmação explícita revalida a associação entre conta de origem e conta local enquanto houver efeitos importados ativos. O saldo é metadado e não altera a referência da conta. As amostras reais ficam fora do repositório.

O limite é 20 MiB. A API confere o tamanho real, a extensão e a assinatura preliminar do conteúdo. São reconhecidos CSV delimitado, OFX, PDF e XML fiscal UTF-8 conforme as assinaturas testadas. O recebimento rejeita XML com DTD ou declaração de entidade, nomes com caminhos ou controles e codificação HTTP de conteúdo comprimido. A detecção inicial não valida layouts bancários, semântica fiscal ou autenticidade do documento. Nenhuma biblioteca executa conteúdo nesta etapa. Rejeições incluem `400` para nome ou tamanho inválido, `408` para interrupção da leitura, `413` acima do limite, `415` para tipo incompatível e `503` para armazenamento indisponível ou isolado ocupado.

## Persistência

A migration `004_imports.sql` cria `documentos_importacao` e `lotes_importacao`. A reserva ocorre antes do PUT e deduplica o SHA-256 por família. Repetir o arquivo reutiliza a reserva. O lote `uploaded` fica disponível somente depois de o PUT responder e a API revalidar o vínculo e a chave ativa. A confirmação do lote usa as operações de Movimentações na mesma transação que registra a proveniência.

`004a_import_batches.sql` guarda a versão do lote, as revisões e as decisões por linha. A confirmação revalida as linhas, as identidades externas e os destinos de vínculos. Um candidato por semelhança pode ser revisado para preservar duas transações legítimas iguais. O estorno conserva os movimentos vinculados e protege os registros criados que tenham alterações manuais ou vínculos dependentes.

`004b_import_reservation_cleanup.sql` registra tentativas e chaves aposentadas. A manutenção interna roda sob escopo de administrador ativo. Após 24 horas sem tentativa, uma reserva sem lote pode receber nova chave. A fila mantém a chave antiga, tenta a exclusão fora da transação e pode repetir a operação para recuperar falhas ou um PUT atrasado. O chamador deve fornecer uma porta de remoção autorizada. O agendamento operacional será definido junto com a disponibilização de uploads reais.

O Worker recebe e limita o corpo antes de assinar o PUT e envia o download em fluxo. Até dois uploads podem ocupar buffers por isolado. A avaliação operacional deve medir o arquivo de 20 MiB e concorrência no destino real antes da ativação. [Limites do Cloudflare Workers](https://developers.cloudflare.com/workers/platform/limits/)

## Validação

`imports.test.ts` e `import-batches.test.ts` verificam os contratos HTTP. `imports-db.test.ts`, `imports-cleanup-db.test.ts`, `import-batches-db.test.ts` e `import-flow-db.test.ts` exercitam reenvio, isolamento, revisão, confirmação, reversão e falhas com PostgreSQL isolado. `storage.test.ts` valida a assinatura e o transporte Garage simulados. O proxy Pages é testado em `apps/web/test/import-proxy.test.ts`.
O PDF textual de uma página do Inter é lido no dispositivo, em Web Worker e sem acesso a fontes ou serviços externos. A API revalida a integridade do original armazenado, verifica se o SHA-256 informado corresponde ao arquivo do lote e trata a extração do dispositivo como dado não confiável. O hash não autentica a extração ou a origem bancária. A API verifica o período, a ordenação, os valores em centavos e a continuidade dos saldos. O PDF não contém FITID, portanto semelhanças na mesma conta exigem revisão. O vínculo bancário confirmado por CSV orienta o destino da prévia PDF. A prévia PDF não impede a escolha de conta para um CSV.
Os seis comandos de extrato valem para conta bancária ativa da família, até 1 MiB por original e 500 movimentos. O Nubank OFX e CSV usam a mesma identidade por UUID na conta local. A confirmação revalida duplicidades sob a trava da família. O PDF Nubank não fornece UUID. As coincidências por data, direção e centavos pedem revisão na mesma conta de destino. A conta confirmada pelo OFX pode restringir o destino do PDF.
No envio ou reenvio de um OFX com seção `CREDITCARDMSGSRSV1`, o recibo inclui `statementKind: "card"`. O adaptador valida OFX SGML 1.02 em BRL e o FID da instituição. O cartão Nubank foi conferido em um original real. A compatibilidade Inter com OFX de cartão foi exercitada em teste sintético. Indicações textuais de parcela são informativas e não geram cronograma. O saldo do arquivo pode divergir da soma das linhas e não é usado como total, vencimento ou prova de pagamento. A conciliação continua em Cartões e usa seus comandos de vincular parcelas e saídas efetivadas. O lote preserva o original privado, sem vínculo persistido do arquivo à fatura.
