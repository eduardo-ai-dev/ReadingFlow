# Relatório de Reauditoria Final de Prontidão — ReadingFlow (V2 · Go / No-Go)

**Data da reauditoria:** 2026-11-29 · **Commit auditado (`main`):** `7c38f62` (`49` commits à frente de `origin/main`)  
**Auditoria comparada:** V1 (`docs/RELATORIO-PRONTIDAO.md`, 2026-11-29) × V2 (evidências frescas executadas nesta sessão)

---

## 1. Veredito Geral (Go / No-Go)

> ### Veredito: **PRONTO PARA CONVIDAR (COM CHECKLIST DO DONO)** — após publicação da `main` e aplicação das migrações em produção
>
> - **Atenção sobre o deploy ativo hoje na Cloudflare (`052e5445-5b14-47e9-a5f6-8d80181ef122`, de 2026-11-23):** o Worker publicado ainda está **49 commits atrás** da `main` local (`DEMO_ENABLED="true"`, sem `CF_ACCESS_AUD` / `CF_ACCESS_TEAM_DOMAIN` e com `readingflow-db` apenas até `0002`). **Não convide amigos antes de concluir o Checklist do Dono (Seção 5) e publicar a versão atual.**
> - **Sobre a branch `main` (`7c38f62`) validada em `workerd` + D1:** **100% dos P0 estão Fechados** (`A-01`, `A-02`, `A-06`, `A-07`, `A-08` no repo, `A-09`) ou **Formalmente Mitigados por arquitetura** (`A-03`, `A-04`, `A-05` com `AUTH_LOCAL_ENABLED="false"`). Todas as suítes (`format:check`, `lint`, `typecheck`, `check:images`, `check:contrast`, `test:coverage`, `test:d1:workerd`, `run-preview-e2e.mjs` + `check:contrast:rendered`, `npm audit --omit=dev` = 0 vulns) passaram, e o bundle gzip do Worker mede **`2.614,16 KiB` (`2,55 MiB`)**, abaixo do teto gratuito de `3,00 MiB`.

---

## 2. Paridade Git × Infraestrutura Cloudflare × Banco Remoto

| Camada                                             | Estado observado agora (evidência fresca)                                                                                                                                                                                                                              | Paridade com `main` (`7c38f62`)                                     |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| **Git (`main`)**                                   | Working tree 100% limpo; `49` commits locais à frente de `origin/main`; `.github/workflows/static.yml` ausente (`False`); `migrate-tokens*` ausente no Git; `vercel.json` ausente; varredura de segredos (`AIzaSy`, `BEGIN PRIVATE KEY`) limpa nos últimos 40 commits. | **OK (local)** · pendente `git push` autorizado.                    |
| **Worker ativo (Cloudflare)**                      | Versão ativa `(100%) 052e5445-5b14-47e9-a5f6-8d80181ef122` (`2026-11-23T06:39:53Z`), `compatibility_date: 2026-11-01`, flags `["nodejs_compat", "global_fetch_strictly_public"]`, `DEMO_ENABLED="true"`.                                                               | **Desatualizado** (pré-Passos 1–5; pendente deploy autorizado).     |
| **Segredos no Worker (`wrangler secret list`)**    | Presentes: `AUTH_HMAC_SECRET`, `GOOGLE_BOOKS_API_KEY`, `HARDCOVER_API_TOKEN`, `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`. **Ausentes:** `CF_ACCESS_AUD`, `CF_ACCESS_TEAM_DOMAIN`.                                                                                            | **Pendente do dono** (cadastrar via `wrangler secret put`).         |
| **Bundle OpenNext (`check-worker-size.mjs`)**      | `12.354,64 KiB` raw · **`2.614,16 KiB` gzip (`2,55 MiB`)** — margem de `457,8 KiB` abaixo do teto Free (`3,00 MiB`). `sharp` ausente de `dependencies` (`sharp_in_deps: false`).                                                                                       | **OK** (abaixo do gate de `2,80 MiB`).                              |
| **D1 `readingflow-staging` (`29144aca-...`)**      | `0001`–`0005` aplicadas (`✅ No migrations to apply!`), `20` tabelas, `PRAGMA foreign_key_check = []` (`0` violações).                                                                                                                                                 | **100% em paridade.**                                               |
| **D1 `readingflow-db` (Produção, `a0bd375a-...`)** | `16` tabelas, `PRAGMA foreign_key_check = []`; migrações pendentes: `0003_composite_fks.sql`, `0004_cover_files.sql`, `0005_allowed_emails.sql`. Bookmark Time Travel: `00000014-00000000-00005132-660dee5b38be92ff64b6338a61c28da4`.                                  | **Aguardando aprovação/backup do dono** para aplicar `0003`–`0005`. |

