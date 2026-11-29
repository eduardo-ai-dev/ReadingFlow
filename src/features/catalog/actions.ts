"use server";

import crypto from "node:crypto";
import { revalidatePath } from "next/cache";
import { DEMO_READONLY_ERROR } from "@/lib/auth-demo";
import { requireAuthenticatedRequestContext } from "@/server/db/request-context";
import { buildUndoSnapshotRecord } from "@/server/db/undo-manager";
import { evictLegacyMemoryUser } from "@/server/store/memory-repository";
import {
  checkCoverStorageQuotaForUser,
  prepareCoverFileFromDataUrl,
} from "@/server/catalog/cover-files";
import type { CoverFileUpsertInput } from "@/server/db/orm-repository";
import { createLiveCatalogPipeline } from "@/server/catalog/providers";
import { canAutoUpdateEditionCover } from "@/features/catalog/cover-url";
import {
  addBookSchema,
  isbnLookupSchema,
  updateBookMetadataSchema,
  updateEditionCoverSchema,
} from "@/features/catalog/schema";
import {
  classifyBookDuplication,
  computeWorkFingerprint,
  estimateBookDimensions,
} from "@/features/catalog/rules";
import { inferShelfKindFromFormat } from "@/features/wishlist/rules";
import { canStartActiveReading } from "@/features/reading/rules";
import { formatDateInTimezone } from "@/lib/dates";
import { normalizeToIsbn13 } from "@/lib/isbn";
import { ptBR } from "@/lib/i18n/pt-BR";
import {
  checkSlidingRateLimit,
  sanitizeCoverInput,
  sanitizePlainText,
} from "@/server/security/sanitize";
import type { CatalogLookupResult } from "@/server/catalog/pipeline";
import { validateChosenCoverWithSharp } from "@/server/catalog/cover-search";
import { enrichEditionCoverMetadata } from "@/server/catalog/enrich-edition";
import { extractSpinePaletteFromCover } from "@/server/catalog/spine-color";
import {
  clampPaperHsl,
  deriveSpineAccentHex,
} from "@/features/catalog/spine-color-rules";
import { coverColor } from "@/lib/cover-color";
import type {
  BookCoverSource,
  Contributor,
  Edition,
  LibraryItem,
  Reading,
  WishlistItem,
  Work,
} from "@/lib/domain";

function inferCoverSourceFromUrl(
  url: string,
  explicit?: BookCoverSource | null
): BookCoverSource {
  if (explicit) return explicit;
  if (url.startsWith("data:") || url.startsWith("/api/covers/file/")) {
    return "upload";
  }
  if (url.includes("openlibrary.org") || url.includes("archive.org")) {
    return "openlibrary";
  }
  if (url.includes("hardcover.app")) return "hardcover";
  if (url.includes("mzstatic.com")) return "apple";
  if (
    url.includes("brasilapi.com.br") ||
    url.includes("mercadoeditorial.org") ||
    url.includes("media-amazon.com") ||
    url.includes("mlstatic.com")
  ) {
    return "brasilapi";
  }
  return "google";
}

export async function lookupBookByIsbnAction(rawInput: {
  isbn: string;
}): Promise<
  { ok: true; result: CatalogLookupResult } | { ok: false; error: string }
> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = isbnLookupSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? ptBR.validation.invalidIsbn,
    };
  }

  const rl = checkSlidingRateLimit(`isbn:${ctx.userId}`, 30);
  if (!rl.allowed) {
    return {
      ok: false,
      error: `Muitas consultas de ISBN. Aguarde ${rl.retryAfterSeconds}s.`,
    };
  }

  const normalized = normalizeToIsbn13(parsed.data.isbn);
  if (!normalized) {
    return { ok: false, error: ptBR.validation.invalidIsbn };
  }

  const pipeline = createLiveCatalogPipeline(async (isbn13) => {
    const match = await ctx.repo.findEditionByIsbn(isbn13);
    if (!match) return null;
    const { edition: ed, work } = match;
    return {
      isbn13,
      title: ed.title,
      subtitle: ed.subtitle,
      authors: ed.contributors
        .filter((c) => c.role === "author")
        .map((c) => c.name),
      publisher: ed.publisher,
      pages: ed.pages,
      publishedYear: work?.firstPublishedYear,
      description: work?.description,
      coverUrl: ed.coverUrl,
      heightMm: ed.heightMm,
      widthMm: ed.widthMm,
      language: ed.language,
      source: ed.source === "import" ? "manual" : ed.source,
    };
  });

  const result = await pipeline.lookupByIsbn(normalized);
  if (result.status === "invalid_isbn") {
    return { ok: false, error: ptBR.validation.invalidIsbn };
  }

  return { ok: true, result };
}

const userCatalogMutationLocks = new Map<string, Promise<unknown>>();

