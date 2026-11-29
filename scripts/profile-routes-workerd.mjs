#!/usr/bin/env node
/**
 * Profiling local por rota contra o preview Workers (`scripts/profile-routes-workerd.mjs`):
 * - Sobe `wrangler dev --local` sobre `.open-next/worker.js` com D1 isolado (`--persist-to`)
 * - Aplica migrações `0001`–`0005`, insere usuário, livro, leitura e BLOB `cover_files` sintéticos
 * - Autentica via JWT RS256 real em `CF_Authorization`
 * - Mede status HTTP, p50 / p95 de latência wall-clock (ms) e payload (bytes) em 7 rotas críticas.
 */
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = Number(process.env.PROFILE_PORT || 8788);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const TEST_EMAIL = "profile-workerd@readingflow.local";
const TEAM_DOMAIN = "profile-test.cloudflareaccess.com";
const AUD = "profile-test-aud";
const KID = "profile-rsa-1";
const SAMPLES = 5;

function toBase64Url(buf) {
  return Buffer.from(buf)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function signRs256Jwt(privateKey, payload) {
  const header = { alg: "RS256", kid: KID, typ: "JWT" };
  const h = toBase64Url(JSON.stringify(header));
  const p = toBase64Url(JSON.stringify(payload));
  const data = `${h}.${p}`;
  const sig = crypto.sign("RSA-SHA256", Buffer.from(data), privateKey);
  return `${data}.${toBase64Url(sig)}`;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.ceil((p / 100) * sorted.length) - 1
  );
  return sorted[Math.max(0, idx)];
}

function runWranglerSync(args) {
  const localWrangler = path.join(
    process.cwd(),
    "node_modules",
    "wrangler",
    "bin",
    "wrangler.js"
  );
  const res = fs.existsSync(localWrangler)
    ? spawnSync(process.execPath, [localWrangler, ...args], {
        stdio: "pipe",
        encoding: "utf8",
      })
    : spawnSync("npx", ["wrangler", ...args], {
        stdio: "pipe",
        encoding: "utf8",
        shell: process.platform === "win32",
      });
  if (res.status !== 0) {
    throw new Error(
      `Falha wrangler ${args.join(" ")}: ${res.stderr || res.stdout}`
    );
  }
}

