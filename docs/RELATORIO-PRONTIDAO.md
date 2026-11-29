# Relatório de Prontidão do ReadingFlow

- **Data da auditoria:** 29/11/2026 (atualizado após conclusão do **Passo 0 — Higiene urgente**)
- **Escopo:** Auditoria inicial somente leitura (`main` @ `a4f089b`) + remediação local do Passo 0 (commits `1981bc3` → `63f9343` + commit final de normalização LF/Prettier; sem `git push`, sem `wrangler deploy` e sem tocar dados reais).
- **Integridade:** Nenhum dado real foi alterado e nenhum segredo, token, e-mail real ou dado pessoal foi incluído neste documento.

---

## 1. Resumo Executivo

### Veredito Geral: **NÃO PRONTO**

O ReadingFlow possui base visual cuidadosa, boa suíte unitária (242/242 testes passando) e infraestrutura inicial no Cloudflare Workers + D1, **mas apresenta bloqueadores críticos (P0) de persistência real de dados, segurança de autenticação e operação** que fariam os amigos perderem todo o acervo na primeira reciclagem de isolate do Worker, ficarem impossibilitados de recuperar senha ou travarem uns aos outros por compartilharem o mesmo IP (`127.0.0.1`).

### Os 5 Maiores Riscos

1. **[P0] Perda total de dados do acervo em produção (persistência apenas em RAM):** Das 10 pastas `src/features/*/actions.ts`, apenas `auth/actions.ts` chama o repositório D1 (`orm-repository.ts`) — e somente para `users`, `sessions` e `shelves` iniciais. **Nenhuma mutação de livros, capas, leituras, progresso, metas, avaliações, desejos, arrumação 3D, importação ou `undoLastAction` grava no Cloudflare D1.** Tudo fica apenas em `globalThis.__readingFlowMemoryStore` e desaparece a cada cold start ou troca de isolate.
2. **[P0] Uploads de capa e links importados são voláteis em RAM (R2 desabilitado):** `saveUserUploadedCover` e `saveToUserCoverBucket` guardam imagens apenas em `ws.uploadedCovers` / `globalThis.__readingFlowUserCoverBucket`. O Cloudflare R2 nem sequer está habilitado na conta (`code: 10042`). Toda capa enviada por upload ou link colado retorna `404` após cold start.
3. **[P0] Recuperação de senha e link mágico não enviam e-mail real:** `src/server/security/auth-mailer.ts` é um stub que apenas grava em um array em memória (`globalThis.__rfAuthMailOutbox`) e retorna `{ dispatched: true }`. Se um amigo esquecer a senha, jamais receberá código ou link.
4. **[P0] Proteção contra força bruta ineficaz no Workers e todos os usuários compartilham IP `127.0.0.1`:** `AUTH_TRUST_PROXY` está desligado (`false` por padrão e ausente nas variáveis do Worker), fazendo `extractTrustedClientIp()` devolver `"127.0.0.1"` para todos os amigos. Além disso, `src/server/security/auth-throttle.ts` lê contadores de bloqueio **somente de `Map` em memória** quando `getTestSqliteDatabase()` é `null` (sempre no Workers) e faz escrita _fire-and-forget_ no D1 sem `waitUntil`.
5. **[P0] Cloudflare Access não implementado, projeto indexável por buscadores e workflow do GitHub Pages expondo o repositório:** Não há validação de JWT do Cloudflare Access no código nem configuração de variáveis `CF_ACCESS_*`; `src/app/layout.tsx` define `robots: { index: true, follow: true }` sem `robots.txt`; e `.github/workflows/static.yml` publica `path: '.'` (todo o repositório) no GitHub Pages a cada push na `main`.

---

## 2. Tabela de Veredito por Área (1 a 10)

| #   | Área                              | Veredito              | Justificativa em uma linha                                                                                                                                                                                  |
| --- | --------------------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Repositório e build               | **Atenção**           | Lint, typecheck e 242 testes Vitest passam, mas há 8 arquivos sujos na `main`, 84 fora do Prettier, 3 vulnerabilidades moderadas em prod e workflow `static.yml` expondo o repo.                            |
| 2   | Deploy no Cloudflare              | **Atenção / Parcial** | Worker ativo (`052e5445`) com D1 único e migrations 0001/0002 aplicadas, mas sem `NEXT_PUBLIC_APP_URL`/`AUTH_TRUST_PROXY`, sem HSTS, sem `robots.txt` e métricas/subdomínio atual não verificáveis via CLI. |
| 3   | Acesso e autenticação             | **Não pronto (P0)**   | Access ausente, mailer é stub em RAM, throttle lê só da RAM no Workers, `AUTH_TRUST_PROXY=false` colide IPs em `127.0.0.1` e PBKDF2 100k (~13,4 ms) pressiona teto de 10 ms CPU Free.                       |
| 4   | Dados, privacidade e backup       | **Não pronto (P0)**   | Mutações de domínio e capas em upload não persistem no D1/R2, FKs compostas não existem como constraint no D1, sem rotina de backup/restore testado e contradições na landing/privacidade.                  |
| 5   | Funcionalidade (E2E)              | **Não pronto (P0)**   | Fluxos ricos no front e cobertos em testes locais, mas sem persistência D1 nas ações de domínio, sem rota `/importar` e sem execução ponta a ponta no staging atual.                                        |
| 6   | Desempenho, estabilidade e testes | **Atenção**           | `images.unoptimized: true` serve heróis `.jfif` de até 4,05 MB (e pré-carrega 2º = ~8 MB); teste de estresse é anterior ao D1 (21/11); Playwright e coverage não rodam no CI.                               |
| 7   | Mobile, PWA e acessibilidade      | **Atenção**           | Contraste estático dos 4 temas passa 100% (`check:contrast`), mas sem Wake Lock, sem Service Worker, sem teste em iPhone real e cores literais em telas fora do ESLint quebram temas escuros.               |
| 8   | Temas e interface                 | **Atenção**           | 4 temas + script anti-flash + scrollbars tokenizados existem, porém 42 arquivos (1.216 linhas) ainda têm cores literais (incl. auth, `/faq`, `/funcionalidades` e cronômetro do Foco).                      |
| 9   | Integrações e licenças            | **Atenção**           | Chaves Google/Hardcover como segredos e `CREDITS.md` completo, porém demo consome cota de APIs externas, sem alertas de cota e demo usa capas externas de obras protegidas (contrariando ADR-0006).         |
| 10  | Operação e contingência           | **Não pronto (P1)**   | `README.md` e `ADR-0006` desatualizados (citam memória/Vercel+Supabase), `docs/schema.md`, `docs/runbooks/` e Plano B (Vercel + Neon) não existem.                                                          |

---

## 3. Detalhamento por Área

### Área 1 — Repositório e build

- **Estado Git (`git status --short --branch`):** Branch `main` alinhada a `origin/main` no commit `a4f089b` (`chore: novo deploy com subdominio atualizado`), mas com **8 arquivos modificados fora de commit** (`+1175 / -794` linhas): `src/components/AddBookFormClient.tsx`, `BackfillCoversModal.tsx`, `CoverEditionPicker.tsx`, `src/features/catalog/cover-search-rules.ts`, `src/server/catalog/cover-search.ts`, `src/server/landing/landing-layouts.generated.ts`, `src/server/store/memory-repository.ts` e `tests/shelf-and-cover-chain.test.ts`.
- **Branches existentes:** `main`, `exp/cloudflare` (e respectivas remotas).
- **Arquivos ignorados e varredura de segredos:** `.gitignore` cobre `.env`, `.env.*` (exceto `.env.example`), `.dev.vars*`, `*.db*`, `*.sqlite*`, `.next/`, `.open-next/`, `.wrangler/`, `test-results/`, `playwright-report/` e `loadtest/latest-results.json`. Nenhum `.env.local` ou `.dev.vars` existe na raiz. Varredura em todo o histórico Git por arquivos `.env*`, `*.pem`, `*.key`, `*.db`, `*.sqlite*` e padrões `AIzaSy`, `BEGIN PRIVATE KEY`, `eyJhbGciOi` retornou **0 ocorrências**.
- **Lockfile e versões:** `npm ls --depth=0` íntegro (sem _missing_ ou _extraneous_) e `npm ci --dry-run` limpo (2 avisos informativos de `install-scripts` para `esbuild` e `workerd`).
  - **Node.js:** `v24.21.0` · **npm:** `11.19.0`
  - **Next.js:** `16.4.5` · **React / React DOM:** `19.3.1`
  - **Wrangler:** `4.166.0` (atualização disponível `4.169.1`) · **@opennextjs/cloudflare:** `1.20.18`
  - **Override importante:** `package.json` fixa `@opennextjs/aws > cookie: "^0.7.2"` para contornar Error 1101.
- **Conflitos de peer dependencies (ESLint 10 × 9):** **Resolvido.** `eslint` está fixado em `^9.39.5`, compatível com `eslint-config-next@16.4.5` (ESLint `10.16.0` aparece apenas em `npm outdated`, sem conflito instalado).
- **Vulnerabilidades (`npm audit`):**
  - **Produção (`npm audit --omit=dev`):** **3 moderadas** (`glob` 9.0.0–14.0.1 e `minimatch` 7.0.0–11.0.0, transitivas de `@opennextjs/cloudflare` — `GHSA-3g3m-2fjr-6pw4` e `GHSA-g3hv-75wg-m249`). **0 altas, 0 críticas.**
  - **Total incl. desenvolvimento (`npm audit`):** **9 moderadas** (as 3 acima + 6 em `@typescript-eslint/*` via `minimatch`). **0 altas, 0 críticas.**
- **Verificações locais:**
  - `npm run lint`: **PASSOU** (0 erros, 0 avisos; `check-no-middleware.mjs` OK).
  - `npm run typecheck`: **PASSOU** (`tsc --noEmit`, 0 erros).
  - `npm test`: **PASSOU** (55 arquivos, 242/242 testes).
  - `npm run check:contrast`: **PASSOU** (todos os 4 temas ≥ AA).
  - `npm run check:images`: **PASSOU** (0 avisos — mas não barra `.jfif` de 4 MB quando `unoptimized: true`).
  - `npm run format:check`: **FALHOU** (84 arquivos com divergência de formatação Prettier).
  - `npm run build`: não reexecutado para não mutar `landing-layouts.generated.ts` nem `.next/` durante auditoria somente leitura (build anterior presente em `.next/` de 29/11/2026 13:31).
