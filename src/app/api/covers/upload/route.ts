import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { DEMO_READONLY_CODE, DEMO_READONLY_ERROR } from "@/lib/auth-demo";
import { getAuthenticatedRequestContext } from "@/server/db/request-context";
import {
  checkCoverStorageQuotaForUser,
  COVER_FILE_MAX_BYTES,
  prepareCoverFileFromBytes,
  prepareCoverFileFromDataUrl,
} from "@/server/catalog/cover-files";
import { checkSlidingRateLimit } from "@/server/security/sanitize";
import { getServerEnv } from "@/lib/env";
import {
  clampPaperHsl,
  deriveSpineAccentHex,
} from "@/features/catalog/spine-color-rules";
import { coverColor } from "@/lib/cover-color";
import { evictLegacyMemoryUser } from "@/server/store/memory-repository";
import { revalidatePath } from "next/cache";

export const dynamic = "force-dynamic";

const PRIVATE_NO_STORE = { "Cache-Control": "private, no-store" };

const jsonUploadSchema = z.object({
  editionId: z.string().trim().min(1).max(120),
  dataUrl: z.string().trim().min(1).max(200_000),
  source: z.enum(["upload", "url"]).default("upload"),
});

/**
 * POST /api/covers/upload
 * Grava uma capa normalizada (WebP/JPEG/PNG <= 100 KB, magic bytes validados) em `cover_files`
 * e atualiza `editions` + `library_items` (`cover_locked = 1`, `cover_url = /api/covers/file/...?v=...`)
 * no mesmo `d1.batch()` atômico.
 * Aceita JSON (`{ editionId, dataUrl, source }`) ou `multipart/form-data` (`editionId`, `file`, `source`).
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const ctx = await getAuthenticatedRequestContext();
  if (!ctx) {
    return NextResponse.json(
      { ok: false, error: "Sessão não autenticada." },
      { status: 401, headers: PRIVATE_NO_STORE }
    );
  }
  if (ctx.isDemo) {
    return NextResponse.json(
      { ok: false, error: DEMO_READONLY_ERROR, code: DEMO_READONLY_CODE },
      { status: 403, headers: PRIVATE_NO_STORE }
    );
  }

  const env = getServerEnv();
  const limit = checkSlidingRateLimit(
    `cover-upload:${ctx.userId}`,
    Math.max(30, env.RATE_LIMIT_MAX_PER_MINUTE)
  );
  if (!limit.allowed) {
    return NextResponse.json(
      {
        ok: false,
        error: `Muitas requisições de upload. Aguarde ${limit.retryAfterSeconds}s.`,
      },
      { status: 429, headers: PRIVATE_NO_STORE }
    );
  }

  const contentTypeHeader = (
    request.headers.get("content-type") ?? ""
  ).toLowerCase();

  let editionId = "";
  let source: "upload" | "url" = "upload";
  let prepared: Awaited<ReturnType<typeof prepareCoverFileFromBytes>>;

  if (contentTypeHeader.includes("multipart/form-data")) {
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return NextResponse.json(
        { ok: false, error: "Formulário multipart inválido." },
        { status: 400, headers: PRIVATE_NO_STORE }
      );
    }

    editionId = String(formData.get("editionId") ?? "").trim();
    const rawSource = String(formData.get("source") ?? "upload").trim();
    source = rawSource === "url" ? "url" : "upload";
    const fileEntry = formData.get("file");

    if (!editionId || !(fileEntry instanceof Blob)) {
      return NextResponse.json(
        { ok: false, error: "Informe editionId e o arquivo de imagem." },
        { status: 400, headers: PRIVATE_NO_STORE }
      );
    }

    if (fileEntry.size > COVER_FILE_MAX_BYTES) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "A imagem excede o limite de 100 KB após otimização. Reduza a resolução e tente novamente.",
        },
        { status: 413, headers: PRIVATE_NO_STORE }
      );
    }

    const bytes = new Uint8Array(await fileEntry.arrayBuffer());
    prepared = await prepareCoverFileFromBytes({
      userId: ctx.userId,
      editionId,
      declaredMime: fileEntry.type || null,
      bytes,
    });
  } else {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { ok: false, error: "Payload JSON inválido." },
        { status: 400, headers: PRIVATE_NO_STORE }
      );
    }

    const parsed = jsonUploadSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          ok: false,
          error:
            parsed.error.issues[0]?.message ?? "Dados de upload inválidos.",
        },
        { status: 400, headers: PRIVATE_NO_STORE }
      );
    }

    editionId = parsed.data.editionId;
    source = parsed.data.source;
    prepared = await prepareCoverFileFromDataUrl({
      userId: ctx.userId,
      editionId,
      dataUrl: parsed.data.dataUrl,
    });
  }

  if (!prepared.ok) {
    return NextResponse.json(
      { ok: false, error: prepared.error },
      { status: prepared.status, headers: PRIVATE_NO_STORE }
    );
  }

  const [editions, itemsRes] = await Promise.all([
    ctx.repo.getEditions(),
    ctx.repo.getLibraryItemsWithCoverOverrides(),
  ]);
  const edition = editions.find((e) => e.id === editionId);
  if (!edition) {
    return NextResponse.json(
      { ok: false, error: "Edição não encontrada no seu acervo." },
      { status: 404, headers: PRIVATE_NO_STORE }
    );
  }

  const quota = await checkCoverStorageQuotaForUser({
    repo: ctx.repo,
    editionId: edition.id,
    incomingBytes: prepared.file.byteSize,
  });
  if (!quota.ok) {
    return NextResponse.json(
      { ok: false, code: quota.code, error: quota.error },
      { status: quota.status, headers: PRIVATE_NO_STORE }
    );
  }

  const nowIso = prepared.file.updatedAt;
  const seed = edition.isbn13 ?? edition.workId ?? edition.id;
  const spineColor = edition.coverColor ?? clampPaperHsl(coverColor(seed));
  const spineAccent =
    edition.coverAccentColor ?? deriveSpineAccentHex(spineColor, seed);

  const updatedEdition = {
    ...edition,
    coverUrl: prepared.routeUrl,
    coverSource: source,
    coverLocked: true,
    coverSelectedAt: nowIso,
    coverColor: spineColor,
    coverAccentColor: spineAccent,
  };

  const affectedItems = itemsRes.items.filter(
    (it) => it.editionId === edition.id
  );

  await ctx.repo.batchUpdateEditionCovers({
    editions: [updatedEdition],
    itemCoverUpdates: affectedItems.map((it) => ({
      itemId: it.id,
      coverUrl: prepared.routeUrl,
      coverSource: source,
      coverLocked: true,
      coverSelectedAt: nowIso,
      spineColor,
      spineAccent,
    })),
    upsertCoverFile: prepared.file,
  });

  evictLegacyMemoryUser(ctx.userId);
  revalidatePath("/", "layout");

  return NextResponse.json(
    {
      ok: true,
      coverUrl: prepared.routeUrl,
      coverSource: source,
      coverLocked: true,
      coverSelectedAt: nowIso,
      sha256: prepared.file.sha256,
      byteSize: prepared.file.byteSize,
      width: prepared.width,
      height: prepared.height,
    },
    { status: 200, headers: PRIVATE_NO_STORE }
  );
}