---

## 3. Probes HTTP e Perímetro (Preview Workers + RS256 Real)

> **Escopo:** `AUDIT_TARGET_URL` e `AUDIT_CF_ACCESS_JWT` não foram fornecidas no ambiente; os 18 probes abaixo foram executados integralmente contra `wrangler dev --local` (`.open-next/worker.js` + D1 local com `0001`–`0005`, `AUTH_LOCAL_ENABLED="false"`, `DEMO_ENABLED="false"`). Probes externos contra a URL pública do Cloudflare Access ficam pendentes de execução pelo dono pós-deploy.

| Probe                                                                                                | Método / Rota                | Status obtido | Headers / Comportamento observado                                                                                                                                                                   | Veredito |
| ---------------------------------------------------------------------------------------------------- | ---------------------------- | :-----------: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Sem credencial (`/`, `/painel`, `/api/export`, `/api/covers/search?q=teste`, `POST /api/auth/login`) | `GET`/`POST`                 |   **`401`**   | `cache-control: no-store, max-age=0`, `x-content-type-options: nosniff`, `missing_jwt`                                                                                                              | **OK**   |
| JWT RS256 válido + `allowed_emails`                                                                  | `GET /robots.txt`            |   **`200`**   | `User-Agent: * Disallow: /`                                                                                                                                                                         | **OK**   |
| JWT RS256 válido + `allowed_emails`                                                                  | `GET /api/health`            |   **`200`**   | `runtime: cloudflare-workers`, `db: d1`, `schemaVersion: 0005_allowed...`                                                                                                                           | **OK**   |
| JWT RS256 válido + `allowed_emails`                                                                  | `GET /api/internal/loadtest` |   **`404`**   | Bloqueado em produção mesmo autenticado (`not_found`)                                                                                                                                               | **OK**   |
| JWT RS256 válido + `allowed_emails`                                                                  | `GET /dev/themes`            |   **`404`**   | Bloqueado em produção mesmo autenticado                                                                                                                                                             | **OK**   |
| Fluxo local desativado (`login`, `signup`, `password-reset`, `magic-link`)                           | `POST /api/auth/*`           |   **`404`**   | `local_auth_disabled`, zero D1 e zero PBKDF2                                                                                                                                                        | **OK**   |
| Página autenticada                                                                                   | `GET /painel`                |   **`200`**   | `Strict-Transport-Security: max-age=31536000; includeSubDomains`, `X-Robots-Tag: noindex, nofollow`, `Cache-Control: private, no-store`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff` | **OK**   |
| JWT adulterado / `aud` errada                                                                        | `GET /painel`                |   **`403`**   | Rejeição criptográfica antes de acessar dados                                                                                                                                                       | **OK**   |
| JWT expirado                                                                                         | `GET /painel`                |   **`401`**   | Rejeição por `exp` vencido                                                                                                                                                                          | **OK**   |
| JWT RS256 válido fora de `allowed_emails`                                                            | `GET /painel`                |   **`403`**   | Barrado na allowlist antes de tocar no acervo                                                                                                                                                       | **OK**   |

---

## 4. Comparativo das 10 Áreas (V1 × V2) e Matriz Completa (A-01 a A-24)

### 4.1 Comparativo das 10 Áreas

| Área                         | V1 (2026-11-29 manhã)                            | V2 (2026-11-29 noite)                                         | Justificativa em 1 linha                                                                                                             |
| ---------------------------- | ------------------------------------------------ | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Repositório e Build       | Crítico (`A-09`, `A-08`)                         | **Conforme**                                                  | Árvore limpa, `static.yml` removido, `0` vulns em produção e `format:check`/`lint`/`typecheck` verdes.                               |
| 2. Deploy Cloudflare & HTTP  | Parcial (`A-07`, `A-17`)                         | **Parcial (repo OK · prod pendente)**                         | Headers, HSTS, `noindex` e bundle `2,55 MiB` prontos; falta publicar o Worker e confirmar `NEXT_PUBLIC_APP_URL`.                     |
| 3. Autenticação & Access     | Crítico (`A-03`..`A-06`, `A-10`)                 | **Conforme no código (Access pendente prod)**                 | Cloudflare Access RS256 + `allowed_emails` implementados e `AUTH_LOCAL_ENABLED="false"` mitiga A-03..A-05/A-10.                      |
| 4. Persistência D1 & LGPD    | Crítico (`A-01`, `A-02`, `A-11`, `A-12`, `A-18`) | **Conforme no código/staging (`0003`–`0005` pendentes prod)** | 100% D1 em todos os 9 módulos, `cover_files` no D1, FKs compostas, backup criptografado testado e Privacidade/Termos atualizados.    |
| 5. Catálogo, Estantes & Foco | Parcial (`A-01`, `A-14`)                         | **Conforme**                                                  | Sem `globalThis`, blindagem contra capa errada e copy alinhado (Goodreads "Em breve", CSS 3D nativo).                                |
| 6. Desempenho & Assets       | Crítico (`A-13`)                                 | **Conforme (Lighthouse prod pendente)**                       | Heróis AVIF/WebP `srcset` (máx `250 KB` desktop / `119,7 KB` mobile), `0` `.jfif`, camada única no `HeroRotator`.                    |
| 7. Mobile & PWA              | Parcial (`A-20`)                                 | **Parcial (P2 aberto + iPhone pendente)**                     | Playwright `mobile-chrome` (390px) verde no preview; Wake Lock/SW (`A-20`) e smoke test em iPhone real pendentes.                    |
| 8. Temas & Acessibilidade    | Crítico (`A-15`)                                 | **Conforme**                                                  | `no-hardcoded-colors` global (0 erros), `h1` do Foco corrigido (`72b07d2`) e `check:contrast:rendered` 5/5 verde nos 4 temas.        |
| 9. Licenças & Cotas          | Parcial (`A-16`, `A-21`)                         | **Conforme**                                                  | Demo desligada (`DEMO_ENABLED="false"`) e créditos CC BY / CC BY-SA visíveis em `/leitura/foco` e `/ajuda#creditos-audio`.           |
| 10. Operação, Runbooks & CI  | Crítico (`A-19`, `A-22`)                         | **Conforme (secrets CI/backup pendentes)**                    | Runbook, `docs/schema.md`, `ADR-0007` (Plano B), `README.md`, CI completo (`workerd` + E2E + tamanho) e scripts de métricas prontos. |

