# Acesso Só para Amigos — Guia Operacional do Cloudflare Access

Este guia documenta a configuração, operação diária e contingência do modelo de autenticação do **ReadingFlow** em produção: **Cloudflare Access (Zero Trust) como único login**, com escopo no **Worker inteiro**, `AUTH_LOCAL_ENABLED="false"` e `DEMO_ENABLED="false"`.

> **Regra de segurança:** nunca coloque e-mails reais de amigos, `CF_ACCESS_AUD`, `CF_ACCESS_TEAM_DOMAIN` reais ou tokens em `wrangler.jsonc`, no `.env.example` ou em commits do Git.

---

## 1. Domínio (`*.workers.dev` vs. domínio próprio)

O ReadingFlow protege o **Worker inteiro** (`custom-worker.ts`) validando criptograficamente o JWT RS256 do Cloudflare Access em toda requisição. Para evitar caminhos paralelos sem proteção:

- **Opção recomendada — Domínio próprio (ex.: `biblioteca.seudominio.com`):**
  1. Aponte o subdomínio como **Custom Domain** do Worker em **Cloudflare Dashboard → Workers & Pages → `readingflow` → Settings → Domains & Routes**.
  2. Crie a aplicação Self-hosted do Cloudflare Access apontando para `biblioteca.seudominio.com` (caminho em branco = aplicação inteira).
  3. **Desative a rota `*.workers.dev`** em **Settings → Domains & Routes → workers.dev** para garantir que ninguém contorne o domínio principal ou encontre uma URL paralela.
  4. Preencha `NEXT_PUBLIC_APP_URL` em `wrangler.jsonc` e no ambiente de build (`NEXT_PUBLIC_APP_URL=https://biblioteca.seudominio.com`).

- **Opção alternativa — Subdomínio `*.workers.dev`:**
  1. Em **Workers & Pages → `readingflow` → Settings → Domains & Routes**, ative **Cloudflare Access** diretamente na rota `readingflow.<seu-subdominio>.workers.dev` (ou crie a aplicação Self-hosted no Zero Trust para o mesmo hostname exato).
  2. Confirme que **apenas essa rota** está ativa e que `CF_ACCESS_AUD` corresponde exatamente à aplicação vinculada a esse hostname.

---

## 2. Configuração no Cloudflare Zero Trust (Passo a Passo)

1. Acesse **Cloudflare Zero Trust → Access → Applications → Add an application → Self-hosted**.
2. **Application Configuration:**
   - **Application name:** `ReadingFlow`
   - **Session Duration:** `24 hours` (alinhada à sessão curta `rf_session_id` de **4 horas** do app).
   - **Application domain:** informe o hostname final do ReadingFlow e deixe **Path** vazio (cobre o Worker inteiro).
3. **Identity providers:**
   - Mantenha habilitado **One-time PIN** (gratuito para até 50 usuários no Zero Trust Free — o amigo digita o e-mail e recebe um código único sem precisar criar senha).
4. **Access Policy:**
   - **Policy name:** `Amigos ReadingFlow`
   - **Action:** `Allow`
   - **Configure rules → Include → Selector: `Emails`** e adicione os e-mails exatos do dono e dos amigos convidados.
   - Salve a política e a aplicação.
5. **Onde copiar os identificadores para o Worker:**
   - **Application Audience (`CF_ACCESS_AUD`):** em **Zero Trust → Access → Applications → `ReadingFlow` → Overview**, copie o campo **Application Audience (AUD) Tag**.
   - **Team Domain (`CF_ACCESS_TEAM_DOMAIN`):** em **Zero Trust → Settings → Custom Pages** (ou **Authentication**), copie o **Team domain** no formato `<seu-time>.cloudflareaccess.com` (sem `https://` e sem barra final; o app também normaliza caso inclua `https://`).

---

## 3. Cadastro dos Segredos no Worker (`wrangler secret put`)

Os identificadores do Cloudflare Access são cadastrados como segredos no Cloudflare Workers (nunca no `wrangler.jsonc`):

```bash
# Domínio do seu time Zero Trust (ex.: meu-time.cloudflareaccess.com)
npx wrangler secret put CF_ACCESS_TEAM_DOMAIN

# Application Audience (AUD) Tag copiada da aplicação Self-hosted
npx wrangler secret put CF_ACCESS_AUD

# Segredo HMAC da aplicação (>= 32 bytes aleatórios em hex; pule se já estiver configurado)
npx wrangler secret put AUTH_HMAC_SECRET

# Opcional: lista CSV complementar de e-mails liberados (a fonte principal é a tabela allowed_emails no D1)
# npx wrangler secret put CF_ACCESS_ALLOWED_EMAILS
```

> **Fail-closed:** em produção (`NODE_ENV=production`), se `CF_ACCESS_TEAM_DOMAIN` ou `CF_ACCESS_AUD` estiverem ausentes ou inválidos, o Worker responde **HTTP 503** imediatamente e bloqueia toda requisição.

---

## 4. Gestão de Amigos no D1 (`allowed_emails`)

