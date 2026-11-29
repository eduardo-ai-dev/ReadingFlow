import "server-only";

import {
  COVER_DATA_URL_MAX_BYTES,
  detectImageMimeFromBytes,
  estimateBase64DecodedBytes,
  parseCoverDataUrl,
  type CoverMimeType,
} from "@/features/catalog/cover-rules";
import { inspectImageHeader } from "@/server/catalog/image-header";
import type {
  CoverFileAllowedContentType,
  CoverFileUpsertInput,
} from "@/server/db/orm-repository";

/**
 * Teto rígido de um arquivo de capa gravado como BLOB no Cloudflare D1 (100 KB).
 * Nenhuma rota ou Server Action pode gravar BLOB acima deste limite.
 */
export const COVER_FILE_MAX_BYTES = COVER_DATA_URL_MAX_BYTES; // 102_400 bytes

const MIME_TO_EXT: Record<CoverFileAllowedContentType, "webp" | "jpg" | "png"> =
  {
    "image/webp": "webp",
    "image/jpeg": "jpg",
    "image/png": "png",
  };

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Calcula SHA-256 em hex minúsculo via Web Crypto API (`crypto.subtle`),
 * 100% nativo no Cloudflare Workers (`workerd`) e Node 24.
 */
export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  const view = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < view.length; i += 1) {
    hex += view[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

export function buildPrivateCoverRouteUrl(params: {
  userId: string;
  editionId: string;
  contentType: CoverFileAllowedContentType;
  sha256: string;
}): string {
  const ext = MIME_TO_EXT[params.contentType];
  const version = params.sha256.slice(0, 8);
  return `/api/covers/file/${encodeURIComponent(params.userId)}/${encodeURIComponent(params.editionId)}/cover.${ext}?v=${version}`;
}

export function formatCoverEtag(sha256: string): string {
  return `"${sha256}"`;
}

export function matchesIfNoneMatch(
  headerValue: string | null,
  etag: string
): boolean {
  if (!headerValue) return false;
  const normalizedTarget = etag.replace(/^W\//i, "").trim();
  const candidates = headerValue.split(",").map((part) => part.trim());
  for (const cand of candidates) {
    if (cand === "*") return true;
    const normalizedCand = cand.replace(/^W\//i, "").trim();
    if (normalizedCand === normalizedTarget) return true;
  }
  return false;
}

export type PrepareCoverFileResult =
  | {
      ok: true;
      file: CoverFileUpsertInput;
      routeUrl: string;
      width: number;
      height: number;
    }
  | {
      ok: false;
      status: 400 | 413;
      error: string;
    };

/**
 * Valida bytes brutos (upload multipart/binário ou decodificado de data URL):
 * - MIME permitido: apenas `image/webp`, `image/jpeg`, `image/png` (bloqueia explicitamente `image/svg+xml` e HTML).
 * - Confere magic bytes e dimensões reais (> 10×10) com `inspectImageHeader`.
 * - Impõe teto rígido `byte_size <= 102400` (100 KB).
 * - Calcula `sha256` via Web Crypto e prepara o registro pronto para `d1.batch()`.
 */
export async function prepareCoverFileFromBytes(params: {
  userId: string;
  editionId: string;
  declaredMime?: string | null;
  bytes: Uint8Array;
  nowIso?: string;
}): Promise<PrepareCoverFileResult> {
  const declared = (params.declaredMime ?? "")
    .toLowerCase()
    .split(";")[0]!
    .trim();

  if (
    declared === "image/svg+xml" ||
    declared === "text/html" ||
    declared === "application/xhtml+xml"
  ) {
    return {
      ok: false,
      status: 400,
      error:
        "Arquivos SVG ou HTML não são permitidos como capa. Envie WebP, JPEG ou PNG.",
    };
  }

  if (params.bytes.byteLength === 0) {
    return {
      ok: false,
      status: 400,
      error: "O arquivo de imagem enviado está vazio.",
    };
  }

  if (params.bytes.byteLength > COVER_FILE_MAX_BYTES) {
    return {
      ok: false,
      status: 413,
      error:
        "A imagem excede o limite de 100 KB após otimização. Escolha outra imagem ou reduza a resolução.",
    };
  }

  // Confere magic bytes reais — nunca confia apenas em Content-Type ou extensão
  const magicMime: CoverMimeType | null = detectImageMimeFromBytes(
    params.bytes
  );
  if (!magicMime) {
    return {
      ok: false,
      status: 400,
      error:
        "O conteúdo do arquivo não corresponde a uma imagem WebP, JPEG ou PNG válida.",
    };
  }

  if (declared && declared !== magicMime) {
    return {
      ok: false,
      status: 400,
      error:
        "O formato declarado da imagem não corresponde ao conteúdo real do arquivo.",
    };
  }

  const header = inspectImageHeader(params.bytes);
  if (
    !header ||
    header.mimeType !== magicMime ||
    header.width <= 10 ||
    header.height <= 10
  ) {
    return {
      ok: false,
      status: 400,
      error:
        "A imagem enviada está corrompida ou possui dimensões inválidas (mínimo 11×11 px).",
    };
  }

  const sha256 = await computeSha256Hex(params.bytes);
  const nowIso = params.nowIso ?? new Date().toISOString();
  const file: CoverFileUpsertInput = {
    id: `cfile-${crypto.randomUUID()}`,
    editionId: params.editionId,
    contentType: magicMime,
    bytes: params.bytes,
    byteSize: params.bytes.byteLength,
    sha256,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const routeUrl = buildPrivateCoverRouteUrl({
    userId: params.userId,
    editionId: params.editionId,
    contentType: magicMime,
    sha256,
  });

  return {
    ok: true,
    file,
    routeUrl,
    width: header.width,
    height: header.height,
  };
}

/**
 * Valida e prepara uma `data:image/...;base64,...` para gravação atômica em `cover_files` no D1.
 */
export async function prepareCoverFileFromDataUrl(params: {
  userId: string;
  editionId: string;
  dataUrl: string;
  nowIso?: string;
}): Promise<PrepareCoverFileResult> {
  const trimmed = params.dataUrl.trim();
  if (/^data:image\/svg\+xml/i.test(trimmed)) {
    return {
      ok: false,
      status: 400,
      error:
        "Arquivos SVG não são permitidos como capa. Envie WebP, JPEG ou PNG.",
    };
  }

  const parsed = parseCoverDataUrl(trimmed);
  if (!parsed) {
    return {
      ok: false,
      status: 400,
      error: "Formato de capa inválido. Use WebP, JPEG ou PNG de até 100 KB.",
    };
  }

  if (estimateBase64DecodedBytes(parsed.base64) > COVER_FILE_MAX_BYTES) {
    return {
      ok: false,
      status: 413,
      error:
        "A imagem excede o limite de 100 KB após otimização. Escolha outra imagem.",
    };
  }

  let bytes: Uint8Array;
  try {
    bytes = base64ToUint8Array(parsed.base64);
  } catch {
    return {
      ok: false,
      status: 400,
      error: "Os dados base64 da imagem de capa estão corrompidos.",
    };
  }

  return prepareCoverFileFromBytes({
    userId: params.userId,
    editionId: params.editionId,
    declaredMime: parsed.mime,
    bytes,
    nowIso: params.nowIso,
  });
}
