import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { DEMO_READONLY_CODE, DEMO_READONLY_ERROR } from "@/lib/auth-demo";
import { getAuthenticatedRequestContext } from "@/server/db/request-context";
import { evictLegacyMemoryUser } from "@/server/store/memory-repository";
import {
  checkSlidingRateLimit,
  sanitizePlainText,
} from "@/server/security/sanitize";
import { hydrateBookCoverMetadata } from "@/server/catalog/hydrate";
import { extractSpinePaletteFromCover } from "@/server/catalog/spine-color";
import {
  clampPaperHsl,
  deriveSpineAccentHex,
} from "@/features/catalog/spine-color-rules";

const hydratePayloadSchema = z.object({
  editionId: z.string().trim().max(120).optional(),
  title: z.string().trim().min(1).max(300),
  author: z.string().trim().max(200).optional(),
  isbn: z.string().trim().max(24).optional().nullable(),
});

export async function POST(request: NextRequest): Promise<NextResponse> {
  const ctx = await getAuthenticatedRequestContext();
  if (!ctx) {
    return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  }
  if (ctx.isDemo) {
    return NextResponse.json(
      { error: DEMO_READONLY_ERROR, code: DEMO_READONLY_CODE },
      { status: 403, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  }

  const parsed = hydratePayloadSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Parâmetros de hidratação inválidos." },
      { status: 400 }
    );
  }

  const rl = checkSlidingRateLimit(`book-hydrate:${ctx.userId}`, 120);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: `Aguarde ${rl.retryAfterSeconds}s.` },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
    );
  }

  const result = await hydrateBookCoverMetadata({
    title: sanitizePlainText(parsed.data.title, 300),
    author: parsed.data.author
      ? sanitizePlainText(parsed.data.author, 200)
      : undefined,
    isbn: parsed.data.isbn ?? undefined,
    signal: request.signal,
  });

  // Persiste no D1 quando há editionId válido (sobrevive a cold starts),
  // mas NUNCA sobrescreve uma capa travada manualmente pelo usuário (`coverLocked = true`).
  let spineColor: string | null = null;
  let spineAccent: string | null = null;

  if (parsed.data.editionId && result.coverUrl) {
    const [editions, itemsRes, hasStoredCoverFile] = await Promise.all([
      ctx.repo.getEditions(),
      ctx.repo.getLibraryItemsWithCoverOverrides(),
      ctx.repo.hasCoverFileForEdition(parsed.data.editionId),
    ]);
    const rawEd = editions.find((e) => e.id === parsed.data.editionId);
    if (rawEd) {
      if (rawEd.ownerId && rawEd.ownerId !== ctx.userId) {
        return NextResponse.json(
          { error: "Sem permissão para alterar esta edição." },
          { status: 403 }
        );
      }

      const ov = itemsRes.coverByEditionId.get(rawEd.id);
      const edition = {
        ...rawEd,
        coverUrl: ov?.coverUrl ?? rawEd.coverUrl,
        coverSource: ov?.coverSource ?? rawEd.coverSource,
        coverLocked: Boolean(
          ov?.coverLocked || rawEd.coverLocked || hasStoredCoverFile
        ),
        coverSelectedAt: ov?.coverSelectedAt ?? rawEd.coverSelectedAt,
        coverColor: ov?.spineColor ?? rawEd.coverColor,
        coverAccentColor: ov?.spineAccent ?? rawEd.coverAccentColor,
      };

      const canHydrateCover = !edition.coverLocked && !edition.coverUrl;
      const targetCoverForPalette = canHydrateCover
        ? result.coverUrl
        : edition.coverUrl;
      let extractedPalette: { spineColor: string; spineAccent: string } | null =
        null;

      if (
        (!edition.coverColor || !edition.coverAccentColor) &&
        targetCoverForPalette
      ) {
        extractedPalette = await extractSpinePaletteFromCover(
          targetCoverForPalette,
          AbortSignal.timeout(3500)
        );
      }

      let mutated = false;
      const nextEdition = { ...edition };
      if (!nextEdition.coverLocked && !nextEdition.coverUrl) {
        nextEdition.coverUrl = result.coverUrl;
        mutated = true;
      }
      if ((!nextEdition.pages || nextEdition.pages <= 0) && result.pages) {
        nextEdition.pages = result.pages;
        mutated = true;
      }
      if (extractedPalette && !nextEdition.coverLocked) {
        if (!nextEdition.coverColor) {
          nextEdition.coverColor = clampPaperHsl(extractedPalette.spineColor);
          mutated = true;
        }
        if (!nextEdition.coverAccentColor) {
          nextEdition.coverAccentColor = clampPaperHsl(
            extractedPalette.spineAccent
          );
          mutated = true;
        }
      }
      if (nextEdition.coverColor && !nextEdition.coverAccentColor) {
        nextEdition.coverAccentColor = deriveSpineAccentHex(
          nextEdition.coverColor,
          nextEdition.id
        );
        mutated = true;
      }

      spineColor = nextEdition.coverColor ?? null;
      spineAccent = nextEdition.coverAccentColor ?? null;

      if (mutated) {
        const affectedItems = itemsRes.items.filter(
          (it) => it.editionId === nextEdition.id
        );
        await ctx.repo.batchUpdateEditionCovers({
          editions: [nextEdition],
          itemCoverUpdates: affectedItems.map((it) => ({
            itemId: it.id,
            coverUrl: nextEdition.coverUrl ?? null,
            coverSource: nextEdition.coverSource ?? null,
            coverLocked: Boolean(nextEdition.coverLocked),
            coverSelectedAt: nextEdition.coverSelectedAt ?? null,
            spineColor,
            spineAccent,
          })),
        });
        evictLegacyMemoryUser(ctx.userId);
      }
    }
  }

  return NextResponse.json(
    { ...result, spineColor, spineAccent },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}