Além da política do Zero Trust, o ReadingFlow mantém a tabela `allowed_emails` no Cloudflare D1 (`migrations/0005_allowed_emails.sql`). Qualquer JWT válido cujo e-mail não esteja em `allowed_emails` com `active = 1` (ou no CSV opcional `CF_ACCESS_ALLOWED_EMAILS`) recebe **HTTP 403** antes de criar usuário ou ler qualquer tabela de domínio.

> **Importante:** ao adicionar ou remover um amigo, atualize **os dois lugares**: a política `Emails` no Cloudflare Zero Trust **e** a tabela `allowed_emails` no D1.

### Liberar um novo amigo (produção: `readingflow-db`)

```bash
npx wrangler d1 execute readingflow-db --remote --command "INSERT INTO allowed_emails (email, note, created_at, active) VALUES ('amigo@exemplo.com', 'Apelido ou nota', datetime('now'), 1) ON CONFLICT(email) DO UPDATE SET active = 1, note = excluded.note;"
```

### Desativar / revogar um amigo (e encerrar sessões ativas no D1)

```bash
npx wrangler d1 execute readingflow-db --remote --command "UPDATE allowed_emails SET active = 0 WHERE email = 'amigo@exemplo.com'; DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email = 'amigo@exemplo.com');"
```

### Listar todos os amigos cadastrados

```bash
npx wrangler d1 execute readingflow-db --remote --command "SELECT email, note, active, created_at FROM allowed_emails ORDER BY created_at DESC;"
```

> Para testar em staging, substitua `readingflow-db` pelo banco `readingflow-staging` com `--config <seu-wrangler-staging.jsonc>`.

### Logout completo

Ao clicar em **Sair** no ReadingFlow (ou chamar `POST /api/auth/logout`), o app:

1. Revoga `rf_session_id` na tabela `sessions` do D1;
2. Remove os cookies locais (`rf_session_id` e `rf_demo_session`);
3. Redireciona o navegador para `/cdn-cgi/access/logout` para encerrar também a sessão `CF_Authorization` na borda da Cloudflare.

---

## 5. Contingência (`AUTH_LOCAL_ENABLED`) e Aviso de Segurança (A-03 / A-04 / A-05)

O código de autenticação local por e-mail/senha, recuperação de senha e link mágico foi **mantido intacto no repositório apenas como contingência**, mas está **desligado** em `wrangler.jsonc` (`"AUTH_LOCAL_ENABLED": "false"` e `"DEMO_ENABLED": "false"`):

- Todas as rotas `/api/auth/{login,signup,password-reset,magic-link,change-password}` e respectivas Server Actions retornam **HTTP 404** imediatamente, com **zero consultas ao D1** e **zero execução de PBKDF2**.
- `/entrar`, `/criar-conta` e `/recuperar-senha` redirecionam usuários autenticados para `/painel` e não renderizam formulários de senha/cadastro quando `AUTH_LOCAL_ENABLED="false"`.

> **ATENÇÃO — Condição de reabertura de bloqueadores P0:**
> Se em algum momento você decidir religar `AUTH_LOCAL_ENABLED="true"` em produção (saindo do modelo Cloudflare Access como único login), os seguintes bloqueadores **P0** do `docs/RELATORIO-PRONTIDAO.md` **reabrem automaticamente e precisam ser resolvidos antes de expor o login local**:
>
> - **A-03:** integrar envio real de e-mail transacional em `src/server/security/auth-mailer.ts` (hoje é stub em memória);
> - **A-04:** ativar `AUTH_TRUST_PROXY="1"` priorizando `cf-connecting-ip` para evitar colisão de IP em `127.0.0.1`;
> - **A-05:** migrar a leitura/escrita do throttle de força bruta (`src/server/security/auth-throttle.ts`) para D1 assíncrono real no Workers;
> - **A-10:** monitorar CPU real do PBKDF2-SHA256 100k no plano Free (10 ms de CPU).

---

## 6. Desenvolvimento Local (Mock Controlado — Impossível em Produção)

Para desenvolver localmente (`npm run dev`) sem passar por um túnel do Cloudflare Access, adicione apenas ao seu `.env.local` (ignorado pelo Git):

```bash
AUTH_LOCAL_ENABLED=false
DEMO_ENABLED=false
AUTH_DEV_ALLOW_MOCK=1
AUTH_DEV_MOCK_EMAIL=leitor.a@example.test
```

- A identidade simulada **só funciona** quando `NODE_ENV !== "production"` **e** `AUTH_DEV_ALLOW_MOCK=1` **e** `AUTH_DEV_MOCK_EMAIL` é um e-mail válido.
- Em `NODE_ENV=production`, essas variáveis são **completamente ignoradas**, um log sanitizado `access_dev_mock_blocked` (sem e-mail nem JWT) é emitido e um JWT RS256 válido do Cloudflare Access continua obrigatório.
- **Nunca** adicione `AUTH_DEV_ALLOW_MOCK` ou `AUTH_DEV_MOCK_EMAIL` ao `wrangler.jsonc`.