- **CI (`.github/workflows/`):**
  - `ci.yml` executa em push/PR na `main`: `npm ci`, `check:middleware`, `lint`, `typecheck`, `test` e `build`. **Não executa** Playwright E2E, `check:contrast:rendered`, `format:check` nem `opennextjs-cloudflare build`.
  - **Achado crítico:** `.github/workflows/static.yml` (template padrão do GitHub Pages) roda em todo push na `main` com `actions/upload-pages-artifact@v3` e `path: '.'` — tentando publicar **todo o repositório** como site estático público!
- **Quebras de linha:** `.gitattributes` (`* text=auto eol=lf` + binários) e `.editorconfig` (`end_of_line = lf`, `indent_size = 2`) configurados corretamente; porém `.github/workflows/static.yml` e `src/app/layout.tsx` ainda apresentam CRLF no working tree.

---

### Área 2 — Deploy no Cloudflare

- **Versão ativa (`npx wrangler versions view 052e5445-5b14-47e9-a5f6-8d80181ef122 --json`):**
  - **Version ID:** `052e5445-5b14-47e9-a5f6-8d80181ef122` (versão nº 23, criada em `2026-11-23T06:39:53Z`, 100% do tráfego).
  - **Compatibility Date:** `2026-11-01` · **Compatibility Flags:** `nodejs_compat`, `global_fetch_strictly_public`.
  - **Bindings ativos:**
    - `env.DB` → D1 Database `readingflow-db` (`a0bd...411e`) — **confirmado único binding D1** (o duplicado `readingflow_db` presente na versão `5bf5977d` foi removido).
    - `env.ASSETS` → Assets estáticos (`.open-next/assets`, `serve_directly: true`).
    - R2: **não habilitado** na conta (`npx wrangler r2 bucket list` → `Please enable R2 through the Cloudflare Dashboard. [code: 10042]`).
  - **Variáveis de ambiente (`vars`) ativas:** apenas `DEMO_ENABLED = "true"`. **Ausentes na versão ativa:** `NEXT_PUBLIC_APP_URL` (existia na versão `5bf5977d` e foi sobrescrita nos deploys seguintes via `wrangler.jsonc`) e `AUTH_TRUST_PROXY`.
  - **Segredos presentes (apenas nomes, `npx wrangler secret list`):** `AUTH_HMAC_SECRET`, `GOOGLE_BOOKS_API_KEY`, `HARDCOVER_API_TOKEN`, `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`.
- **Migrações D1 remotas × repositório:**
  - Repositório (`migrations/`): `0001_initial.sql`, `0002_hardening_d1_fks_covers_sessions.sql`.
  - Remoto (`SELECT id, name, applied_at FROM d1_migrations`): **ambas aplicadas** (`0001` em `2026-11-22 18:26:30`; `0002` em `2026-11-23 04:49:14`); `npx wrangler d1 migrations list readingflow-db --remote` retornou `✅ No migrations to apply!`.
  - Região do D1 remoto (`wrangler d1 info`): **`ENAM`** (Leste da América do Norte, _read replication_ desabilitado, 16 tabelas, tamanho atual `270 kB`, `0` queries nas últimas 24h).
- **Tamanho do Worker, startup, CPU e cotas (Plano Gratuito):**
  - Artefato local `.open-next/server-functions/default/handler.mjs`: **7,33 MiB raw / 1,95 MiB gzip**; registro do último deploy no commit `c81530f`: **2,33 MiB gzip** (abaixo do limite Free de **3 MiB gzip**, com margem de ~686 KiB).
  - **Não verificável via CLI:** startup time (ms), CPU por rota (p50/p95/p99), erros `1101`/`1102` dos últimos 7 dias e consumo de requisições/dia (Workers Analytics não é exposto pelo `wrangler` CLI; passos no painel estão na Seção 8).
- **Rotas publicadas (inventário de `src/app/`):**
  - **Públicas/Marketing:** `/`, `/sobre`, `/funcionalidades`, `/faq`, `/ajuda`, `/termos`, `/privacidade`, `/manifest.webmanifest`.
  - **Autenticação:** `/entrar`, `/criar-conta`, `/recuperar-senha`, `/onboarding`.
  - **Área autenticada (`(app)`):** `/painel`, `/estantes`, `/estante-3d`, `/estante-3d/arrumar`, `/livros/[id]`, `/adicionar`, `/desejos`, `/leitura`, `/leitura/foco`, `/metas`, `/estatisticas`, `/evolucao`, `/explorar`, `/generos/[slug]`, `/configuracoes`. _(Nota: `/importar` **não existe**)._
  - **API:** `/api/health`, `/api/session`, `/api/export`, `/api/suggestions`, `/api/catalog/{search,cover,hydrate}`, `/api/covers/search`, `/api/covers/file/[userId]/[editionId]/[fileName]`, `/api/auth/{login,signup,password-reset,magic-link,change-password}`.
  - **Internas/Dev:**
    - `/api/internal/loadtest` → guarda em código (`src/app/api/internal/loadtest/route.ts:36-41`) retorna **HTTP 404** quando `NODE_ENV === "production"` ou `LOADTEST_ALLOW !== "1"`.
    - `/dev/themes` → guarda em código (`src/app/dev/themes/page.tsx:115-117`) chama `notFound()` (**HTTP 404**) quando `NODE_ENV === "production"`.
    - _Ressalva:_ confirmação HTTP remota não pôde ser executada porque o subdomínio anterior (`readingflow.<subdominio-antigo>.workers.dev`) retornou `ENOTFOUND` após a troca de subdomínio do commit `a4f089b` e a nova URL não está salva no repositório nem em `vars`.