### 4.2 Matriz Completa dos 24 Achados (A-01 a A-24)

| ID       |  Sev.  | Estado V1 | Estado V2                                                       | Evidência fresca executada nesta reauditoria                                                                                                                                       |
| -------- | :----: | --------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A-01** | **P0** | Aberto    | **Fechado**                                                     | Zero `__readingFlowMemoryStore` em `src/features/*/actions.ts`; `test:d1:workerd` + `d1-cold-start-all-modules.test.ts` verdes nos 9 módulos + `undoLastAction` + `user_settings`. |
| **A-02** | **P0** | Aberto    | **Fechado**                                                     | `cover_files` em `0004` + `d1-cover-files-and-hardening.test.tsx` (6/6) + `test:d1:workerd` (BLOB cold start, SSRF, `404` anti-IDOR, regressão contra capa errada).                |
| **A-03** | **P0** | Aberto    | **Mitigado por arquitetura**                                    | `AUTH_LOCAL_ENABLED="false"` bloqueia `/api/auth/*` com `404` (`local_auth_disabled`) no preview Workers. **Volta a ser P0 se `AUTH_LOCAL_ENABLED` for reativado.**                |
| **A-04** | **P0** | Aberto    | **Mitigado por arquitetura**                                    | Login local e demo bloqueados (`404`/`401`), sem uso do throttle local em `127.0.0.1`. **Volta a ser P0 se `AUTH_LOCAL_ENABLED` for reativado.**                                   |
| **A-05** | **P0** | Aberto    | **Mitigado por arquitetura**                                    | Sem superfície de brute-force local em produção (`404` antes de KDF/throttle). **Volta a ser P0 se `AUTH_LOCAL_ENABLED` for reativado.**                                           |
| **A-06** | **P0** | Aberto    | **Fechado (código/staging · pendente Zero Trust prod)**         | Probes RS256 no preview (`401` sem JWT, `403` adulterado/`aud`/fora de `allowed_emails`, `200` autorizado) + `test:d1:workerd` (`p50=5,07 ms / p95=8,37 ms`).                      |
| **A-07** | **P0** | Aberto    | **Fechado**                                                     | `GET /robots.txt` (`Disallow: /`) + `X-Robots-Tag: noindex, nofollow` em headers + `tests/robots.test.ts` e `tests/security-headers.test.ts`.                                      |
| **A-08** | **P0** | Aberto    | **Fechado no repo (GitHub Pages pendente dono)**                | `.github/workflows/static.yml` inexistente (`False`). Falta dono confirmar desativação em _Settings → Pages_.                                                                      |
| **A-09** | **P0** | Aberto    | **Fechado**                                                     | `git status --short` limpo; `landing-layouts.generated.ts` regenerado de forma determinística no `build`.                                                                          |
| **A-10** | **P1** | Aberto    | **Fechado (scripts/preview · métricas prod pós-deploy)**        | PBKDF2 inativo em prod; `cf-worker-metrics.mjs --self-test` + `profile-routes-workerd.mjs` executados com sucesso.                                                                 |
| **A-11** | **P1** | Aberto    | **Fechado (staging/workerd · prod pendente dono)**              | `readingflow-staging` com `0001`–`0005` e `PRAGMA foreign_key_check = []`; `7/7` FKs compostas rejeitadas no `workerd`.                                                            |
| **A-12** | **P1** | Aberto    | **Fechado (scripts/staging · 3 secrets pendentes dono)**        | `d1-backup.mjs`, `d1-restore.mjs`, `d1-backup.yml` e restauração real em `readingflow-staging` validada (`3.030 ms` backup / `10.827 ms` restore).                                 |
| **A-13** | **P1** | Aberto    | **Fechado**                                                     | `npm run check:images` 0 erros/0 avisos (`0` `.jfif`, desktop máx `250,0 KB`, mobile máx `119,7 KB`, camada única no `HeroRotator`).                                               |
| **A-14** | **P1** | Aberto    | **Fechado**                                                     | `Select-String` em `src/app/(marketing)/**/*.tsx` retornou 0 ocorrências de `Three.js` ou `/importar`.                                                                             |
| **A-15** | **P1** | Aberto    | **Fechado**                                                     | `eslint` global com `readingflow/no-hardcoded-colors` (0 erros), correção `72b07d2` no Foco e `check:contrast:rendered` 5/5 verde.                                                 |
| **A-16** | **P1** | Aberto    | **Fechado**                                                     | `DEMO_ENABLED="false"` no `wrangler.jsonc` e `tests/auth-demo-guard.test.ts` + `tests/demo-readonly-stateless.test.ts` verdes.                                                     |
| **A-17** | **P1** | Aberto    | **Parcial (HSTS pronto · `NEXT_PUBLIC_APP_URL` pendente dono)** | `Strict-Transport-Security` confirmado nos probes do preview; falta definir URL final de produção.                                                                                 |
| **A-18** | **P1** | Aberto    | **Fechado**                                                     | `privacidade/page.tsx`, `termos/page.tsx`, `docs/legal/*.md` e `retentionNotice` alinhados a Cloudflare Access, D1 `ENAM`, cookies e Time Travel 7d.                               |
| **A-19** | **P1** | Aberto    | **Fechado**                                                     | `docs/runbooks/operacao-cloudflare.md`, `docs/schema.md`, `ADR-0007` (Plano B Vercel+Neon), `ADR-0006` substituído, `README.md` atualizado e `vercel.json` removido.               |
| **A-20** | **P2** | Aberto    | **Aberto (P2 não bloqueante)**                                  | Sem Screen Wake Lock / Service Worker PWA ainda (comunicar limite aos amigos no convite).                                                                                          |
| **A-21** | **P2** | Aberto    | **Fechado**                                                     | `AmbientAudioCredits.tsx` ativo no mixer de `/leitura/foco` e em `/ajuda#creditos-audio`; `tests/ambient-mixer.test.ts` (6/6).                                                     |
| **A-22** | **P2** | Aberto    | **Fechado**                                                     | `npm audit --omit=dev`: `0` vulns; `@vitest/coverage-v8` (`test:coverage`); `check-worker-size.mjs`; `run-preview-e2e.mjs`; `ci.yml` e `dependabot.yml` ativos.                    |
| **A-23** | **P2** | Aberto    | **Fechado**                                                     | `tests/auth-redirect.test.ts` (4/4) verde e `x-rf-pathname` removido.                                                                                                              |
| **A-24** | **P2** | Aberto    | **Fechado**                                                     | Exclusão atômica em cascata validada em `test:d1:workerd` (15 tabelas + `auth_login_attempts` sem afetar usuário B).                                                               |

