import "server-only";
import crypto from "node:crypto";
import { parseCoverDataUrl } from "@/features/catalog/cover-rules";
import type { UploadedCoverRecord } from "@/lib/domain";

/**
 * Armazenamento temporário de binários de capa enviados via upload (`data:image/...`).
 *
 * Limite de escopo (A-02): todos os METADADOS de capa (`cover_url`, `cover_source`,
 * `cover_locked`, `cover_selected_at`, `spine_color`, `spine_accent`) são persistidos no D1.
 * A escolha definitiva de storage para arquivos binários (Cloudflare R2 vs. BLOB no D1)
 * pertence ao item A-02 e será plugada aqui sem alterar os módulos de domínio.
 */

const MIME_TO_EXT: Record<UploadedCoverRecord["mimeType"], string> = {
  "image/webp": "webp",
  "image/jpeg": "jpg",
  "image/png": "png",
};

const uploadedCoversByKey = new Map<string, UploadedCoverRecord>();

export function saveUploadedCoverForUser(
  userId: string,
  editionId: string,
  dataUrl: string
): { routeUrl: string; record: UploadedCoverRecord } | null {
  const parsed = parseCoverDataUrl(dataUrl);
  if (!parsed) return null;

  const hash = crypto
    .createHash("sha256")
    .update(parsed.base64)
    .digest("hex")
    .slice(0, 16);
  const ext = MIME_TO_EXT[parsed.mime];
  const fileName = `cover-${hash}.${ext}`;
  const storageKey = `${userId}/${editionId}/${fileName}`;
  const record: UploadedCoverRecord = {
    ownerId: userId,
    editionId,
    fileName,
    mimeType: parsed.mime,
    bytesBase64: parsed.base64,
    etag: `"${hash}"`,
    createdAt: new Date().toISOString(),
  };

  uploadedCoversByKey.set(storageKey, record);
  return {
    routeUrl: `/api/covers/file/${encodeURIComponent(userId)}/${encodeURIComponent(editionId)}/${encodeURIComponent(fileName)}`,
    record,
  };
}

export function readUploadedCoverForUser(
  authenticatedUserId: string,
  ownerId: string,
  editionId: string,
  fileName: string
): UploadedCoverRecord | null {
  if (authenticatedUserId !== ownerId) {
    return null;
  }
  return uploadedCoversByKey.get(`${ownerId}/${editionId}/${fileName}`) ?? null;
}

export function deleteUploadedCoversForEdition(
  userId: string,
  editionId: string
): number {
  const prefix = `${userId}/${editionId}/`;
  let removed = 0;
  for (const key of uploadedCoversByKey.keys()) {
    if (key.startsWith(prefix)) {
      uploadedCoversByKey.delete(key);
      removed += 1;
    }
  }
  return removed;
}

export function deleteAllUploadedCoversForUser(userId: string): number {
  const prefix = `${userId}/`;
  let removed = 0;
  for (const key of uploadedCoversByKey.keys()) {
    if (key.startsWith(prefix)) {
      uploadedCoversByKey.delete(key);
      removed += 1;
    }
  }
  return removed;
}