- **Cabeçalhos de segurança, cookies, CORS, cache e `robots`:**
  - Configurados em `next.config.ts`: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(self), microphone=(), geolocation=()`, `CSP` (com `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`, `connect-src 'self'`, sem `'unsafe-eval'` em produção, mas com `'unsafe-inline'` em `script-src` e `style-src`).
  - **Falta `Strict-Transport-Security` (HSTS)** em `next.config.ts`.
  - **Cookies:** `rf_session_id` (1d ou 30d), `rf_known_device` (90d) e `rf_demo_session` (2h) usam `httpOnly: true`, `sameSite: "lax"`, `secure: NODE_ENV === "production"`, `path: "/"`. Cookies de preferência visual (`rf_theme`, `rf_density`, `rf_motion`, `rf_fx`) são `httpOnly: false` (necessário para o script anti-flash).
  - **CORS:** nenhum cabeçalho `Access-Control-Allow-*` permissivo (same-origin por padrão).
  - **Cache:** rotas autenticadas em `next.config.ts:76-88` enviam `Cache-Control: private, no-store` e `X-Robots-Tag: noindex, nofollow`. Rotas `/api/auth/*` enviam `Cache-Control: no-store, max-age=0`.
  - **`robots` / `noindex` (FALHA para projeto só para amigos):** Não existe `src/app/robots.ts` nem `public/robots.txt`, e `src/app/layout.tsx:79-82` define explicitamente `robots: { index: true, follow: true }` (tornando `/`, `/sobre`, `/faq`, `/entrar`, `/criar-conta` indexáveis!).
- **Versões anteriores e rollback:** 10 versões históricas listadas em `npx wrangler versions list` (de `dc5a56c8` a `052e5445`). Rollback é suportado via `npx wrangler rollback` ou `npx wrangler versions deploy <version-id>@100`. **Rollback ainda não foi testado** (nem documentado em runbook).

---

### Área 3 — Acesso e autenticação

- **Cloudflare Access:** **PENDENTE / NÃO IMPLEMENTADO.** Busca em todo `src/` e `docs/` por `cf-access`, `CF_ACCESS`, `ACCESS_AUD` e `Cloudflare Access` retornou **0 ocorrências de código**. Nenhuma variável ou segredo de Access está no Worker. Consequentemente, não há validação de assinatura JWKS, `aud`, `iss` ou `exp`, e requisições sem JWT passam livremente para a aplicação pública.
- **Fluxos de autenticação (código × staging):**
  - **Cadastro (`/criar-conta` e `/api/auth/signup`):** cria usuário em D1 (`ormCreateUser`), cria 3 estantes iniciais (`ormInsertShelves`), checa senha vazada no HIBP (k-anonymity), retorna resposta uniforme no endpoint API. _Porém_, não envia confirmação real de e-mail (`AUTH_REQUIRE_EMAIL_CONFIRMATION=false` e mailer é stub).
  - **Login e Logout:** `signInWithEmailAction` reidrata conta do D1 em cold start (`hydrateUserFromD1ByEmail`), grava sessão apenas como HMAC-SHA256 `token_hash` em `sessions` com `expires_at` e revoga no logout (`ormDeleteSession`).
  - **Recuperação de senha e Link mágico (QUEBRADOS EM PRODUÇÃO):** `issueOneTimeAuthSecret` grava corretamente o hash em `auth_secrets` (D1), mas `dispatchAuthEmail()` em `src/server/security/auth-mailer.ts:74-87` **não integra nenhum provedor SMTP/Resend/Cloudflare Email** — apenas faz `outbox.push(...)` em memória local e devolve `{ dispatched: true }`. Nenhum e-mail é entregue.
  - **Demo somente leitura:** stateless via cookie assinado HMAC (`rf_demo_session`, TTL 2h, zero PII), **zero acesso ao D1** (verificado em `tests/demo-readonly-stateless.test.ts` e `memory-repository.ts:1349-1355`), bloqueando mutações com `DEMO_READONLY_ERROR`. _Ressalva:_ commit `164fa8a` reabriu `GET /api/covers/search` para a sessão demo (chamando APIs externas pagas/cotadas).
  - _Fluxos ao vivo no staging:_ não executados remotamente por ausência do subdomínio atualizado.
- **Hardening, KDF, CPU, bloqueio e isolamento:**
  - **Hash de senha:** Web Crypto `PBKDF2-SHA256`, `100.000` iterações, salt 128 bits (`src/server/security/password.ts`). Benchmark local em Node v24 (10 amostras): **13,42 ms de média** (min `13,08 ms`, max `14,52 ms`). No Cloudflare Workers Free (limite de **10 ms de CPU** por invocação), embora `crypto.subtle` rode em C++/BoringSSL, o conjunto PBKDF2 + SSR/D1 apresenta risco real de `Error 1102` e precisa ser medido no Worker real.
  - **Anti-enumeração e tempo equalizado:** mensagem única `"E-mail ou senha incorretos."`, dummy PBKDF2 para e-mail inexistente, `equalizeAuthResponseTime` (mín. 600 ms + jitter 0–80 ms), verificado em `tests/auth-hardening-security.test.ts` (200 × 200 amostras).
  - **FALHA CRÍTICA no bloqueio progressivo (`3 falhas → 60 s`) no Workers:** Em `src/server/security/auth-throttle.ts:85-143`, `readAttemptRow()` e `readAttackModeUntilMs()` só consultam o banco quando `getTestSqliteDatabase()` existe (apenas no Vitest!). No Cloudflare Workers, **sempre leem dos `Map` em memória (`memAttempts`, `memAttackModeUntilMs`)**, e a escrita em D1 é _fire-and-forget_ (`void d1.prepare(...).run().catch(() => {})` sem `ctx.waitUntil`). O bloqueio zera em cold starts e não é compartilhado entre isolates!
  - **FALHA CRÍTICA de IP compartilhado (`127.0.0.1`):** `AUTH_TRUST_PROXY` tem padrão `false` (`auth-config.ts:130`) e não está definido em `wrangler.jsonc` nem no Worker ativo. Logo, `extractTrustedClientIp()` retorna `"127.0.0.1"` para **todos os usuários em produção** — falhas de um amigo disparam bloqueio de IP (`10 falhas / 5 min`) e rate limit de demo para todos os outros!
  - **Logs:** `src/server/security/auth-logger.ts` redige recursivamente senhas, tokens, cookies e e-mails, trunca IPv4 em `/24` e IPv6 em `/64`, e usa apenas `account_hash` (16 chars do HMAC).
  - **Sessões (`sessions`):** migração `0002` recriou `sessions` com `token_hash PRIMARY KEY`, `user_id REFERENCES users(id) ON DELETE CASCADE`, `expires_at` e `created_at`.
  - **Testes de isolamento A/B:** `tests/d1-isolation-ab-exhaustive.test.ts` **passa localmente**, mas roda contra o adaptador SQLite em memória do Vitest (`tests/setup-sqlite.ts`), **não** contra o D1 remoto/staging.

---

### Área 4 — Dados, privacidade e backup

- **FALHA CATASTRÓFICA DE PERSISTÊNCIA (D1 × RAM):** Varredura em todos os arquivos `src/features/*/actions.ts` e busca por importações de `orm-repository` em `src/` provou que **apenas 3 arquivos** importam `@/server/db/orm-repository`:
  1. `src/features/auth/actions.ts` (grava apenas `users`, `sessions` e `shelves` iniciais; não grava `user_settings` nem `undoLastAction`);
  2. `src/server/store/memory-repository.ts` (apenas leitura de hidratação no cold start);
  3. `src/app/api/internal/loadtest/route.ts` (404 em produção).
  - **Os outros 9 módulos (`catalog`, `reading`, `shelves`, `goals`, `ratings`, `wishlist`, `settings`, `suggestions`, `portability`) têm 0 chamadas ao ORM/D1!** Toda adição/edição de livro, atualização de progresso, conclusão de leitura, meta, avaliação, desejo, capa escolhida/travada (`cover_locked`), arrumação da Estante 3D e importação CSV/JSON altera apenas o objeto em memória do isolate e **é perdida irreversivelmente** no próximo cold start ou troca de isolate.
- **Schema real × `docs/schema.md`:** O arquivo `docs/schema.md` **não existe no repositório**. No D1 remoto (`sqlite_master`), existem 14 tabelas de aplicação + `d1_migrations` + `_cf_KV`, com `user_id` e 27 índices compostos cobrindo painel, estantes, leituras e sessões.
- **FKs compostas:** `PRAGMA foreign_keys` está ativo (`1`), porém **nenhuma tabela além de `sessions` possui constraint `FOREIGN KEY`** no `CREATE TABLE` remoto do D1! A migração `0002_hardening_d1_fks_covers_sessions.sql` criou apenas `UNIQUE INDEX` em `(id, user_id)` para `works`, `editions` e `shelves`, sem recriar as tabelas com `FOREIGN KEY (work_id, user_id) REFERENCES works(id, user_id)` — o isolamento referencial fica dependente apenas da camada de aplicação.
- **Capas por usuário (`cover_locked`) e exclusão de conta:** Colunas `cover_url`, `cover_source`, `cover_locked`, `cover_selected_at`, `spine_color` e `spine_accent` existem em `library_items` (D1) e são testadas no `orm-repository.ts`, mas nunca são gravadas pelas `actions.ts` reais. Capas enviadas por upload/link vivem só em RAM (`ws.uploadedCovers`). `deleteMyAccountAction` executa `ormDeleteUser` em `d1.batch` (12 tabelas) com `.catch(() => {})` silencioso (engolindo falhas de banco) e não limpa linhas da conta em `auth_login_attempts`.
- **Exportação JSON/CSV (`/api/export`):** Implementada com validação Zod, neutralização de fórmulas CSV (`=`, `+`, `-`, `@`), `Cache-Control: private, no-store` e bloqueio para demo (`403`). Funciona sobre o workspace em memória, mas refletirá dados vazios após cold start enquanto as `actions.ts` não gravarem no D1.
- **Backup e restauração:** **Não existe rotina automatizada de backup** (nenhum workflow cron de exportação do D1 nem script de backup externo). O D1 possui Time Travel ativo (bookmark verificado via `npx wrangler d1 time-travel info readingflow-db`, janela de **7 dias** no plano gratuito). **Restauração nunca foi testada** em banco de staging (não existe banco D1 de staging separado).
- **Política de privacidade e Termos × comportamento real:**
  - `docs/legal/politica-de-privacidade.md` e `termos-de-uso.md` ainda estão marcados como _"Rascunho para Revisão Jurídica"_.
  - **Omissões relevantes:** não listam cookies (`rf_session_id`, `rf_known_device` 90 dias, `rf_demo_session`, `rf_theme`/`rf_density`/`rf_motion`/`rf_fx`), não informam retenção de logs de auditoria (`90 dias`, IP truncado `/24` ou `/64`), não informam transferência internacional de dados para Cloudflare D1 na região **`ENAM` (EUA)**, nem citam **Hardcover API** e **Have I Been Pwned** (envio de prefixo SHA-1 de senhas no cadastro/troca).
  - **Divergência factual:** afirmam _"cópias de segurança criptografadas expiram em até 30 dias"_, mas não há rotina de backup e o Time Travel do D1 gratuito retém apenas **7 dias**.
- **Promessas da landing × recursos existentes:**
  - **"Sem anúncios" / "Sem analytics de terceiros" / "Exportação JSON e CSV":** consistentes com o código.
  - **Contradição direta sobre Goodreads:** a landing `/` (`src/app/(marketing)/page.tsx:51-52`) diz corretamente **"Em breve"** para importação do Goodreads, mas `/faq` (`faq/page.tsx:17-18`), `/funcionalidades` (`funcionalidades/page.tsx:41`) e `LandingAnalyticsShowcase.tsx:206` afirmam que a importação do Goodreads com pré-visualização e rollback **já está disponível ("Sim. Oferecemos...")** — embora a rota `/importar` **não exista** em `src/app/`!
  - **Divergência técnica em `/faq`:** `/faq` (`faq/page.tsx:22`) afirma que a estante 3D usa **Three.js**, quando na realidade ela é implementada em CSS 3D (sem Three.js instalado).

---

### Área 5 — Funcionalidade (roteiro ponta a ponta)

> **Limitação de ambiente:** Como o subdomínio ativo na Cloudflare não está configurado no repositório (e não se deve tocar em dados reais), nenhum fluxo foi executado ao vivo contra staging remoto. A matriz abaixo combina verificação estática de código + cobertura dos 242 testes Vitest e dos 8 arquivos Playwright existentes no repositório.

| Fluxo / Recurso                                                           | Estado (código/testes locais) | Estado no deploy real (D1)   | Evidência / Observação                                                                                                                                     |
| ------------------------------------------------------------------------- | ----------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Onboarding e estados vazios                                               | Passou (local)                | **Falhou (P0)**              | `onboardingCompleted` persiste em `users`, mas `onboardingGuide` (`settings/actions.ts`) não grava no D1.                                                  |
| Painel: KPIs, 0/1/vários livros, registro rápido, concluir, desfazer      | Passou (local)                | **Falhou (P0)**              | `updateReadingProgressAction`, `finishReadingAction` e `undoLastAction` são RAM-only (perdem-se no cold start).                                            |
| Painel: metas "No ritmo / Dá para alcançar / Meta ambiciosa" e calendário | Passou (local)                | **Falhou (P0)**              | Rótulos corretos em `StatusBadge.tsx` e `pt-BR.ts`; porém `goals/actions.ts` não persiste no D1.                                                           |
| Estante 3D: filtros, hover/toque, ficha rápida, 500 livros, sem overflow  | Passou (local)                | **Não verificado (staging)** | `VirtualBookshelf` virtualizado (500 livros = 788 nós DOM, 54,7 FPS local); testes mobile toque em Vitest.                                                 |
| "Arrumar estante": arrastar, `+`, nova prateleira, salvar, sair pendente  | Passou (local)                | **Falhou (P0)**              | `beforeunload` e nova prateleira existem (`ArrangeShelfStudio.tsx`), mas `saveShelfCustomizationAction` não grava no D1.                                   |
| Capas: seletor edição, colar link, upload, "sem capa", travada, erro 429  | Passou (local)                | **Falhou (P0)**              | Cadeia + proteção contra 429 OK em testes; **upload/link ficam só em RAM** e `updateEditionCoverAction` não grava no D1.                                   |
| Canto de Foco: iniciar/pausar/finalizar, sons/mixer, segundo plano        | Parcial (local)               | **Parcial / Não verificado** | Relógio usa `Date.now()` + `visibilitychange`; mixer Web Audio OK; **sem Wake Lock** e cores fixas quebram temas escuros.                                  |
| Explorar e Desejos                                                        | Passou (local)                | **Falhou (P0)**              | UI completa, mas `wishlist/actions.ts` e `suggestions/actions.ts` não persistem no D1.                                                                     |
| Evolução e Estatísticas                                                   | Passou (local)                | **Não verificado (staging)** | Sem erros nos testes locais; dependente dos dados de leitura persistidos no D1.                                                                            |
| Busca global (`Ctrl+K` / `Cmd+K`)                                         | Passou (local)                | **Não verificado (staging)** | Implementada em `GlobalSearchBar.tsx:35` e `ExplorarSearchAndDiscoveryClient.tsx:47` (testada em Vitest).                                                  |
| Adicionar, editar e excluir livro                                         | Passou (local)                | **Falhou (P0)**              | `catalog/actions.ts` e `shelves/actions.ts` não persistem no D1.                                                                                           |
| Configurações (tema, densidade, animações, háptico)                       | Parcial (local)               | **Parcial (P0)**             | Tema/densidade/motion salvam em `users` (D1) + cookies; **háptico (`updateHapticsPreferenceAction`) e sons ambiente não gravam no D1**.                    |
| Atalhos e links da landing                                                | Parcial                       | **Divergente**               | Links `/sobre`, `/funcionalidades`, `/faq`, `/ajuda`, `/termos`, `/privacidade` existem, mas `/faq` e `/funcionalidades` prometem `/importar` inexistente. |
| Importação CSV / Goodreads                                                | **Falhou (sem rota UI)**      | **Falhou**                   | `features/portability/actions.ts` existe sem página `/importar` em `src/app/` e sem persistência D1.                                                       |

---

### Área 6 — Desempenho, estabilidade e testes

- **Lighthouse (mobile e desktop — landing e painel), INP e LCP reais:** **Não verificável remotamente** sem o subdomínio ativo; não foi executado localmente para não subir servidor/alterar artefatos. Comandos para o dono na Seção 8.
- **Nitidez e peso do Hero (`HeroRotator.tsx` + `next.config.ts`):**
  - `HeroRotator.tsx:137` passa `quality={85}` e `sizes="100vw"` ao `next/image`, **mas `next.config.ts:45` ativa `images: { unoptimized: true }`**!
  - Como resultado, o navegador recebe os arquivos **brutos sem otimização** de `public/landing-layouts/` (111 arquivos, **141,38 MB** no total): imagens desktop `.jfif` de **3,66 MB a 4,05 MB cada**, e variantes mobile `.webp` de **540 KB a 732 KB cada**.
  - Além disso, `HeroRotator.tsx:155-171` monta uma segunda imagem (`data-hero-layer="next"`) logo após a primeira carregar, consumindo **~8 MB no desktop** em um único acesso à landing.
  - O SSR renderiza `activeIndex = null` até o `useEffect` no cliente (atrasando o LCP até a hidratação do JS).
  - Há ainda **8,80 MB de arquivos órfãos** em `public/images/` (6,14 MB) e `public/figma-assets/` (2,66 MB) sem nenhuma referência em `src/`.
- **JS por rota (`.next/static/chunks` do último build):** 52 arquivos JS somando **2.159,3 KB raw / 640,8 KB gzip** no total do app (maior chunk individual: `122,1 KB gzip`, seguido de `71,6 KB` e `45,9 KB`); CSS total `47,7 KB gzip`. _(Breakdown exato por rota requer rodar build ou Lighthouse/analyzer em produção)._
- **Console, hidratação e erro React #607 em `/estatisticas`:**
  - `ScrollReveal` foi corrigido no commit `ab9ee95` (testado em `tests/scroll-reveal-hydration.test.tsx`).
  - Existe suíte dedicada `e2e/estatisticas-react-607.spec.ts` validando zero erros de console, zero React #607 e ≤ 8 requisições RSC nas trocas de filtro em `/estatisticas` e rotas principais. **Não foi reexecutada contra o deploy Cloudflare atual.**
- **Memória no Canto de Foco:** `AmbientAudioEngine` usa singleton com 1 `AudioContext`, cache de `AudioBuffer` e limite de 3 camadas; teste `tests/loadtest-ui-burst-and-scale.test.ts` (50 ciclos) passa no Vitest/jsdom. Vazamento real de heap em sessão longa no navegador mobile não foi medido ao vivo.
- **Teste de estresse (`loadtest/latest-results.json`):**
  - **Foi executado em `2026-11-21T18:06:09Z`**, porém em **`smokeMode: true`**, contra `http://127.0.0.1:3105` (Node local + `node:sqlite`) — **ANTES da migração para Cloudflare Workers + D1 + Web Crypto PBKDF2 (22–23/11)**.
  - Números registrados naquela execução: `simultaneous_logins` (100 VUs, 0% erro, p95 `173,7 ms`), `authenticated_navigation` (30 VUs, 0% erro, p95 `1.181,4 ms`), `spike_50vus_10x` (p95 `2.670,6 ms`, `heapDriftMb: +83,8 MB` de `138,7 MB` para `222,5 MB`), `books_500_cpu_1x` (`54,7 FPS`, `788` nós DOM), `books_500_cpu_4x` (`44,9 FPS`), `books_2000_cpu_4x` (`26,5 FPS`, hidratação `2.482 ms`), `monkeyTest` (2.492 ações, 0 erros).
  - **Nunca foi reexecutado contra o Worker/D1.**