---

## 5. Painel de Números Finais & Checklist do Dono

### Números medidos nesta reauditoria (`main @ 7c38f62`)

- **Testes unitários e cobertura (`npm run test:coverage`):** `60/60` arquivos · **`264/264` testes passando** · `51,24%` statements / `52,57%` lines.
- **Runtime `workerd` + D1 (`npm run test:d1:workerd`):** `0` violações FK · `7/7` FKs compostas rejeitadas · Access RS256 + `allowed_emails` **`p50=5,07 ms / p95=8,37 ms`** · rotas 100/500 livros com `0` full table scans (`Painel` 500 livros: `8` queries, `2.435` `rows_read`, `73,04 ms` wall).
- **Playwright no preview Workers (`node scripts/run-preview-e2e.mjs`):** `check:contrast:rendered` (**5/5** cenários) + `desktop-chrome` & `mobile-chrome` (**4/4** testes) passando.
- **Profiling por rota (`node scripts/profile-routes-workerd.mjs`, 5 amostras):** `/painel` `p50=44,39 ms / p95=52,75 ms`, `/estante-3d` `p50=33,88 ms / p95=35,73 ms`, `/livros/[id]` `p50=31,42 ms / p95=42,21 ms`, `/estatisticas` `p50=28,35 ms / p95=28,74 ms`, `/leitura/foco` `p50=28,14 ms / p95=30,96 ms`, `/api/covers/file/...` `p50=16,30 ms / p95=16,80 ms`, `/api/export` `p50=22,78 ms / p95=26,05 ms`.
- **Bundle do Worker (`check-worker-size.mjs`):** `12.354,64 KiB` raw · **`2.614,16 KiB` gzip (`2,55 MiB`)**.
- **Auditoria de produção (`npm audit --omit=dev`):** **`0` vulnerabilidades**.
- **Lighthouse (LCP, INP/TBT, CLS):** **não executado** (CLI `lighthouse` não instalado e `AUDIT_TARGET_URL` não fornecida); peso máximo do Hero verificado por `check:images` em `250,0 KB` desktop e `119,7 KB` mobile (camada única).

