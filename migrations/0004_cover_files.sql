-- ReadingFlow — Migração 0004: Tabela `cover_files` no Cloudflare D1 (A-02)
-- Armazena arquivos binários de capa (uploads e importações por link) em WebP/JPEG/PNG <= 100 KB,
-- com isolamento por usuário, FK composta real para `editions(id, user_id)` com ON DELETE CASCADE,
-- e índice auxiliar `(user_id, byte_size)` para cálculo rápido de cotas sem jamais ler `bytes`.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS cover_files (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  edition_id TEXT NOT NULL,
  content_type TEXT NOT NULL,
  bytes BLOB NOT NULL,
  byte_size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (user_id, edition_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (edition_id, user_id) REFERENCES editions(id, user_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_cover_files_user_size
  ON cover_files (user_id, byte_size);

CREATE INDEX IF NOT EXISTS idx_cover_files_user_edition
  ON cover_files (user_id, edition_id);
