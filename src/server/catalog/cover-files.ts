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
  CoverQuotaUsage,
  ScopedUserRepository,
} from "@/server/db/orm-repository";

/**
 * Teto rígido de um arquivo de capa gravado como BLOB no Cloudflare D1 (100 KB).
 * Nenhuma rota ou Server Action pode gravar BLOB acima deste limite.
 */
export const COVER_FILE_MAX_BYTES = COVER_DATA_URL_MAX_BYTES; // 102_400 bytes

/**
 * Constantes centralizadas de cota e orçamento de armazenamento de capas no Cloudflare D1.
 * Ajustáveis pelo dono conforme o crescimento do acervo dos amigos (plano D1 Free = 5 GB).
 */
export const COVER_STORAGE_LIMITS = {
  /** Máximo de arquivos de capa enviados/importados por conta. */
  userMaxFiles: 300,
  /** Máximo de bytes totais em `cover_files` por conta (30 MB). */
  userMaxBytes: 30 * 1024 * 1024,
  /** Teto rígido global de `cover_files` no D1 (1 GB — margem segura abaixo dos 5 GB do D1 Free). */
  globalMaxBytes: 1024 * 1024 * 1024,
  /** Limiar de alerta estruturado em log (sem PII): 70% do orçamento global. */
  globalAlertRatio: 0.7,
} as const;

export interface CoverStorageLimitsConfig {
  userMaxFiles: number;
  userMaxBytes: number;
  globalMaxBytes: number;
  globalAlertRatio: number;
}

export type CoverQuotaCheckResult =
  | {
      ok: true;
      alertTriggered: boolean;
      projectedUserCount: number;
      projectedUserBytes: number;
      projectedGlobalBytes: number;
    }
  | {
      ok: false;
      code: "user_count_limit" | "user_bytes_limit" | "global_bytes_limit";
      status: 413 | 507;
      error: string;
    };

/**
 * Avalia cotas de armazenamento em `cover_files` usando apenas agregações sobre `byte_size`
 * (sem jamais ler a coluna `bytes`), emitindo alerta estruturado sem PII acima de 70% do teto global.
 */
export function evaluateCoverQuotaLimits(params: {
  userUsage: CoverQuotaUsage;
  globalUsage: CoverQuotaUsage;
  existingEditionByteSize: number | null;
  incomingBytes: number;
  limits?: Partial<CoverStorageLimitsConfig>;
}): CoverQuotaCheckResult {
  const limits: CoverStorageLimitsConfig = {
    ...COVER_STORAGE_LIMITS,
    ...params.limits,
  };

  const isReplacing = params.existingEditionByteSize !== null;
  const previousBytes = params.existingEditionByteSize ?? 0;
  const projectedUserCount = isReplacing
    ? params.userUsage.count
    : params.userUsage.count + 1;
  const projectedUserBytes =
    params.userUsage.totalBytes - previousBytes + params.incomingBytes;
  const projectedGlobalBytes =
    params.globalUsage.totalBytes - previousBytes + params.incomingBytes;

  if (projectedUserCount > limits.userMaxFiles) {
    return {
      ok: false,
      code: "user_count_limit",
      status: 413,
      error: `Você atingiu o limite de ${limits.userMaxFiles} capas enviadas na sua conta. Remova ou troque capas antigas por capas oficiais da busca para liberar espaço.`,
    };
  }

  if (projectedUserBytes > limits.userMaxBytes) {
    const limitMb = Math.round(limits.userMaxBytes / (1024 * 1024));
    return {
      ok: false,
      code: "user_bytes_limit",
      status: 413,
      error: `Você atingiu a cota de ${limitMb} MB de capas enviadas na sua conta. Substitua capas antigas por capas da busca ou remova algumas para continuar.`,
    };
  }

  if (projectedGlobalBytes > limits.globalMaxBytes) {
    console.warn("[cover-files/quota]", {
      event: "global_storage_cap_reached",
      projectedGlobalBytes,
      globalMaxBytes: limits.globalMaxBytes,
      utilizationPct: Number(
        ((projectedGlobalBytes / limits.globalMaxBytes) * 100).toFixed(2)
      ),
    });
    return {
      ok: false,
      code: "global_bytes_limit",
      status: 507,
      error:
        "O armazenamento de capas enviadas atingiu o limite temporário do servidor. Use uma capa oficial da busca ou avise o administrador.",
    };
  }

  const utilizationRatio = projectedGlobalBytes / limits.globalMaxBytes;
  const alertTriggered = utilizationRatio >= limits.globalAlertRatio;
  if (alertTriggered) {
    console.warn("[cover-files/quota]", {
      event: "global_storage_alert_threshold",
      projectedGlobalBytes,
      globalMaxBytes: limits.globalMaxBytes,
      utilizationPct: Number((utilizationRatio * 100).toFixed(2)),
      alertThresholdPct: Math.round(limits.globalAlertRatio * 100),
    });
  }

  return {
    ok: true,
    alertTriggered,
    projectedUserCount,
    projectedUserBytes,
    projectedGlobalBytes,
  };
}

/**
 * Consulta uso atual em D1 (via índices `idx_cover_files_user_size` / `idx_cover_files_user_edition`,
 * sem ler `bytes`) e valida a cota antes da gravação de um novo arquivo em `cover_files`.
 */
export async function checkCoverStorageQuotaForUser(params: {
  repo: Pick<
    ScopedUserRepository,
    | "getUserCoverQuotaUsage"
    | "getGlobalCoverQuotaUsage"
    | "getCoverFileByteSize"
  >;
  editionId: string;
  incomingBytes: number;
  limits?: Partial<CoverStorageLimitsConfig>;
}): Promise<CoverQuotaCheckResult> {
  const [userUsage, globalUsage, existingEditionByteSize] = await Promise.all([
    params.repo.getUserCoverQuotaUsage(),
    params.repo.getGlobalCoverQuotaUsage(),
    params.repo.getCoverFileByteSize(params.editionId),
  ]);

  return evaluateCoverQuotaLimits({
    userUsage,
    globalUsage,
    existingEditionByteSize,
    incomingBytes: params.incomingBytes,
    limits: params.limits,
  });
}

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