### Verificações Manuais do Dono (Checklist de Bloqueio antes de convidar)

- [ ] **GitHub Pages (`A-08`):** desativar em _Settings → Pages_ no GitHub e confirmar URL antiga fora do ar. _(Pendente do dono)_
- [ ] **Cloudflare Zero Trust Access (`A-06`):** criar app Self-hosted (One-time PIN + política `Emails`), rodar `npx wrangler secret put CF_ACCESS_TEAM_DOMAIN` e `CF_ACCESS_AUD`, e inserir os e-mails em `allowed_emails` ([`docs/acesso-amigos.md`](acesso-amigos.md)). _(Pendente do dono)_
- [ ] **Backup pré-lançamento + migrações `0003`–`0005` em `readingflow-db` (`A-11`, `A-02`, `A-06`):** exportar snapshot (`d1-backup.mjs`), anotar bookmark Time Travel (`00000014-00000000-00005132-660dee5b38be92ff64b6338a61c28da4`), aplicar `npx wrangler d1 migrations apply readingflow-db --remote` e confirmar `PRAGMA foreign_key_check;`. _(Pendente do dono)_
- [ ] **Secrets do backup semanal no GitHub Actions (`A-12`):** cadastrar `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` e `D1_BACKUP_PASSPHRASE` e testar 1º run manual (`workflow_dispatch`). _(Pendente do dono)_
- [ ] **Publicar `main` (`A-17`):** preencher `NEXT_PUBLIC_APP_URL` em `wrangler.jsonc` e no build, autorizar `git push` e `npm run deploy`, e validar probes + `npx lighthouse "$URL"` na URL real. _(Pendente do dono)_
- [ ] **Alertas e Telemetria (`A-10`):** restringir `GOOGLE_BOOKS_API_KEY` à _Books API_, criar alertas 50%/80% no Google Cloud + Cloudflare Notifications, e rodar `node scripts/cf-worker-metrics.mjs --hours 24 --check`. _(Pendente do dono)_
- [ ] **Smoke test em iPhone real:** instalação PWA, teclado sem zoom, Estante 3D (1º/2º toque) e Canto de Foco com áudio/tela bloqueada. _(Pendente do dono)_

