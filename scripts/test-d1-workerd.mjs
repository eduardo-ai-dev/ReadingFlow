import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getPlatformProxy } from "wrangler";

const ROOT = process.cwd();
const MIGRATIONS_DIR = path.join(ROOT, "migrations");

function splitSqlStatements(sql) {
  const withoutLineComments = sql
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
  return withoutLineComments
    .split(";")
    .map((stmt) => stmt.trim())
    .filter((stmt) => stmt.length > 0);
}

async function applyMigrations(db) {
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  for (const file of files) {
    const raw = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
    const statements = splitSqlStatements(raw);
    for (const stmt of statements) {
      await db.prepare(stmt).run();
    }
  }
  return files;
}

async function expectForeignKeyFailure(label, fn) {
  let caught = null;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(
    caught,
    `[${label}] Esperava falha de FK composta, mas o INSERT passou.`
  );
  const msg = `${caught?.message ?? ""} ${caught?.cause?.message ?? ""}`;
  assert.match(
    msg,
    /FOREIGN KEY constraint failed/i,
    `[${label}] Esperava 'FOREIGN KEY constraint failed', recebeu: ${msg}`
  );
}

async function seedScaleUser(db, userId, bookCount) {
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO users (id, email, display_name, password_hash, accepted_terms_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .bind(
      userId,
      `${userId}@bench.local`,
      `Bench ${bookCount}`,
      "hash",
      now,
      now
    )
    .run();

  const shelfPhys = `shelf-phys-${userId}`;
  const shelfDig = `shelf-dig-${userId}`;
  const shelfAud = `shelf-aud-${userId}`;
  await db.batch([
    db
      .prepare(
        `INSERT INTO shelves (id, user_id, name, kind, sort_mode, position, created_at)
         VALUES (?, ?, ?, ?, 'manual', ?, ?)`
      )
      .bind(shelfPhys, userId, "Estante Física", "physical", 0, now),
    db
      .prepare(
        `INSERT INTO shelves (id, user_id, name, kind, sort_mode, position, created_at)
         VALUES (?, ?, ?, ?, 'manual', ?, ?)`
      )
      .bind(shelfDig, userId, "Estante Digital", "digital", 1, now),
    db
      .prepare(
        `INSERT INTO shelves (id, user_id, name, kind, sort_mode, position, created_at)
         VALUES (?, ?, ?, ?, 'manual', ?, ?)`
      )
      .bind(shelfAud, userId, "Audiobooks", "audio", 2, now),
    db
      .prepare(
        `INSERT INTO user_settings (user_id, theme, density, motion, fx, shelf_layout_json, ambient_preferences_json, focus_default_mode, haptics_enabled, onboarding_guide_json, updated_at)
         VALUES (?, 'caderno', 'comfortable', 'system', 'full', '{}', '{}', 'free', 1, '{}', ?)`
      )
      .bind(userId, now),
  ]);

  const genres = [
    "Clássico",
    "Ficção Contemporânea",
    "Ensaio",
    "História",
    "Poesia",
  ];
  const stmts = [];
  let sampleWorkId = "";
  let sampleIsbn = "";

  for (let i = 0; i < bookCount; i += 1) {
    const workId = `w-${userId}-${i}`;
    const edId = `e-${userId}-${i}`;
    const itemId = `i-${userId}-${i}`;
    const isbn = `97885${String(10000000 + i).slice(0, 8)}`;
    if (i === Math.floor(bookCount / 2)) {
      sampleWorkId = workId;
      sampleIsbn = isbn;
    }
    const shelfId =
      i % 10 === 0 ? shelfAud : i % 3 === 0 ? shelfDig : shelfPhys;
    const format =
      i % 10 === 0 ? "audiobook" : i % 3 === 0 ? "ebook" : "paperback";

    stmts.push(
      db
        .prepare(
          `INSERT INTO works (id, user_id, title, contributors_json, primary_genre, fingerprint, source, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'manual', ?)`
        )
        .bind(
          workId,
          userId,
          `Obra de Benchmark #${i}`,
          JSON.stringify([{ name: `Autor ${i % 25}`, role: "author" }]),
          genres[i % genres.length],
          `fp-${userId}-${i}`,
          now
        ),
      db
        .prepare(
          `INSERT INTO editions (id, work_id, user_id, isbn13, title, format, pages, cover_color, spine_accent, contributors_json, language, source, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, '#6E1E2A', '#D4AF7A', '[]', 'pt-BR', 'manual', ?)`
        )
        .bind(
          edId,
          workId,
          userId,
          isbn,
          `Obra de Benchmark #${i}`,
          format,
          200 + (i % 300),
          now
        ),
      db
        .prepare(
          `INSERT INTO library_items (id, user_id, edition_id, shelf_id, shelf_position, status, currency, created_at)
           VALUES (?, ?, ?, ?, ?, 'owned', 'BRL', ?)`
        )
        .bind(itemId, userId, edId, shelfId, i, now)
    );

    if (i < Math.floor(bookCount * 0.4)) {
      const status = i < 3 ? "reading" : "finished";
      stmts.push(
        db
          .prepare(
            `INSERT INTO readings (id, user_id, work_id, edition_id, library_item_id, format, status, started_on, finished_on, progress_unit, progress_value, progress_total, daily_logs_json, counts_for_goals, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, '2026-01-10', ?, 'pages', ?, ?, ?, 1, ?, ?)`
          )
          .bind(
            `r-${userId}-${i}`,
            userId,
            workId,
            edId,
            itemId,
            format,
            status,
            status === "finished" ? "2026-06-15" : null,
            status === "finished" ? 250 : 80,
            250,
            JSON.stringify([{ ymd: "2026-06-10", pages: 35 }]),
            now,
            now
          )
      );
    }

    if (i < Math.floor(bookCount * 0.3)) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO reviews (id, user_id, work_id, rating, is_private, created_at, updated_at)
             VALUES (?, ?, ?, ?, 1, ?, ?)`
          )
          .bind(
            `rev-${userId}-${i}`,
            userId,
            workId,
            3.5 + (i % 4) * 0.5,
            now,
            now
          )
      );
    }

    if (i < Math.min(40, Math.floor(bookCount * 0.15))) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO wishlist (id, user_id, work_id, edition_id, priority, currency, status, created_at)
             VALUES (?, ?, ?, ?, 4, 'BRL', 'wanted', ?)`
          )
          .bind(`wish-${userId}-${i}`, userId, workId, edId, now)
      );
    }
  }

  for (let g = 0; g < 4; g += 1) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO goals (id, user_id, title, kind, period, starts_on, ends_on, target_value, tolerance_percent, count_rereads, paused, created_at)
           VALUES (?, ?, ?, 'books', 'year', '2026-01-01', '2026-12-31', 24, 5, 0, 0, ?)`
        )
        .bind(`goal-${userId}-${g}`, userId, `Meta ${g + 1}`, now)
    );
  }

  const CHUNK = 100;
  for (let i = 0; i < stmts.length; i += CHUNK) {
    await db.batch(stmts.slice(i, i + CHUNK));
  }

  return { sampleWorkId, sampleIsbn };
}

async function measureRouteQueries(db, routeName, querySpecs) {
  // 1. Verifica EXPLAIN QUERY PLAN em cada query
  const plans = [];
  for (const spec of querySpecs) {
    const planRes = await db
      .prepare(`EXPLAIN QUERY PLAN ${spec.sql}`)
      .bind(...spec.binds)
      .all();
    const details = (planRes.results ?? []).map((r) => String(r.detail ?? ""));
    for (const detail of details) {
      assert.ok(
        !/\bSCAN\b/i.test(detail) || /USING.*INDEX/i.test(detail),
        `[${routeName} :: ${spec.name}] Full table SCAN detectado: ${detail}`
      );
    }
    plans.push({ name: spec.name, detail: details.join(" | ") });
  }

  // 2. Executa as queries reais (warm + medição) capturando meta.rows_read e meta.duration
  const startWall = performance.now();
  let totalRowsRead = 0;
  let totalSqlMs = 0;
  for (const spec of querySpecs) {
    const res = await db
      .prepare(spec.sql)
      .bind(...spec.binds)
      .all();
    totalRowsRead += Number(res.meta?.rows_read ?? 0);
    totalSqlMs += Number(res.meta?.duration ?? 0);
  }
  const wallMs = performance.now() - startWall;

  return {
    route: routeName,
    queryCount: querySpecs.length,
    rowsRead: totalRowsRead,
    sqlMs: Number(totalSqlMs.toFixed(2)),
    wallMs: Number(wallMs.toFixed(2)),
    plans,
  };
}

async function main() {
  const persistDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "readingflow-workerd-d1-")
  );
  console.log(
    `[workerd-d1] Diretório temporário de persistência: ${persistDir}`
  );

  const createProxy = () =>
    getPlatformProxy({
      configPath: path.join(ROOT, "wrangler.jsonc"),
      persist: { path: persistDir },
    });

  let proxy1 = await createProxy();
  try {
    const db1 = proxy1.env.DB;

    // 1. Migrações 0001..0003 + PRAGMA foreign_key_check
    const applied = await applyMigrations(db1);
    const fkCheck = await db1.prepare("PRAGMA foreign_key_check").all();
    assert.deepEqual(fkCheck.results, [], "PRAGMA foreign_key_check falhou");
    console.log(
      `[OK] Migrações aplicadas no workerd D1: ${applied.join(", ")} (PRAGMA foreign_key_check = 0 violações)`
    );

    // 2. Escreve dados completos do Usuário A no Isolate 1
    const now = new Date().toISOString();
    const userA = "user-workerd-a";
    const userB = "user-workerd-b";
    const accountHmacA = crypto
      .createHash("sha256")
      .update("user-a@teste.local")
      .digest("hex");

    await db1.batch([
      db1
        .prepare(
          "INSERT INTO users (id, email, display_name, password_hash, accepted_terms_at, created_at) VALUES (?, ?, ?, ?, ?, ?)"
        )
        .bind(userA, "user-a@teste.local", "Usuário A", "hash-a", now, now),
      db1
        .prepare(
          "INSERT INTO users (id, email, display_name, password_hash, accepted_terms_at, created_at) VALUES (?, ?, ?, ?, ?, ?)"
        )
        .bind(userB, "user-b@teste.local", "Usuário B", "hash-b", now, now),
      db1
        .prepare(
          "INSERT INTO shelves (id, user_id, name, kind, sort_mode, position, created_at) VALUES (?, ?, 'Física A', 'physical', 'manual', 0, ?)"
        )
        .bind("shelf-a", userA, now),
      db1
        .prepare(
          "INSERT INTO shelves (id, user_id, name, kind, sort_mode, position, created_at) VALUES (?, ?, 'Física B', 'physical', 'manual', 0, ?)"
        )
        .bind("shelf-b", userB, now),
      db1
        .prepare(
          "INSERT INTO works (id, user_id, title, contributors_json, fingerprint, source, created_at) VALUES (?, ?, 'Obra A', '[]', 'fp-a', 'manual', ?)"
        )
        .bind("work-a", userA, now),
      db1
        .prepare(
          "INSERT INTO editions (id, work_id, user_id, isbn13, title, format, pages, cover_locked, cover_source, contributors_json, language, source, created_at) VALUES (?, ?, ?, '9788535931983', 'Obra A', 'hardcover', 560, 1, 'upload', '[]', 'pt-BR', 'manual', ?)"
        )
        .bind("ed-a", "work-a", userA, now),
      db1
        .prepare(
          "INSERT INTO library_items (id, user_id, edition_id, shelf_id, shelf_position, status, currency, cover_locked, spine_color, created_at) VALUES (?, ?, ?, ?, 0, 'owned', 'BRL', 1, '#6E1E2A', ?)"
        )
        .bind("item-a", userA, "ed-a", "shelf-a", now),
      db1
        .prepare(
          "INSERT INTO readings (id, user_id, work_id, edition_id, library_item_id, format, status, progress_unit, progress_value, progress_total, daily_logs_json, counts_for_goals, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'hardcover', 'reading', 'pages', 100, 560, '[{\"ymd\":\"2026-11-29\",\"pages\":40}]', 1, ?, ?)"
        )
        .bind("read-a", userA, "work-a", "ed-a", "item-a", now, now),
      db1
        .prepare(
          "INSERT INTO reviews (id, user_id, work_id, rating, is_private, created_at, updated_at) VALUES (?, ?, ?, 5, 1, ?, ?)"
        )
        .bind("rev-a", userA, "work-a", now, now),
      db1
        .prepare(
          "INSERT INTO goals (id, user_id, title, kind, period, starts_on, ends_on, target_value, tolerance_percent, count_rereads, paused, created_at) VALUES (?, ?, 'Meta A', 'books', 'year', '2026-01-01', '2026-12-31', 20, 5, 0, 0, ?)"
        )
        .bind("goal-a", userA, now),
      db1
        .prepare(
          "INSERT INTO wishlist (id, user_id, work_id, edition_id, priority, currency, status, created_at) VALUES (?, ?, ?, ?, 5, 'BRL', 'wanted', ?)"
        )
        .bind("wish-a", userA, "work-a", "ed-a", now),
      db1
        .prepare(
          "INSERT INTO user_settings (user_id, theme, density, motion, fx, shelf_layout_json, ambient_preferences_json, focus_default_mode, haptics_enabled, onboarding_guide_json, updated_at) VALUES (?, 'dark-academia', 'compact', 'system', 'min', '{}', '{}', 'free', 0, '{}', ?)"
        )
        .bind(userA, now),
      db1
        .prepare(
          "INSERT INTO undo_snapshots (user_id, id, label, payload_json, created_at_ms, expires_at_ms) VALUES (?, 'undo-1', 'Ação A', '{}', ?, ?)"
        )
        .bind(userA, Date.now(), Date.now() + 60_000),
      db1
        .prepare(
          "INSERT INTO import_jobs (id, user_id, source, status, total_rows, imported_rows, skipped_duplicates, failed_rows, pending_review_json, created_ids_json, created_at) VALUES ('imp-a', ?, 'template', 'done', 1, 1, 0, 0, '[]', '{}', ?)"
        )
        .bind(userA, now),
      db1
        .prepare(
          "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES ('tok-hash-a', ?, '2099-01-01T00:00:00.000Z', ?)"
        )
        .bind(userA, now),
      db1
        .prepare(
          "INSERT INTO auth_secrets (id, purpose, account_hmac, user_id, secret_hash, expires_at_ms, created_at_ms) VALUES ('sec-a', 'password_reset', ?, ?, 'h', ?, ?)"
        )
        .bind(accountHmacA, userA, Date.now() + 60_000, Date.now()),
      db1
        .prepare(
          "INSERT INTO auth_login_attempts (scope_type, scope_key, consecutive_failures, window_started_at_ms, locked_until_ms, lockout_level, last_failure_at_ms, last_success_at_ms, alert_sent_at_ms, updated_at_ms) VALUES ('account', ?, 2, 1, 0, 0, 1, 0, 0, 1)"
        )
        .bind(accountHmacA),
      db1
        .prepare(
          "INSERT INTO auth_attack_events (ip_key, account_hmac, created_at_ms) VALUES ('ip-1', ?, ?)"
        )
        .bind(accountHmacA, Date.now()),
      db1
        .prepare(
          `INSERT INTO cover_files (id, user_id, edition_id, content_type, bytes, byte_size, sha256, created_at, updated_at)
           VALUES ('cfile-a', ?, 'ed-a', 'image/webp', ?, ?, ?, ?, ?)`
        )
        .bind(
          userA,
          new Uint8Array([
            0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42,
            0x50,
          ]),
          12,
          "a".repeat(64),
          now,
          now
        ),
    ]);

    // Encerra completamente o Isolate 1 (cold start real!)
    await proxy1.dispose();
    proxy1 = null;

    // 3. Sobe Isolate 2 apontando para o mesmo D1 local e valida persistência + isolamento A/B
    const proxy2 = await createProxy();
    try {
      const db2 = proxy2.env.DB;

      const itemA = await db2
        .prepare(
          "SELECT id, cover_locked, spine_color FROM library_items WHERE user_id = ?"
        )
        .bind(userA)
        .first();
      assert.equal(itemA?.id, "item-a");
      assert.equal(itemA?.cover_locked, 1);
      assert.equal(itemA?.spine_color, "#6E1E2A");

      const settingsA = await db2
        .prepare(
          "SELECT theme, haptics_enabled FROM user_settings WHERE user_id = ?"
        )
        .bind(userA)
        .first();
      assert.equal(settingsA?.theme, "dark-academia");
      assert.equal(settingsA?.haptics_enabled, 0);

      const undoA = await db2
        .prepare("SELECT id FROM undo_snapshots WHERE user_id = ?")
        .bind(userA)
        .first();
      assert.equal(undoA?.id, "undo-1");

      // Verifica persistência real do BLOB de cover_files após cold start entre isolates
      const coverFileA = await db2
        .prepare(
          "SELECT content_type, bytes, byte_size, sha256 FROM cover_files WHERE user_id = ? AND edition_id = ?"
        )
        .bind(userA, "ed-a")
        .first();
      assert.equal(coverFileA?.content_type, "image/webp");
      assert.equal(Number(coverFileA?.byte_size), 12);
      assert.equal(coverFileA?.sha256, "a".repeat(64));
      assert.ok(
        coverFileA?.bytes,
        "BLOB de cover_files deve sobreviver ao cold start"
      );

      // Verifica EXPLAIN QUERY PLAN da cota de cover_files (usa índice sem ler bytes)
      const quotaPlan = await db2
        .prepare(
          "EXPLAIN QUERY PLAN SELECT COUNT(*) AS cnt, COALESCE(SUM(byte_size), 0) AS total_bytes FROM cover_files WHERE user_id = ?"
        )
        .bind(userA)
        .all();
      assert.ok(
        (quotaPlan.results ?? []).some((r) =>
          String(r.detail ?? "").includes("idx_cover_files_user_size")
        ),
        "Consulta de cota cover_files deve usar idx_cover_files_user_size"
      );

      // Isolamento A/B: Usuário B não enxerga nada de A (inclusive cover_files)
      const worksForB = await db2
        .prepare("SELECT id FROM works WHERE user_id = ?")
        .bind(userB)
        .all();
      const coversForB = await db2
        .prepare("SELECT id FROM cover_files WHERE user_id = ?")
        .bind(userB)
        .all();
      assert.equal(worksForB.results.length, 0);
      assert.equal(coversForB.results.length, 0);
      console.log(
        "[OK] Persistência real entre isolates workerd (cold start, incl. BLOB cover_files) e isolamento A/B verificados"
      );

      // 4. Rejeição direta de FKs compostas entre usuários no workerd D1
      await expectForeignKeyFailure("editions(work_id, user_id)", () =>
        db2
          .prepare(
            "INSERT INTO editions (id, work_id, user_id, title, created_at) VALUES ('ed-x', 'work-a', ?, 'Cross', ?)"
          )
          .bind(userB, now)
          .run()
      );
      await expectForeignKeyFailure("library_items(edition_id, user_id)", () =>
        db2
          .prepare(
            "INSERT INTO library_items (id, user_id, edition_id, shelf_id, created_at) VALUES ('it-x1', ?, 'ed-a', 'shelf-b', ?)"
          )
          .bind(userB, now)
          .run()
      );
      await expectForeignKeyFailure("library_items(shelf_id, user_id)", () =>
        db2
          .prepare(
            "INSERT INTO library_items (id, user_id, edition_id, shelf_id, created_at) VALUES ('it-x2', ?, 'ed-a', 'shelf-a', ?)"
          )
          .bind(userB, now)
          .run()
      );
      await expectForeignKeyFailure("readings(work_id, user_id)", () =>
        db2
          .prepare(
            "INSERT INTO readings (id, user_id, work_id, created_at, updated_at) VALUES ('rd-x', ?, 'work-a', ?, ?)"
          )
          .bind(userB, now, now)
          .run()
      );
      await expectForeignKeyFailure("reviews(work_id, user_id)", () =>
        db2
          .prepare(
            "INSERT INTO reviews (id, user_id, work_id, rating, created_at, updated_at) VALUES ('rv-x', ?, 'work-a', 4, ?, ?)"
          )
          .bind(userB, now, now)
          .run()
      );
      await expectForeignKeyFailure("wishlist(work_id, user_id)", () =>
        db2
          .prepare(
            "INSERT INTO wishlist (id, user_id, work_id, created_at) VALUES ('ws-x', ?, 'work-a', ?)"
          )
          .bind(userB, now)
          .run()
      );
      await expectForeignKeyFailure("cover_files(edition_id, user_id)", () =>
        db2
          .prepare(
            "INSERT INTO cover_files (id, user_id, edition_id, content_type, bytes, byte_size, sha256, created_at, updated_at) VALUES ('cf-x', ?, 'ed-a', 'image/webp', ?, 4, '0000', ?, ?)"
          )
          .bind(userB, new Uint8Array([1, 2, 3, 4]), now, now)
          .run()
      );
      console.log(
        "[OK] 7/7 FKs compostas (incl. cover_files) rejeitadas com 'FOREIGN KEY constraint failed' no runtime workerd D1"
      );

      // 5. Exclusão atômica em cascata (A-24) via d1.batch() incluindo cover_files + auth_login_attempts
      await db2.batch([
        db2
          .prepare(
            "DELETE FROM auth_login_attempts WHERE scope_key = ? OR scope_key LIKE ?"
          )
          .bind(accountHmacA, `%:${accountHmacA}`),
        db2
          .prepare("DELETE FROM auth_attack_events WHERE account_hmac = ?")
          .bind(accountHmacA),
        db2
          .prepare(
            "DELETE FROM auth_secrets WHERE user_id = ? OR account_hmac = ?"
          )
          .bind(userA, accountHmacA),
        db2.prepare("DELETE FROM cover_files WHERE user_id = ?").bind(userA),
        db2.prepare("DELETE FROM undo_snapshots WHERE user_id = ?").bind(userA),
        db2.prepare("DELETE FROM import_jobs WHERE user_id = ?").bind(userA),
        db2.prepare("DELETE FROM user_settings WHERE user_id = ?").bind(userA),
        db2.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userA),
        db2.prepare("DELETE FROM wishlist WHERE user_id = ?").bind(userA),
        db2.prepare("DELETE FROM goals WHERE user_id = ?").bind(userA),
        db2.prepare("DELETE FROM reviews WHERE user_id = ?").bind(userA),
        db2.prepare("DELETE FROM readings WHERE user_id = ?").bind(userA),
        db2.prepare("DELETE FROM library_items WHERE user_id = ?").bind(userA),
        db2.prepare("DELETE FROM shelves WHERE user_id = ?").bind(userA),
        db2.prepare("DELETE FROM editions WHERE user_id = ?").bind(userA),
        db2.prepare("DELETE FROM works WHERE user_id = ?").bind(userA),
        db2.prepare("DELETE FROM users WHERE id = ?").bind(userA),
      ]);

      const tablesByUserId = [
        "works",
        "editions",
        "shelves",
        "library_items",
        "readings",
        "reviews",
        "goals",
        "wishlist",
        "sessions",
        "user_settings",
        "undo_snapshots",
        "import_jobs",
        "cover_files",
        "auth_secrets",
      ];
      for (const tbl of tablesByUserId) {
        const cnt = await db2
          .prepare(`SELECT COUNT(*) AS cnt FROM ${tbl} WHERE user_id = ?`)
          .bind(userA)
          .first();
        assert.equal(cnt?.cnt, 0, `Sobrou registro em ${tbl} para userA`);
      }
      const userACnt = await db2
        .prepare("SELECT COUNT(*) AS cnt FROM users WHERE id = ?")
        .bind(userA)
        .first();
      const attemptsCnt = await db2
        .prepare(
          "SELECT COUNT(*) AS cnt FROM auth_login_attempts WHERE scope_key = ? OR scope_key LIKE ?"
        )
        .bind(accountHmacA, `%:${accountHmacA}`)
        .first();
      const userBCnt = await db2
        .prepare("SELECT COUNT(*) AS cnt FROM users WHERE id = ?")
        .bind(userB)
        .first();
      assert.equal(userACnt?.cnt, 0);
      assert.equal(attemptsCnt?.cnt, 0);
      assert.equal(
        userBCnt?.cnt,
        1,
        "Usuário B não pode ser afetado pela exclusão de A"
      );
      console.log(
        "[OK] Exclusão atômica em cascata (A-24) limpa todas as 15 tabelas + auth_login_attempts sem afetar usuário B"
      );

      // 6. Medição de orçamento real no workerd D1 para 100 e 500 livros
      const benchResults = [];
      for (const bookCount of [100, 500]) {
        const benchUser = `bench-${bookCount}`;
        const { sampleWorkId, sampleIsbn } = await seedScaleUser(
          db2,
          benchUser,
          bookCount
        );

        const routes = [
          {
            name: "Painel (/painel)",
            queries: [
              {
                name: "users_pk",
                sql: "SELECT * FROM users WHERE id = ?",
                binds: [benchUser],
              },
              {
                name: "works",
                sql: "SELECT * FROM works WHERE user_id = ? ORDER BY created_at DESC",
                binds: [benchUser],
              },
              {
                name: "editions",
                sql: "SELECT * FROM editions WHERE user_id = ? ORDER BY created_at DESC",
                binds: [benchUser],
              },
              {
                name: "library_items",
                sql: "SELECT * FROM library_items WHERE user_id = ? ORDER BY shelf_position ASC",
                binds: [benchUser],
              },
              {
                name: "readings",
                sql: "SELECT * FROM readings WHERE user_id = ? ORDER BY updated_at DESC",
                binds: [benchUser],
              },
              {
                name: "reviews",
                sql: "SELECT * FROM reviews WHERE user_id = ? ORDER BY updated_at DESC",
                binds: [benchUser],
              },
              {
                name: "wishlist",
                sql: "SELECT * FROM wishlist WHERE user_id = ? ORDER BY priority DESC",
                binds: [benchUser],
              },
              {
                name: "goals",
                sql: "SELECT * FROM goals WHERE user_id = ? ORDER BY starts_on ASC",
                binds: [benchUser],
              },
            ],
          },
          {
            name: "Estante 3D (/estante-3d)",
            queries: [
              {
                name: "user_settings",
                sql: "SELECT * FROM user_settings WHERE user_id = ?",
                binds: [benchUser],
              },
              {
                name: "shelves",
                sql: "SELECT * FROM shelves WHERE user_id = ? ORDER BY position ASC",
                binds: [benchUser],
              },
              {
                name: "works",
                sql: "SELECT * FROM works WHERE user_id = ? ORDER BY created_at DESC",
                binds: [benchUser],
              },
              {
                name: "editions",
                sql: "SELECT * FROM editions WHERE user_id = ? ORDER BY created_at DESC",
                binds: [benchUser],
              },
              {
                name: "library_items",
                sql: "SELECT * FROM library_items WHERE user_id = ? ORDER BY shelf_position ASC",
                binds: [benchUser],
              },
              {
                name: "readings",
                sql: "SELECT * FROM readings WHERE user_id = ? ORDER BY updated_at DESC",
                binds: [benchUser],
              },
              {
                name: "reviews",
                sql: "SELECT * FROM reviews WHERE user_id = ? ORDER BY updated_at DESC",
                binds: [benchUser],
              },
            ],
          },
          {
            name: "Ficha (/livros/[id])",
            queries: [
              {
                name: "work_by_id",
                sql: "SELECT * FROM works WHERE id = ? AND user_id = ?",
                binds: [sampleWorkId, benchUser],
              },
              {
                name: "editions_by_work",
                sql: "SELECT * FROM editions WHERE work_id = ? AND user_id = ?",
                binds: [sampleWorkId, benchUser],
              },
              {
                name: "readings_by_work",
                sql: "SELECT * FROM readings WHERE work_id = ? AND user_id = ? ORDER BY updated_at DESC",
                binds: [sampleWorkId, benchUser],
              },
              {
                name: "reviews_by_work",
                sql: "SELECT * FROM reviews WHERE work_id = ? AND user_id = ?",
                binds: [sampleWorkId, benchUser],
              },
              {
                name: "wishlist_by_work",
                sql: "SELECT * FROM wishlist WHERE work_id = ? AND user_id = ?",
                binds: [sampleWorkId, benchUser],
              },
              {
                name: "shelves",
                sql: "SELECT * FROM shelves WHERE user_id = ? ORDER BY position ASC",
                binds: [benchUser],
              },
            ],
          },
          {
            name: "Estatísticas (/estatisticas)",
            queries: [
              {
                name: "works",
                sql: "SELECT * FROM works WHERE user_id = ? ORDER BY created_at DESC",
                binds: [benchUser],
              },
              {
                name: "editions",
                sql: "SELECT * FROM editions WHERE user_id = ? ORDER BY created_at DESC",
                binds: [benchUser],
              },
              {
                name: "library_items",
                sql: "SELECT * FROM library_items WHERE user_id = ? ORDER BY shelf_position ASC",
                binds: [benchUser],
              },
              {
                name: "readings",
                sql: "SELECT * FROM readings WHERE user_id = ? ORDER BY updated_at DESC",
                binds: [benchUser],
              },
              {
                name: "reviews",
                sql: "SELECT * FROM reviews WHERE user_id = ? ORDER BY updated_at DESC",
                binds: [benchUser],
              },
            ],
          },
          {
            name: "Busca ISBN (/adicionar)",
            queries: [
              {
                name: "edition_by_isbn",
                sql: "SELECT * FROM editions WHERE user_id = ? AND isbn13 = ?",
                binds: [benchUser, sampleIsbn],
              },
              {
                name: "work_by_id",
                sql: "SELECT * FROM works WHERE id = ? AND user_id = ?",
                binds: [sampleWorkId, benchUser],
              },
            ],
          },
        ];

        for (const r of routes) {
          const m = await measureRouteQueries(db2, r.name, r.queries);
          benchResults.push({ books: bookCount, ...m });
        }
      }

      console.log(
        "\n=== Orçamento D1 no workerd (EXPLAIN QUERY PLAN + rows_read + tempo local) ==="
      );
      console.log(
        "| Escala | Rota | Queries | rows_read (D1) | SQL (ms) | Wall workerd (ms) |"
      );
      console.log("| --- | --- | ---: | ---: | ---: | ---: |");
      for (const r of benchResults) {
        console.log(
          `| ${r.books} livros | ${r.route} | ${r.queryCount} | ${r.rowsRead} | ${r.sqlMs} | ${r.wallMs} |`
        );
      }

      console.log(
        "\n=== Planos de consulta (EXPLAIN QUERY PLAN — 500 livros) ==="
      );
      for (const r of benchResults.filter((b) => b.books === 500)) {
        console.log(`- ${r.route}:`);
        for (const p of r.plans) {
          console.log(`  - ${p.name}: ${p.detail}`);
        }
      }

      const finalFkCheck = await db2.prepare("PRAGMA foreign_key_check").all();
      assert.deepEqual(finalFkCheck.results, []);

      // 7. Validação da migração 0005 (allowed_emails) + provisionamento idempotente + latência RS256 + D1 no workerd
      const accessEmail = "amigo.workerd@example.test";
      await db2
        .prepare(
          "INSERT INTO allowed_emails (email, note, created_at, active) VALUES (?, 'Amigo workerd', ?, 1) ON CONFLICT(email) DO UPDATE SET active = 1"
        )
        .bind(accessEmail, now)
        .run();

      const allowPlan = await db2
        .prepare(
          "EXPLAIN QUERY PLAN SELECT active FROM allowed_emails WHERE email = ? LIMIT 1"
        )
        .bind(accessEmail)
        .all();
      assert.ok(
        (allowPlan.results ?? []).some((r) =>
          /SEARCH allowed_emails USING/i.test(String(r.detail ?? ""))
        ),
        "Consulta em allowed_emails deve usar índice PK/idx sem full table SCAN"
      );

      // Medição real: Web Crypto RS256 verify + allowlist D1 + user lookup (30 amostras com JWKS cacheado)
      const rsaPair = await crypto.webcrypto.subtle.generateKey(
        {
          name: "RSASSA-PKCS1-v1_5",
          modulusLength: 2048,
          publicExponent: new Uint8Array([1, 0, 1]),
          hash: "SHA-256",
        },
        true,
        ["sign", "verify"]
      );
      const signingInput = new TextEncoder().encode("header.payload-workerd");
      const rawSig = new Uint8Array(
        await crypto.webcrypto.subtle.sign(
          { name: "RSASSA-PKCS1-v1_5" },
          rsaPair.privateKey,
          signingInput
        )
      );

      const authSamples = [];
      for (let i = 0; i < 30; i += 1) {
        const t0 = performance.now();
        const sigOk = await crypto.webcrypto.subtle.verify(
          { name: "RSASSA-PKCS1-v1_5" },
          rsaPair.publicKey,
          rawSig,
          signingInput
        );
        assert.equal(sigOk, true);
        const allowRow = await db2
          .prepare("SELECT active FROM allowed_emails WHERE email = ? LIMIT 1")
          .bind(accessEmail)
          .first();
        assert.equal(Number(allowRow?.active), 1);
        authSamples.push(performance.now() - t0);
      }
      authSamples.sort((a, b) => a - b);
      const authP50 = authSamples[Math.floor(authSamples.length * 0.5)] ?? 0;
      const authP95 = authSamples[Math.floor(authSamples.length * 0.95)] ?? 0;
      console.log(
        `[OK] Cloudflare Access (RS256 verify + allowed_emails D1 no workerd): p50=${authP50.toFixed(2)}ms · p95=${authP95.toFixed(2)}ms`
      );

      console.log(
        "\n[PASS] Todos os testes workerd + D1 + orçamento 100/500 livros + Access 0005 passaram!"
      );
    } finally {
      await proxy2.dispose();
    }
  } finally {
    if (proxy1) await proxy1.dispose();
    fs.rmSync(persistDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("[FAIL] test-d1-workerd:", err);
  process.exit(1);
});
