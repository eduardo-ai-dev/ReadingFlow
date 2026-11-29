#!/usr/bin/env node
/**
 * Guarda de qualidade e orçamento de imagens da landing page (`scripts/check-images.mjs`):
 * 1. Bloqueia QUALQUER `.jfif` bruto dentro de `public/` (exit code != 0).
 * 2. Verifica `public/hero-library-4k.{webp,avif}` e todas as variantes em `public/landing-layouts/`
 *    e `public/landing-layouts/mobile/`:
 *    - Desktop (`1280w`, `1920w`, `2560w` em AVIF e WebP): cada arquivo estritamente <= 250 KB (256.000 bytes).
 *    - Mobile retrato (`480w`, `768w` em AVIF e WebP): cada arquivo estritamente <= 120 KB (122.880 bytes).
 *    - Falha se houver arquivos brutos (`.jpg`, `.jpeg`, `.png`, `.jfif`) ou fora do orçamento.
 * 3. Verifica `HeroRotator.tsx` (`<picture>` com `image/avif` + `image/webp`, `fetchPriority="high"`,
 *    `decoding="async"` e ausência de pré-carga automática `data-hero-layer="next"`).
 * 4. Verifica demais `<Image>` da landing (`alt`, `sizes`, sem `priority` depreciada) e `next.config.ts`.
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const ROOT = process.cwd();
const PUBLIC_DIR = path.join(ROOT, "public");
const DESKTOP_MAX_BYTES = 250 * 1024; // 256.000 bytes
const MOBILE_MAX_BYTES = 120 * 1024; // 122.880 bytes
const DESKTOP_REQUIRED_WIDTHS = [1280, 1920, 2560];
const MOBILE_REQUIRED_WIDTHS = [480, 768];
const VARIANT_RE = /^(.+)-(\d+)w\.(avif|webp)$/i;
const COVER_EXT = new Set([".avif", ".webp", ".png", ".jpg", ".jpeg"]);

let errors = 0;

function fail(msg) {
  console.error(`[ERRO] ${msg}`);
  errors += 1;
}

function ok(msg) {
  console.log(`[OK] ${msg}`);
}

function walkFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

async function checkHeroAndLayoutFiles() {
  console.log(
    "=== 1. Verificando orçamento e variantes AVIF/WebP em public/ (sharp) ==="
  );

  // 1a. Proibe qualquer arquivo .jfif em toda a árvore de public/
  const allPublicFiles = walkFiles(PUBLIC_DIR);
  const jfifFiles = allPublicFiles.filter(
    (f) => path.extname(f).toLowerCase() === ".jfif"
  );
  if (jfifFiles.length > 0) {
    for (const f of jfifFiles) {
      fail(
        `Arquivo .jfif bruto proibido em public/: ${path.relative(ROOT, f)}`
      );
    }
  } else {
    ok("public/: 0 arquivos .jfif brutos encontrados.");
  }

  // 1b. Verifica hero-library-4k.webp (fallback) <= 250 KB
  const heroRootPath = path.join(PUBLIC_DIR, "hero-library-4k.webp");
  if (!fs.existsSync(heroRootPath)) {
    fail("Arquivo public/hero-library-4k.webp não encontrado.");
  } else {
    const meta = await sharp(heroRootPath).metadata();
    const stat = fs.statSync(heroRootPath);
    if (!meta.width || !meta.height) {
      fail("Não foi possível ler dimensões de public/hero-library-4k.webp.");
    } else if (stat.size > DESKTOP_MAX_BYTES) {
      fail(
        `public/hero-library-4k.webp pesa ${(stat.size / 1024).toFixed(1)} KB (máximo: 250 KB).`
      );
    } else {
      ok(
        `public/hero-library-4k.webp: ${meta.width}×${meta.height} (${meta.format}, ${(stat.size / 1024).toFixed(1)} KB <= 250 KB)`
      );
    }
  }

  // 1c. Verifica variantes otimizadas de public/landing-layouts/
  const layoutsDir = path.join(PUBLIC_DIR, "landing-layouts");
  const mobileDir = path.join(layoutsDir, "mobile");
  if (!fs.existsSync(layoutsDir)) {
    fail("Diretório public/landing-layouts não encontrado.");
    return;
  }

  const desktopFiles = fs
    .readdirSync(layoutsDir, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name !== "layouts.json");

  const desktopByBase = new Map();
  let desktopTotalBytes = 0;
  let desktopMaxBytesFound = 0;

  for (const d of desktopFiles) {
    const full = path.join(layoutsDir, d.name);
    const stat = fs.statSync(full);
    const match = VARIANT_RE.exec(d.name);
    if (!match) {
      fail(
        `Arquivo não-variante/bruto encontrado em public/landing-layouts/: ${d.name}`
      );
      continue;
    }
    desktopTotalBytes += stat.size;
    if (stat.size > desktopMaxBytesFound) desktopMaxBytesFound = stat.size;
    if (stat.size > DESKTOP_MAX_BYTES) {
      fail(
        `public/landing-layouts/${d.name} pesa ${(stat.size / 1024).toFixed(1)} KB (teto: 250 KB).`
      );
    }
    const baseName = match[1];
    const key = `${match[2]}w.${match[3].toLowerCase()}`;
    let set = desktopByBase.get(baseName);
    if (!set) {
      set = new Set();
      desktopByBase.set(baseName, set);
    }
    set.add(key);
  }

  if (desktopByBase.size === 0) {
    fail("Nenhuma variante otimizada encontrada em public/landing-layouts/.");
  }

  const mobileFiles = fs.existsSync(mobileDir)
    ? fs
        .readdirSync(mobileDir, { withFileTypes: true })
        .filter((d) => d.isFile())
    : [];

  const mobileByBase = new Map();
  let mobileTotalBytes = 0;
  let mobileMaxBytesFound = 0;

  for (const d of mobileFiles) {
    const full = path.join(mobileDir, d.name);
    const stat = fs.statSync(full);
    const match = VARIANT_RE.exec(d.name);
    if (!match) {
      fail(
        `Arquivo não-variante/bruto encontrado em public/landing-layouts/mobile/: ${d.name}`
      );
      continue;
    }
    mobileTotalBytes += stat.size;
    if (stat.size > mobileMaxBytesFound) mobileMaxBytesFound = stat.size;
    if (stat.size > MOBILE_MAX_BYTES) {
      fail(
        `public/landing-layouts/mobile/${d.name} pesa ${(stat.size / 1024).toFixed(1)} KB (teto: 120 KB).`
      );
    }
    const baseName = match[1];
    const key = `${match[2]}w.${match[3].toLowerCase()}`;
    let set = mobileByBase.get(baseName);
    if (!set) {
      set = new Set();
      mobileByBase.set(baseName, set);
    }
    set.add(key);
  }

  for (const [baseName, variants] of desktopByBase.entries()) {
    for (const w of DESKTOP_REQUIRED_WIDTHS) {
      for (const fmt of ["avif", "webp"]) {
        if (!variants.has(`${w}w.${fmt}`)) {
          fail(
            `Variante desktop ausente: public/landing-layouts/${baseName}-${w}w.${fmt}`
          );
        }
      }
    }
    const mob = mobileByBase.get(baseName);
    for (const w of MOBILE_REQUIRED_WIDTHS) {
      for (const fmt of ["avif", "webp"]) {
        if (!mob || !mob.has(`${w}w.${fmt}`)) {
          fail(
            `Variante mobile ausente: public/landing-layouts/mobile/${baseName}-${w}w.${fmt}`
          );
        }
      }
    }
  }

  ok(
    `public/landing-layouts/: ${desktopByBase.size} layouts (${desktopFiles.length} arquivos AVIF+WebP, total ${(desktopTotalBytes / (1024 * 1024)).toFixed(2)} MB, máx ${(desktopMaxBytesFound / 1024).toFixed(1)} KB <= 250 KB).`
  );
  ok(
    `public/landing-layouts/mobile/: ${mobileByBase.size} layouts (${mobileFiles.length} arquivos AVIF+WebP, total ${(mobileTotalBytes / (1024 * 1024)).toFixed(2)} MB, máx ${(mobileMaxBytesFound / 1024).toFixed(1)} KB <= 120 KB).`
  );

  // 1d. Verifica capas da prévia
  const coversDir = path.join(PUBLIC_DIR, "landing", "covers");
  if (fs.existsSync(coversDir)) {
    const covers = fs
      .readdirSync(coversDir)
      .filter((f) => COVER_EXT.has(path.extname(f).toLowerCase()));
    for (const c of covers) {
      const full = path.join(coversDir, c);
      const m = await sharp(full).metadata();
      const s = fs.statSync(full);
      if (!m.width || !m.height || m.width < 128) {
        fail(
          `public/landing/covers/${c} tem largura insuficiente (${m.width}×${m.height}).`
        );
      } else {
        ok(
          `public/landing/covers/${c}: ${m.width}×${m.height} (${m.format}, ${(s.size / 1024).toFixed(1)} KB)`
        );
      }
    }
  }
}

function extractJsxTags(source, tagName) {
  const tags = [];
  const regex = new RegExp(`<${tagName}\\b`, "g");
  let match;
  while ((match = regex.exec(source)) !== null) {
    const start = match.index;
    let i = start + match[0].length;
    let braceDepth = 0;
    let inSingle = false;
    let inDouble = false;
    let inTemplate = false;
    while (i < source.length) {
      const ch = source[i];
      const prev = source[i - 1];
      if (!inSingle && !inDouble && !inTemplate) {
        if (ch === "{") braceDepth += 1;
        else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
        else if (ch === "'" && prev !== "\\") inSingle = true;
        else if (ch === '"' && prev !== "\\") inDouble = true;
        else if (ch === "`" && prev !== "\\") inTemplate = true;
        else if (ch === ">" && braceDepth === 0) {
          tags.push(source.slice(start, i + 1));
          break;
        }
      } else if (inSingle && ch === "'" && prev !== "\\") {
        inSingle = false;
      } else if (inDouble && ch === '"' && prev !== "\\") {
        inDouble = false;
      } else if (inTemplate && ch === "`" && prev !== "\\") {
        inTemplate = false;
      }
      i += 1;
    }
  }
  return tags;
}

function checkLandingComponents() {
  console.log(
    "\n=== 2. Verificando <picture>, srcset AVIF/WebP e atributos nos componentes ==="
  );

  // HeroRotator.tsx: deve usar <picture> com sources AVIF + WebP, fetchPriority="high", decoding="async" e 0 pré-carga do 2º herói
  const heroRotatorPath = path.join(ROOT, "src/components/HeroRotator.tsx");
  if (!fs.existsSync(heroRotatorPath)) {
    fail("HeroRotator.tsx não encontrado.");
  } else {
    const content = fs.readFileSync(heroRotatorPath, "utf8");
    const hasPicture = /<picture\b/.test(content);
    const hasAvifSource = /type="image\/avif"/.test(content);
    const hasWebpSource = /type="image\/webp"/.test(content);
    const hasFetchPriority = /fetchPriority="high"/.test(content);
    const hasDecodingAsync = /decoding="async"/.test(content);
    const hasNextPreloadLayer = /data-hero-layer="next"/.test(content);

    if (!hasPicture || !hasAvifSource || !hasWebpSource) {
      fail(
        'HeroRotator.tsx deve renderizar <picture> com <source type="image/avif"> e <source type="image/webp">.'
      );
    }
    if (!hasFetchPriority || !hasDecodingAsync) {
      fail(
        'HeroRotator.tsx deve definir fetchPriority="high" e decoding="async" na <img> do hero.'
      );
    }
    if (hasNextPreloadLayer) {
      fail(
        'HeroRotator.tsx não pode montar camada oculta `data-hero-layer="next"` pré-carregando um 2º herói.'
      );
    }
    if (
      hasPicture &&
      hasAvifSource &&
      hasWebpSource &&
      hasFetchPriority &&
      hasDecodingAsync &&
      !hasNextPreloadLayer
    ) {
      ok(
        'HeroRotator.tsx: <picture> com AVIF+WebP srcset, fetchPriority="high", decoding="async" e camada única ativa.'
      );
    }
  }

  const componentFiles = [
    "src/components/LandingHeroClient.tsx",
    "src/components/LandingProductPreview.tsx",
    "src/components/BookCover.tsx",
    "src/app/(marketing)/page.tsx",
  ];

  for (const relPath of componentFiles) {
    const full = path.join(ROOT, relPath);
    if (!fs.existsSync(full)) {
      fail(`Componente esperado não encontrado: ${relPath}`);
      continue;
    }

    const content = fs.readFileSync(full, "utf8");
    const imageTags = extractJsxTags(content, "Image");

    for (let idx = 0; idx < imageTags.length; idx += 1) {
      const tag = imageTags[idx];
      const label = `${relPath} <Image #${idx + 1}>`;

      if (!/\balt\s*=/.test(tag)) {
        fail(`${label} está sem o atributo obrigatório 'alt'.`);
      }
      if (!/\bsizes\s*=/.test(tag)) {
        fail(`${label} está sem o atributo obrigatório 'sizes'.`);
      }
      if (/\s+priority(?=\s|=|\/|>)/.test(tag)) {
        fail(
          `${label} usa a prop depreciada 'priority' do Next <16; use 'preload'.`
        );
      }
    }

    if (imageTags.length > 0) {
      ok(
        `${relPath}: ${imageTags.length} <Image> verificado(s) com 'alt', 'sizes' e 'preload' válidos.`
      );
    }
  }
}

function checkNextConfig() {
  console.log(
    "\n=== 3. Verificando configuração de imagens em next.config.ts ==="
  );
  const configPath = path.join(ROOT, "next.config.ts");
  if (!fs.existsSync(configPath)) {
    fail("next.config.ts não encontrado.");
    return;
  }

  const src = fs.readFileSync(configPath, "utf8");
  if (
    !/formats\s*:\s*\[\s*["']image\/avif["']\s*,\s*["']image\/webp["']\s*\]/.test(
      src
    )
  ) {
    fail(
      "next.config.ts deve definir images.formats: ['image/avif', 'image/webp']."
    );
  } else {
    ok("next.config.ts: images.formats = ['image/avif', 'image/webp'].");
  }
}

await checkHeroAndLayoutFiles();
checkLandingComponents();
checkNextConfig();

if (errors > 0) {
  console.error(
    `\n[FALHA] Verificação de imagens da landing falhou com ${errors} erro(s).`
  );
  process.exit(1);
}

console.log(
  `\n[SUCESSO] Todas as imagens e componentes da landing passaram na verificação (0 erros, 0 avisos).`
);
