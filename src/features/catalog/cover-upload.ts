/**
 * Processamento da capa enviada pelo usuário (ou baixada do proxy SSRF-safe), no navegador:
 * confere o formato pelos primeiros bytes, redimensiona para lado maior <= 600 px e
 * recodifica em WebP (fallback JPEG) com peso final <= 100 KB (102.400 bytes).
 */
import {
  COVER_DATA_URL_MAX_BYTES,
  COVER_UPLOAD_MAX_DIMENSION,
  COVER_UPLOAD_MAX_SOURCE_BYTES,
  detectImageMimeFromBytes,
  estimateBase64DecodedBytes,
  parseCoverDataUrl,
} from "@/features/catalog/cover-rules";

export type CoverUploadResult =
  | { ok: true; dataUrl: string; byteSize: number; mimeType: string }
  | { ok: false; error: string };

const QUALITY_STEPS = [0.86, 0.78, 0.68, 0.58, 0.48, 0.38, 0.28] as const;
const SCALE_FALLBACK_FACTORS = [1, 0.85, 0.7, 0.55] as const;
const LINEN_FILL = "#F4EFE6";

async function decodeImageSource(blob: Blob): Promise<{
  source: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
}> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        release: () => bitmap.close(),
      };
    } catch {
      // Tenta via elemento <img> caso createImageBitmap rejeite este arquivo
    }
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = objectUrl;
    await image.decode();
    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      release: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error;
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () =>
      reject(new Error("Falha ao ler a imagem otimizada."));
    reader.readAsDataURL(blob);
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mime: "image/webp" | "image/jpeg",
  quality: number
): Promise<Blob | null> {
  if (typeof canvas.toBlob !== "function") {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), mime, quality);
    } catch {
      resolve(null);
    }
  });
}

async function encodeCanvasUnderLimit(canvas: HTMLCanvasElement): Promise<{
  dataUrl: string;
  byteSize: number;
  mimeType: string;
} | null> {
  for (const quality of QUALITY_STEPS) {
    // 1. Tenta WebP via toBlob (preferencial) com fallback JPEG quando navegador não suporta WebP
    const webpBlob = await canvasToBlob(canvas, "image/webp", quality);
    if (
      webpBlob &&
      webpBlob.type === "image/webp" &&
      webpBlob.size > 0 &&
      webpBlob.size <= COVER_DATA_URL_MAX_BYTES
    ) {
      const dataUrl = await blobToDataUrl(webpBlob);
      if (parseCoverDataUrl(dataUrl)) {
        return { dataUrl, byteSize: webpBlob.size, mimeType: "image/webp" };
      }
    }

    if (!webpBlob || webpBlob.type !== "image/webp") {
      const jpegBlob = await canvasToBlob(canvas, "image/jpeg", quality);
      if (
        jpegBlob &&
        jpegBlob.type === "image/jpeg" &&
        jpegBlob.size > 0 &&
        jpegBlob.size <= COVER_DATA_URL_MAX_BYTES
      ) {
        const dataUrl = await blobToDataUrl(jpegBlob);
        if (parseCoverDataUrl(dataUrl)) {
          return { dataUrl, byteSize: jpegBlob.size, mimeType: "image/jpeg" };
        }
      }
    }

    // 2. Fallback para ambientes sem `toBlob` (ou browsers antigos): `toDataURL`
    if (typeof canvas.toDataURL === "function") {
      let dataUrl = canvas.toDataURL("image/webp", quality);
      if (!dataUrl.startsWith("data:image/webp")) {
        dataUrl = canvas.toDataURL("image/jpeg", quality);
      }
      const parsed = parseCoverDataUrl(dataUrl);
      if (parsed) {
        const decodedBytes = estimateBase64DecodedBytes(parsed.base64);
        if (decodedBytes > 0 && decodedBytes <= COVER_DATA_URL_MAX_BYTES) {
          return { dataUrl, byteSize: decodedBytes, mimeType: parsed.mime };
        }
      }
    }
  }
  return null;
}

export function dataUrlToBlob(dataUrl: string): Blob | null {
  const commaIdx = dataUrl.indexOf(",");
  if (commaIdx < 0) return null;
  const header = dataUrl.slice(0, commaIdx);
  const mimeMatch = /^data:([^;]+);base64$/i.exec(header);
  if (!mimeMatch) return null;
  const mime = mimeMatch[1]!;
  try {
    const binary = atob(dataUrl.slice(commaIdx + 1));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  } catch {
    return null;
  }
}

/**
 * Normaliza qualquer imagem raster (Blob ou File) no navegador para WebP (ou fallback JPEG),
 * com lado maior <= 600 px e peso final <= 100 KB (102.400 bytes).
 */
export async function normalizeCoverBlobForUpload(
  blob: Blob,
  options?: { allowGifSource?: boolean }
): Promise<CoverUploadResult> {
  if (blob.size > COVER_UPLOAD_MAX_SOURCE_BYTES) {
    return {
      ok: false,
      error: `A imagem é muito grande (máximo de ${COVER_UPLOAD_MAX_SOURCE_BYTES / 1024 / 1024} MB).`,
    };
  }

  const header = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  const detectedMime = detectImageMimeFromBytes(header);
  const isGifHeader =
    options?.allowGifSource &&
    header.length >= 6 &&
    header[0] === 0x47 &&
    header[1] === 0x49 &&
    header[2] === 0x46 &&
    header[3] === 0x38;

  if (!detectedMime && !isGifHeader) {
    return {
      ok: false,
      error: "Formato não aceito. Envie uma imagem WebP, JPEG ou PNG.",
    };
  }

  let decoded: Awaited<ReturnType<typeof decodeImageSource>>;
  try {
    decoded = await decodeImageSource(blob);
  } catch {
    return { ok: false, error: "Não foi possível ler esta imagem." };
  }

  try {
    const longestSide = Math.max(decoded.width, decoded.height, 1);
    const baseScale = Math.min(1, COVER_UPLOAD_MAX_DIMENSION / longestSide);

    for (const factor of SCALE_FALLBACK_FACTORS) {
      const width = Math.max(1, Math.round(decoded.width * baseScale * factor));
      const height = Math.max(
        1,
        Math.round(decoded.height * baseScale * factor)
      );

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) {
        return { ok: false, error: "Não foi possível processar esta imagem." };
      }
      // Fundo neutro para evitar áreas pretas quando o formato final não tiver transparência.
      context.fillStyle = LINEN_FILL;
      context.fillRect(0, 0, width, height);
      context.imageSmoothingQuality = "high";
      context.drawImage(decoded.source, 0, 0, width, height);

      const encoded = await encodeCanvasUnderLimit(canvas);
      if (encoded) {
        return { ok: true, ...encoded };
      }
    }

    return {
      ok: false,
      error:
        "A imagem continua acima de 100 KB após a compressão. Escolha outra imagem.",
    };
  } finally {
    decoded.release();
  }
}

export async function processCoverFile(file: File): Promise<CoverUploadResult> {
  return normalizeCoverBlobForUpload(file);
}