async function withUserCatalogLock<T>(
  userId: string,
  fn: () => Promise<T>
): Promise<T> {
  const prev = userCatalogMutationLocks.get(userId) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => gate);
  userCatalogMutationLocks.set(userId, chained);

  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (userCatalogMutationLocks.get(userId) === chained) {
      userCatalogMutationLocks.delete(userId);
    }
  }
}

export async function addBookToLibraryAction(rawInput: unknown): Promise<
  | {
      ok: true;
      workId: string;
      editionId: string;
      itemId?: string;
      wishlistItemId?: string;
      /* Metadados resolvidos no cadastro (capa, páginas, cor principal e acento da lombada) */
      coverUrl?: string;
      pages?: number;
      coverColor?: string;
      coverAccentColor?: string;
    }
  | {
      ok: false;
      error: string;
      duplicateWarning?: {
        kind: "exact" | "probable";
        existingWorkId: string;
      };
    }
> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = addBookSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Dados do livro inválidos.",
    };
  }

  return withUserCatalogLock(ctx.userId, async () => {
    const data = parsed.data;
    let normalizedIsbn: string | undefined;
    if (data.isbn && data.isbn.trim().length > 0) {
      const checked = normalizeToIsbn13(data.isbn);
      if (!checked) {
        return { ok: false, error: ptBR.validation.invalidIsbn };
      }
      normalizedIsbn = checked;
    }

    const cleanTitle = sanitizePlainText(data.title, 300);
    const cleanSubtitle = data.subtitle
      ? sanitizePlainText(data.subtitle, 300)
      : undefined;
    const cleanAuthor = sanitizePlainText(data.primaryAuthor, 200);
    const cleanTranslator = data.translator
      ? sanitizePlainText(data.translator, 200)
      : undefined;
    const cleanNarrator = data.narrator
      ? sanitizePlainText(data.narrator, 200)
      : undefined;
    const cleanPublisher = data.publisher
      ? sanitizePlainText(data.publisher, 200)
      : undefined;
    const cleanGenre = data.primaryGenre
      ? sanitizePlainText(data.primaryGenre, 100)
      : undefined;
    const cleanDescription = data.description
      ? sanitizePlainText(data.description, 4000)
      : undefined;
    const cleanStore = data.store
      ? sanitizePlainText(data.store, 160)
      : undefined;
    const cleanNotes = data.notes
      ? sanitizePlainText(data.notes, 2000)
      : undefined;
    const safeCoverUrl = sanitizeCoverInput(data.coverUrl);
    if (data.coverUrl?.startsWith("data:") && !safeCoverUrl) {
      return {
        ok: false,
        error:
          "A imagem de capa enviada é inválida. Use WebP, JPEG ou PNG de até 100 KB, ou remova a capa.",
      };
    }

    const [works, editions, items, shelves, readings] = await Promise.all([
      ctx.repo.getWorks(),
      ctx.repo.getEditions(),
      ctx.repo.getLibraryItems(),
      data.addToWishlistOnly ? Promise.resolve([]) : ctx.repo.getShelves(),
      data.startReadingImmediately
        ? ctx.repo.getReadings()
        : Promise.resolve([]),
    ]);

    const dup = classifyBookDuplication(
      {
        isbn: normalizedIsbn,
        title: cleanTitle,
        primaryAuthor: cleanAuthor,
        language: data.language,
      },
      editions,
      works
    );

    if (
      (dup.kind === "exact" || dup.kind === "probable") &&
      !data.forceDuplicateCopy &&
      !data.addToWishlistOnly
    ) {
      const workEditionIds = new Set(
        editions.filter((e) => e.workId === dup.workId).map((e) => e.id)
      );
      const alreadyOwned = items.some((it) => workEditionIds.has(it.editionId));
      if (alreadyOwned) {
        return {
          ok: false,
          error:
            dup.kind === "exact"
              ? "Este ISBN já consta na sua estante. Confirme abaixo caso queira registrar outro exemplar."
              : "Uma obra muito semelhante já está na sua estante. Confirme caso seja outro exemplar ou edição.",
          duplicateWarning: {
            kind: dup.kind,
            existingWorkId: dup.workId,
          },
        };
      }
    }

    const nowIso = new Date().toISOString();
    const contributors: Contributor[] = [{ name: cleanAuthor, role: "author" }];
    if (cleanTranslator) {
      contributors.push({ name: cleanTranslator, role: "translator" });
    }
    if (cleanNarrator) {
      contributors.push({ name: cleanNarrator, role: "narrator" });
    }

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
        firstPublishedYear: data.publishedYear,
        primaryGenre: cleanGenre,
        description: cleanDescription,
        contributors,
        fingerprint: computeWorkFingerprint(
          cleanTitle,
          cleanAuthor,
          data.language
        ),
        source: "manual",
        createdAt: nowIso,
      };
    }

    const dims = estimateBookDimensions(data.format, data.pages, {
      heightMm: data.heightMm,
      thicknessMm: data.thicknessMm,
    });

    let editionId: string;
    let newEdition: Edition | undefined;
    let savedEdition: Edition | undefined;
    let upsertCoverFile: CoverFileUpsertInput | undefined;
    if (dup.kind === "exact") {
      editionId = dup.editionId;
      savedEdition = editions.find((e) => e.id === editionId);
    } else {
      editionId = `ed-${crypto.randomUUID()}`;
      let persistedCoverUrl = safeCoverUrl;
      if (safeCoverUrl?.startsWith("data:")) {
        const prepared = await prepareCoverFileFromDataUrl({
          userId: ctx.userId,
          editionId,
          dataUrl: safeCoverUrl,
          nowIso,
        });
        if (!prepared.ok) {
          return { ok: false, error: prepared.error };
        }
        const quota = await checkCoverStorageQuotaForUser({
          repo: ctx.repo,
          editionId,
          incomingBytes: prepared.file.byteSize,
        });
        if (!quota.ok) {
          return { ok: false, error: quota.error };
        }
        persistedCoverUrl = prepared.routeUrl;
        upsertCoverFile = prepared.file;
      }
      const inferredCoverSource: BookCoverSource | null = !persistedCoverUrl
        ? null
        : inferCoverSourceFromUrl(persistedCoverUrl, data.coverSource);
      const hasExplicitCover = Boolean(persistedCoverUrl);
      const explicitlySkippedCover = Boolean(
        data.skipAutoCover || data.coverSource === null
      );
      newEdition = {
        id: editionId,
        workId,
        ownerId: ctx.userId,
        isbn13: normalizedIsbn,
        title: cleanTitle,
        subtitle: cleanSubtitle,
        publisher: cleanPublisher,
        language: data.language,
        format: data.format,
        pages: data.pages,
        durationSeconds: data.durationMinutes
          ? data.durationMinutes * 60
          : undefined,
        heightMm: dims.heightMm,
        thicknessMm: dims.thicknessMm,
        coverUrl: persistedCoverUrl,
        coverSource: inferredCoverSource,
        coverLocked: hasExplicitCover,
        coverSelectedAt: hasExplicitCover ? nowIso : undefined,
        contributors,
        source: "manual",
        createdAt: nowIso,
      };
      // Capa (se não dispensada nem escolhida pelo usuário), páginas e cores da lombada são resolvidas no cadastro.
      await enrichEditionCoverMetadata(newEdition, cleanAuthor, {
        skipCoverLookup: Boolean(hasExplicitCover || explicitlySkippedCover),
      });
      savedEdition = newEdition;
    }

    if (data.addToWishlistOnly) {
      const wishId = `wish-${crypto.randomUUID()}`;
      const newWishlist: WishlistItem = {
        id: wishId,
        userId: ctx.userId,
        workId,
        editionId,
        priority: data.priority ?? 3,
        targetPrice: data.targetPrice,
        currency: ctx.profile.defaultCurrency,
        whereToBuy: cleanStore,
        notes: cleanNotes,
        status: "wanted",
        createdAt: nowIso,
      };

      const undo = buildUndoSnapshotRecord(
        ctx.userId,
        `Cadastro de "${cleanTitle}"`,
        {
          kind: "add_book",
          createdWorkId: newWork?.id,
          createdEditionId: newEdition?.id,
          createdWishlistId: wishId,
        }
      );

      await ctx.repo.batchCreateCatalogEntry({
        newWork,
        newEdition,
        upsertCoverFile,
        newWishlist,
        undo,
      });

      evictLegacyMemoryUser(ctx.userId);
      revalidatePath("/", "layout");
      return { ok: true, workId, editionId, wishlistItemId: wishId };
    }

    const shelfKind = inferShelfKindFromFormat(data.format);
    const targetShelf = shelves.find((s) => s.kind === shelfKind) ?? shelves[0];

    if (!targetShelf) {
      return { ok: false, error: "Estante de destino não encontrada." };
    }

    const itemId = `item-${crypto.randomUUID()}`;
    const newItem: LibraryItem = {
      id: itemId,
      userId: ctx.userId,
      editionId,
      shelfId: targetShelf.id,
      shelfPosition: items.filter((i) => i.shelfId === targetShelf.id).length,
      status: data.ownershipStatus,
      acquiredOn:
        data.acquiredOn ?? formatDateInTimezone(nowIso, ctx.profile.timezone),
      pricePaid: data.pricePaid,
      currency: ctx.profile.defaultCurrency,
      store: cleanStore,
      condition: data.condition,
      notes: cleanNotes,
      createdAt: nowIso,
    };

    let newReading: Reading | undefined;
    if (data.startReadingImmediately) {
      const check = canStartActiveReading(
        workId,
        readings,
        ctx.profile.maxSimultaneousReadings
      );
      if (check.allowed) {
        const unit =
          data.format === "audiobook"
            ? "seconds"
            : data.pages
              ? "pages"
              : "percent";
        const total =
          unit === "seconds"
            ? data.durationMinutes
              ? data.durationMinutes * 60
              : undefined
            : unit === "pages"
              ? data.pages
              : 100;
        newReading = {
          id: `read-${crypto.randomUUID()}`,
          userId: ctx.userId,
          workId,
          editionId,
          libraryItemId: itemId,
          format: data.format,
          status: "reading",
          startedOn: formatDateInTimezone(nowIso, ctx.profile.timezone),
          progressUnit: unit,
          progressValue: 0,
          progressTotal: total,
          countsForGoals: true,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
      }
    }

    const undo = buildUndoSnapshotRecord(
      ctx.userId,
      `Cadastro de "${cleanTitle}"`,
      {
        kind: "add_book",
        createdWorkId: newWork?.id,
        createdEditionId: newEdition?.id,
        createdItemId: itemId,
        createdReadingId: newReading?.id,
      }
    );

    await ctx.repo.batchCreateCatalogEntry({
      newWork,
      newEdition,
      upsertCoverFile,
      newItem: {
        item: newItem,
        cover: {
          coverUrl: savedEdition?.coverUrl ?? null,
          coverSource: savedEdition?.coverSource ?? null,
          coverLocked: Boolean(savedEdition?.coverLocked),
          coverSelectedAt: savedEdition?.coverSelectedAt ?? null,
          spineColor: savedEdition?.coverColor ?? null,
          spineAccent: savedEdition?.coverAccentColor ?? null,
        },
      },
      newReading,
      undo,
    });

    evictLegacyMemoryUser(ctx.userId);
    revalidatePath("/", "layout");
    return {
      ok: true,
      workId,
      editionId,
      itemId,
      coverUrl: savedEdition?.coverUrl,
      pages: savedEdition?.pages,
      coverColor: savedEdition?.coverColor,
      coverAccentColor: savedEdition?.coverAccentColor,
    };
  });
}

