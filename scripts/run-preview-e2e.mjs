#!/usr/bin/env node
/**
 * Harness E2E contra `opennextjs-cloudflare preview` (`wrangler dev --local`):
 * - Gera par RSA-2048 efêmero em memória e sobe servidor local de JWKS + mock de catálogo (zero internet)
 * - Aplica migrações `0001`–`0005` no D1 local, cadastra `e2e-preview@readingflow.local` em `allowed_emails`
 * - Injeta `.dev.vars` temporário (restaurado no `finally`) com `CF_ACCESS_JWKS_URL` apontando para 127.0.0.1
 * - Executa `npm run check:contrast:rendered` e Playwright (`desktop-chrome` + `mobile-chrome`)
 *   autenticando via JWT RS256 válido em `CF_Authorization`.
 */
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const PREVIEW_PORT = Number(process.env.PREVIEW_PORT || 8787);
const PREVIEW_URL = `http://127.0.0.1:${PREVIEW_PORT}`;
const TEST_EMAIL = "e2e-preview@readingflow.local";
const TEAM_DOMAIN = "preview-test.cloudflareaccess.com";
const AUD = "preview-test-aud-readingflow";
const KID = "preview-e2e-rsa-1";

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
        stdio: "inherit",
      })
    : spawnSync("npx", ["wrangler", ...args], {
        stdio: "inherit",
        shell: process.platform === "win32",
      });
  if (res.status !== 0) {
    throw new Error(`Falha ao executar wrangler ${args.join(" ")}`);
  }
}

