#!/usr/bin/env node
/**
 * Backup remoto criptografado do Cloudflare D1 (`scripts/d1-backup.mjs`):
 * - Executa `npx wrangler d1 export <db> --remote --output <tmp.sql>`
 * - Compacta com gzip e criptografa com AES-256-GCM + scrypt (chave derivada de D1_BACKUP_PASSPHRASE)
 * - Gera `<arquivo>.sql.gz.enc` + checksum `<arquivo>.sql.gz.enc.sha256`
 * - Remove o `.sql` temporário em bloco `finally` (mesmo em falha), sem logar SQL nem segredos.
 *
 * Portável Windows + Linux (sem dependência de bash/gpg).
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const MAGIC = Buffer.from("RFD1BAK1", "ascii"); // 8 bytes
const SALT_LEN = 16;
const IV_LEN = 12;
const TAG_LEN = 16;
const SCRYPT_OPTS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function parseArgs(argv) {
  const args = {
    db: "readingflow-db",
    env: "",
    outDir: "backups",
    local: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--db" && argv[i + 1]) {
      args.db = argv[++i];
    } else if (token === "--env" && argv[i + 1]) {
      args.env = argv[++i];
    } else if (token === "--out-dir" && argv[i + 1]) {
      args.outDir = argv[++i];
    } else if (token === "--local") {
      args.local = true;
    }
  }
  return args;
}

function formatTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return [
    date.getUTCFullYear(),
    pad(date.getUTCMonth() + 1),
    pad(date.getUTCDate()),
    "-",
    pad(date.getUTCHours()),
    pad(date.getUTCMinutes()),
    pad(date.getUTCSeconds()),
    "Z",
  ].join("");
}

function runWrangler(wranglerArgs) {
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
      `Falha ao executar wrangler (${wranglerArgs.join(" ")}): ${errText.slice(0, 500)}`
    );
  }
  return res.stdout || "";
}

function encryptGzipPayload(plainSqlBuffer, passphrase) {
  const gz = zlib.gzipSync(plainSqlBuffer, { level: 9 });
  const salt = crypto.randomBytes(SALT_LEN);
  const iv = crypto.randomBytes(IV_LEN);
  const key = crypto.scryptSync(passphrase, salt, 32, SCRYPT_OPTS);

  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(MAGIC);
  const ciphertext = Buffer.concat([cipher.update(gz), cipher.final()]);
  const tag = cipher.getAuthTag();

  return Buffer.concat([MAGIC, salt, iv, tag, ciphertext]);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const passphrase = process.env.D1_BACKUP_PASSPHRASE?.trim() || "";
  if (passphrase.length < 16) {
    console.error(
      "[d1-backup] Erro: defina D1_BACKUP_PASSPHRASE com pelo menos 16 caracteres."
    );
    process.exit(1);
  }

  const outDirAbs = path.resolve(process.cwd(), args.outDir);
  fs.mkdirSync(outDirAbs, { recursive: true });

  const stamp = formatTimestamp();
  const baseName = `${args.db}-${stamp}`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rf-d1-bak-"));
  const tmpSqlPath = path.join(tmpDir, `${baseName}.sql`);
  const encPath = path.join(outDirAbs, `${baseName}.sql.gz.enc`);
  const shaPath = `${encPath}.sha256`;

  const totalStart = performance.now();
  try {
    const exportStart = performance.now();
    const wranglerArgs = [
      "d1",
      "export",
      args.db,
      args.local ? "--local" : "--remote",
      "--output",
      tmpSqlPath,
    ];
    if (args.env) {
      wranglerArgs.push("--env", args.env);
    }
    runWrangler(wranglerArgs);
    const exportMs = Math.round(performance.now() - exportStart);

    const encryptStart = performance.now();
    const sqlBuf = fs.readFileSync(tmpSqlPath);
    const encBuf = encryptGzipPayload(sqlBuf, passphrase);
    fs.writeFileSync(encPath, encBuf);

    const sha256 = crypto.createHash("sha256").update(encBuf).digest("hex");
    fs.writeFileSync(shaPath, `${sha256}  ${path.basename(encPath)}\n`, "utf8");
    const encryptMs = Math.round(performance.now() - encryptStart);
    const totalMs = Math.round(performance.now() - totalStart);

    console.log(
      JSON.stringify(
        {
          ok: true,
          database: args.db,
          env: args.env || "default",
          mode: args.local ? "local" : "remote",
          encryptedFile: path.relative(process.cwd(), encPath),
          checksumFile: path.relative(process.cwd(), shaPath),
          sha256,
          rawSqlBytes: sqlBuf.byteLength,
          encryptedBytes: encBuf.byteLength,
          timingsMs: { exportMs, encryptMs, totalMs },
        },
        null,
        2
      )
    );
  } finally {
    // Nunca deixar dump .sql em texto claro no disco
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
    `[d1-backup] Erro: ${err instanceof Error ? err.message : String(err)}`
  );
  process.exit(1);
}
