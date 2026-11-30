# Regras de negócio

| Regra | Implementação local | Evidência e pendências |
|---|---|---|
| FAM-01 | `apps/api/src/middleware/auth.ts` exige sessão resolvida no servidor e e-mail verificado. `neon-auth.ts` integra cadastro, login, verificação OTP, recuperação por OTP e saída com o Neon. | `identity.test.ts`, `neon-auth.test.ts`, `worker.test.ts` e `identity-client.test.ts` cobrem sessão, origem e contratos HTTP. A entrega do OTP de recuperação e a revogação de sessões anteriores precisam ser validadas com o provedor. |
| FAM-02 | `apps/api/src/modules/identity/` valida associação ativa e papel, autoriza a edição do nome somente para administradores ativos e consome o convite na transação que garante o vínculo. `001a_identity_single_family.sql` limita a conta a uma família ativa. | `identity.test.ts`, `identity-db.test.ts` e `identity-schema.sql` cobrem autorização, vínculos e convites. O compartilhamento do código de convite é manual. |
| FAM-03 | A API revalida o vínculo antes de cada operação de família. O PostgreSQL conserva o registro de revogação e condiciona mutações ao vínculo ativo. | Testes HTTP e de integração PostgreSQL para revogação, acesso cruzado e convites concorrentes. Documentos e trilha de auditoria aguardam os módulos que os utilizam. |
| FAM-04 | A chave estrangeira diferida impede que a família fique sem titular ativo e administrador. | `packages/db/test/identity-schema.sql` verifica rejeição da remoção sem sucessão e a troca de titular em transação. As operações de exclusão e sucessão pela API ainda estão pendentes. |

Consulte os critérios e as regras financeiras da [especificação](superpowers/specs/2026-11-25-nidovra-v12-design.md).