async function waitForReady(url, timeoutMs = 45_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.status > 0) return;
    } catch {
      // aguardando
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timeout aguardando ${url}`);
}

async function main() {
  if (!fs.existsSync(path.join(process.cwd(), ".open-next", "worker.js"))) {
    throw new Error(
      "`.open-next/worker.js` ausente. Execute `npx opennextjs-cloudflare build` antes."
    );
  }

  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const jwkPub = publicKey.export({ format: "jwk" });
  const jwksPayload = JSON.stringify({
    keys: [{ ...jwkPub, kid: KID, alg: "RS256", use: "sig" }],
  });

  const devVarsPath = path.join(process.cwd(), ".dev.vars");
  const hadDevVars = fs.existsSync(devVarsPath);
  const prevDevVars = hadDevVars ? fs.readFileSync(devVarsPath, "utf8") : null;
  const persistDir = fs.mkdtempSync(path.join(os.tmpdir(), "rf-prof-d1-"));
  const rootPreviewConfig = path.join(process.cwd(), ".wrangler-profile.jsonc");

  let wranglerProc = null;
  try {
    const rawWrangler = fs.readFileSync(
      path.join(process.cwd(), "wrangler.jsonc"),
      "utf8"
    );
    fs.writeFileSync(
      rootPreviewConfig,
      rawWrangler.replace('"global_fetch_strictly_public"', ""),
      "utf8"
    );

    fs.writeFileSync(
      devVarsPath,
      [
        `CF_ACCESS_TEAM_DOMAIN=${TEAM_DOMAIN}`,
        `CF_ACCESS_AUD=${AUD}`,
        `CF_ACCESS_JWKS_URL=http://127.0.0.1:9999/cdn-cgi/access/certs`,
        `CF_ACCESS_JWKS_JSON=${jwksPayload}`,
        `AUTH_HMAC_SECRET=${crypto.randomBytes(32).toString("hex")}`,
        `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY=${crypto.randomBytes(32).toString("base64")}`,
        `AUTH_LOCAL_ENABLED=false`,
        `DEMO_ENABLED=false`,
        `LOADTEST_ALLOW=1`,
        "",
      ].join("\n"),
      "utf8"
    );

    runWranglerSync([
      "d1",
      "migrations",
      "apply",
      "readingflow-db",
      "--local",
      "--persist-to",
      persistDir,
    ]);

    const seedSql = [
      `INSERT OR REPLACE INTO allowed_emails (email, note, created_at, active) VALUES ('${TEST_EMAIL}', 'Profile', datetime('now'), 1);`,
      `INSERT OR REPLACE INTO users (id, email, display_name, password_hash, onboarding_completed, accepted_terms_at, created_at) VALUES ('usr_prof', '${TEST_EMAIL}', 'Leitor Profile', 'access-managed', 1, datetime('now'), datetime('now'));`,
      `INSERT OR REPLACE INTO shelves (id, user_id, name, kind, created_at) VALUES ('shf_prof', 'usr_prof', 'Física', 'physical', datetime('now'));`,
      `INSERT OR REPLACE INTO works (id, user_id, title, created_at) VALUES ('wrk_prof', 'usr_prof', 'Dom Casmurro', datetime('now'));`,
      `INSERT OR REPLACE INTO editions (id, work_id, user_id, title, format, pages, cover_source, created_at) VALUES ('edn_prof', 'wrk_prof', 'usr_prof', 'Dom Casmurro', 'paperback', 256, 'upload', datetime('now'));`,
      `INSERT OR REPLACE INTO library_items (id, user_id, edition_id, shelf_id, spine_color, spine_accent, created_at) VALUES ('itm_prof', 'usr_prof', 'edn_prof', 'shf_prof', '#6E1E2A', '#D4AF7A', datetime('now'));`,
      `INSERT OR REPLACE INTO readings (id, user_id, work_id, edition_id, library_item_id, format, status, progress_unit, progress_value, progress_total, created_at, updated_at) VALUES ('rdg_prof', 'usr_prof', 'wrk_prof', 'edn_prof', 'itm_prof', 'paperback', 'reading', 'pages', 64, 256, datetime('now'), datetime('now'));`,
      `INSERT OR REPLACE INTO cover_files (id, user_id, edition_id, content_type, bytes, byte_size, sha256, created_at, updated_at) VALUES ('cov_prof', 'usr_prof', 'edn_prof', 'image/webp', X'524946460400000057454250', 12, 'deadbeef', datetime('now'), datetime('now'));`,
    ].join(" ");

    runWranglerSync([
      "d1",
      "execute",
      "readingflow-db",
      "--local",
      "--persist-to",
      persistDir,
      "--command",
      seedSql,
    ]);

    const localWrangler = path.join(
      process.cwd(),
      "node_modules",
      "wrangler",
      "bin",
      "wrangler.js"
    );
    const wranglerArgs = [
      "dev",
      "--local",
      "--config",
      rootPreviewConfig,
      "--persist-to",
      persistDir,
      "--port",
      String(PORT),
      "--ip",
      "127.0.0.1",
      "--show-interactive-dev-session=false",
    ];
    wranglerProc = fs.existsSync(localWrangler)
      ? spawn(process.execPath, [localWrangler, ...wranglerArgs], {
          stdio: "ignore",
        })
      : spawn("npx", ["wrangler", ...wranglerArgs], {
          stdio: "ignore",
          shell: process.platform === "win32",
        });

    await waitForReady(`${BASE_URL}/`);

    const nowSec = Math.floor(Date.now() / 1000);
    const jwt = signRs256Jwt(privateKey, {
      iss: `https://${TEAM_DOMAIN}`,
      aud: [AUD],
      exp: nowSec + 3600,
      nbf: nowSec - 10,
      iat: nowSec,
      email: TEST_EMAIL,
      sub: "sub-prof",
    });

    const routes = [
      "/painel",
      "/estante-3d",
      "/livros/wrk_prof",
      "/estatisticas",
      "/leitura/foco",
      "/api/covers/file/usr_prof/edn_prof/cov_prof.webp",
      "/api/export",
    ];

    const report = [];
    for (const route of routes) {
      // Warmup
      await fetch(`${BASE_URL}${route}`, {
        headers: { Cookie: `CF_Authorization=${jwt}` },
      });

      const times = [];
      let lastStatus = 0;
      let bytes = 0;
      for (let i = 0; i < SAMPLES; i++) {
        const t0 = performance.now();
        const res = await fetch(`${BASE_URL}${route}`, {
          headers: { Cookie: `CF_Authorization=${jwt}` },
        });
        const buf = await res.arrayBuffer();
        times.push(performance.now() - t0);
        lastStatus = res.status;
        bytes = buf.byteLength;
      }
      times.sort((a, b) => a - b);
      report.push({
        Rota: route,
        Status: lastStatus,
        "p50 (ms)": Number(percentile(times, 50).toFixed(2)),
        "p95 (ms)": Number(percentile(times, 95).toFixed(2)),
        Bytes: bytes,
      });
    }

    console.log(
      `\n=== Profiling Local de Rotas no Preview Workers (${SAMPLES} amostras/rota) ===`
    );
    console.table(report);
  } finally {
    if (wranglerProc && !wranglerProc.killed) {
      wranglerProc.kill("SIGTERM");
    }
    if (hadDevVars && prevDevVars !== null) {
      fs.writeFileSync(devVarsPath, prevDevVars, "utf8");
    } else if (fs.existsSync(devVarsPath)) {
      fs.unlinkSync(devVarsPath);
    }
    if (fs.existsSync(rootPreviewConfig)) {
      fs.unlinkSync(rootPreviewConfig);
    }
    try {
      fs.rmSync(persistDir, { recursive: true, force: true });
    } catch {
      // ignora falha de limpeza
    }
  }
}

main().catch((err) => {
  console.error(
    `[profile-routes-workerd] Erro: ${err instanceof Error ? err.message : String(err)}`
  );
  process.exit(1);
});
