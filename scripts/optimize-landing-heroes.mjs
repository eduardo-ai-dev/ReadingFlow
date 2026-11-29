#!/usr/bin/env node
/**
 * Pipeline idempotente de otimização de heróis da landing (`scripts/optimize-landing-heroes.mjs`):
 * - Gera variantes responsivas AVIF e WebP compatíveis com `images.unoptimized: true` no Cloudflare Workers:
 *   - Desktop: `1280w`, `1920w`, `2560w` (cada arquivo estritamente <= 250 KB / 256.000 bytes).
 *   - Mobile retrato: `480w`, `768w` (cada arquivo estritamente <= 120 KB / 122.880 bytes).
 * - Idempotente: em execuções subsequentes (`npm run build` / CI), quando não há fontes brutas pendentes
 *   e todas as variantes já existem dentro do orçamento, conclui em milissegundos sem re-encodar.
 * - Remove arquivos brutos (`.jfif`, `.jpg`, `.jpeg`, `.png` ou `.webp` legado sem sufixo `-<w>w`)
 *   de `public/landing-layouts/` após gerar todas as variantes, garantindo que `env.ASSETS` sirva
 *   exclusivamente os arquivos otimizados.
 * - Usa `sharp` estritamente em tempo de build (`devDependencies`, nunca importado em `src/`).
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

// Desativa cache de descritores de arquivo do libvips (evita EBUSY ao remover originais no Windows)
sharp.cache(false);

const ROOT = process.cwd();
const PUBLIC_DIR = path.join(ROOT, "public");
const LAYOUTS_DIR = path.join(PUBLIC_DIR, "landing-layouts");
const MOBILE_DIR = path.join(LAYOUTS_DIR, "mobile");
const OPTIONAL_SRC_DIR = path.join(ROOT, "assets", "landing-layouts-src");

const DESKTOP_WIDTHS = [1280, 1920, 2560];
const MOBILE_WIDTHS = [480, 768];
const DESKTOP_MAX_BYTES = 250 * 1024; // 256.000 bytes (250 KiB)
const MOBILE_MAX_BYTES = 120 * 1024; // 122.880 bytes (120 KiB)

const RAW_EXTS = new Set([".jfif", ".jpg", ".jpeg", ".png", ".webp", ".avif"]);
const VARIANT_RE = /^(.+)-(\d+)w\.(avif|webp)$/i;

async function encodeWithinBudget(inputPath, options) {
  const { width, format, maxBytes, heightRatio } = options;
  const inputBuffer = fs.readFileSync(inputPath);
  const startQ = format === "avif" ? 58 : 82;
  const minQ = format === "avif" ? 14 : 12;
  const stepQ = 6;

  let lastBuf = null;
  let lastQ = startQ;

  for (let q = startQ; q >= minQ; q -= stepQ) {
    let pipeline = sharp(inputBuffer).rotate();
    if (heightRatio) {
      const targetHeight = Math.round(width * heightRatio);
      pipeline = pipeline.resize(width, targetHeight, {
        fit: "cover",
        position: "centre",
        withoutEnlargement: true,
      });
    } else {
      pipeline = pipeline.resize({
        width,
        withoutEnlargement: true,
      });
    }

    if (format === "avif") {
      pipeline = pipeline.avif({ quality: q, effort: 4 });
    } else {
      pipeline = pipeline.webp({ quality: q, effort: 4, smartSubsample: true });
    }

    const buf = await pipeline.toBuffer();
    lastBuf = buf;
    lastQ = q;
    if (buf.byteLength <= maxBytes) {
      return { buf, quality: q };
    }
  }

  // Último recurso: ajuste fino com subsampling extra para garantir orçamento rígido
  if (lastBuf && lastBuf.byteLength > maxBytes) {
    let pipeline = sharp(inputBuffer).rotate().resize({
      width,
      withoutEnlargement: true,
    });
    if (format === "avif") {
      pipeline = pipeline.avif({
        quality: Math.max(16, minQ - 4),
        effort: 6,
      });
    } else {
      pipeline = pipeline.webp({
        quality: Math.max(24, minQ - 8),
        effort: 6,
        smartSubsample: true,
      });
    }
    const buf = await pipeline.toBuffer();
    return { buf, quality: minQ - 4 };
  }

  return { buf: lastBuf, quality: lastQ };
}

function shouldRegenerate(srcPath, outPath, maxBytes) {
  if (!fs.existsSync(outPath)) return true;
  const outStat = fs.statSync(outPath);
  if (outStat.size === 0 || outStat.size > maxBytes) return true;
  if (!srcPath || !fs.existsSync(srcPath)) return false;
  const srcStat = fs.statSync(srcPath);
  return srcStat.mtimeMs > outStat.mtimeMs;
}

async function optimizeHeroFallback() {
  const fallbackWebp = path.join(PUBLIC_DIR, "hero-library-4k.webp");
  const fallbackAvif = path.join(PUBLIC_DIR, "hero-library-4k.avif");
  if (!fs.existsSync(fallbackWebp)) return;

  const stat = fs.statSync(fallbackWebp);
  if (stat.size <= DESKTOP_MAX_BYTES && fs.existsSync(fallbackAvif)) {
    const avifStat = fs.statSync(fallbackAvif);
    if (avifStat.size <= DESKTOP_MAX_BYTES) {
      return;
    }
  }

  const tmpSrc = path.join(PUBLIC_DIR, ".hero-library-4k.tmp.webp");
  fs.copyFileSync(fallbackWebp, tmpSrc);
  try {
    const [webpRes, avifRes] = await Promise.all([
      encodeWithinBudget(tmpSrc, {
        width: 2560,
        format: "webp",
        maxBytes: DESKTOP_MAX_BYTES,
      }),
      encodeWithinBudget(tmpSrc, {
        width: 2560,
        format: "avif",
        maxBytes: DESKTOP_MAX_BYTES,
      }),
    ]);
    fs.writeFileSync(fallbackWebp, webpRes.buf);
    fs.writeFileSync(fallbackAvif, avifRes.buf);
    console.log(
      `[optimize-heroes] hero-library-4k otimizado: WebP ${(webpRes.buf.byteLength / 1024).toFixed(1)} KB (q=${webpRes.quality}), AVIF ${(avifRes.buf.byteLength / 1024).toFixed(1)} KB (q=${avifRes.quality})`
    );
  } finally {
    if (fs.existsSync(tmpSrc)) fs.unlinkSync(tmpSrc);
  }
}

async function processLayoutJob(job) {
  const { baseName, desktopSrcPath, mobileSrcPath, removeRawAfter } = job;
  let generated = 0;

  for (const width of DESKTOP_WIDTHS) {
    for (const format of ["avif", "webp"]) {
      const outPath = path.join(LAYOUTS_DIR, `${baseName}-${width}w.${format}`);
      if (!shouldRegenerate(desktopSrcPath, outPath, DESKTOP_MAX_BYTES)) {
        continue;
      }
      const { buf } = await encodeWithinBudget(desktopSrcPath, {
        width,
        format,
        maxBytes: DESKTOP_MAX_BYTES,
      });
      if (buf.byteLength > DESKTOP_MAX_BYTES) {
        throw new Error(
          `${path.basename(outPath)} ficou com ${(buf.byteLength / 1024).toFixed(1)} KB (> 250 KB)`
        );
      }
      fs.writeFileSync(outPath, buf);
      generated += 1;
    }
  }

  const effectiveMobileSrc =
    mobileSrcPath && fs.existsSync(mobileSrcPath)
      ? mobileSrcPath
      : desktopSrcPath;
  const needPortraitCrop = !mobileSrcPath || !fs.existsSync(mobileSrcPath);

  for (const width of MOBILE_WIDTHS) {
    for (const format of ["avif", "webp"]) {
      const outPath = path.join(MOBILE_DIR, `${baseName}-${width}w.${format}`);
      if (!shouldRegenerate(effectiveMobileSrc, outPath, MOBILE_MAX_BYTES)) {
        continue;
      }
      const { buf } = await encodeWithinBudget(effectiveMobileSrc, {
        width,
        format,
        maxBytes: MOBILE_MAX_BYTES,
        heightRatio: needPortraitCrop ? 16 / 9 : undefined,
      });
      if (buf.byteLength > MOBILE_MAX_BYTES) {
        throw new Error(
          `mobile/${path.basename(outPath)} ficou com ${(buf.byteLength / 1024).toFixed(1)} KB (> 120 KB)`
        );
      }
      fs.writeFileSync(outPath, buf);
      generated += 1;
    }
  }

  if (removeRawAfter) {
    if (desktopSrcPath && fs.existsSync(desktopSrcPath)) {
      fs.unlinkSync(desktopSrcPath);
    }
    if (mobileSrcPath && fs.existsSync(mobileSrcPath)) {
      fs.unlinkSync(mobileSrcPath);
    }
  }

  return generated;
}

async function runPool(items, concurrency, worker) {
  let cursor = 0;
  let total = 0;
  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (cursor < items.length) {
        const idx = cursor;
        cursor += 1;
        total += await worker(items[idx]);
      }
    }
  );
  await Promise.all(workers);
  return total;
}

async function main() {
  fs.mkdirSync(LAYOUTS_DIR, { recursive: true });
  fs.mkdirSync(MOBILE_DIR, { recursive: true });

  await optimizeHeroFallback();

  const jobs = [];

  // 1. Fontes brutas opcionais fora de public/ (`assets/landing-layouts-src/`)
  if (fs.existsSync(OPTIONAL_SRC_DIR)) {
    const extFiles = fs
      .readdirSync(OPTIONAL_SRC_DIR, { withFileTypes: true })
      .filter(
        (d) =>
          d.isFile() &&
          RAW_EXTS.has(path.extname(d.name).toLowerCase()) &&
          !VARIANT_RE.test(d.name)
      );
    for (const d of extFiles) {
      const baseName = d.name.replace(/\.[^.]+$/, "");
      const mobileSrc = path.join(
        OPTIONAL_SRC_DIR,
        "mobile",
        `${baseName}.webp`
      );
      jobs.push({
        baseName,
        desktopSrcPath: path.join(OPTIONAL_SRC_DIR, d.name),
        mobileSrcPath: fs.existsSync(mobileSrc) ? mobileSrc : null,
        removeRawAfter: false,
      });
    }
  }

  // 2. Fontes brutas legadas ainda em public/landing-layouts/ (convertidas e removidas de public/)
  const publicEntries = fs
    .readdirSync(LAYOUTS_DIR, { withFileTypes: true })
    .filter(
      (d) =>
        d.isFile() &&
        RAW_EXTS.has(path.extname(d.name).toLowerCase()) &&
        !VARIANT_RE.test(d.name)
    );

  for (const d of publicEntries) {
    const baseName = d.name.replace(/\.[^.]+$/, "");
    const legacyMobile = path.join(MOBILE_DIR, `${baseName}.webp`);
    jobs.push({
      baseName,
      desktopSrcPath: path.join(LAYOUTS_DIR, d.name),
      mobileSrcPath: fs.existsSync(legacyMobile) ? legacyMobile : null,
      removeRawAfter: true,
    });
  }

  if (jobs.length === 0) {
    console.log(
      "[OK] optimize-landing-heroes: nenhuma fonte bruta pendente em public/landing-layouts/ (variantes já otimizadas)."
    );
    return;
  }

  const startedAt = Date.now();
  console.log(
    `[optimize-heroes] Processando ${jobs.length} layout(s) em variantes AVIF+WebP (desktop 1280/1920/2560w <= 250 KB, mobile 480/768w <= 120 KB)...`
  );
  const generatedCount = await runPool(jobs, 4, processLayoutJob);
  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);

  console.log(
    `[OK] optimize-landing-heroes: ${generatedCount} variante(s) gerada(s) para ${jobs.length} layout(s) em ${elapsedSec}s.`
  );
}

main().catch((err) => {
  console.error("[ERRO] optimize-landing-heroes:", err);
  process.exit(1);
});
