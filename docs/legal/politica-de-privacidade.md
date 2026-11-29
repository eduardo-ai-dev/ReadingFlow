# Política de Privacidade — ReadingFlow (Versão 1.1)

**Última atualização:** 29/11/2026

## 1. Coleta mínima e acesso restrito por padrão

O ReadingFlow é uma biblioteca pessoal operada em ambiente fechado para convidados autorizados via **Cloudflare Access** (`AUTH_LOCAL_ENABLED="false"`, `DEMO_ENABLED="false"`). Coletamos apenas o indispensável para operar sua biblioteca:

- **Dados de conta e acesso:** e-mail autorizado pelo Cloudflare Access (`allowed_emails`), nome de exibição, idioma, fuso horário, moeda padrão e preferências de tema/interface.
- **Dados do acervo:** obras, edições, exemplares, leituras, progresso, avaliações, metas, lista de desejos, anotações pessoais e capas enviadas (armazenadas em `cover_files` no D1, normalizadas em WebP ≤ 100 KB).
- **Logs técnicos de segurança:** eventos de autenticação retidos por até **90 dias**, com redação automática de senhas, tokens JWT e e-mails em claro (apenas `account_hash` truncado e IP truncado em `/24` para IPv4 ou `/64` para IPv6).

Nenhuma informação do seu acervo é pública nem compartilhada com outros usuários ou anunciantes.

## 2. Cookies estritamente necessários

Não utilizamos cookies de publicidade nem analytics de terceiros:

| Cookie                                         | Finalidade                                                           | Propriedades / Validade                          |
| ---------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------ |
| `CF_Authorization`                             | Sessão autenticada emitida pelo Cloudflare Access na borda           | Gerenciado pelo Cloudflare Zero Trust (ex.: 24h) |
| `rf_session_id`                                | Sessão curta da aplicação (persistida no D1 apenas como HMAC-SHA256) | `HttpOnly`, `SameSite=Lax`, `Secure`, 4 horas    |
| `rf_theme`, `rf_density`, `rf_motion`, `rf_fx` | Preferências visuais (anti-flash de tema)                            | Sem dados pessoais, 1 ano                        |

## 3. Infraestrutura, transferência internacional e provedores externos

- **Hospedagem e banco de dados:** Cloudflare Workers + **Cloudflare D1** localizado na região **`ENAM` (EUA)** (transferência internacional nos termos do art. 33 da LGPD, com cifragem TLS/HSTS e isolamento por `user_id` + chaves estrangeiras compostas).
- **Provedores de catálogo/capas:** quando você pesquisa livros ou capas, o servidor consulta **BrasilAPI (CBL)**, **Google Books API**, **Open Library** e **Hardcover API** enviando apenas título, autor ou ISBN — nunca seu e-mail ou dados pessoais.
- **Contingência local (`Have I Been Pwned`):** somente caso o login local por senha venha a ser reativado no futuro, senhas informadas no cadastro/troca são verificadas via prefixo SHA-1 anônimo (k-anonymity) na API HIBP.

## 4. Direitos do titular (LGPD, art. 18) e retenção

Diretamente em `/configuracoes`, você pode:

1. Acessar e editar seus dados de perfil e acervo;
2. Exportar integralmente seus registros em formato estruturado (`JSON` reimportável e `CSV` neutralizado);
3. Excluir definitivamente sua conta e todo o histórico associado.

Após a confirmação de exclusão da conta, todos os registros ativos (incluindo `cover_files`, `sessions` e tabelas de domínio) são removidos imediatamente em transação atômica (`d1.batch()`). Pontos internos de restauração do banco (**Cloudflare D1 Time Travel**) expiram automaticamente em até **7 dias** no plano atual.