export async function updateBookMetadataAction(
  rawInput: unknown
): Promise<{ ok: true } | { ok: false; error: string }> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = updateBookMetadataSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Dados inválidos.",
    };
  }

  const data = parsed.data;
  const [work, editions, itemsResult, shelves, readings] = await Promise.all([
    ctx.repo.getWorkById(data.workId),
    ctx.repo.getEditions(),
    ctx.repo.getLibraryItemsWithCoverOverrides(),
    ctx.repo.getShelves(),
    ctx.repo.getReadings(),
  ]);

  const rawEdition = editions.find((e) => e.id === data.editionId);
  if (!work || !rawEdition || rawEdition.workId !== work.id) {
    return { ok: false, error: "Livro não encontrado no seu acervo." };
  }

  const coverOverride = itemsResult.coverByEditionId.get(rawEdition.id);
  const currentEdition: Edition = coverOverride
    ? {
        ...rawEdition,
        coverUrl: coverOverride.coverUrl ?? rawEdition.coverUrl,
        coverSource: coverOverride.coverSource ?? rawEdition.coverSource,
        coverLocked:
          coverOverride.coverLocked || Boolean(rawEdition.coverLocked),
        coverSelectedAt:
          coverOverride.coverSelectedAt ?? rawEdition.coverSelectedAt,
        coverColor: coverOverride.spineColor ?? rawEdition.coverColor,
        coverAccentColor:
          coverOverride.spineAccent ?? rawEdition.coverAccentColor,
      }
    : rawEdition;

  let nextIsbn13: string | undefined = currentEdition.isbn13;
  if (data.isbn !== undefined) {
    const trimmedIsbn = data.isbn.trim();
    if (trimmedIsbn.length === 0) {
      nextIsbn13 = undefined;
    } else {
      const checked = normalizeToIsbn13(trimmedIsbn);
      if (!checked) {
        return { ok: false, error: ptBR.validation.invalidIsbn };
      }
      nextIsbn13 = checked;
    }
  }

  let nextCoverUrl: string | undefined = currentEdition.coverUrl;
  if (data.coverUrl !== undefined) {
    if (data.coverUrl === "") {
      nextCoverUrl = undefined;
    } else {
      const safeCover = sanitizeCoverInput(data.coverUrl);
      if (!safeCover) {
        return {
          ok: false,
          error:
            "A imagem de capa é inválida. Use WebP, JPEG ou PNG de até 100 KB, ou remova a capa.",
        };
      }
      nextCoverUrl = safeCover;
    }
  }

  const previousWork: Work = {
    ...work,
    contributors: work.contributors.slice(),
  };
  const previousEdition: Edition = {
    ...currentEdition,
    contributors: currentEdition.contributors.slice(),
  };

  const cleanTitle = sanitizePlainText(data.title, 300);
  const cleanAuthor = sanitizePlainText(data.primaryAuthor, 200);
  const nextContributors: Contributor[] = [
    { name: cleanAuthor, role: "author" },
    ...work.contributors.filter((c) => c.role !== "author"),
  ];

  const updatedWork: Work = {
    ...work,
    title: cleanTitle,
    primaryGenre: data.primaryGenre
      ? sanitizePlainText(data.primaryGenre, 100)
      : undefined,
    description: data.description
      ? sanitizePlainText(data.description, 4000)
      : undefined,
    contributors: nextContributors,
    fingerprint: computeWorkFingerprint(
      cleanTitle,
      cleanAuthor,
      currentEdition.language
    ),
  };

  const dims = estimateBookDimensions(data.format, data.pages);
  const coverChanged = nextCoverUrl !== currentEdition.coverUrl;

  const updatedEdition: Edition = {
    ...currentEdition,
    isbn13: nextIsbn13,
    isbn10: nextIsbn13 ? currentEdition.isbn10 : undefined,
    title: cleanTitle,
    publisher: data.publisher
      ? sanitizePlainText(data.publisher, 200)
      : undefined,
    format: data.format,
    pages: data.pages,
    durationSeconds: data.durationMinutes
      ? data.durationMinutes * 60
      : currentEdition.durationSeconds,
    heightMm: dims.heightMm,
    thicknessMm: dims.thicknessMm,
    contributors: nextContributors,
  };

  let metadataUpsertCoverFile: CoverFileUpsertInput | undefined;
  let metadataDeleteCoverFileEditionId: string | undefined;

  if (coverChanged) {
    const rawForPalette = nextCoverUrl;
    let persistedCoverUrl = nextCoverUrl;
    const nowCoverIso = new Date().toISOString();
    if (nextCoverUrl?.startsWith("data:")) {
      const prepared = await prepareCoverFileFromDataUrl({
        userId: ctx.userId,
        editionId: updatedEdition.id,
        dataUrl: nextCoverUrl,
        nowIso: nowCoverIso,
      });
      if (!prepared.ok) {
        return { ok: false, error: prepared.error };
      }
      const quota = await checkCoverStorageQuotaForUser({
        repo: ctx.repo,
        editionId: updatedEdition.id,
        incomingBytes: prepared.file.byteSize,
      });
      if (!quota.ok) {
        return { ok: false, error: quota.error };
      }
      persistedCoverUrl = prepared.routeUrl;
      metadataUpsertCoverFile = prepared.file;
    } else {
      // Troca para capa externa ou remoção ("sem capa"): apaga eventual arquivo antigo em cover_files no mesmo batch
      metadataDeleteCoverFileEditionId = updatedEdition.id;
    }

    updatedEdition.coverUrl = persistedCoverUrl;
    updatedEdition.coverSource = !persistedCoverUrl
      ? null
      : inferCoverSourceFromUrl(persistedCoverUrl, data.coverSource);
    updatedEdition.coverLocked = true;
    updatedEdition.coverSelectedAt = nowCoverIso;

    if (rawForPalette) {
      const palette = await extractSpinePaletteFromCover(
        rawForPalette,
        AbortSignal.timeout(4000)
      );
      if (palette) {
        updatedEdition.coverColor = clampPaperHsl(palette.spineColor);
        updatedEdition.coverAccentColor = clampPaperHsl(palette.spineAccent);
      }
    } else {
      const seed =
        updatedEdition.isbn13 ?? updatedEdition.workId ?? updatedEdition.id;
      updatedEdition.coverColor = clampPaperHsl(coverColor(seed));
      updatedEdition.coverAccentColor = deriveSpineAccentHex(
        updatedEdition.coverColor,
        seed
      );
    }
  }

  const nowIso = new Date().toISOString();
  const previousReadings: Reading[] = [];
  const updatedReadings: Reading[] = [];
  if (typeof data.pages === "number" && data.pages > 0) {
    for (const reading of readings) {
      if (
        reading.editionId === updatedEdition.id &&
        reading.progressUnit === "pages" &&
        (reading.status === "reading" || reading.status === "paused")
      ) {
        previousReadings.push({
          ...reading,
          dailyLogs: reading.dailyLogs ? reading.dailyLogs.slice() : undefined,
        });
        updatedReadings.push({
          ...reading,
          progressTotal: data.pages,
          progressValue:
            reading.progressValue > data.pages
              ? data.pages
              : reading.progressValue,
          updatedAt: nowIso,
        });
      }
    }
  }

  let previousItem: LibraryItem | undefined;
  let updatedItem: LibraryItem | undefined;
  if (data.itemId) {
    const existingItem = itemsResult.items.find(
      (it) => it.id === data.itemId && it.editionId === updatedEdition.id
    );
    if (existingItem) {
      previousItem = { ...existingItem };
      const targetKind = inferShelfKindFromFormat(data.format);
      const targetShelf = shelves.find((s) => s.kind === targetKind);
      updatedItem = {
        ...existingItem,
        shelfId: targetShelf ? targetShelf.id : existingItem.shelfId,
        acquiredOn: data.acquiredOn || undefined,
        pricePaid: data.pricePaid,
        store: data.store ? sanitizePlainText(data.store, 160) : undefined,
        notes: data.notes ? sanitizePlainText(data.notes, 2000) : undefined,
      };
    }
  }

  const affectedEditionItemIds = itemsResult.items
    .filter((it) => it.editionId === updatedEdition.id)
    .map((it) => it.id);

  const undo = buildUndoSnapshotRecord(
    ctx.userId,
    `Edição de "${work.title}"`,
    {
      kind: "update_book_metadata",
      previousWork,
      previousEdition,
      previousItem,
      previousItemCover: coverOverride,
      previousReadings,
    }
  );

  await ctx.repo.batchUpdateBookMetadata({
    work: updatedWork,
    edition: updatedEdition,
    coverChanged,
    upsertCoverFile: metadataUpsertCoverFile,
    deleteCoverFileEditionId: metadataDeleteCoverFileEditionId,
    item: updatedItem,
    affectedEditionItemIds,
    updatedReadings,
    undo,
  });

  evictLegacyMemoryUser(ctx.userId);
  revalidatePath("/", "layout");
  return { ok: true };
}