- **Estado dos testes:**
  - **Vitest:** **55/55 arquivos, 242/242 testes passando** (`23,30 s`).
  - **Cobertura (`npm run test:coverage`):** **indisponível** — nenhum pacote `@vitest/coverage-v8` ou `@vitest/coverage-istanbul` está instalado.
  - **Playwright (`e2e/`):** 8 arquivos (`estatisticas-react-607`, `landing-polish`, `r0-critical-flows`, `shelf-studio-backdrop`, `stage4-goals-and-onboarding`, `stage5-estante-3d-and-covers`, `stage6-microinteractions`, `theme-visual-regression`) configurados para `mobile-chrome` (390×844) e `desktop-chrome` (1440×900). **Não rodam no CI** e não foram executados nesta auditoria somente leitura.

---

### Área 7 — Mobile, PWA e acessibilidade

- **Matriz de larguras (360 / 390 / 412 / 768 px):** `playwright.config.ts` testa `390×844` e `1440×900`; `360`, `412` e `768 px` não possuem verificação automatizada nem foram inspecionadas ao vivo no staging.
- **Toque, hover e teclado:**
  - Estante 3D no toque validada em `tests/mobile-shelf-touch.test.tsx` (1º toque seleciona, 2º abre ficha — não depende de hover).
  - Alvos de toque ≥ 44 px aplicados nos principais botões/links (`min-h-[44px]`), porém há exceções visíveis em código (ex.: botão de hotspot `h-7 w-7` = 28 px em `HeroRotator.tsx:201` — restrito a `lg:block`).
  - Teclado virtual em formulários e modais móveis não foi testado em dispositivo real.
- **PWA:**
  - `src/app/manifest.ts` presente (`display: "standalone"`, `start_url: "/"`, `lang: "pt-BR"`, 3 ícones PNG reais em `public/icons/`: `pwa-192.png`, `pwa-512.png`, `pwa-maskable-512.png`).
  - `appleWebApp` configurado em `src/app/layout.tsx:83-87`.
  - **Não existe Service Worker** (`sw.js`) — o app é instalável como atalho web, mas sem suporte offline ou cache de casca.
- **Wake Lock:** **AUSENTE.** Busca por `wakeLock` em todo `src/` retornou **0 ocorrências** — a tela do celular bloqueará durante sessões no Canto de Foco.
- **Acessibilidade e contraste:**
  - `npm run check:contrast`: **PASSOU 100%** nos 4 temas (`caderno`, `dark-academia`, `escandinavo`, `gotico`), incluindo paleta de gráficos CVD (ΔE ≥ 11,4) e scrollbars (≥ 3,3:1).
  - `npm run check:contrast:rendered` (via Playwright) não roda no CI nem foi executado ao vivo.
  - `@axe-core/playwright` é usado em `e2e/r0-critical-flows.spec.ts` (não roda no CI).
  - `prefers-reduced-motion`: suportado via `data-motion` e testado em `e2e/stage6-microinteractions.spec.ts`.
  - **Risco real de contraste em temas escuros:** cores literais escuras como `text-[#1C1815]` e `text-[#5B4D44]` no mostrador do Canto de Foco (`FocusReadingSessionClient.tsx:200,241`) e cartões claros fixos em `/entrar`, `/criar-conta`, `/recuperar-senha`, `/faq`, `/funcionalidades` e `/sobre` escapam do `check:contrast` e comprometem legibilidade nos temas escuros.

#### Roteiro de Smoke Test em iPhone Real (para o dono executar)

1. Abrir a URL de staging/produção no **Safari (iOS)** → _Compartilhar → Adicionar à Tela de Início_ → abrir pelo ícone instalado e validar barra superior (`black-translucent`) e ausência de rolagem horizontal.
2. Em `/entrar`, `/adicionar` e `/livros/[id]`, tocar em inputs de texto/número: verificar que o Safari não dá zoom forçado (`font-size >= 16px`), o teclado numérico abre em páginas/ISBN e o botão "Salvar" permanece acessível acima do teclado.
3. Em `/estante-3d`, testar 1º toque (seleciona livro/ficha rápida) e 2º toque (abre drawer); rolar 100+ livros sem travamento.
4. Em `/leitura/foco`, iniciar o cronômetro e ligar 2 sons ambiente (ex.: Chuva + Lareira):
   - Verificar que **sem Wake Lock** a tela apagará no tempo padrão do iOS (confirmar se incomoda).
   - **Bloquear a tela por 2 minutos** com áudio tocando: no iOS Safari, `Web Audio API` tende a suspender o `AudioContext` com a tela bloqueada; confirmar se o áudio para e se o cronômetro ressincroniza corretamente ao desbloquear (`visibilitychange`).

---

### Área 8 — Temas e interface

