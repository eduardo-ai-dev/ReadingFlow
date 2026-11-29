# ADR-0007 — Arquitetura em Cloudflare Workers/D1/Access e Plano B (Vercel + Neon)

- **Status:** Aceito (substitui `ADR-0006`)
- **Data:** 2026-11-29
- **Contexto:** Consolidação do ReadingFlow para uso privado entre amigos no plano gratuito da Cloudflare, mantendo portabilidade e saída documentada caso os limites do runtime gratuito sejam atingidos.

## 1. Decisão Arquitetural Vigente

1. **Compute e Runtime:** Next.js 16 (App Router) empacotado via `@opennextjs/cloudflare` para **Cloudflare Workers**, com `custom-worker.ts` na borda e orçamento estrito de bundle `< 2,80 MiB` gzip (teto Free = `3,00 MiB`).
2. **Persistência Única:** **Cloudflare D1 (SQLite)** como fonte da verdade para todos os módulos de domínio (migrações `0001`–`0005`, FKs compostas `(..., user_id)` e `d1.batch()`). Estado em memória (`globalThis`) foi removido da arquitetura de produção.
3. **Capas Enviadas e por Link:** Persistidas em BLOB na tabela `cover_files` no D1 (WebP ≤ `100 KB`/arquivo, cotas por usuário e global em `COVER_STORAGE_LIMITS`), sem R2 nesta fase e sem bibliotecas nativas (`sharp`/`canvas`/`jimp`) em `src/`.
4. **Identidade e Acesso:** **Cloudflare Access (Zero Trust, One-time PIN)** protege o Worker inteiro, validado criptograficamente em Web Crypto API (`RS256` + JWKS cacheado) e combinado com a tabela `allowed_emails` no D1. Login local (`AUTH_LOCAL_ENABLED="false"`) e modo demonstração (`DEMO_ENABLED="false"`) permanecem desligados.
5. **Backup:** Exportação semanal criptografada (`AES-256-GCM` + `scrypt`) fora da Cloudflare via `scripts/d1-backup.mjs` e `.github/workflows/d1-backup.yml`, somada ao Time Travel de 7 dias do D1.

---

## 2. Plano B — Migração para Vercel + Neon Postgres (+ Vercel Blob / R2)

### 2.1 Gatilhos de ativação

Acionar o Plano B (ou migrar antes para **Workers Paid US$ 5/mês** se o problema for apenas CPU) quando ocorrer qualquer um dos cenários abaixo:

- Erros recorrentes **`1102` (CPU > 10 ms)** no plano Workers Free que não possam ser reduzidos por cache/query;
- Bundle do Worker aproximando-se de **`3,00 MiB` gzip** impedindo novas bibliotecas essenciais;
- Necessidade de processamento de imagem/PDF no servidor ou otimização nativa do `next/image` em região `gru1` (São Paulo);
- Crescimento de `cover_files` acima da margem confortável do D1 Free (`5 GB`).

### 2.2 Mapeamento técnico da migração

| Camada             | Atual (Cloudflare)                                           | Plano B (Vercel + Neon)                                                                                                         |
| ------------------ | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| **ORM / Driver**   | `drizzle-orm/d1` + `sqliteTable` (`src/server/db/schema.ts`) | `drizzle-orm/neon-http` (ou `postgres-js`) + `pgTable`                                                                          |
| **Migrações**      | `migrations/0001..0005` (SQLite)                             | Portar DDL para Postgres (FKs compostas nativas, `BYTEA` para `cover_files` ou mover para Blob/R2)                              |
| **Capas binárias** | `cover_files` BLOB no D1                                     | **Vercel Blob** ou **Cloudflare R2** (URLs assinadas ou proxy autenticado)                                                      |
| **Autenticação**   | Cloudflare Access (`CF_Authorization`)                       | **Auth.js / Better Auth / Clerk** ou e-mail mágico com **Resend** + reativação do fluxo local endurecido (**A-03, A-04, A-05**) |
| **Empacotamento**  | `@opennextjs/cloudflare` + `wrangler.jsonc`                  | Deploy nativo Vercel (`regions: ["gru1"]`) removendo `custom-worker.ts` e adaptador OpenNext                                    |

### 2.3 Custo esperado e estimativa de esforço

- **Custo inicial (uso pessoal/amigos):** **US$ 0/mês** nos planos gratuitos (Vercel Hobby + Neon Free 0,5 GB + Resend 3.000 e-mails/mês) ou **US$ 20/mês** (Vercel Pro) caso exija SLA comercial/equipe.
- **Esforço realista:** **M/G (2 a 4 dias úteis)**, distribuídos em:
  1. Portar schema e migrações SQLite → Postgres + scripts de carga de dados (`1 dia`);
  2. Adaptar `orm-repository.ts` e transações `batch()` para Postgres + armazenamento de capas (`1 dia`);
  3. Trocar camada de entrada do Cloudflare Access por provedor de auth/e-mail + testes E2E (`1–2 dias`).
