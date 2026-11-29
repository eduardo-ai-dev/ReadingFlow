#!/usr/bin/env node
/**
 * Gera em tempo de build o manifesto estático `src/server/landing/landing-layouts.generated.ts`
 * a partir das variantes otimizadas (AVIF/WebP) em `public/landing-layouts/`, eliminando
 * qualquer `fs.readdir` em runtime (Cloudflare Workers / workerd).
 */
import fs from "node:fs";
import path from "node:path";

const VARIANT_RE = /^(.+)-(\d+)w\.(avif|webp)$/i;
const SAFE_OBJECT_POSITION_RE =
  /^(?:left|center|right|top|bottom|\d{1,3}(?:\.\d+)?%)(?:\s+(?:left|center|right|top|bottom|\d{1,3}(?:\.\d+)?%))?$/i;

function compareNatural(a, b) {
  return a.localeCompare(b, "en", { numeric: true, sensitivity: "base" });
}

function deriveLabel(baseName) {
  const withoutNum = baseName.replace(/^\d+[\s._-]+/, "");
  const words = withoutNum.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  if (!words) return "Biblioteca";
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function sanitizeObjPos(value, fallback = "50% 50%") {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return SAFE_OBJECT_POSITION_RE.test(trimmed) ? trimmed : fallback;
}

function sanitizeHref(href) {
  if (typeof href !== "string") return undefined;
  const trimmed = href.trim();
  if (trimmed.startsWith("/") || trimmed.startsWith("#")) return trimmed;
  return undefined;
}

function collectVariantsByBase(dirPath) {
  const grouped = new Map();
  if (!fs.existsSync(dirPath)) return grouped;

  const entries = fs
    .readdirSync(dirPath, { withFileTypes: true })
    .filter((d) => d.isFile());

  for (const d of entries) {
    const match = VARIANT_RE.exec(d.name);
    if (!match) continue;
    const baseName = match[1];
    const width = Number.parseInt(match[2], 10);
    const format = match[3].toLowerCase();
    let bucket = grouped.get(baseName);
    if (!bucket) {
      bucket = { avif: [], webp: [] };
      grouped.set(baseName, bucket);
    }
    bucket[format].push({ width, filename: d.name });
  }

  for (const bucket of grouped.values()) {
    bucket.avif.sort((a, b) => a.width - b.width);
    bucket.webp.sort((a, b) => a.width - b.width);
  }
  return grouped;
}

function buildSrcSet(prefix, items) {
  if (!items || items.length === 0) return undefined;
  return items
    .map(
      (item) => `${prefix}/${encodeURIComponent(item.filename)} ${item.width}w`
    )
    .join(", ");
}

const repoRoot = process.cwd();
const layoutsDir = path.join(repoRoot, "public", "landing-layouts");
const mobileDir = path.join(layoutsDir, "mobile");
const manifestPath = path.join(layoutsDir, "layouts.json");
const outPath = path.join(
  repoRoot,
  "src",
  "server",
  "landing",
  "landing-layouts.generated.ts"
);

let rawManifestByBase = {};
if (fs.existsSync(manifestPath)) {
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const mapObj =
      parsed && typeof parsed === "object" && parsed.layouts
        ? parsed.layouts
        : parsed && typeof parsed === "object"
          ? parsed
          : {};
    for (const [key, val] of Object.entries(mapObj)) {
      const baseKey = key.replace(/\.[^.]+$/, "");
      rawManifestByBase[baseKey] = val;
    }
  } catch {
    rawManifestByBase = {};
  }
}

const desktopByBase = collectVariantsByBase(layoutsDir);
const mobileByBase = collectVariantsByBase(mobileDir);
const baseNames = Array.from(desktopByBase.keys()).sort(compareNatural);

const generatedLayouts = baseNames.map((baseName, index) => {
  const desktop = desktopByBase.get(baseName);
  const mobile = mobileByBase.get(baseName);
  const meta = rawManifestByBase[baseName] ?? {};
  const defaultLabel = deriveLabel(baseName);
  const objectPosition = sanitizeObjPos(meta.objectPosition, "50% 50%");
  const mobileObjectPosition = sanitizeObjPos(
    meta.mobileObjectPosition,
    objectPosition
  );

  // Fallback `src`: prefere 1920w.webp (ou maior webp disponível)
  const preferredDesktop =
    desktop.webp.find((v) => v.width === 1920) ??
    desktop.webp[desktop.webp.length - 1] ??
    desktop.avif[desktop.avif.length - 1];
  const preferredMobile =
    mobile?.webp.find((v) => v.width === 768) ??
    mobile?.webp[mobile.webp.length - 1] ??
    mobile?.avif[mobile.avif.length - 1];

  const avifSrcSet = buildSrcSet("/landing-layouts", desktop.avif);
  const webpSrcSet = buildSrcSet("/landing-layouts", desktop.webp);
  const mobileAvifSrcSet = mobile
    ? buildSrcSet("/landing-layouts/mobile", mobile.avif)
    : undefined;
  const mobileWebpSrcSet = mobile
    ? buildSrcSet("/landing-layouts/mobile", mobile.webp)
    : undefined;

  const hotspots = Array.isArray(meta.hotspots)
    ? meta.hotspots.map((hs, hsIdx) => ({
        id: hs.id ?? `${index + 1}-hs-${hsIdx + 1}`,
        label: String(hs.label ?? ""),
        ...(hs.description ? { description: String(hs.description) } : {}),
        x: Number(hs.x ?? 50),
        y: Number(hs.y ?? 50),
        ...(sanitizeHref(hs.href) ? { href: sanitizeHref(hs.href) } : {}),
      }))
    : [];

  return {
    id: `layout-${index + 1}-${baseName.replace(/[^a-zA-Z0-9_-]/g, "")}`,
    filename: preferredDesktop.filename,
    src: `/landing-layouts/${encodeURIComponent(preferredDesktop.filename)}`,
    ...(avifSrcSet ? { avifSrcSet } : {}),
    ...(webpSrcSet ? { webpSrcSet } : {}),
    ...(preferredMobile
      ? {
          mobileSrc: `/landing-layouts/mobile/${encodeURIComponent(preferredMobile.filename)}`,
        }
      : {}),
    ...(mobileAvifSrcSet ? { mobileAvifSrcSet } : {}),
    ...(mobileWebpSrcSet ? { mobileWebpSrcSet } : {}),
    label: typeof meta.label === "string" ? meta.label : defaultLabel,
    alt:
      typeof meta.alt === "string"
        ? meta.alt
        : `Cenário de leitura do ReadingFlow: ${defaultLabel}`,
    objectPosition,
    mobileObjectPosition,
    hasEmbeddedBrandText: Boolean(meta.hasEmbeddedBrandText),
    hotspots,
  };
});

const fileContent = `// Arquivo gerado automaticamente por scripts/generate-landing-manifest.mjs — não editar manualmente.
import type { LandingHeroLayout } from "@/lib/landing-layouts";

export const GENERATED_LANDING_LAYOUTS: readonly LandingHeroLayout[] = ${JSON.stringify(generatedLayouts, null, 2)} as const;
`;

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, fileContent, "utf8");

console.log(
  `[OK] Manifesto estático da landing gerado: ${generatedLayouts.length} layouts desktop (${generatedLayouts.filter((l) => Boolean(l.mobileSrc)).length} com mobileSrc e srcset AVIF/WebP) em src/server/landing/landing-layouts.generated.ts.`
);