- **4 temas e anti-flash:** `caderno`, `dark-academia`, `escandinavo` e `gotico` configurados em `src/styles/themes/*.css`. `buildThemeInitScript()` (`src/lib/themes/theme-init-script.ts`) roda inline no `<head>` antes da pintura, lendo cookies `rf_theme`/`rf_density`/`rf_motion`/`rf_fx` e `prefers-color-scheme` sem FOUC.
- **Persistência de preferência:** gravada em cookies + `users` no D1 (`updateThemePreferencesAction`).
- **Barras de rolagem por tema:** implementadas em `src/styles/globals.css:711-744` (`scrollbar-color` + fallback `::-webkit-scrollbar`) com tokens `--scrollbar-track`, `--scrollbar-thumb` e `--scrollbar-thumb-hover` nos 4 temas e contraste validado pelo `check:contrast`.
- **Estados de carregamento, vazio e erro:** existem 7 `loading.tsx` (`(app)`, `painel`, `estantes`, `estante-3d`, `estatisticas`, `leitura`, `leitura/foco`), 4 `error.tsx` + `global-error.tsx`, além de `DashboardBlockEmpty`/`DashboardBlockError`.
- **Varredura de cores literais fora de tokens (`grep` em `src/`):**
  - Excluindo `src/styles/themes/`, `design-tokens`, arquivos de capa/lombada/decoração 3D e linhas `theme-exempt`, foram encontrados **42 arquivos e 1.216 linhas com cores literais** (`#hex`/`rgb`/`rgba`/`hsl`).
  - Motivo de o lint passar: `eslint.config.mjs:11-53` aplica `readingflow/no-hardcoded-colors` apenas a uma _whitelist_ de 40 arquivos — deixando de fora `FocusReadingSessionClient.tsx` (72 ocorrências), `BookSlideOverDrawer.tsx` (44), `CoverEditionPicker.tsx` (43), `recuperar-senha/page.tsx` (34), `criar-conta/page.tsx` (30), `entrar/page.tsx` (27), `BookShowcaseModal.tsx` (27), `sobre/page.tsx` (24), `funcionalidades/page.tsx` (12) e `faq/page.tsx` (10).
- **Capturas dos 4 temas nas rotas principais:** não capturadas ao vivo por indisponibilidade do subdomínio publicado; existe `e2e/theme-visual-regression.spec.ts` pronto para rodar localmente/staging.

---

### Área 9 — Integrações e licenças

- **Segredos de terceiros no servidor:** `GOOGLE_BOOKS_API_KEY` e `HARDCOVER_API_TOKEN` existem como segredos no Cloudflare Workers (`npx wrangler secret list`), nunca expostos com `NEXT_PUBLIC_`, e sanitizados nos logs (`cover-search/route.ts:57-59`).
  - **Não verificável pelo repositório/wrangler:** se a chave do Google Cloud está restrita exclusivamente à **Books API** e se há **alertas de cota/faturamento** configurados no Google Cloud Console (passos na Seção 8).
  - **Sem monitoramento de cota no app:** não há contador persistente nem alerta de cota no código (`dailyQuotaPerProvider: 800` existe só em RAM no `providers.ts` para lookup ISBN, não em `cover-search.ts`).
  - **Exposição na demo:** `GET /api/covers/search` permite chamadas de sessões demonstrativas (`route.ts:131-142`), podendo consumir cotas reais de Google Books e Hardcover sem conta.
- **Cadeia de capas:** `BrasilAPI (ISBN) → Google Books → Open Library → Hardcover → [Apple iTunes se ENABLE_APPLE_BOOKS_COVERS=true] → fallback manual/tipográfico`. Erros `429`/`403`/timeout retornam `apiUnavailable: true` e não são cacheados como "sem capa" (`cover-search.ts:187-192`). Cobertura validada por 12 testes unitários em `tests/shelf-and-cover-chain.test.ts` (com alterações locais não commitadas melhorando regras de correspondência).
- **Licenças:**
  - **Sons ambiente (`public/audio/ambient/CREDITS.md`):** 9 faixas `.m4a` documentadas com autor, URL Wikimedia Commons e licença (5 Domínio Público, 2 CC0, 1 **CC BY 4.0** — _lareira_, 1 **CC BY-SA 4.0** — _floresta_, 1 **CC BY-SA 3.0** — _noite-grilos_) + 3 ruídos sintetizados por código. **Atenção legal:** faixas CC BY / CC BY-SA exigem atribuição visível ao usuário final (ex.: modal/seção de créditos em `/ajuda` ou no mixer), mas hoje os créditos existem apenas em `public/audio/ambient/CREDITS.md` no repositório!
  - **Fontes:** `Playfair Display`, `Hanken Grotesk` e `JetBrains Mono` via `next/font/google` (SIL Open Font License, baixadas no build e servidas localmente sem chamadas externas em runtime).
  - **Imagens da landing:** geradas por IA (`public/landing-layouts/Gemini_Generated_Image_*`, sem registro explícito de licença/prompt no repositório).
  - **Prévia pública da landing (`src/lib/landing.examples.ts`):** **Conforme.** Usa apenas 5 clássicos brasileiros em domínio público (1865–1899) e 3 capas locais de 1ª edição em domínio público (Wikimedia Commons).
  - **Sessão demonstrativa (`src/server/store/memory-repository.ts:273-408`):** **DIVERGENTE do `ADR-0006` §2.** Usa obras contemporâneas sob direitos autorais (_Torto Arado_ 2019, _O Avesso da Pele_ 2020, _A Hora da Estrela_ 1977, _Grande Sertão: Veredas_ 1956, _Quarto de Despejo_ 1960) com **hotlink direto** para `https://covers.openlibrary.org/b/...`!
- **Mocks nos testes:** `src/server/catalog/http-client.ts` redireciona 100% dos hosts externos para mock local quando `LOADTEST_ALLOW=1` + `MOCK_CATALOG_BASE_URL` estão ativos (lançando `[SAFETY ABORT]` para qualquer outro host), e `tests/shelf-and-cover-chain.test.ts` injeta `fetchImpl` mockado (nenhuma chamada real de rede nos testes Vitest).

---

### Área 10 — Operação e contingência