---

## 6. Rascunho de Convite para os Amigos (Pronto para Enviar pós-Checklist)

> Oi! Liberei o acesso ao **ReadingFlow**, minha biblioteca digital privada para organizar leituras, estantes 2D/3D, metas e notas sem rede social.
>
> **Como entrar:**
>
> 1. Acesse `<URL_FINAL>` e informe o seu e-mail cadastrado.
> 2. O Cloudflare Access enviará um **código único (One-time PIN)** para o seu e-mail — digite o código para liberar a sua biblioteca privada.
>
> **Dicas rápidas:**
>
> - No celular, você pode usar **"Adicionar à tela inicial"** (PWA) para abrir como aplicativo.
> - Seus dados são 100% privados e podem ser exportados em **JSON ou CSV** a qualquer momento em _Configurações_.
> - **Limites do beta:** importação automática do Goodreads ainda está _"Em breve"_; no iPhone, o áudio ambiente do Canto de Foco pode pausar se a tela bloquear; capas enviadas têm limite de tamanho por conta. Se encontrar qualquer erro, me mande um print com o horário!

---

## Apêndice — Comandos Executados na Reauditoria (Sem Segredos)

```powershell
git status --short --branch
git log -n 15 --oneline
git ls-files "*migrate-tokens*"
npx wrangler deployments status
npx wrangler versions view 052e5445-5b14-47e9-a5f6-8d80181ef122 --json
npx wrangler secret list
npx wrangler d1 migrations list readingflow-db --remote
npx wrangler d1 migrations list readingflow-staging --remote --env staging
npx wrangler d1 time-travel info readingflow-db
npx wrangler d1 execute readingflow-staging --remote --env staging --command "PRAGMA foreign_key_check; SELECT COUNT(*) AS tbls FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%';"
npx wrangler d1 execute readingflow-db --remote --command "PRAGMA foreign_key_check; SELECT COUNT(*) AS tbls FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%';"
npm run format:check
npm run lint
npm run typecheck
npm run check:images
npm run check:contrast
npm audit --omit=dev --audit-level=moderate
npm run test:coverage
npm run test:d1:workerd
node scripts/check-worker-size.mjs
node scripts/run-preview-e2e.mjs
node scripts/profile-routes-workerd.mjs
node scripts/cf-worker-metrics.mjs --self-test
# + 18 probes HTTP locais contra wrangler dev (preview Workers + RS256 JWT + allowlist)
```
