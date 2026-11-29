# Runbook Operacional — ReadingFlow (Cloudflare Workers + D1 + Access)

Este documento reúne os procedimentos operacionais padrão para **deploy seguro, rollback, migrações D1, rotação de segredos, gestão de amigos, desbloqueio/contingência, resposta a estouro de cota e configuração de alertas**.

> **Regra de segurança:** nunca grave segredos, tokens, senhas de backup ou dumps `.sql` no repositório. Todos os comandos abaixo assumem execução autenticada via `npx wrangler login` ou variáveis `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID`.

---

## 1. Deploy Seguro

### 1.1 Checklist pré-deploy

1. Confirmar árvore limpa e checks verdes localmente:
   ```powershell
   git status --short
   npm run format:check
   npm run lint
   npm run typecheck
   npm run test:coverage
   npm run test:d1:workerd
   ```
2. Confirmar que `wrangler.jsonc` possui:
   - `AUTH_LOCAL_ENABLED="false"` e `DEMO_ENABLED="false"`;
   - `NEXT_PUBLIC_APP_URL` alinhado à URL canônica (exportar a mesma variável em tempo de build para o Next.js inline).
3. Se houver novas migrações em `migrations/`, aplicá-las **antes** de subir o novo Worker (ver Seção 3 — sempre com padrão _expand/backward-compatible_).
4. Conferir o tamanho do bundle Worker (< `2,80 MiB` gzip — teto Free = `3,00 MiB`):
   ```powershell
   npx opennextjs-cloudflare build
   node scripts/check-worker-size.mjs
   ```

### 1.2 Comando de deploy e smoke tests pós-deploy

```powershell
$env:NEXT_PUBLIC_APP_URL="https://<seu-dominio-ou-subdominio>"
npm run deploy
```

Validação imediata pós-deploy (com a URL ativa):

```powershell
$URL="https://<seu-dominio-ou-subdominio>"
curl -i "$URL/api/health"               # Esperado: 200 (ou 302 para Access quando protegido)
curl -I "$URL/"                         # Conferir Strict-Transport-Security e X-Robots-Tag: noindex, nofollow
curl -i "$URL/robots.txt"               # Esperado: Disallow: /
curl -i "$URL/dev/themes"               # Esperado: 404 (mesmo autenticado)
curl -i "$URL/api/internal/loadtest"    # Esperado: 404 (mesmo autenticado)
```

---

## 2. Rollback Testado (Worker e D1)

> **ALERTA CRÍTICO:** `wrangler rollback` reverte **exclusivamente o código/assets do Worker**. Ele **NÃO** reverte alterações de schema ou dados no Cloudflare D1. Sempre mantenha migrações compatíveis com a versão anterior do Worker (_expand-and-contract_) ou restaure um bookmark do D1 quando houver mudança incompatível de dados.

### 2.1 Como reverter o Worker (em < 2 minutos)

1. Listar as versões recentes e identificar o `<VERSION_ID>` estável anterior:
   ```powershell
   npx wrangler versions list
   ```
2. Reverter imediatamente para a última implantação anterior (ou versão específica a 100%):
   ```powershell
   npx wrangler rollback
   # ou, para escolher uma versão exata da lista:
   npx wrangler versions deploy <VERSION_ID>@100
   ```
3. Confirmar implantação ativa e saúde:
   ```powershell
   npx wrangler deployments status
   curl -i "$URL/api/health"
   ```

### 2.2 Verificação do mecanismo de rollback

- Validado via `npx wrangler versions list` (histórico de versões imutáveis disponível para promoção instantânea via `versions deploy <id>@100` ou `wrangler rollback`) e `npx wrangler deploy --dry-run`.
- Como não há Worker de staging publicado separadamente no momento, não foi executado `wrangler rollback` contra produção; o roteiro de 2 minutos acima é o procedimento oficial para o dono após publicar uma versão estável.

### 2.3 Rollback de dados no D1 (Time Travel — até 7 dias no plano Free)

```powershell
# Consultar bookmark atual ou de um instante anterior (RFC3339):
npx wrangler d1 time-travel info readingflow-db
npx wrangler d1 time-travel info readingflow-db --timestamp="2026-11-29T18:00:00Z"

# Restaurar para bookmark seguro:
npx wrangler d1 time-travel restore readingflow-db --bookmark="<BOOKMARK>"
```

Para falhas acima de 7 dias, usar o backup semanal criptografado (Seção 3.2).

---

## 3. Migrações D1, Backup Semanal e Restauração

### 3.1 Fluxo obrigatório para novas migrações

