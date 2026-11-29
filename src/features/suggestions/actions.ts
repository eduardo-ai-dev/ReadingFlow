"use server";

import crypto from "node:crypto";
import { revalidatePath } from "next/cache";
import { DEMO_READONLY_ERROR } from "@/lib/auth-demo";
import { requireAuthenticatedRequestContext } from "@/server/db/request-context";
import { buildUndoSnapshotRecord } from "@/server/db/undo-manager";
import { evictLegacyMemoryUser } from "@/server/store/memory-repository";
import { sanitizePlainText } from "@/server/security/sanitize";
import {
  classifyBookDuplication,
  computeWorkFingerprint,
  estimateBookDimensions,
} from "@/features/catalog/rules";
import {
  canStartActiveReading,
  startRereadRecord,
} from "@/features/reading/rules";
import {
  saveSuggestionToWishlistSchema,
  startReadingNewSuggestionSchema,
} from "@/features/suggestions/schema";
import {
  normalizeSuggestionCoverUrl,
  type WishlistSuggestionItem,
} from "@/features/suggestions/rules";
import { normalizeToIsbn13 } from "@/lib/isbn";
import { formatDateInTimezone } from "@/lib/dates";
import { coverColor } from "@/lib/cover-color";
import {
  clampPaperHsl,
  deriveSpineAccentHex,
} from "@/features/catalog/spine-color-rules";
import type { Edition, LibraryItem, WishlistItem, Work } from "@/lib/domain";

export async function saveSuggestionToWishlistAction(
  rawInput: unknown
): Promise<
  | {
      ok: true;
      wishId: string;
      alreadyExisted: boolean;
      item: WishlistSuggestionItem;
    }
  | { ok: false; error: string }
> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = saveSuggestionToWishlistSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Sugestão inválida.",
    };
  }

  const data = parsed.data;
  const cleanTitle = sanitizePlainText(data.title, 300);
  const cleanAuthor = sanitizePlainText(data.author, 200);
  const cleanGenre = data.genre ? sanitizePlainText(data.genre, 80) : undefined;
  const normalizedIsbn = data.isbn
    ? (normalizeToIsbn13(data.isbn) ?? undefined)
    : undefined;
  const safeCoverUrl = normalizeSuggestionCoverUrl(data.coverUrl);
  const nowIso = new Date().toISOString();

  const [works, editions, wishlist] = await Promise.all([
    ctx.repo.getWorks(),
    ctx.repo.getEditions(),
    ctx.repo.getWishlist(),
  ]);

  const dup = classifyBookDuplication(
    {
      isbn: normalizedIsbn,
      title: cleanTitle,
      primaryAuthor: cleanAuthor,
      language: "pt-BR",
    },
    editions,
    works
  );

  let workId: string;
  let newWork: Work | undefined;
  if (dup.kind === "exact" || dup.kind === "probable") {
    workId = dup.workId;
  } else {
    workId = `work-${crypto.randomUUID()}`;
    newWork = {
      id: workId,
      ownerId: ctx.userId,
      title: cleanTitle,
      contributors: [{ name: cleanAuthor, role: "author" }],
      primaryGenre: cleanGenre,
      fingerprint: computeWorkFingerprint(cleanTitle, cleanAuthor, "pt-BR"),
      source: "open_library",
      createdAt: nowIso,
    };
  }

  // Se já existe na lista de desejos ativa, retorna de forma idempotente
  const existingWish = wishlist.find(
    (w) => w.workId === workId && w.status === "wanted"
  );
  if (existingWish) {
    const existingEd = existingWish.editionId
      ? editions.find((e) => e.id === existingWish.editionId)
      : editions.find((e) => e.workId === workId);
    return {
      ok: true,
      wishId: existingWish.id,
      alreadyExisted: true,
      item: {
        wishId: existingWish.id,
        workId,
        title: cleanTitle,
        author: cleanAuthor,
        genre: cleanGenre,
        priority: existingWish.priority,
        targetPrice: existingWish.targetPrice,
        coverUrl: existingEd?.coverUrl ?? safeCoverUrl,
        spineColor: existingEd?.coverColor,
        spineAccent: existingEd?.coverAccentColor,
        seed: existingEd?.isbn13 ?? workId,
        createdAt: existingWish.createdAt,
      },
    };
  }

  let edition =
    dup.kind === "exact"
      ? editions.find((e) => e.id === dup.editionId)
      : editions.find((e) => e.workId === workId);

  let newEdition: Edition | undefined;
  let updateExistingCover = false;
  if (!edition) {
    const dims = estimateBookDimensions("paperback");
    const seed = normalizedIsbn ?? workId;
    const spineColor = clampPaperHsl(coverColor(seed));
    const spineAccent = deriveSpineAccentHex(spineColor, seed);
    newEdition = {
      id: `ed-${crypto.randomUUID()}`,
      workId,
      ownerId: ctx.userId,
      isbn13: normalizedIsbn,
      title: cleanTitle,
      language: "pt-BR",
      format: "paperback",
      pages: data.pages ?? undefined,
      heightMm: dims.heightMm,
      thicknessMm: dims.thicknessMm,
      coverUrl: safeCoverUrl,
      coverColor: spineColor,
      coverAccentColor: spineAccent,
      contributors: [{ name: cleanAuthor, role: "author" }],
      source: "open_library",
      createdAt: nowIso,
    };
    edition = newEdition;
  } else if (safeCoverUrl && !edition.coverUrl) {
    edition = { ...edition, coverUrl: safeCoverUrl };
    updateExistingCover = true;
  }

  const wishId = `wish-${crypto.randomUUID()}`;
  const newWishlist: WishlistItem = {
    id: wishId,
    userId: ctx.userId,
    workId,
    editionId: edition.id,
    priority: data.priority,
    currency: ctx.profile.defaultCurrency,
    status: "wanted",
    createdAt: nowIso,
  };

  const undo = buildUndoSnapshotRecord(
    ctx.userId,
    `Sugestão "${cleanTitle}" salva na Lista de Desejos`,
    {
      kind: "wishlist_add",
      wishId,
      createdWorkId: newWork?.id,
      createdEditionId: newEdition?.id,
    }
  );

  await ctx.repo.batchCreateCatalogEntry({
    newWork,
    newEdition,
    newWishlist,
    undo,
  });

  if (updateExistingCover && safeCoverUrl) {
    await ctx.repo.updateEdition(edition.id, { coverUrl: safeCoverUrl });
  }

  evictLegacyMemoryUser(ctx.userId);
  revalidatePath("/", "layout");
  return {
    ok: true,
    wishId,
    alreadyExisted: false,
    item: {
      wishId,
      workId,
      title: cleanTitle,
      author: cleanAuthor,
      genre: cleanGenre,
      priority: data.priority,
      coverUrl: edition.coverUrl ?? safeCoverUrl,
      spineColor: edition.coverColor,
      spineAccent: edition.coverAccentColor,
      seed: edition.isbn13 ?? workId,
      createdAt: nowIso,
    },
  };
}

