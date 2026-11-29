-- ============================================================================
-- readingflow · Migração 0005 — Allowlist de E-mails Autorizados (Cloudflare Access)
-- Garante controle explícito de quem pode entrar no ReadingFlow (acesso só para amigos),
-- bloqueando com 403 antes de provisionar usuário ou ler tabelas de domínio.
-- ============================================================================

CREATE TABLE IF NOT EXISTS allowed_emails (
  email TEXT PRIMARY KEY NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

CREATE INDEX IF NOT EXISTS idx_allowed_emails_active_email
  ON allowed_emails (active, email);