1. **Testar primeiro em `readingflow-staging`:**
   ```powershell
   npx wrangler d1 migrations apply readingflow-staging --remote --env staging
   npx wrangler d1 execute readingflow-staging --remote --env staging --command "PRAGMA foreign_key_check;"
   ```
2. **Backup e bookmark de produção antes de tocar em `readingflow-db`:**
   ```powershell
   npx wrangler d1 time-travel info readingflow-db
   $env:D1_BACKUP_PASSPHRASE="<passphrase-forte>"
   node scripts/d1-backup.mjs --db readingflow-db --out-dir backups
   ```
3. **Aplicar em produção e validar integridade:**
   ```powershell
   npx wrangler d1 migrations apply readingflow-db --remote
   npx wrangler d1 execute readingflow-db --remote --command "PRAGMA foreign_key_check;"
   ```

### 3.2 Backup semanal criptografado e restauração testada

- **Workflow automático:** [`.github/workflows/d1-backup.yml`](../../.github/workflows/d1-backup.yml) roda semanalmente (domingo, `03:30 UTC`) e gera apenas `.sql.gz.enc` (AES-256-GCM + `scrypt`) + `.sha256` como artefato privado do GitHub Actions (retenção de 60 dias). Nunca faz upload de `.sql` em texto claro.
- **Restauração segura em staging (padrão):**
  ```powershell
  $env:D1_BACKUP_PASSPHRASE="<passphrase-forte>"
  node scripts/d1-restore.mjs --file backups/<arquivo>.sql.gz.enc --db readingflow-staging --env staging --clean
  ```
- **Bloqueio de segurança:** `scripts/d1-restore.mjs` **recusa** restaurar em `readingflow-db` sem a flag explícita `--allow-production-restore`.
- **Teste real medido em `readingflow-staging` (2026-11-29):**
  - Exportação + compressão + criptografia (`d1-backup.mjs`): **3.030 ms** (`exportMs=2.998 ms`, `encryptMs=32 ms`).
  - Limpeza (20 tabelas) + descriptografia + restauração + `PRAGMA foreign_key_check` (`0` violações) + contagem de linhas incl. `cover_files` e `allowed_emails` (`d1-restore.mjs --clean`): **10.827 ms** (`decryptMs=32 ms`, `restoreMs=7.299 ms`, `verifyMs=3.494 ms`).

---

## 4. Rotação de Segredos (Sem Downtime)

| Segredo                                        | Onde atualizar                                                                  | Impacto / Observação                                                                                                                                                     |
| ---------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `CF_ACCESS_AUD` / `CF_ACCESS_TEAM_DOMAIN`      | `npx wrangler secret put <NOME>`                                                | Atualiza no próximo isolate; manter app Zero Trust alinhada durante a troca.                                                                                             |
| `AUTH_HMAC_SECRET`                             | `npx wrangler secret put AUTH_HMAC_SECRET` (>= 32 chars)                        | Invalida cookies `rf_session_id` ativos; como Cloudflare Access reemite sessão automaticamente via JWT `CF_Authorization`, amigos permanecem logados sem perda de dados. |
| `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`           | `npx wrangler secret put NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`                    | Abas abertas antes da rotação podem precisar de 1 reload (F5) ao enviar formulários.                                                                                     |
| `GOOGLE_BOOKS_API_KEY` / `HARDCOVER_API_TOKEN` | Gerar nova chave no provedor → `npx wrangler secret put` → revogar chave antiga | Zero impacto em sessões; testar busca de capa em `/adicionar` antes de revogar a chave antiga.                                                                           |
| `D1_BACKUP_PASSPHRASE`                         | GitHub → _Settings → Secrets and variables → Actions_                           | **Guarde a passphrase anterior** em cofre seguro enquanto existirem artefatos `.sql.gz.enc` antigos válidos (60 dias).                                                   |

---

## 5. Gestão de Amigos (Adicionar e Remover)

A liberação de cada amigo exige **os dois passos** abaixo (consultar guia completo em [`docs/acesso-amigos.md`](../acesso-amigos.md)):

### 5.1 Adicionar amigo

1. **Cloudflare Zero Trust → Access → Applications → ReadingFlow:** adicionar o e-mail exato na política `Allow` (_Emails_).
2. **Tabela `allowed_emails` no D1 (`readingflow-db`):**
   ```powershell
   npx wrangler d1 execute readingflow-db --remote --command "INSERT INTO allowed_emails (email, note, created_at, active) VALUES ('amigo@exemplo.com', 'Amigo', datetime('now'), 1) ON CONFLICT(email) DO UPDATE SET active = 1;"
   ```

### 5.2 Remover amigo