export async function startReadingNewSuggestionAction(
  rawInput: unknown
): Promise<
  { ok: true; workId: string; readingId: string } | { ok: false; error: string }
> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = startReadingNewSuggestionSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Dados do livro inválidos.",
    };
  }

  const data = parsed.data;
  const cleanTitle = sanitizePlainText(data.title, 300);
  const cleanAuthor = sanitizePlainText(data.author, 200);
  const cleanGenre = data.genre ? sanitizePlainText(data.genre, 80) : undefined;
  const normalizedIsbn = data.isbn
    ? (normalizeToIsbn13(data.isbn) ?? undefined)
    : undefined;
  const safeCoverUrl = normalizeSuggestionCoverUrl(data.coverUrl);
  const nowIso = new Date().toISOString();
  const todayYmd = formatDateInTimezone(nowIso, ctx.profile.timezone);

  const [works, editions, readings, items, shelves, wishlist] =
    await Promise.all([
      ctx.repo.getWorks(),
      ctx.repo.getEditions(),
      ctx.repo.getReadings(),
      ctx.repo.getLibraryItems(),
      ctx.repo.getShelves(),
      ctx.repo.getWishlist(),
    ]);

  const dup = classifyBookDuplication(
    {
      isbn: normalizedIsbn,
      title: cleanTitle,
      primaryAuthor: cleanAuthor,
      language: "pt-BR",
    },
    editions,
    works
  );

  const candidateWorkId =
    dup.kind === "exact" || dup.kind === "probable"
      ? dup.workId
      : `work-${crypto.randomUUID()}`;

  const check = canStartActiveReading(
    candidateWorkId,
    readings,
    ctx.profile.maxSimultaneousReadings
  );
  if (!check.allowed) {
    return {
      ok: false,
      error:
        check.reason === "already_active_for_work"
          ? "Já existe uma leitura em andamento para esta obra."
          : `Limite de ${ctx.profile.maxSimultaneousReadings} leituras simultâneas atingido.`,
    };
  }

  let workId = candidateWorkId;
  let newWork: Work | undefined;
  if (dup.kind === "distinct") {
    newWork = {
      id: workId,
      ownerId: ctx.userId,
      title: cleanTitle,
      contributors: [{ name: cleanAuthor, role: "author" }],
      primaryGenre: cleanGenre,
      fingerprint: computeWorkFingerprint(cleanTitle, cleanAuthor, "pt-BR"),
      source: "open_library",
      createdAt: nowIso,
    };
  } else {
    workId = dup.workId;
  }

  let edition =
    dup.kind === "exact"
      ? editions.find((e) => e.id === dup.editionId)
      : editions.find((e) => e.workId === workId);

  let newEdition: Edition | undefined;
  let updateExistingCover = false;
  if (!edition) {
    const dims = estimateBookDimensions("paperback");
    const seed = normalizedIsbn ?? workId;
    const spineColor = clampPaperHsl(coverColor(seed));
    const spineAccent = deriveSpineAccentHex(spineColor, seed);
    newEdition = {
      id: `ed-${crypto.randomUUID()}`,
      workId,
      ownerId: ctx.userId,
      isbn13: normalizedIsbn,
      title: cleanTitle,
      language: "pt-BR",
      format: "paperback",
      pages: data.pages ?? undefined,
      heightMm: dims.heightMm,
      thicknessMm: dims.thicknessMm,
      coverUrl: safeCoverUrl,
      coverColor: spineColor,
      coverAccentColor: spineAccent,
      contributors: [{ name: cleanAuthor, role: "author" }],
      source: "open_library",
      createdAt: nowIso,
    };
    edition = newEdition;
  } else if (safeCoverUrl && !edition.coverUrl) {
    edition = { ...edition, coverUrl: safeCoverUrl };
    updateExistingCover = true;
  }

  let libraryItem = items.find((it) => it.editionId === edition.id);
  let newItem: LibraryItem | undefined;
  if (!libraryItem) {
    const physicalShelf =
      shelves.find((s) => s.kind === "physical") ?? shelves[0]!;
    newItem = {
      id: `item-${crypto.randomUUID()}`,
      userId: ctx.userId,
      editionId: edition.id,
      shelfId: physicalShelf.id,
      shelfPosition: items.filter((it) => it.shelfId === physicalShelf.id)
        .length,
      status: "owned",
      currency: ctx.profile.defaultCurrency,
      acquiredOn: todayYmd,
      createdAt: nowIso,
    };
    libraryItem = newItem;
  }

  const progressUnit = edition.pages ? "pages" : "percent";
  const progressTotal = progressUnit === "pages" ? edition.pages : 100;
  const reading = startRereadRecord({
    newId: `read-${crypto.randomUUID()}`,
    userId: ctx.userId,
    workId,
    editionId: edition.id,
    libraryItemId: libraryItem.id,
    format: edition.format,
    progressUnit,
    progressTotal,
    startedOn: todayYmd,
    nowIso,
  });

  const undo = buildUndoSnapshotRecord(
    ctx.userId,
    `Início de leitura da sugestão "${cleanTitle}"`,
    {
      kind: "add_book",
      createdWorkId: newWork?.id,
      createdEditionId: newEdition?.id,
      createdItemId: newItem?.id,
      createdReadingId: reading.id,
    }
  );

  await ctx.repo.batchCreateCatalogEntry({
    newWork,
    newEdition,
    newItem: newItem
      ? {
          item: newItem,
          cover: {
            coverUrl: edition.coverUrl ?? null,
            coverSource: edition.coverSource ?? null,
            coverLocked: Boolean(edition.coverLocked),
            coverSelectedAt: edition.coverSelectedAt ?? null,
            spineColor: edition.coverColor ?? null,
            spineAccent: edition.coverAccentColor ?? null,
          },
        }
      : undefined,
    newReading: reading,
    undo,
  });

  if (updateExistingCover && safeCoverUrl) {
    await ctx.repo.updateEdition(edition.id, { coverUrl: safeCoverUrl });
  }

  // Se havia desejo ativo da mesma obra, marca como comprado
  const existingWish = wishlist.find(
    (w) => w.workId === workId && w.status === "wanted"
  );
  if (existingWish) {
    await ctx.repo.updateWishlistItem(existingWish.id, {
      status: "purchased",
      resolvedAt: nowIso,
      libraryItemId: libraryItem.id,
    });
  }

  evictLegacyMemoryUser(ctx.userId);
  revalidatePath("/", "layout");
  return { ok: true, workId, readingId: reading.id };
}
