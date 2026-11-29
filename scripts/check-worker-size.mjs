#!/usr/bin/env node
/**
 * Gate de tamanho do bundle do Cloudflare Worker (`scripts/check-worker-size.mjs`):
 * - Mede o upload gzip real via `npx wrangler deploy --dry-run --outdir ...`
 * - Aviso acima de 2,50 MiB gzip (2.560 KiB)
 * - Falha de CI acima de 2,80 MiB gzip (2.867,2 KiB) — teto Free = 3,00 MiB (3.072 KiB).
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const WARN_KIB = 2.5 * 1024; // 2.560 KiB (2,50 MiB)
const FAIL_KIB = 2.8 * 1024; // 2.867,2 KiB (2,80 MiB)
const FREE_LIMIT_KIB = 3.0 * 1024; // 3.072 KiB (3,00 MiB)

function parseKiB(rawNumber, unit) {
  const n = Number(rawNumber.replace(/,/g, ""));
  if (!Number.isFinite(n)) return null;
  const u = (unit || "KiB").toLowerCase();
  if (u === "mib") return n * 1024;
  if (u === "kib" || u === "kb") return n;
  if (u === "b" || u === "bytes") return n / 1024;
  return n;
}

function main() {
  if (!fs.existsSync(path.join(process.cwd(), ".open-next", "worker.js"))) {
    console.error(
      "[check-worker-size] .open-next/worker.js não encontrado. Execute `npx opennextjs-cloudflare build` antes."
    );
    process.exit(1);
  }

  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "rf-worker-dry-"));
  try {
    const localWrangler = path.join(
      process.cwd(),
      "node_modules",
      "wrangler",
      "bin",
      "wrangler.js"
    );
    const args = ["deploy", "--dry-run", "--outdir", outDir];
    const res = fs.existsSync(localWrangler)
      ? spawnSync(process.execPath, [localWrangler, ...args], {
          stdio: ["ignore", "pipe", "pipe"],
          encoding: "utf8",
        })
      : spawnSync("npx", ["wrangler", ...args], {
          stdio: ["ignore", "pipe", "pipe"],
          encoding: "utf8",
          shell: process.platform === "win32",
        });

    const combined = `${res.stdout || ""}\n${res.stderr || ""}`;
    if (res.status !== 0) {
      console.error(
        `[check-worker-size] Falha em wrangler deploy --dry-run:\n${combined}`
      );
      process.exit(1);
    }

    const match =
      /Total Upload:\s*([\d.,]+)\s*(KiB|MiB|KB|B)\s*\/\s*gzip:\s*([\d.,]+)\s*(KiB|MiB|KB|B)/i.exec(
        combined
      );
    if (!match) {
      console.error(
        `[check-worker-size] Não foi possível extrair o tamanho gzip da saída do wrangler:\n${combined}`
      );
      process.exit(1);
    }

    const rawKiB = parseKiB(match[1], match[2]);
    const gzipKiB = parseKiB(match[3], match[4]);
    const gzipMiB = gzipKiB / 1024;

    console.log(
      `[check-worker-size] Total Upload: ${rawKiB.toFixed(2)} KiB raw · ${gzipKiB.toFixed(2)} KiB gzip (${gzipMiB.toFixed(2)} MiB) — teto Free: ${FREE_LIMIT_KIB} KiB (3,00 MiB).`
    );

    if (gzipKiB > FAIL_KIB) {
      console.error(
        `[FALHA] Bundle gzip (${gzipMiB.toFixed(2)} MiB) excedeu o limite de gate do CI (2,80 MiB = ${FAIL_KIB.toFixed(1)} KiB).`
      );
      process.exit(1);
    }

    if (gzipKiB > WARN_KIB) {
      console.warn(
        `[AVISO] Bundle gzip (${gzipMiB.toFixed(2)} MiB) acima do alerta de 2,50 MiB (margem restante até 3,00 MiB: ${(FREE_LIMIT_KIB - gzipKiB).toFixed(1)} KiB).`
      );
    } else {
      console.log("[OK] Bundle do Worker dentro do orçamento (< 2,50 MiB).");
    }
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

main();