1. **Cloudflare Zero Trust:** remover o e-mail da política `Allow` e revogar sessões ativas em _Access → Users_.
2. **Desativar imediatamente no D1 (preservando dados se quiser, ou apagando conta depois):**
   ```powershell
   npx wrangler d1 execute readingflow-db --remote --command "UPDATE allowed_emails SET active = 0 WHERE email = 'amigo@exemplo.com'; DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email = 'amigo@exemplo.com');"
   ```

---

## 6. Desbloqueio de Conta e Contingência de Login Local

- **No modo atual (`AUTH_LOCAL_ENABLED="false"`):** não há bloqueio local por senha; eventuais bloqueios de OTP ocorrem no **Cloudflare Zero Trust** (basta orientar o amigo a aguardar o cooldown do One-time PIN ou revogar/reemitir sessão em _Zero Trust → Access → Users_).
- **Se um usuário precisar ter sessões revogadas manualmente no D1:**
  ```powershell
  npx wrangler d1 execute readingflow-db --remote --command "DELETE FROM sessions WHERE user_id = '<USER_ID>';"
  ```
- **Contingência de login local (`AUTH_LOCAL_ENABLED="true"`):**
  - **AVISO CRÍTICO:** reativar `AUTH_LOCAL_ENABLED="true"` em produção **reabre os bloqueadores P0 A-03, A-04 e A-05** (necessário implementar e-mail transacional real em `src/server/security/auth-mailer.ts`, `AUTH_TRUST_PROXY="1"` e `auth-throttle.ts` persistente em D1 antes de habilitar).
  - Caso o fluxo local seja usado no futuro e uma conta trave por tentativas excessivas, o desbloqueio usa `unlockAccountManually` (`src/server/security/auth-throttle.ts`) ou limpeza em `auth_login_attempts` por `account_hmac`.

---

## 7. Resposta a Estouro de Cota, Erro 1101 / 1102 e Alertas

### 7.1 Limites críticos do plano gratuito

- **Workers Free:** `100.000` req/dia · **`10 ms` CPU/req** (erro `1102` = `exceededCpu`; erro `1101` = exceção não tratada) · **`3,00 MiB` gzip** de upload.
- **D1 Free:** `5M` linhas lidas/dia · `100k` linhas escritas/dia · `5 GB` armazenamento · `7 dias` Time Travel.
- **`cover_files` no D1:** limite padrão de `100 KB`/arquivo, `300` arquivos ou `30 MB`/conta, teto global `1 GB` (alerta de log `[cover-files/quota]` em `70%`).

### 7.2 Ações imediatas em incidente

1. **Erro `1102` (CPU > 10 ms) ou `1101`:**
   - Rodar `node scripts/cf-worker-metrics.mjs --hours 24 --check` (requer `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`).
   - Identificar a rota ofensora localmente com `node scripts/profile-routes-workerd.mjs`.
   - Se o uso legítimo dos amigos ultrapassar 10 ms de CPU com frequência, **critério objetivo:** migrar para **Workers Paid (US$ 5/mês — 30s CPU/req)** ou acionar o **Plano B (Vercel + Neon)** descrito no [`ADR-0007`](../adr/0007-cloudflare-access-e-plano-b.md).
2. **Estouro de cota Google Books / Hardcover (`429`/`403`):**
   - O sistema já entra em fallback automático (`Open Library` / capa tipográfica) sem quebrar o app.
   - Reduzir uso removendo/rotacionando a chave no painel do provedor e checando alertas no Google Cloud.
3. **Crescimento de `cover_files` no D1:**
   - Verificar ocupação via `SELECT COUNT(*), SUM(byte_size) FROM cover_files;` e ajustar `COVER_STORAGE_LIMITS` em `src/server/catalog/cover-files.ts` ou migrar binários para R2.

### 7.3 Como configurar alertas externos (ação do dono)

1. **Cloudflare Notifications:**
   - Acesse **Cloudflare Dashboard → Notifications → Add**:
     - Crie alerta **Workers Scripts** para falhas/erros (`1101`/`1102`) e uso diário de requisições (ex.: 80% de 100k/dia).
     - Crie alerta **D1** (ou acompanhe via `scripts/cf-worker-metrics.mjs --check` agendado) para `rowsRead` / `rowsWritten` próximos de 80% da cota diária.
2. **Google Cloud Console (Books API):**
   - Acesse **APIs & Services → Credentials** e confirme restrição da `GOOGLE_BOOKS_API_KEY` exclusivamente à **Books API**.
   - Acesse **APIs & Services → Enabled APIs → Books API → Quotas** e crie alertas em **50%** e **80%** do limite diário.
