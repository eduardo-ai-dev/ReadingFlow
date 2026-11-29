#!/usr/bin/env node
/**
 * Restauração criptografada do Cloudflare D1 (`scripts/d1-restore.mjs`):
 * - Descriptografa `.sql.gz.enc` (AES-256-GCM + scrypt via D1_BACKUP_PASSPHRASE)
 * - Valida checksum `.sha256` (quando presente) e integridade gzip/GCM
 * - BLOQUEIA restauração acidental em `readingflow-db` (produção), exigindo `--allow-production-restore`
 * - Executa restauração no alvo (padrão `readingflow-staging`), valida `PRAGMA foreign_key_check` e contagem de linhas
 * - Remove o `.sql` temporário em bloco `finally` (mesmo em falha).
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const MAGIC = Buffer.from("RFD1BAK1", "ascii");
const SALT_LEN = 16;
const IV_LEN = 12;
const TAG_LEN = 16;
const SCRYPT_OPTS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const PRODUCTION_DB_NAME = "readingflow-db";

function parseArgs(argv) {
  const args = {
    file: "",
    db: "readingflow-staging",
    env: "",
    allowProductionRestore: false,
    clean: false,
    local: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--file" && argv[i + 1]) {
      args.file = argv[++i];
    } else if (token === "--db" && argv[i + 1]) {
      args.db = argv[++i];
    } else if (token === "--env" && argv[i + 1]) {
      args.env = argv[++i];
    } else if (token === "--allow-production-restore") {
      args.allowProductionRestore = true;
    } else if (token === "--clean") {
      args.clean = true;
    } else if (token === "--local") {
      args.local = true;
    }
  }
  if (!args.env && args.db === "readingflow-staging") {
    args.env = "staging";
  }
  return args;
}

function runWranglerJson(wranglerArgs) {
  const localWrangler = path.join(
    process.cwd(),
    "node_modules",
    "wrangler",
    "bin",
    "wrangler.js"
  );
  const res = fs.existsSync(localWrangler)
    ? spawnSync(process.execPath, [localWrangler, ...wranglerArgs], {
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
      })
    : spawnSync("npx", ["wrangler", ...wranglerArgs], {
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
        shell: process.platform === "win32",
      });
  if (res.status !== 0) {
    const errText = (res.stderr || res.stdout || "").trim();
    throw new Error(
      `Falha ao executar wrangler (${wranglerArgs.join(" ")}): ${errText.slice(0, 600)}`
    );
  }
  return res.stdout || "";
}

function decryptGzipPayload(encBuffer, passphrase) {
  const minLen = MAGIC.length + SALT_LEN + IV_LEN + TAG_LEN + 1;
  if (encBuffer.byteLength < minLen) {
    throw new Error("Arquivo criptografado inválido ou truncado.");
  }
  const magic = encBuffer.subarray(0, MAGIC.length);
  if (!magic.equals(MAGIC)) {
    throw new Error("Cabeçalho mágico inválido (esperado RFD1BAK1).");
  }
  let offset = MAGIC.length;
  const salt = encBuffer.subarray(offset, offset + SALT_LEN);
  offset += SALT_LEN;
  const iv = encBuffer.subarray(offset, offset + IV_LEN);
  offset += IV_LEN;
  const tag = encBuffer.subarray(offset, offset + TAG_LEN);
  offset += TAG_LEN;
  const ciphertext = encBuffer.subarray(offset);

  const key = crypto.scryptSync(passphrase, salt, 32, SCRYPT_OPTS);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(MAGIC);
  decipher.setAuthTag(tag);

  const gz = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return zlib.gunzipSync(gz);
}

function dropAllUserTables(db, env, local) {
  const scopeFlag = local ? "--local" : "--remote";
  const envArgs = env ? ["--env", env] : [];
  const raw = runWranglerJson([
    "d1",
    "execute",
    db,
    scopeFlag,
    ...envArgs,
    "--json",
    "--command",
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%';",
  ]);
  const parsed = JSON.parse(raw);
  const tables = (parsed?.[0]?.results || []).map((r) => r.name);
  if (tables.length === 0) return 0;

  // Ordem topológica reversa (filhos antes dos pais) para respeitar FKs compostas no D1
  const KNOWN_DROP_ORDER = [
    "cover_files",
    "undo_snapshots",
    "import_jobs",
    "library_items",
    "readings",
    "reviews",
    "wishlist",
    "editions",
    "works",
    "shelves",
    "goals",
    "user_settings",
    "sessions",
    "auth_login_attempts",
    "auth_attack_events",
    "auth_secrets",
    "allowed_emails",
    "users",
    "d1_migrations",
  ];
  const ordered = [
    ...KNOWN_DROP_ORDER.filter((t) => tables.includes(t)),
    ...tables.filter((t) => !KNOWN_DROP_ORDER.includes(t)),
  ];

  const dropStmts = ordered
    .map((t) => `DROP TABLE IF EXISTS "${t.replace(/"/g, '""')}";`)
    .join("\n");

  const tmpDropDir = fs.mkdtempSync(path.join(os.tmpdir(), "rf-d1-drop-"));
  const dropFile = path.join(tmpDropDir, "drop.sql");
  try {
    fs.writeFileSync(dropFile, dropStmts, "utf8");
    runWranglerJson([
      "d1",
      "execute",
      db,
      scopeFlag,
      ...envArgs,
      "--yes",
      "--file",
      dropFile,
    ]);
  } finally {
    fs.rmSync(tmpDropDir, { recursive: true, force: true });
  }
  return tables.length;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.file) {
    console.error(
      "[d1-restore] Erro: informe --file <caminho-para-backup.sql.gz.enc>."
    );
    process.exit(1);
  }

  if (args.db === PRODUCTION_DB_NAME && !args.allowProductionRestore) {
    console.error(
      `[d1-restore] BLOQUEADO: restauração direta em produção (${PRODUCTION_DB_NAME}) exige a flag explícita --allow-production-restore.`
    );
    process.exit(1);
  }

  const passphrase = process.env.D1_BACKUP_PASSPHRASE?.trim() || "";
  if (passphrase.length < 16) {
    console.error(
      "[d1-restore] Erro: defina D1_BACKUP_PASSPHRASE com pelo menos 16 caracteres."
    );
    process.exit(1);
  }

  const encPath = path.resolve(process.cwd(), args.file);
  if (!fs.existsSync(encPath)) {
    console.error(`[d1-restore] Arquivo não encontrado: ${encPath}`);
    process.exit(1);
  }

  const totalStart = performance.now();
  const decryptStart = performance.now();
  const encBuf = fs.readFileSync(encPath);

  const shaPath = `${encPath}.sha256`;
  const actualSha = crypto.createHash("sha256").update(encBuf).digest("hex");
  if (fs.existsSync(shaPath)) {
    const expectedSha = fs
      .readFileSync(shaPath, "utf8")
      .trim()
      .split(/\s+/)[0]
      ?.toLowerCase();
    if (expectedSha && expectedSha !== actualSha) {
      throw new Error(
        `Checksum SHA-256 divergente! Esperado ${expectedSha}, obtido ${actualSha}.`
      );
    }
  }

  const sqlBuf = decryptGzipPayload(encBuf, passphrase);
  const decryptMs = Math.round(performance.now() - decryptStart);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rf-d1-rst-"));
  const tmpSqlPath = path.join(tmpDir, "restore.sql");

  try {
    fs.writeFileSync(tmpSqlPath, sqlBuf);
    const scopeFlag = args.local ? "--local" : "--remote";
    const envArgs = args.env ? ["--env", args.env] : [];

    const restoreStart = performance.now();
    let droppedTables = 0;
    if (args.clean) {
      droppedTables = dropAllUserTables(args.db, args.env, args.local);
    }

    runWranglerJson([
      "d1",
      "execute",
      args.db,
      scopeFlag,
      ...envArgs,
      "--yes",
      "--file",
      tmpSqlPath,
    ]);
    const restoreMs = Math.round(performance.now() - restoreStart);

    const verifyStart = performance.now();
    const fkRaw = runWranglerJson([
      "d1",
      "execute",
      args.db,
      scopeFlag,
      ...envArgs,
      "--json",
      "--command",
      "PRAGMA foreign_key_check;",
    ]);
    const fkViolations = JSON.parse(fkRaw)?.[0]?.results || [];
    if (fkViolations.length > 0) {
      throw new Error(
        `PRAGMA foreign_key_check retornou ${fkViolations.length} violação(ões)!`
      );
    }

    const countsRaw = runWranglerJson([
      "d1",
      "execute",
      args.db,
      scopeFlag,
      ...envArgs,
      "--json",
      "--command",
      [
        "SELECT",
        "(SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%') AS tables_count,",
        "(SELECT COUNT(*) FROM users) AS users_count,",
        "(SELECT COUNT(*) FROM works) AS works_count,",
        "(SELECT COUNT(*) FROM editions) AS editions_count,",
        "(SELECT COUNT(*) FROM library_items) AS library_items_count,",
        "(SELECT COUNT(*) FROM cover_files) AS cover_files_count,",
        "(SELECT COUNT(*) FROM allowed_emails) AS allowed_emails_count;",
      ].join(" "),
    ]);
    const counts = JSON.parse(countsRaw)?.[0]?.results?.[0] || {};
    const verifyMs = Math.round(performance.now() - verifyStart);
    const totalMs = Math.round(performance.now() - totalStart);

    console.log(
      JSON.stringify(
        {
          ok: true,
          database: args.db,
          env: args.env || "default",
          mode: args.local ? "local" : "remote",
          sha256: actualSha,
          droppedTables,
          foreignKeyViolations: fkViolations.length,
          counts,
          timingsMs: { decryptMs, restoreMs, verifyMs, totalMs },
        },
        null,
        2
      )
    );
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignora falha de limpeza em diretório temporário
    }
  }
}

try {
  main();
} catch (err) {
  console.error(
    `[d1-restore] Erro: ${err instanceof Error ? err.message : String(err)}`
  );
  process.exit(1);
}