/**
 * Atualiza a capa escolhida pelo usuário ("Trocar capa", "Restaurar automática" ou "Buscar capas").
 * - `sourceAction === "backfill"`: NUNCA sobrescreve uma edição com `coverLocked === true`.
 * - `sourceAction === "manual"`: trava a capa (`coverLocked = true`) e armazena uploads em pasta privada do dono.
 * - `sourceAction === "unlock"`: destrava `coverLocked = false` para permitir nova busca automática.
 */
export async function updateEditionCoverAction(rawInput: unknown): Promise<
  | {
      ok: true;
      coverUrl: string | null;
      coverSource: BookCoverSource | null;
      coverLocked: boolean;
      coverSelectedAt: string | null;
      spineColor: string;
      spineAccent: string;
    }
  | { ok: false; error: string }
> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = updateEditionCoverSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Dados da capa inválidos.",
    };
  }

  const data = parsed.data;
  const loadMergedEditions = async () => {
    const [rawEditions, itemsRes] = await Promise.all([
      ctx.repo.getEditions(),
      ctx.repo.getLibraryItemsWithCoverOverrides(),
    ]);
    const editions = rawEditions.map((ed) => {
      const ov = itemsRes.coverByEditionId.get(ed.id);
      if (!ov) return ed;
      return {
        ...ed,
        coverUrl: ov.coverUrl ?? ed.coverUrl,
        coverSource: ov.coverSource ?? ed.coverSource,
        coverLocked: ov.coverLocked || Boolean(ed.coverLocked),
        coverSelectedAt: ov.coverSelectedAt ?? ed.coverSelectedAt,
        coverColor: ov.spineColor ?? ed.coverColor,
        coverAccentColor: ov.spineAccent ?? ed.coverAccentColor,
      };
    });
    return {
      editions,
      items: itemsRes.items,
      coverByEditionId: itemsRes.coverByEditionId,
    };
  };

  const initial = await loadMergedEditions();
  const edition = initial.editions.find((e) => e.id === data.editionId);
  if (!edition) {
    return { ok: false, error: "Edição não encontrada no seu acervo." };
  }
  if (edition.ownerId && edition.ownerId !== ctx.userId) {
    return { ok: false, error: "Sem permissão para alterar esta edição." };
  }

  if (data.sourceAction === "backfill") {
    const hasUploadedCoverFile = await ctx.repo.hasCoverFileForEdition(
      edition.id
    );
    if (!canAutoUpdateEditionCover(edition) || hasUploadedCoverFile) {
      return {
        ok: false,
        error:
          "Esta capa está travada pela sua escolha manual. Use 'Restaurar automática' para destravar.",
      };
    }
  }

  if (data.sourceAction === "unlock") {
    const previousEdition: Edition = {
      ...edition,
      contributors: edition.contributors.slice(),
    };
    const affectedItems = initial.items.filter(
      (it) => it.editionId === edition.id
    );
    const previousItemCovers = affectedItems.map((it) => {
      const ov = initial.coverByEditionId.get(it.editionId);
      return {
        itemId: it.id,
        coverUrl: ov?.coverUrl ?? null,
        coverSource: ov?.coverSource ?? null,
        coverLocked: Boolean(ov?.coverLocked),
        coverSelectedAt: ov?.coverSelectedAt ?? null,
        spineColor: ov?.spineColor ?? null,
        spineAccent: ov?.spineAccent ?? null,
      };
    });

    const updatedEdition: Edition = {
      ...edition,
      coverLocked: false,
      coverSelectedAt: undefined,
    };
    // Restaurar automática sempre remove eventual arquivo privado em cover_files para liberar busca automática sem órfãos
    const unlockDeleteCoverFileIds: string[] = [edition.id];
    if (data.coverUrl === null) {
      updatedEdition.coverUrl = undefined;
      updatedEdition.coverSource = null;
    }
    const seed =
      updatedEdition.isbn13 ?? updatedEdition.workId ?? updatedEdition.id;
    const spineColor =
      updatedEdition.coverColor ?? clampPaperHsl(coverColor(seed));
    const spineAccent =
      updatedEdition.coverAccentColor ?? deriveSpineAccentHex(spineColor, seed);
    updatedEdition.coverColor = spineColor;
    updatedEdition.coverAccentColor = spineAccent;

    const undo = buildUndoSnapshotRecord(
      ctx.userId,
      `Destravar capa automática de "${edition.title}"`,
      {
        kind: "update_edition_cover",
        previousEditions: [previousEdition],
        previousItemCovers,
      }
    );

    await ctx.repo.batchUpdateEditionCovers({
      editions: [updatedEdition],
      itemCoverUpdates: affectedItems.map((it) => ({
        itemId: it.id,
        coverUrl: updatedEdition.coverUrl ?? null,
        coverSource: updatedEdition.coverSource ?? null,
        coverLocked: false,
        coverSelectedAt: null,
        spineColor,
        spineAccent,
      })),
      deleteCoverFileEditionIds: unlockDeleteCoverFileIds,
      undo,
    });

    evictLegacyMemoryUser(ctx.userId);
    revalidatePath("/", "layout");
    return {
      ok: true,
      coverUrl: updatedEdition.coverUrl ?? null,
      coverSource: updatedEdition.coverSource ?? null,
      coverLocked: false,
      coverSelectedAt: null,
      spineColor,
      spineAccent,
    };
  }

  let validatedInput: string | undefined;
  let persistedCoverUrl: string | undefined;
  let resolvedSource: BookCoverSource | null = null;
  let coverUpsertFile: CoverFileUpsertInput | undefined;
  const coverDeleteEditionIds: string[] = [];

  if (data.coverUrl && data.coverUrl.trim().length > 0) {
    const validated = sanitizeCoverInput(data.coverUrl);
    if (!validated) {
      return {
        ok: false,
        error:
          "A imagem de capa informada é inválida. Use uma edição válida ou envie WebP, JPEG ou PNG de até 100 KB.",
      };
    }
    if (!validated.startsWith("/api/covers/file/")) {
      const sharpCheck = await validateChosenCoverWithSharp(validated);
      if (!sharpCheck.ok) {
        return {
          ok: false,
          error:
            sharpCheck.error ??
            "A capa escolhida possui dimensão inválida. Escolha outra candidata ou cole um link válido.",
        };
      }
    }
    validatedInput = validated;
    persistedCoverUrl = validated;
    if (validated.startsWith("data:")) {
      const prepared = await prepareCoverFileFromDataUrl({
        userId: ctx.userId,
        editionId: edition.id,
        dataUrl: validated,
      });
      if (!prepared.ok) {
        return { ok: false, error: prepared.error };
      }
      const quota = await checkCoverStorageQuotaForUser({
        repo: ctx.repo,
        editionId: edition.id,
        incomingBytes: prepared.file.byteSize,
      });
      if (!quota.ok) {
        return { ok: false, error: quota.error };
      }
      persistedCoverUrl = prepared.routeUrl;
      coverUpsertFile = prepared.file;
    } else if (!validated.startsWith("/api/covers/file/")) {
      // Troca para capa externa da busca: remove eventual arquivo antigo em cover_files no mesmo batch
      coverDeleteEditionIds.push(edition.id);
    }
    resolvedSource = inferCoverSourceFromUrl(
      persistedCoverUrl,
      data.coverSource
    );
  } else {
    // Troca explícita para "sem capa": remove eventual arquivo antigo em cover_files no mesmo batch
    coverDeleteEditionIds.push(edition.id);
  }

  // Revalida trava de capa no D1 após operações assíncronas (sharp/rede) para impedir corrida entre abas
  if (data.sourceAction === "backfill") {
    const [freshCheck, freshHasCoverFile] = await Promise.all([
      loadMergedEditions(),
      ctx.repo.hasCoverFileForEdition(edition.id),
    ]);
    const freshEdition = freshCheck.editions.find((e) => e.id === edition.id);
    if (
      !freshEdition ||
      !canAutoUpdateEditionCover(freshEdition) ||
      freshHasCoverFile
    ) {
      return {
        ok: false,
        error:
          "Esta capa foi travada manualmente em outra aba durante a busca automática.",
      };
    }
  }

  const seed = edition.isbn13 ?? edition.workId ?? edition.id;
  let spineColor = edition.coverColor;
  let spineAccent = edition.coverAccentColor;

  if (validatedInput && !validatedInput.startsWith("/api/covers/file/")) {
    const palette = await extractSpinePaletteFromCover(
      validatedInput,
      AbortSignal.timeout(4500)
    );
    if (palette) {
      spineColor = clampPaperHsl(palette.spineColor);
      spineAccent = clampPaperHsl(palette.spineAccent);
    }
  }

  // Segunda revalidação no D1 imediatamente antes da escrita atômica
  const latest = await loadMergedEditions();
  const latestEdition = latest.editions.find((e) => e.id === edition.id);
  if (!latestEdition) {
    return { ok: false, error: "Edição não encontrada no seu acervo." };
  }
  if (data.sourceAction === "backfill") {
    const latestHasCoverFile = await ctx.repo.hasCoverFileForEdition(
      edition.id
    );
    if (!canAutoUpdateEditionCover(latestEdition) || latestHasCoverFile) {
      return {
        ok: false,
        error:
          "Esta capa foi travada manualmente em outra aba durante a busca automática.",
      };
    }
  }

  const nowIso = coverUpsertFile?.updatedAt ?? new Date().toISOString();
  // Escolha manual (upload, link, capa externa ou "sem capa") sempre trava `coverLocked = true`
  const shouldLock = data.sourceAction === "manual";

  if (!spineColor || !persistedCoverUrl) {
    spineColor = clampPaperHsl(coverColor(seed));
  }
  if (!spineAccent || !persistedCoverUrl) {
    spineAccent = deriveSpineAccentHex(spineColor, seed);
  }

  const previousEditions: Edition[] = [
    { ...latestEdition, contributors: latestEdition.contributors.slice() },
  ];

  const updatedPrimary: Edition = {
    ...latestEdition,
    coverUrl: persistedCoverUrl,
    coverSource: resolvedSource,
    coverLocked: shouldLock,
    coverSelectedAt: shouldLock ? nowIso : undefined,
    pages:
      data.pageCount &&
      data.pageCount > 0 &&
      (!latestEdition.pages || latestEdition.pages <= 0)
        ? data.pageCount
        : latestEdition.pages,
    coverColor: spineColor,
    coverAccentColor: spineAccent,
  };

  const updatedEditions: Edition[] = [updatedPrimary];
  const touchedEditionIds = new Set<string>([updatedPrimary.id]);

  // Mantém consistência apenas em edições irmãs da mesma obra sem capa e não travadas
  if (persistedCoverUrl) {
    for (const sibling of latest.editions) {
      if (
        sibling.id !== latestEdition.id &&
        sibling.workId === latestEdition.workId &&
        !sibling.coverLocked &&
        !sibling.coverUrl?.trim()
      ) {
        previousEditions.push({
          ...sibling,
          contributors: sibling.contributors.slice(),
        });
        updatedEditions.push({
          ...sibling,
          coverUrl: persistedCoverUrl,
          coverSource: resolvedSource,
          coverColor: spineColor,
          coverAccentColor: spineAccent,
        });
        touchedEditionIds.add(sibling.id);
      }
    }
  }

  const updatedByEdId = new Map(updatedEditions.map((e) => [e.id, e]));
  const affectedItems = latest.items.filter((it) =>
    touchedEditionIds.has(it.editionId)
  );
  const previousItemCovers = affectedItems.map((it) => {
    const ov = latest.coverByEditionId.get(it.editionId);
    return {
      itemId: it.id,
      coverUrl: ov?.coverUrl ?? null,
      coverSource: ov?.coverSource ?? null,
      coverLocked: Boolean(ov?.coverLocked),
      coverSelectedAt: ov?.coverSelectedAt ?? null,
      spineColor: ov?.spineColor ?? null,
      spineAccent: ov?.spineAccent ?? null,
    };
  });

  const itemCoverUpdates = affectedItems.map((it) => {
    const ed = updatedByEdId.get(it.editionId)!;
    return {
      itemId: it.id,
      coverUrl: ed.coverUrl ?? null,
      coverSource: ed.coverSource ?? null,
      coverLocked: Boolean(ed.coverLocked),
      coverSelectedAt: ed.coverSelectedAt ?? null,
      spineColor: ed.coverColor ?? null,
      spineAccent: ed.coverAccentColor ?? null,
    };
  });

  const undo = buildUndoSnapshotRecord(
    ctx.userId,
    `Troca de capa de "${latestEdition.title}"`,
    {
      kind: "update_edition_cover",
      previousEditions,
      previousItemCovers,
    }
  );

  await ctx.repo.batchUpdateEditionCovers({
    editions: updatedEditions,
    itemCoverUpdates,
    upsertCoverFile: coverUpsertFile,
    deleteCoverFileEditionIds: coverDeleteEditionIds,
    undo,
  });

  evictLegacyMemoryUser(ctx.userId);
  revalidatePath("/", "layout");
  return {
    ok: true,
    coverUrl: persistedCoverUrl ?? null,
    coverSource: resolvedSource,
    coverLocked: Boolean(updatedPrimary.coverLocked),
    coverSelectedAt: updatedPrimary.coverSelectedAt ?? null,
    spineColor,
    spineAccent,
  };
}
