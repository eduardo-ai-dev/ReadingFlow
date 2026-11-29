-- ReadingFlow — Migração 0003: FKs compostas reais (..., user_id) ON DELETE CASCADE,
-- PKs NOT NULL, colunas completas de domínio e tabelas persistentes undo_snapshots / import_jobs.
-- Compatível com transações do Cloudflare D1 via PRAGMA defer_foreign_keys = ON.

PRAGMA defer_foreign_keys = ON;

-- 0. Preserva sessions em staging temporário para permitir recriar users sem violar FK de sessions
CREATE TABLE sessions_mig_tmp (
  token_hash TEXT NOT NULL,
  user_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
INSERT INTO sessions_mig_tmp (token_hash, user_id, expires_at, created_at)
SELECT token_hash, user_id, expires_at, created_at FROM sessions;
DROP TABLE sessions;

-- 1. users (PK NOT NULL + fx, onboarding_goal, preferred_formats_json)
CREATE TABLE users_next (
  id TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  locale TEXT NOT NULL DEFAULT 'pt-BR',
  timezone TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
  theme TEXT NOT NULL DEFAULT 'caderno',
  density TEXT NOT NULL DEFAULT 'comfortable',
  motion TEXT NOT NULL DEFAULT 'system',
  fx TEXT NOT NULL DEFAULT 'full',
  default_currency TEXT NOT NULL DEFAULT 'BRL',
  three_d TEXT NOT NULL DEFAULT 'auto',
  goals_count_rereads INTEGER NOT NULL DEFAULT 0,
  max_simultaneous_readings INTEGER NOT NULL DEFAULT 5,
  telemetry_opt_out INTEGER NOT NULL DEFAULT 0,
  onboarding_completed INTEGER NOT NULL DEFAULT 0,
  onboarding_goal TEXT,
  preferred_formats_json TEXT NOT NULL DEFAULT '["physical","digital","audio"]',
  accepted_terms_version TEXT NOT NULL DEFAULT '1.0',
  accepted_terms_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
INSERT INTO users_next (
  id, email, display_name, password_hash, locale, timezone, theme, density, motion,
  fx, default_currency, three_d, goals_count_rereads, max_simultaneous_readings,
  telemetry_opt_out, onboarding_completed, onboarding_goal, preferred_formats_json,
  accepted_terms_version, accepted_terms_at, created_at
)
SELECT
  id, email, display_name, password_hash, locale, timezone, theme, density, motion,
  'full', default_currency, three_d, goals_count_rereads, max_simultaneous_readings,
  telemetry_opt_out, onboarding_completed, NULL, '["physical","digital","audio"]',
  accepted_terms_version, accepted_terms_at, created_at
FROM users;
DROP TABLE users;
ALTER TABLE users_next RENAME TO users;

-- 2. works (FK user_id -> users(id) ON DELETE CASCADE + UNIQUE (id, user_id))
CREATE TABLE works_next (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  original_title TEXT,
  original_language TEXT DEFAULT 'pt-BR',
  contributors_json TEXT NOT NULL DEFAULT '[]',
  first_published_year INTEGER,
  primary_genre TEXT,
  description TEXT,
  fingerprint TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL,
  UNIQUE (id, user_id)
);
INSERT INTO works_next (
  id, user_id, title, original_title, original_language, contributors_json,
  first_published_year, primary_genre, description, fingerprint, source, created_at
)
SELECT
  id, user_id, title, original_title, original_language, contributors_json,
  first_published_year, primary_genre, description, fingerprint, source, created_at
FROM works;
DROP TABLE works;
ALTER TABLE works_next RENAME TO works;

-- 3. editions (FK composta (work_id, user_id) -> works(id, user_id) ON DELETE CASCADE + UNIQUE (id, user_id))
CREATE TABLE editions_next (
  id TEXT PRIMARY KEY NOT NULL,
  work_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  isbn13 TEXT,
  isbn10 TEXT,
  title TEXT NOT NULL,
  subtitle TEXT,
  publisher TEXT,
  format TEXT NOT NULL DEFAULT 'paperback',
  pages INTEGER,
  duration_seconds INTEGER,
  published_on TEXT,
  edition_label TEXT,
  height_mm INTEGER,
  width_mm INTEGER,
  thickness_mm INTEGER,
  cover_url TEXT,
  cover_source TEXT,
  cover_locked INTEGER NOT NULL DEFAULT 0,
  cover_selected_at TEXT,
  cover_color TEXT,
  spine_accent TEXT,
  contributors_json TEXT NOT NULL DEFAULT '[]',
  language TEXT DEFAULT 'pt-BR',
  source TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL,
  UNIQUE (id, user_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (work_id, user_id) REFERENCES works(id, user_id) ON DELETE CASCADE
);
INSERT INTO editions_next (
  id, work_id, user_id, isbn13, isbn10, title, subtitle, publisher, format, pages,
  duration_seconds, published_on, edition_label, height_mm, width_mm, thickness_mm,
  cover_url, cover_source, cover_locked, cover_selected_at, cover_color, spine_accent,
  contributors_json, language, source, created_at
)
SELECT
  id, work_id, user_id, isbn13, isbn10, title, NULL, publisher, format, pages,
  duration_seconds, NULL, NULL, NULL, NULL, NULL,
  cover_url, cover_source, cover_locked, cover_selected_at, cover_color, spine_accent,
  contributors_json, language, 'manual', created_at
FROM editions;
DROP TABLE editions;
ALTER TABLE editions_next RENAME TO editions;

-- 4. shelves (FK user_id -> users(id) ON DELETE CASCADE + UNIQUE (id, user_id))
CREATE TABLE shelves_next (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'physical',
  sort_mode TEXT NOT NULL DEFAULT 'manual',
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE (id, user_id)
);
INSERT INTO shelves_next (id, user_id, name, kind, sort_mode, position, created_at)
SELECT id, user_id, name, kind, sort_mode, position, created_at FROM shelves;
DROP TABLE shelves;
ALTER TABLE shelves_next RENAME TO shelves;

-- 5. library_items (FKs compostas (edition_id, user_id) e (shelf_id, user_id) ON DELETE CASCADE)
CREATE TABLE library_items_next (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  edition_id TEXT NOT NULL,
  shelf_id TEXT NOT NULL,
  shelf_position INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'owned',
  price_paid REAL,
  currency TEXT NOT NULL DEFAULT 'BRL',
  acquired_on TEXT,
  store TEXT,
  condition TEXT,
  notes TEXT,
  import_batch_id TEXT,
  favorite INTEGER NOT NULL DEFAULT 0,
  cover_url TEXT,
  cover_source TEXT,
  cover_locked INTEGER NOT NULL DEFAULT 0,
  cover_selected_at TEXT,
  spine_color TEXT,
  spine_accent TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (edition_id, user_id) REFERENCES editions(id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (shelf_id, user_id) REFERENCES shelves(id, user_id) ON DELETE CASCADE
);
INSERT INTO library_items_next (
  id, user_id, edition_id, shelf_id, shelf_position, status, price_paid, currency,
  acquired_on, store, condition, notes, import_batch_id, favorite, cover_url,
  cover_source, cover_locked, cover_selected_at, spine_color, spine_accent, created_at
)
SELECT
  id, user_id, edition_id, shelf_id, shelf_position, status, price_paid, currency,
  acquired_on, store, condition, notes, NULL, favorite, cover_url,
  cover_source, cover_locked, cover_selected_at, spine_color, spine_accent, created_at
FROM library_items;
DROP TABLE library_items;
ALTER TABLE library_items_next RENAME TO library_items;

-- 6. readings (FKs compostas (work_id, user_id) e (edition_id, user_id) ON DELETE CASCADE + daily_logs_json)
CREATE TABLE readings_next (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  work_id TEXT NOT NULL,
  edition_id TEXT,
  library_item_id TEXT,
  format TEXT NOT NULL DEFAULT 'paperback',
  status TEXT NOT NULL DEFAULT 'reading',
  started_on TEXT,
  finished_on TEXT,
  progress_unit TEXT NOT NULL DEFAULT 'pages',
  progress_value REAL NOT NULL DEFAULT 0,
  progress_total REAL,
  daily_logs_json TEXT NOT NULL DEFAULT '[]',
  counts_for_goals INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  abandon_reason TEXT,
  import_batch_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (work_id, user_id) REFERENCES works(id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (edition_id, user_id) REFERENCES editions(id, user_id) ON DELETE CASCADE
);
INSERT INTO readings_next (
  id, user_id, work_id, edition_id, library_item_id, format, status, started_on,
  finished_on, progress_unit, progress_value, progress_total, daily_logs_json,
  counts_for_goals, notes, abandon_reason, import_batch_id, created_at, updated_at
)
SELECT
  id, user_id, work_id, edition_id, NULL, format, status, started_on,
  finished_on, progress_unit, progress_value, progress_total, '[]',
  counts_for_goals, NULL, abandon_reason, NULL, created_at, updated_at
FROM readings;
DROP TABLE readings;
ALTER TABLE readings_next RENAME TO readings;

-- 7. reviews (FK composta (work_id, user_id) ON DELETE CASCADE)
CREATE TABLE reviews_next (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  work_id TEXT NOT NULL,
  rating REAL NOT NULL,
  narration_rating REAL,
  body TEXT,
  is_private INTEGER NOT NULL DEFAULT 0,
  import_batch_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (work_id, user_id) REFERENCES works(id, user_id) ON DELETE CASCADE
);
INSERT INTO reviews_next (
  id, user_id, work_id, rating, narration_rating, body, is_private,
  import_batch_id, created_at, updated_at
)
SELECT
  id, user_id, work_id, rating, narration_rating, body, is_private,
  NULL, created_at, updated_at
FROM reviews;
DROP TABLE reviews;
ALTER TABLE reviews_next RENAME TO reviews;

-- 8. goals (FK user_id -> users(id) ON DELETE CASCADE + formats_json)
CREATE TABLE goals_next (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'books',
  period TEXT NOT NULL DEFAULT 'year',
  starts_on TEXT NOT NULL,
  ends_on TEXT NOT NULL,
  target_value INTEGER NOT NULL,
  tolerance_percent INTEGER NOT NULL DEFAULT 5,
  count_rereads INTEGER NOT NULL DEFAULT 0,
  formats_json TEXT,
  paused INTEGER NOT NULL DEFAULT 0,
  paused_at TEXT,
  created_at TEXT NOT NULL
);
INSERT INTO goals_next (
  id, user_id, title, kind, period, starts_on, ends_on, target_value,
  tolerance_percent, count_rereads, formats_json, paused, paused_at, created_at
)
SELECT
  id, user_id, title, kind, period, starts_on, ends_on, target_value,
  tolerance_percent, count_rereads, NULL, paused, paused_at, created_at
FROM goals;
DROP TABLE goals;
ALTER TABLE goals_next RENAME TO goals;

-- 9. wishlist (FKs compostas (work_id, user_id) e (edition_id, user_id) ON DELETE CASCADE)
CREATE TABLE wishlist_next (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  work_id TEXT NOT NULL,
  edition_id TEXT,
  priority INTEGER NOT NULL DEFAULT 3,
  target_price REAL,
  currency TEXT NOT NULL DEFAULT 'BRL',
  where_to_buy TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'wanted',
  resolved_at TEXT,
  library_item_id TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (work_id, user_id) REFERENCES works(id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (edition_id, user_id) REFERENCES editions(id, user_id) ON DELETE CASCADE
);
INSERT INTO wishlist_next (
  id, user_id, work_id, edition_id, priority, target_price, currency,
  where_to_buy, notes, status, resolved_at, library_item_id, created_at
)
SELECT
  id, user_id, work_id, edition_id, priority, target_price, currency,
  NULL, notes, status, NULL, NULL, created_at
FROM wishlist;
DROP TABLE wishlist;
ALTER TABLE wishlist_next RENAME TO wishlist;

-- 10. user_settings (PK NOT NULL + FK user_id ON DELETE CASCADE + haptics_enabled)
CREATE TABLE user_settings_next (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  theme TEXT NOT NULL DEFAULT 'caderno',
  density TEXT NOT NULL DEFAULT 'comfortable',
  motion TEXT NOT NULL DEFAULT 'system',
  fx TEXT NOT NULL DEFAULT 'full',
  shelf_layout_json TEXT NOT NULL DEFAULT '{}',
  ambient_preferences_json TEXT NOT NULL DEFAULT '{}',
  focus_default_mode TEXT NOT NULL DEFAULT 'free',
  haptics_enabled INTEGER NOT NULL DEFAULT 1,
  onboarding_guide_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);
INSERT INTO user_settings_next (
  user_id, theme, density, motion, fx, shelf_layout_json,
  ambient_preferences_json, focus_default_mode, haptics_enabled,
  onboarding_guide_json, updated_at
)
SELECT
  user_id, theme, density, motion, fx, shelf_layout_json,
  ambient_preferences_json, focus_default_mode, 1,
  onboarding_guide_json, updated_at
FROM user_settings;
DROP TABLE user_settings;
ALTER TABLE user_settings_next RENAME TO user_settings;

-- 11. sessions (recriada com PK NOT NULL + FK user_id ON DELETE CASCADE)
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
INSERT INTO sessions (token_hash, user_id, expires_at, created_at)
SELECT token_hash, user_id, expires_at, created_at FROM sessions_mig_tmp;
DROP TABLE sessions_mig_tmp;

-- 12. auth_secrets (PK NOT NULL + FK user_id ON DELETE CASCADE)
CREATE TABLE auth_secrets_next (
  id TEXT PRIMARY KEY NOT NULL,
  purpose TEXT NOT NULL,
  account_hmac TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  secret_hash TEXT NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  created_at_ms INTEGER NOT NULL
);
INSERT INTO auth_secrets_next (
  id, purpose, account_hmac, user_id, secret_hash, expires_at_ms, created_at_ms
)
SELECT
  id, purpose, account_hmac, user_id, secret_hash, expires_at_ms, created_at_ms
FROM auth_secrets;
DROP TABLE auth_secrets;
ALTER TABLE auth_secrets_next RENAME TO auth_secrets;

-- 13. undo_snapshots (persistência do Desfazer em D1, sobrevivendo a cold starts)
CREATE TABLE IF NOT EXISTS undo_snapshots (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  label TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL
);

-- 14. import_jobs (histórico de lotes de importação e rollback persistente)
CREATE TABLE IF NOT EXISTS import_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'template',
  status TEXT NOT NULL DEFAULT 'done',
  total_rows INTEGER NOT NULL DEFAULT 0,
  imported_rows INTEGER NOT NULL DEFAULT 0,
  skipped_duplicates INTEGER NOT NULL DEFAULT 0,
  failed_rows INTEGER NOT NULL DEFAULT 0,
  pending_review_json TEXT NOT NULL DEFAULT '[]',
  created_ids_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

-- 15. Recriação de todos os índices compostos por (user_id, ...)
CREATE UNIQUE INDEX IF NOT EXISTS idx_works_id_user ON works (id, user_id);
CREATE INDEX IF NOT EXISTS idx_works_user_created ON works (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_works_user_genre ON works (user_id, primary_genre);
CREATE INDEX IF NOT EXISTS idx_works_user_fingerprint ON works (user_id, fingerprint);

CREATE UNIQUE INDEX IF NOT EXISTS idx_editions_id_user ON editions (id, user_id);
CREATE INDEX IF NOT EXISTS idx_editions_user_created ON editions (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_editions_work_id ON editions (work_id);
CREATE INDEX IF NOT EXISTS idx_editions_user_work ON editions (user_id, work_id);
CREATE INDEX IF NOT EXISTS idx_editions_user_format ON editions (user_id, format);
CREATE INDEX IF NOT EXISTS idx_editions_user_isbn13 ON editions (user_id, isbn13);

CREATE UNIQUE INDEX IF NOT EXISTS idx_shelves_id_user ON shelves (id, user_id);
CREATE INDEX IF NOT EXISTS idx_shelves_user_position ON shelves (user_id, position ASC);

CREATE INDEX IF NOT EXISTS idx_library_items_user_shelf_pos ON library_items (user_id, shelf_id ASC, shelf_position ASC);
CREATE INDEX IF NOT EXISTS idx_library_items_user_status ON library_items (user_id, status);
CREATE INDEX IF NOT EXISTS idx_library_items_user_edition ON library_items (user_id, edition_id);

CREATE INDEX IF NOT EXISTS idx_readings_user_updated ON readings (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_readings_user_status_updated ON readings (user_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_readings_user_status_finished ON readings (user_id, status, finished_on DESC);
CREATE INDEX IF NOT EXISTS idx_readings_user_work ON readings (user_id, work_id);

CREATE INDEX IF NOT EXISTS idx_reviews_user_updated ON reviews (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_reviews_user_work ON reviews (user_id, work_id);

CREATE INDEX IF NOT EXISTS idx_goals_user_starts ON goals (user_id, starts_on ASC);
CREATE INDEX IF NOT EXISTS idx_wishlist_user_status_priority ON wishlist (user_id, status, priority ASC);
CREATE INDEX IF NOT EXISTS idx_wishlist_user_work ON wishlist (user_id, work_id);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions (expires_at);
CREATE INDEX IF NOT EXISTS idx_auth_secrets_user_id ON auth_secrets (user_id);
CREATE INDEX IF NOT EXISTS idx_auth_secrets_purpose_account ON auth_secrets (purpose, account_hmac);
CREATE INDEX IF NOT EXISTS idx_auth_secrets_expires ON auth_secrets (expires_at_ms);
CREATE INDEX IF NOT EXISTS idx_undo_snapshots_expires ON undo_snapshots (expires_at_ms);
CREATE INDEX IF NOT EXISTS idx_import_jobs_user_created ON import_jobs (user_id, created_at DESC);