async function waitForHttpReady(url, timeoutMs = 45_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.status > 0) return;
    } catch {
      // aguardando servidor subir
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timeout aguardando ${url} responder.`);
}

async function main() {
  if (!fs.existsSync(path.join(process.cwd(), ".open-next", "worker.js"))) {
    throw new Error(
      "`.open-next/worker.js` ausente. Execute `npx opennextjs-cloudflare build` antes."
    );
  }

  // 1. Par RSA-2048 efêmero + servidor HTTP local para JWKS e mock de catálogo
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const jwkPub = publicKey.export({ format: "jwk" });
  const jwksPayload = JSON.stringify({
    keys: [{ ...jwkPub, kid: KID, alg: "RS256", use: "sig" }],
  });

  const mockServer = http.createServer((req, res) => {
    if (req.url === "/cdn-cgi/access/certs") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(jwksPayload);
      return;
    }
    // Mock vazio seguro para provedores externos de catálogo (zero internet)
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ items: [], docs: [], data: {} }));
  });

  await new Promise((resolve) =>
    mockServer.listen(0, "127.0.0.1", () => resolve())
  );
  const addr = mockServer.address();
  const mockPort = typeof addr === "object" && addr ? addr.port : 0;
  const mockOrigin = `http://127.0.0.1:${mockPort}`;

  const devVarsPath = path.join(process.cwd(), ".dev.vars");
  const hadDevVars = fs.existsSync(devVarsPath);
  const prevDevVars = hadDevVars ? fs.readFileSync(devVarsPath, "utf8") : null;
  const persistDir = fs.mkdtempSync(path.join(os.tmpdir(), "rf-preview-d1-"));
  const previewConfigDir = path.join(process.cwd(), ".wrangler");
  fs.mkdirSync(previewConfigDir, { recursive: true });
  const previewConfigPath = path.join(
    previewConfigDir,
    "preview-wrangler.jsonc"
  );

  let wranglerProc = null;
  try {
    // Cria config temporária em .wrangler/ (ignorada no git) removendo apenas
    // `global_fetch_strictly_public` para permitir JWKS/mocks em 127.0.0.1 no preview local.
    const rawWrangler = fs.readFileSync(
      path.join(process.cwd(), "wrangler.jsonc"),
      "utf8"
    );
    const previewConfigText = rawWrangler.replace(
      '"global_fetch_strictly_public"',
      ""
    );
    fs.writeFileSync(previewConfigPath, previewConfigText, "utf8");

    // 2. Configura .dev.vars temporário para o wrangler dev local
    const ephemeralHmac = crypto.randomBytes(32).toString("hex");
    const ephemeralActionsKey = crypto.randomBytes(32).toString("base64");
    fs.writeFileSync(
      devVarsPath,
      [
        `CF_ACCESS_TEAM_DOMAIN=${TEAM_DOMAIN}`,
        `CF_ACCESS_AUD=${AUD}`,
        `CF_ACCESS_JWKS_URL=${mockOrigin}/cdn-cgi/access/certs`,
        `CF_ACCESS_JWKS_JSON=${jwksPayload}`,
        `AUTH_HMAC_SECRET=${ephemeralHmac}`,
        `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY=${ephemeralActionsKey}`,
        `AUTH_LOCAL_ENABLED=false`,
        `DEMO_ENABLED=false`,
        `LOADTEST_ALLOW=1`,
        `MOCK_CATALOG_BASE_URL=${mockOrigin}/mock-catalog`,
        "",
      ].join("\n"),
      "utf8"
    );

    // 3. Migrações + seed de allowlist e usuário com onboarding concluído no D1 local isolado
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
      `INSERT OR REPLACE INTO allowed_emails (email, note, created_at, active) VALUES ('${TEST_EMAIL}', 'E2E Preview', datetime('now'), 1);`,
      `INSERT OR REPLACE INTO users (id, email, display_name, password_hash, onboarding_completed, accepted_terms_at, created_at) VALUES ('usr_e2e_preview', '${TEST_EMAIL}', 'Leitor Preview', 'access-managed', 1, datetime('now'), datetime('now'));`,
      `INSERT OR REPLACE INTO shelves (id, user_id, name, kind, created_at) VALUES ('shf_e2e_1', 'usr_e2e_preview', 'Física', 'physical', datetime('now'));`,
      `INSERT OR REPLACE INTO works (id, user_id, title, created_at) VALUES ('wrk_e2e_1', 'usr_e2e_preview', 'Dom Casmurro', datetime('now'));`,
      `INSERT OR REPLACE INTO editions (id, work_id, user_id, title, format, pages, created_at) VALUES ('edn_e2e_1', 'wrk_e2e_1', 'usr_e2e_preview', 'Dom Casmurro', 'paperback', 256, datetime('now'));`,
      `INSERT OR REPLACE INTO library_items (id, user_id, edition_id, shelf_id, spine_color, spine_accent, created_at) VALUES ('itm_e2e_1', 'usr_e2e_preview', 'edn_e2e_1', 'shf_e2e_1', '#6E1E2A', '#D4AF7A', datetime('now'));`,
      `INSERT OR REPLACE INTO readings (id, user_id, work_id, edition_id, library_item_id, format, status, progress_unit, progress_value, progress_total, created_at, updated_at) VALUES ('rdg_e2e_1', 'usr_e2e_preview', 'wrk_e2e_1', 'edn_e2e_1', 'itm_e2e_1', 'paperback', 'reading', 'pages', 64, 256, datetime('now'), datetime('now'));`,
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

    // 4. Sobe preview Workers local via wrangler dev (usando .wrangler-preview.jsonc na raiz)
    const rootPreviewConfig = path.join(
      process.cwd(),
      ".wrangler-preview.jsonc"
    );
    fs.copyFileSync(previewConfigPath, rootPreviewConfig);
    try {
      fs.unlinkSync(previewConfigPath);
    } catch {}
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
      String(PREVIEW_PORT),
      "--ip",
      "127.0.0.1",
      "--show-interactive-dev-session=false",
    ];
    wranglerProc = fs.existsSync(localWrangler)
      ? spawn(process.execPath, [localWrangler, ...wranglerArgs], {
          stdio: "inherit",
        })
      : spawn("npx", ["wrangler", ...wranglerArgs], {
          stdio: "inherit",
          shell: process.platform === "win32",
        });

    await waitForHttpReady(`${PREVIEW_URL}/`);

    const nowSec = Math.floor(Date.now() / 1000);
    const jwt = signRs256Jwt(privateKey, {
      iss: `https://${TEAM_DOMAIN}`,
      aud: [AUD],
      exp: nowSec + 3600,
      nbf: nowSec - 10,
      iat: nowSec,
      email: TEST_EMAIL,
      sub: "sub-e2e-preview",
    });

    // 5. Contraste renderizado real contra o preview Workers
    console.log("\n[preview-e2e] Executando check:contrast:rendered...");
    const contrastRes = spawnSync(
      process.execPath,
      ["scripts/verify-theme-contrast.mjs", "--rendered"],
      {
        stdio: "inherit",
        env: {
          ...process.env,
          RENDERED_BASE_URL: PREVIEW_URL,
          RENDERED_CF_ACCESS_JWT: jwt,
        },
      }
    );
    if (contrastRes.status !== 0) {
      throw new Error("check:contrast:rendered falhou contra preview Workers.");
    }

    // 6. Playwright desktop-chrome + mobile-chrome contra o preview Workers
    console.log(
      "\n[preview-e2e] Executando Playwright (desktop-chrome + mobile-chrome)..."
    );
    const pwArgs = [
      "playwright",
      "test",
      "e2e/preview-access-smoke.spec.ts",
      "--project=desktop-chrome",
      "--project=mobile-chrome",
    ];
    const pwRes = spawnSync("npx", pwArgs, {
      stdio: "inherit",
      shell: process.platform === "win32",
      env: {
        ...process.env,
        PLAYWRIGHT_BASE_URL: PREVIEW_URL,
        PLAYWRIGHT_CF_ACCESS_JWT: jwt,
      },
    });
    if (pwRes.status !== 0) {
      throw new Error("Playwright falhou contra preview Workers.");
    }

    console.log(
      "\n[OK] Preview Workers + Access RS256 + Playwright (desktop/mobile) + Contraste Renderizado passaram!"
    );
  } finally {
    if (wranglerProc && !wranglerProc.killed) {
      wranglerProc.kill("SIGTERM");
    }
    mockServer.close();
    if (hadDevVars && prevDevVars !== null) {
      fs.writeFileSync(devVarsPath, prevDevVars, "utf8");
    } else if (fs.existsSync(devVarsPath)) {
      fs.unlinkSync(devVarsPath);
    }
    if (fs.existsSync(previewConfigPath)) {
      fs.unlinkSync(previewConfigPath);
    }
    const rootPreviewConfigCleanup = path.join(
      process.cwd(),
      ".wrangler-preview.jsonc"
    );
    if (fs.existsSync(rootPreviewConfigCleanup)) {
      fs.unlinkSync(rootPreviewConfigCleanup);
    }
    try {
      fs.rmSync(persistDir, { recursive: true, force: true });
    } catch {
      // ignora falha de limpeza em diretório temporário
    }
  }
}

main().catch((err) => {
  console.error(
    `[preview-e2e] Erro: ${err instanceof Error ? err.message : String(err)}`
  );
  process.exit(1);
});