- **README e Runbook:**
  - `README.md` está **desatualizado**: afirma que o app usa repositório em memória (ADR-0004), aponta `src/proxy.ts` (deletado no commit `c81530f`) e lista Supabase como próxima etapa, sem nenhuma instrução de Cloudflare Workers/D1.
  - **`docs/runbooks/` não existe.** Faltam procedimentos documentados para: deploy seguro, rollback (`wrangler rollback`), aplicação de migrações D1, rotação de segredos (`AUTH_HMAC_SECRET`, `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, chaves de API), **como adicionar/remover um amigo** (no Cloudflare Access e no D1), e **como desbloquear uma conta** travada (apesar de existir `unlockAccountManually` no código, não há CLI nem rota administrativa).
- **Monitoramento e alertas:** inexistentes (nenhum alerta configurado para erros 5xx/1101/1102, cota D1, cota Google Books ou tempo de CPU).
- **Custo mensal esperado (Plano Gratuito — US$ 0/mês) e limites críticos:**
  - **Workers Free:** 100.000 req/dia · **10 ms CPU/req** (maior gargalo com SSR Next.js + PBKDF2!) · **3 MiB gzip** (atual: 2,33 MiB gzip).
  - **D1 Free:** 5 milhões de linhas lidas/dia · 100.000 linhas escritas/dia · 5 GB armazenamento (atual: 270 kB) · **Time Travel 7 dias**.
  - **Cloudflare Access (Zero Trust Free):** até 50 usuários — atende com folga o grupo de amigos.
  - **R2 Free (se habilitado para capas):** 10 GB/mês + 1M ops Classe A + 10M Classe B/mês (exige cadastrar cartão no painel mesmo no free tier).
- **Dependências desatualizadas (`npm outdated`):** 19 pacotes com versões mais novas (ex.: `next` `16.4.5 → 16.4.6`, `@opennextjs/cloudflare` `1.20.18 → 1.20.19`, `wrangler` `4.166.0 → 4.169.1`, `framer-motion` `14.10.1 → 14.14.0`, `lucide-react` `1.70.0 → 1.84.0`). Sem rotina de manutenção documentada (nem Dependabot/Renovate).
- **Plano B (migração para Vercel + Neon):** **NÃO DOCUMENTADO.** `ADR-0006` ainda documenta "Vercel + Supabase" (anterior à migração Cloudflare) e `vercel.json` (`regions: ["gru1"]`) permanece solto na raiz.
  - _Estimativa de esforço do Plano B (Vercel Hobby/Pro + Neon Postgres Free):_ **M/G (2 a 4 dias)** — trocar `drizzle-orm/d1` + `sqliteTable` por `drizzle-orm/neon-http` + `pgTable`, portar migrações SQLite → Postgres (com FKs compostas reais), habilitar Vercel Blob/R2 para capas, remover `@opennextjs/cloudflare`/`wrangler` e configurar provedor de e-mail (Resend) + proteção de acesso. Ganho imediato: elimina o teto de 10 ms de CPU, o teto de 3 MiB do Worker e reativa `next/image` otimizado + região `gru1` (São Paulo).

---

## 4. Afirmado × Evidência (Seção 11)

| Etapa / Correção declarada como concluída | Veredito       | Evidência concreta                                                                                                                                                                                                                                   |
| ----------------------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Estabilidade e desempenho                 | **Parcial**    | 242 testes Vitest passam e `ScrollReveal` foi corrigido (`ab9ee95`); porém `images.unoptimized: true` entrega heróis de 4 MB (~8 MB/visita) e o loadtest é anterior ao Workers/D1.                                                                   |
| Dados por usuário e segurança             | **Divergente** | `orm-repository.ts` e testes A/B locais existem, **mas 9/10 `features/*/actions.ts` não gravam no D1**, capas ficam em RAM, `auth-mailer.ts` é stub, `auth-throttle.ts` lê RAM e `AUTH_TRUST_PROXY=false`.                                           |
| Mobile                                    | **Parcial**    | Toque na Estante 3D testado em Vitest e manifest PWA pronto; mas sem Wake Lock, sem Service Worker, sem teste em iPhone real e sem matriz 360/412/768 verificada no deploy.                                                                          |
| Tom das metas e onboarding                | **Verificado** | Rótulos neutros ("No ritmo", "Dá para alcançar", "Meta ambiciosa") em `StatusBadge.tsx`/`goals/rules.ts` e guia 3 passos em `OnboardingGuideCard` (ressalva: estado do guia não persiste no D1).                                                     |
| Capas e estante 3D                        | **Parcial**    | Cadeia de busca, virtualização 500 livros e estúdio existem; porém **upload/link de capa perdem-se no cold start**, personalização 3D não grava no D1 e há 8 arquivos não commitados em capas.                                                       |
| Microinterações                           | **Verificado** | Toast com "Desfazer", `prefers-reduced-motion` e háptico implementados e testados em `stage6-microinteractions.spec.ts` (ressalva: `undoLastAction` e háptico não gravam no D1).                                                                     |
| Erro React #607 em `/estatisticas`        | **Parcial**    | Teste de regressão `e2e/estatisticas-react-607.spec.ts` existe no repo, mas não roda no CI nem foi validado contra o deploy atual na Cloudflare.                                                                                                     |
| Demo somente leitura                      | **Parcial**    | Cookie HMAC stateless sem acesso ao D1 e mutações bloqueadas (verificado em `tests/demo-readonly-stateless.test.ts`); **porém** `GET /api/covers/search` foi reaberto na demo (consome APIs externas) e seed usa capas externas de obras protegidas. |
| Hardening do schema D1 (`0002`)           | **Parcial**    | Migração `0002` aplicada no remoto com `sessions.token_hash` + FK CASCADE e colunas de capa em `library_items`; **porém** não há constraints `FOREIGN KEY` nas demais tabelas (só `UNIQUE INDEX`) e as `actions.ts` não gravam lá.                   |
| Cloudflare Access                         | **Divergente** | **Não configurado nem implementado:** 0 referências no código, 0 variáveis/segredos de Access no Worker ativo.                                                                                                                                       |

---

## 5. Catálogo de Achados (P0 / P1 / P2)

> **Severidade:** **P0** bloqueia convidar amigos · **P1** resolver na primeira semana · **P2** melhoria.
> **Esforço:** **P** (< 2h) · **M** (0,5–2 dias) · **G** (> 2 dias).

| ID   | Área  | Sev.   | Achado & Evidência                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Impacto                                                                                                            | Recomendação                                                                                                                                                                        | Esforço | Responsável          |
| ---- | ----- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | -------------------- |
| A-01 | 4, 5  | **P0** | **Mutações de domínio nunca gravam no D1:** apenas `auth/actions.ts` importa `orm-repository.ts`; os outros 9 módulos `features/*/actions.ts` + `undoLastAction` + `user_settings` alteram só RAM.                                                                                                                                                                                                                                                                                                                                          | Amigos perdem livros, progresso, metas, notas e arrumação 3D a cada cold start/troca de isolate.                   | Conectar todas as `actions.ts` ao `createUserRepository(ws.profile.id)` (D1) e adicionar teste E2E de persistência após reload de cache/cold start.                                 | G       | Agente               |
| A-02 | 4, 5  | **P0** | **Uploads de capa e links importados ficam só em RAM:** `saveUserUploadedCover` (`memory-repository.ts:1085`) e `cover-url-import.ts:108` usam objetos em memória; R2 desabilitado (`code: 10042`).                                                                                                                                                                                                                                                                                                                                         | Capas enviadas por amigos quebram (`404`) após qualquer reinício de isolate.                                       | Habilitar Cloudflare R2 (bucket privado `readingflow-covers`) ou armazenar WebP reduzido (≤ 100 KB) em tabela D1 dedicada com limpeza na exclusão de conta.                         | M       | Dono + Agente        |
| A-03 | 3     | **P0** | **Mailer de autenticação é stub em memória:** `src/server/security/auth-mailer.ts:74-87` não envia e-mail real.                                                                                                                                                                                                                                                                                                                                                                                                                             | Amigos que esquecerem a senha ou pedirem link mágico nunca recebem instruções (conta travada).                     | Integrar provedor transacional (ex.: Resend gratuito — 100 e-mails/dia — ou desabilitar UI de link mágico e prover fluxo real de reset).                                            | M       | Dono + Agente        |
| A-04 | 3, 2  | **P0** | **`AUTH_TRUST_PROXY` desligado em produção:** `auth-config.ts:130` usa padrão `false` e o Worker ativo não define a variável; `extractTrustedClientIp()` retorna sempre `"127.0.0.1"`.                                                                                                                                                                                                                                                                                                                                                      | Todos os amigos compartilham o mesmo balde de rate limit/bloqueio de IP; um erro trava todos.                      | Definir `AUTH_TRUST_PROXY = "1"` e priorizar `cf-connecting-ip` em `wrangler.jsonc` para o ambiente Cloudflare.                                                                     | P       | Agente               |
| A-05 | 3     | **P0** | **Throttle e bloqueio progressivo leem só de `Map` em RAM no Workers:** `auth-throttle.ts:85-143` ignora D1 na leitura quando `getTestSqliteDatabase()` é `null` e faz escrita _fire-and-forget_.                                                                                                                                                                                                                                                                                                                                           | Bloqueio 3 falhas → 60 s e modo ataque não funcionam entre isolates nem sobrevivem a cold starts.                  | Tornar `evaluatePreAuthGate` e `recordAuthFailureAtomic` assíncronos lendo/gravando diretamente no D1 via `await`.                                                                  | M       | Agente               |
| A-06 | 3, 2  | **P0** | **Cloudflare Access ausente e sem validação de JWT:** 0 código de validação `Cf-Access-Jwt-Assertion` (`aud`/`iss`/`exp`/JWKS) e 0 configuração no Worker.                                                                                                                                                                                                                                                                                                                                                                                  | Qualquer pessoa na internet acessa `/criar-conta` e consome cotas de D1/Google Books/Hardcover.                    | Configurar aplicativo no Cloudflare Zero Trust Access (política por lista de e-mails dos amigos) e validar JWT no Worker.                                                           | M       | Dono + Agente        |
| A-07 | 2     | **P0** | **[CONCLUÍDO — commit `c7c5cf2`]** Bloqueio global de indexação implementado: `src/app/layout.tsx` (`robots: { index: false, follow: false, googleBot: { index: false, follow: false } }`), `src/app/robots.ts` (`Disallow: /` para `*`, sem `sitemap`), `X-Robots-Tag: noindex, nofollow` global em `next.config.ts` (`/:path*`, removida duplicação) e teste `tests/robots.test.ts` + `tests/security-headers.test.ts`.                                                                                                                   | Buscadores não indexarão a URL privada após o próximo deploy.                                                      | Publicar alteração no próximo deploy autorizado.                                                                                                                                    | P       | Agente (concluído)   |
| A-08 | 1     | **P0** | **[CONCLUÍDO NO REPO — commit `96a706e` · PENDENTE AÇÃO DO DONO NO GITHUB]** `.github/workflows/static.yml` removido; apenas `.github/workflows/ci.yml` permanece em `.github/workflows/`.                                                                                                                                                                                                                                                                                                                                                  | Impede novas publicações acidentais do repo via workflow.                                                          | **Ação obrigatória do dono:** desativar GitHub Pages em _Settings → Pages_ no GitHub e confirmar se alguma URL chegou a ficar publicada.                                            | P       | Dono (painel GitHub) |
| A-09 | 1     | **P0** | **[CONCLUÍDO — commits `1981bc3`, `cd741de`, `2a49804`]** Os 8 arquivos pendentes na `main` foram auditados e separados em 3 commits coesos (validação de capas `autoApplicable`/`coverLocked` + testes; correção dos ISBNs do seed demo/placeholder; manutenção de `landing-layouts.generated.ts` versionado e listado em `.prettierignore`, pois `lint`/`typecheck`/`test` no CI importam o arquivo antes do `build`). Nenhum arquivo precisou ser descartado.                                                                            | Working tree limpo e rastreável; `npm run build` não suja mais o repositório.                                      | Manter política de commits atômicos limpos antes de deploys.                                                                                                                        | P       | Agente (concluído)   |
| A-10 | 3, 2  | **P1** | **Risco de estouro de CPU Free (10 ms) com PBKDF2-SHA256 100k:** benchmark local mede `13,42 ms` apenas no hash, somado a SSR/D1.                                                                                                                                                                                                                                                                                                                                                                                                           | Erro `1102` (CPU Time Limit Exceeded) em logins/cadastros no plano gratuito.                                       | Medir CPU p95/p99 real de `/api/auth/login` e `/api/auth/signup` no painel Cloudflare; considerar Workers Paid ($5/mês) ou calibração conforme telemetria real.                     | P       | Dono                 |
| A-11 | 4     | **P1** | **FKs compostas ausentes no D1:** apenas `sessions` tem `FOREIGN KEY`; demais tabelas têm só `UNIQUE INDEX` (`sqlite_master` remoto).                                                                                                                                                                                                                                                                                                                                                                                                       | Integridade referencial entre usuários depende 100% do código, não do banco.                                       | Criar migração `0003` recriando tabelas críticas com `FOREIGN KEY (work_id, user_id) REFERENCES works(id, user_id) ON DELETE CASCADE` e testar contra D1 de staging.                | M       | Agente               |
| A-12 | 4, 10 | **P1** | **Sem rotina de backup nem teste de restauração D1:** apenas Time Travel (7 dias no Free); sem ambiente de staging D1.                                                                                                                                                                                                                                                                                                                                                                                                                      | Perda de dados acima de 7 dias ou erro humano sem recuperação testada.                                             | Criar workflow semanal (ou script) de `wrangler d1 export` criptografado + criar D1 de staging e validar restauração.                                                               | M       | Dono + Agente        |
| A-13 | 6     | **P1** | **Hero serve `.jfif` bruto de até 4,05 MB (e pré-carrega 2º = ~8 MB):** `images.unoptimized: true` ignora `quality={85}`/`sizes`; 141,38 MB em `public/landing-layouts/` + 8,8 MB órfãos em `public/images` e `figma-assets`.                                                                                                                                                                                                                                                                                                               | LCP alto no celular, desperdício de banda dos amigos e deploy lento de assets.                                     | Pré-converter heróis para WebP/AVIF otimizados (≤ 250 KB desktop, ≤ 120 KB mobile), remover pré-carga do 2º herói e limpar pastas não usadas.                                       | M       | Agente               |
| A-14 | 4, 5  | **P1** | **Contradição de promessas e rota `/importar` ausente:** `/faq` e `/funcionalidades` prometem importação Goodreads + Three.js; `/` diz "Em breve"; `/importar` não existe.                                                                                                                                                                                                                                                                                                                                                                  | Quebra de confiança / confusão dos amigos ao procurar importação do Goodreads.                                     | Alinhar `/faq`, `/funcionalidades` e `LandingAnalyticsShowcase` à realidade atual ("Em breve" e CSS 3D) ou publicar `/importar` conectado ao D1.                                    | P       | Agente               |
| A-15 | 8, 7  | **P1** | **1.216 linhas com cores literais fora de tokens (42 arquivos):** inclui `FocusReadingSessionClient.tsx` (`text-[#1C1815]`), telas de auth e `/faq`/`/funcionalidades`/`/sobre`.                                                                                                                                                                                                                                                                                                                                                            | Textos ilegíveis no cronômetro do Foco em temas escuros (`dark-academia`/`gotico`) e telas fora do tema escolhido. | Migrar páginas de auth, marketing e `FocusReadingSessionClient.tsx` para `--rf-*` e expandir escopo do ESLint `no-hardcoded-colors`.                                                | M       | Agente               |
| A-16 | 9, 3  | **P1** | **Sessão demo consome APIs externas (`GET /api/covers/search`) e usa capas hotlinked de obras protegidas:** contraria commit `c81530f` e `ADR-0006` §2.                                                                                                                                                                                                                                                                                                                                                                                     | Visitante anônimo pode esgotar cotas Google Books/Hardcover; risco autoral nas capas da demo.                      | Bloquear chamadas externas em `/api/covers/search` na demo (ou desligar `DEMO_ENABLED="false"` quando Access estiver ativo) e trocar seed demo para obras/capas em domínio público. | P       | Agente               |
| A-17 | 2     | **P1** | **[CONCLUÍDO NO CÓDIGO — commit `a269475` · PENDENTE URL DO DONO]** `Strict-Transport-Security: max-age=31536000; includeSubDomains` adicionado em `next.config.ts` (validado em `tests/security-headers.test.ts`); `src/app/layout.tsx` passou a derivar `metadataBase`/`openGraph.url` de `normalizeAppUrl(process.env.NEXT_PUBLIC_APP_URL)` sem domínio hardcoded; `wrangler.jsonc` e `docs/cloudflare-env.md` preparados e documentados para consistência entre tempo de build e runtime.                                               | HSTS ativo e zero URL inventada ou divergente entre build e runtime.                                               | **Ação obrigatória do dono:** confirmar a URL/subdomínio final para preencher `wrangler.jsonc` → `vars.NEXT_PUBLIC_APP_URL` e exportar a mesma var no build de deploy.              | P       | Dono (URL final)     |
| A-18 | 4     | **P1** | **Política de Privacidade e Termos desatualizados (LGPD):** omitem cookies, logs (90d), Cloudflare D1 `ENAM` (EUA), Hardcover e HIBP; prometem backups de 30 dias inexistentes.                                                                                                                                                                                                                                                                                                                                                             | Transparência incompleta perante LGPD.                                                                             | Atualizar `privacidade/page.tsx`, `termos/page.tsx` e `docs/legal/*.md` refletindo a arquitetura real (Cloudflare D1, cookies, 7d Time Travel).                                     | P       | Dono + Agente        |
| A-19 | 10    | **P1** | **Documentação operacional ausente/desatualizada:** sem `docs/runbooks/`, sem `docs/schema.md`, sem Plano B (Vercel + Neon); `README.md` e `ADR-0006` ainda citam memória/Supabase.                                                                                                                                                                                                                                                                                                                                                         | Sem roteiro claro de rollback, rotação de segredos, gestão de amigos ou desbloqueio de conta.                      | Criar `docs/runbooks/operacao-cloudflare.md`, `docs/schema.md`, `ADR-0007` (Cloudflare + Plano B Vercel/Neon) e atualizar `README.md`.                                              | M       | Agente               |
| A-20 | 7     | **P2** | **Sem Screen Wake Lock no Canto de Foco e sem Service Worker PWA:** tela apaga lendo no celular; sem suporte offline básico.                                                                                                                                                                                                                                                                                                                                                                                                                | Experiência móvel inferior no Canto de Foco.                                                                       | Implementar `navigator.wakeLock.request("screen")` (com fallback silencioso) durante sessão ativa no Foco.                                                                          | P       | Agente               |
| A-21 | 9     | **P2** | **Créditos CC BY / CC BY-SA dos sons só no repositório (`CREDITS.md`):** licenças CC BY 4.0 e CC BY-SA exigem atribuição visível na interface.                                                                                                                                                                                                                                                                                                                                                                                              | Descumprimento formal da cláusula de atribuição de 3 faixas de áudio.                                              | Exibir seção/modal "Créditos dos sons ambiente" em `/leitura/foco` e `/ajuda` com autor, licença e link Wikimedia.                                                                  | P       | Agente               |
| A-22 | 1, 6  | **P2** | **[PARCIAL — formatação/LF concluída no commit final do Passo 0]** `npm run format` + normalização LF executados (`npm run format:check` com 0 divergências). Ainda pendentes: `npm audit fix` (3 vulns moderadas prod), `@vitest/coverage-v8`, e jobs Playwright / `check:contrast:rendered` / `opennextjs-cloudflare build` no CI.                                                                                                                                                                                                        | Formatação e finais de linha padronizados; lacunas de CI e audit seguem abertas.                                   | Rodar `npm audit fix`, instalar `@vitest/coverage-v8` e adicionar jobs Playwright + build OpenNext no CI.                                                                           | M       | Agente               |
| A-23 | 2, 3  | **P2** | **[CONCLUÍDO — commit `63f9343`]** Leitura órfã de `x-rf-pathname` removida de `src/app/(app)/layout.tsx` (0 referências no repo); `resolveSafeRedirectTarget` endurecido em `src/features/auth/rules.ts` (rejeita `//`, `/\`, `\`, protocolos, `%0d`/`%0a`/`%5c` e caracteres de controle `[\u0000-\u001F\u007F]`); `buildAuthHrefWithNext` propaga `?next=` em `HeroRotator`, `LandingHeroClient`, `BookShowcaseModal`, `/entrar`, `/criar-conta` e `/recuperar-senha`; cobertura ampliada em `tests/auth-redirect.test.ts` (4/4 testes). | Redirecionamento pós-login via `?next=` funcional e protegido contra _open redirect_.                              | Concluído.                                                                                                                                                                          | P       | Agente (concluído)   |
| A-24 | 4     | **P2** | **`deleteMyAccountAction` silencia erro D1 (`.catch(() => {})`) e mantém linhas em `auth_login_attempts`.**                                                                                                                                                                                                                                                                                                                                                                                                                                 | Falha de banco na exclusão de conta passaria como sucesso ao usuário.                                              | Propagar erro de `ormDeleteUser` (sem `.catch` silencioso) e incluir limpeza de `auth_login_attempts` por `accountHmac`.                                                            | P       | Agente               |

---

## 6. Backlog Priorizado e Decisões Pendentes do Dono

### Prompts sugeridos para P0 e P1 (1 linha cada)

- **P0-1 (A-01):** Conecte todas as Server Actions em `src/features/{catalog,reading,shelves,goals,ratings,wishlist,settings,suggestions,portability}/actions.ts` e `undoLastAction` ao `createUserRepository(userId)` (Cloudflare D1) e adicione testes de persistência após limpeza do cache em memória.
- **P0-2 (A-02):** Persista uploads de capa e capas importadas por URL em Cloudflare R2 privado (`{userId}/{editionId}/{fileName}`) — ou tabela D1 dedicada — substituindo o armazenamento em RAM `ws.uploadedCovers`, incluindo limpeza ao excluir livro ou conta.
- **P0-3 (A-03):** Integre um provedor transacional de e-mail (ex.: Resend via `fetch` compatível com Workers) em `src/server/security/auth-mailer.ts` para entrega real de recuperação de senha e alertas, ou desabilite a UI de link mágico até configurar domínio/remetente.
- **P0-4 (A-04 + A-05):** Ative `AUTH_TRUST_PROXY=1` em `wrangler.jsonc` usando `cf-connecting-ip` e refatore `src/server/security/auth-throttle.ts` para ler e gravar tentativas, bloqueios progressivos e modo ataque de forma assíncrona diretamente no D1.
- **P0-5 (A-06):** Implemente validação do JWT do Cloudflare Access (`Cf-Access-Jwt-Assertion`, assinatura JWKS, `aud`, `iss`, `exp`) controlada por `CF_ACCESS_TEAM_DOMAIN` e `CF_ACCESS_AUD`, bloqueando requisições sem JWT válido quando habilitado.
- ~~**P0-6 (A-07 + A-08):**~~ _(Concluído no repo — `c7c5cf2`, `96a706e`; falta apenas o dono desativar GitHub Pages em Settings → Pages)._
- **P1-1 (A-11):** Crie a migração `migrations/0003_composite_fks.sql` adicionando constraints reais de `FOREIGN KEY (..., user_id)` com `ON DELETE CASCADE` em D1 e valide em um banco D1 de staging.
- **P1-2 (A-13):** Converta `public/landing-layouts/` para WebP otimizado (≤ 250 KB desktop, ≤ 120 KB mobile), remova a pré-carga automática do 2º herói em `HeroRotator.tsx` e exclua arquivos não referenciados em `public/images/` e `public/figma-assets/`.
- **P1-3 (A-14 + A-16):** Alinhe textos de `/faq`, `/funcionalidades` e `LandingAnalyticsShowcase` à ausência de `/importar` e uso de CSS 3D; bloqueie chamadas externas na demo (`GET /api/covers/search`) e troque capas da demo por domínio público local.
- **P1-4 (A-15):** Substitua todas as cores literais em `FocusReadingSessionClient.tsx`, `(auth)/*`, `/faq`, `/funcionalidades`, `/sobre` e modais por tokens `--rf-*` e amplie `readingflow/no-hardcoded-colors` no `eslint.config.mjs`.
- **P1-5 (A-17 + A-18):** Adicione HSTS em `next.config.ts`, configure `NEXT_PUBLIC_APP_URL` no deploy e atualize Política de Privacidade e Termos para refletir Cloudflare D1 (`ENAM`), cookies, logs de 90d, Hardcover, HIBP e Time Travel de 7d.
- **P1-6 (A-19 + A-12):** Crie `docs/runbooks/operacao-cloudflare.md` (deploy, rollback, migrações, rotação de segredos, add/remove amigo, desbloqueio, backup D1), `docs/schema.md`, `ADR-0007` (incluindo Plano B Vercel + Neon) e atualize `README.md`.

### Decisões pendentes do dono

1. **Armazenamento de capas enviadas por amigos:** habilitar **Cloudflare R2** (gratuito até 10 GB, mas exige cartão cadastrado na conta) ou gravar WebP compacto (≤ 100 KB) direto em tabela no **D1** (limite 5 GB)?
2. **Provedor de e-mail para recuperação de senha:** criar conta gratuita no **Resend** (ou **Brevo** / **Cloudflare Email**) com domínio próprio, ou inicialmente usar reset manual assistido pelo dono + login protegido pelo Cloudflare Access?
3. **Plano do Cloudflare Workers:** manter no **Free** (teto rígido de 10 ms de CPU e 7 dias de Time Travel) ou migrar para **Workers Paid (US$ 5/mês)** (30 s de CPU, 30 dias de Time Travel, 10 MiB de bundle) — ou acionar o **Plano B (Vercel + Neon)**?
4. **Modo demonstração (`DEMO_ENABLED`):** desligar (`"false"`) ao ativar Cloudflare Access para amigos, ou mantê-lo ligado com capas 100% locais em domínio público e zero chamadas a APIs externas?
5. ~~**Alterações locais não commitadas (8 arquivos em capas):**~~ _(Resolvido no Passo 0 — commits `1981bc3`, `cd741de` e `2a49804`)._
6. **Subdomínio/domínio final (`NEXT_PUBLIC_APP_URL`):** confirmar qual será a URL definitiva (`workers.dev` ou domínio próprio) para preencher `wrangler.jsonc` → `vars.NEXT_PUBLIC_APP_URL`, exportar o mesmo valor no build (`NEXT_PUBLIC_APP_URL=... npm run deploy`) e configurar Cloudflare Access.
7. **GitHub Pages (A-08):** acessar _Settings → Pages_ no repositório GitHub, confirmar se alguma URL chegou a ficar publicada e desativar o GitHub Pages imediatamente.

---

## 7. Prontidão para Convidar os Amigos (Checklist Objetivo)

> **Regra de disparo:** só avançar para esta lista depois que **todos os achados P0 (A-01 a A-09)** estiverem resolvidos e validados em staging.

- [ ] **Backup pré-lançamento:** exportar snapshot do D1 (`npx wrangler d1 export readingflow-db --remote --output=backup-pre-amigos.sql`), guardar fora da Cloudflare (criptografado) e anotar o bookmark atual (`npx wrangler d1 time-travel info readingflow-db`).
- [ ] **Cloudflare Access e lista de e-mails:** criar aplicação Self-Hosted no Zero Trust cobrindo a URL do ReadingFlow, política `Allow` com e-mails exatos dos amigos convidados, duração de sessão (ex.: 7–30 dias) e validação do JWT ativa no Worker.
- [ ] **Verificação pós-deploy:** confirmar `GET /api/health` → `200`, `/api/internal/loadtest` → `404`, `/dev/themes` → `404`, `/robots.txt` → `Disallow: /`, e testar criar conta de teste → adicionar livro → aguardar/forçar novo isolate → livro continua salvo no D1.
- [ ] **Mensagem de convite com instruções:** enviar link, explicar o login em 2 passos (código do Cloudflare Access por e-mail + conta pessoal no ReadingFlow), avisar que cada biblioteca é privada, como instalar na tela inicial do celular (PWA) e que os dados podem ser exportados em JSON/CSV a qualquer momento.
- [ ] **Limites conhecidos comunicados:** avisar que é versão beta para amigos, sem importação automática do Goodreads ainda, sem app nativo (áudio do Canto de Foco pode pausar com tela bloqueada no iPhone) e que capas enviadas têm limite de tamanho.
- [ ] **Canal para feedback:** definir canal direto (ex.: grupo/DM no WhatsApp ou formulário simples) pedindo print + horário aproximado caso ocorra erro.
- [ ] **Se algo quebrar (plano imediato):**
  1. Reverter Worker em 1 comando: `npx wrangler rollback`.
  2. Se houver corrupção de dados no D1: restaurar bookmark seguro via `npx wrangler d1 time-travel restore readingflow-db --bookmark=<BOOKMARK>`.
  3. Se houver abuso/erro de cota: definir `DEMO_ENABLED="false"` e revogar/restringir chaves no Google Cloud / Hardcover.

---

## 8. Não Verificado e Por Quê (Passos para o Dono)

| Item não verificado                                                                                     | Motivo                                                                                                                                        | Comandos / Passos para o dono executar                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Probes HTTP reais, headers efetivos, `/api/health`, `404` em `/dev/themes` e `/api/internal/loadtest`   | O subdomínio anterior (`readingflow.<antigo>.workers.dev`) retornou `ENOTFOUND` após o commit `a4f089b` e a nova URL não está no repositório. | `URL="https://readingflow.<seu-subdominio>.workers.dev"`<br>`curl -i "$URL/api/health"`<br>`curl -I "$URL/"`<br>`curl -i "$URL/api/internal/loadtest"` (esperar 404)<br>`curl -i "$URL/dev/themes"` (esperar 404)<br>`curl -I "$URL/painel"` (conferir `Cache-Control: private, no-store` e `X-Robots-Tag`) |
| CPU por rota (p50/p95/p99), startup time, erros `1101`/`1102` (7 dias) e cotas Workers                  | Não expostos via `wrangler` CLI.                                                                                                              | Painel **Cloudflare → Workers & Pages → readingflow → Metrics** (janela 7d): conferir _CPU Time (p50/p95/p99)_ vs 10 ms, _Errors (1101/1102)_ e _Requests/day_. Em **Storage & Databases → D1 → readingflow-db → Metrics**: conferir leituras/escritas 7d.                                                  |
| Cloudflare Access (escopo, política, e-mails, AUD)                                                      | Token OAuth do Wrangler não tem escopo de Zero Trust/Access (e não há código de Access no repo).                                              | Painel **Cloudflare Zero Trust → Access → Applications**: verificar se existe app para a URL do ReadingFlow e copiar `AUD` e `Team Domain`.                                                                                                                                                                 |
| Restrição da `GOOGLE_BOOKS_API_KEY` e alertas de cota                                                   | Configuração externa no Google Cloud Console / Hardcover.                                                                                     | **Google Cloud Console → APIs & Services → Credentials**: confirmar restrição de API para _Books API_ apenas; em **Billing / Quotas**, criar alerta de cota (ex.: 50% e 80%).                                                                                                                               |
| Fluxos E2E reais, Lighthouse (mobile/desktop), matriz 360/390/412/768 e capturas dos 4 temas no staging | Sem URL ativa de staging (e sem ambiente D1 de staging separado para contas de teste).                                                        | Com a URL de staging configurada:<br>`PLAYWRIGHT_BASE_URL="$URL" npm run test:e2e`<br>`npx lighthouse "$URL" --preset=perf --output=html`<br>`npx lighthouse "$URL" --form-factor=desktop --screenEmulation.disabled`                                                                                       |
| Restauração de backup D1 (export + Time Travel)                                                         | Proibido alterar banco de produção e não existe banco D1 de staging.                                                                          | Criar banco de teste `npx wrangler d1 create readingflow-staging`, exportar prod com `npx wrangler d1 export readingflow-db --remote --output=tmp.sql`, importar no staging com `--file=tmp.sql` e testar `wrangler d1 time-travel restore readingflow-staging --bookmark=...`.                             |
| Teste de estresse atualizado contra Workers + D1                                                        | `loadtest/latest-results.json` é de 21/11 (antes do D1/Workers) e roda apenas em `localhost` com mocks.                                       | Após corrigir A-01 e A-05, rodar `npm run preview` (Miniflare/workerd local) + suíte `loadtest` com mocks apontando para o preview local.                                                                                                                                                                   |
| Smoke test em **iPhone real** (teclado, Wake Lock, áudio tela bloqueada)                                | Sem dispositivo físico conectado.                                                                                                             | Seguir o roteiro de 4 passos descrito na Seção 3 (Área 7).                                                                                                                                                                                                                                                  |

---

## Apêndice — Comandos Executados (Sem Segredos)

```powershell
# 1. Repositório, histórico, versões e dependências
git status --short --branch
git branch -a
git log -n 25 --oneline
git diff --stat
git log --all --stat -- .env .env.local .env.production .dev.vars '*.pem' '*.key' '*.db' '*.sqlite*'
git log --all -S "AIzaSy" --oneline
git log --all -S "BEGIN PRIVATE KEY" --oneline
git log --all -S "eyJhbGciOi" --oneline
node -v; npm -v; npx wrangler --version
npm ls --depth=0
npm ci --dry-run
npm audit --omit=dev
npm audit
npm outdated
npm ls @vitest/coverage-v8 @vitest/coverage-istanbul

# 2. Qualidade, testes e verificadores locais
npm run lint
npm run typecheck
npm run test
npm run check:contrast
npm run check:images
npm run format:check

# 3. Inspeção Cloudflare (somente leitura)
npx wrangler whoami
npx wrangler deployments list
npx wrangler deployments status
npx wrangler versions list
npx wrangler versions view 052e5445-5b14-47e9-a5f6-8d80181ef122 --json
npx wrangler versions view 5bf5977d-d3b0-4548-a27c-a7b9656a33dd
npx wrangler secret list
npx wrangler d1 list
npx wrangler d1 info readingflow-db
npx wrangler d1 migrations list readingflow-db --remote
npx wrangler d1 time-travel info readingflow-db
npx wrangler d1 execute readingflow-db --remote --command "SELECT id, name, applied_at FROM d1_migrations ORDER BY id;"
npx wrangler d1 execute readingflow-db --remote --command "SELECT type, name, tbl_name FROM sqlite_master WHERE type IN ('table','index') AND name NOT LIKE 'sqlite_%' ORDER BY type, name;"
npx wrangler d1 execute readingflow-db --remote --command "PRAGMA foreign_keys; SELECT name, sql FROM sqlite_master WHERE type='table' AND name IN ('library_items','sessions','works','editions','readings','reviews','goals','wishlist','user_settings');"
npx wrangler r2 bucket list
npx wrangler triggers deploy --dry-run

# 4. Métricas locais de bundle, KDF, cores literais e persistência ORM
# - Cálculo de tamanho gzip em .open-next/ e .next/static/chunks/
# - Benchmark Node Web Crypto PBKDF2-SHA256 (100.000 iterações, 10 amostras)
# - Varredura de cores literais (#hex/rgb/hsl) fora de tokens em src/
# - Inventário de rotas em src/app/, public/, e2e/, loadtest/ e chamadas orm* em src/features/*/actions.ts
```
