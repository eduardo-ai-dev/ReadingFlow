"use server";

import crypto from "node:crypto";
import { revalidatePath } from "next/cache";
import { DEMO_READONLY_ERROR } from "@/lib/auth-demo";
import { requireAuthenticatedRequestContext } from "@/server/db/request-context";
import {
  buildUndoSnapshotRecord,
  recordD1UndoSnapshot,
} from "@/server/db/undo-manager";
import { evictLegacyMemoryUser } from "@/server/store/memory-repository";
import {
  addWishlistItemSchema,
  dropWishlistSchema,
  purchaseWishlistSchema,
} from "@/features/wishlist/schema";
import { applyWishlistPurchase } from "@/features/wishlist/rules";
import {
  canStartActiveReading,
  startRereadRecord,
} from "@/features/reading/rules";
import {
  classifyBookDuplication,
  computeWorkFingerprint,
  estimateBookDimensions,
} from "@/features/catalog/rules";
import { normalizeToIsbn13 } from "@/lib/isbn";
import { ptBR } from "@/lib/i18n/pt-BR";
import { formatDateInTimezone } from "@/lib/dates";
import { sanitizePlainText } from "@/server/security/sanitize";
import type { Edition, WishlistItem, Work } from "@/lib/domain";

export async function addWishlistItemAction(
  rawInput: unknown
): Promise<{ ok: true; wishId: string } | { ok: false; error: string }> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = addWishlistItemSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Dados do desejo inválidos.",
    };
  }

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
  const cleanAuthor = sanitizePlainText(data.primaryAuthor, 200);
  const nowIso = new Date().toISOString();

  const [works, editions] = await Promise.all([
    ctx.repo.getWorks(),
    ctx.repo.getEditions(),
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
      fingerprint: computeWorkFingerprint(cleanTitle, cleanAuthor, "pt-BR"),
      source: "manual",
      createdAt: nowIso,
    };
  }

  let editionId: string;
  let newEdition: Edition | undefined;
  if (dup.kind === "exact") {
    editionId = dup.editionId;
  } else {
    const existingEd = editions.find((e) => e.workId === workId);
    if (existingEd) {
      editionId = existingEd.id;
    } else {
      editionId = `ed-${crypto.randomUUID()}`;
      const dims = estimateBookDimensions(data.format);
      newEdition = {
        id: editionId,
        workId,
        ownerId: ctx.userId,
        isbn13: normalizedIsbn,
        title: cleanTitle,
        language: "pt-BR",
        format: data.format,
        heightMm: dims.heightMm,
        thicknessMm: dims.thicknessMm,
        contributors: [{ name: cleanAuthor, role: "author" }],
        source: "manual",
        createdAt: nowIso,
      };
    }
  }

  const wishId = `wish-${crypto.randomUUID()}`;
  const newWishlist: WishlistItem = {
    id: wishId,
    userId: ctx.userId,
    workId,
    editionId,
    priority: data.priority,
    targetPrice: data.targetPrice,
    currency: ctx.profile.defaultCurrency,
    whereToBuy: data.whereToBuy
      ? sanitizePlainText(data.whereToBuy, 160)
      : undefined,
    notes: data.notes ? sanitizePlainText(data.notes, 1000) : undefined,
    status: "wanted",
    createdAt: nowIso,
  };

  const undo = buildUndoSnapshotRecord(
    ctx.userId,
    `Adição de "${cleanTitle}" aos desejos`,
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

  evictLegacyMemoryUser(ctx.userId);
  revalidatePath("/", "layout");
  return { ok: true, wishId };
}

export async function purchaseWishlistItemAction(
  rawInput: unknown
): Promise<{ ok: true; itemId: string } | { ok: false; error: string }> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = purchaseWishlistSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: "Dados da compra inválidos." };
  }

  const data = parsed.data;
  const [wishlist, works, editions, shelves, items] = await Promise.all([
    ctx.repo.getWishlist(),
    ctx.repo.getWorks(),
    ctx.repo.getEditions(),
    ctx.repo.getShelves(),
    ctx.repo.getLibraryItems(),
  ]);

  const wish = wishlist.find((w) => w.id === data.wishId);
  if (!wish || wish.status !== "wanted") {
    return {
      ok: false,
      error: "Item da lista de desejos inexistente ou já resolvido.",
    };
  }

  const work = works.find((w) => w.id === wish.workId);
  const nowIso = new Date().toISOString();
  let edition = wish.editionId
    ? editions.find((e) => e.id === wish.editionId)
    : editions.find((e) => e.workId === wish.workId);

  let newEdition: Edition | undefined;
  let updatedEditionFormat:
    { editionId: string; format: typeof data.format } | undefined;

  if (!edition) {
    const dims = estimateBookDimensions(data.format);
    newEdition = {
      id: `ed-${crypto.randomUUID()}`,
      workId: wish.workId,
      ownerId: ctx.userId,
      title: work?.title ?? "Exemplar adquirido",
      language: "pt-BR",
      format: data.format,
      heightMm: dims.heightMm,
      thicknessMm: dims.thicknessMm,
      contributors: work?.contributors ?? [],
      source: "manual",
      createdAt: nowIso,
    };
    edition = newEdition;
  } else if (edition.format !== data.format) {
    updatedEditionFormat = { editionId: edition.id, format: data.format };
  }

  const { updatedWish, createdItem } = applyWishlistPurchase({
    wish,
    editionId: edition.id,
    format: data.format,
    shelves,
    newItemId: `item-${crypto.randomUUID()}`,
    pricePaid: data.pricePaid,
    acquiredOn:
      data.acquiredOn ?? formatDateInTimezone(nowIso, ctx.profile.timezone),
    store: data.store ? sanitizePlainText(data.store, 160) : undefined,
    condition: data.condition,
    nowIso,
  });

  createdItem.shelfPosition = items.filter(
    (it) => it.shelfId === createdItem.shelfId
  ).length;

  const undo = buildUndoSnapshotRecord(
    ctx.userId,
    `Compra de "${work?.title ?? "livro"}" (Desejos -> Estante)`,
    {
      kind: "wishlist_purchase",
      previousWish: { ...wish },
      createdEditionId: newEdition?.id,
      createdItemId: createdItem.id,
    }
  );

  await ctx.repo.batchPurchaseWishlistItem({
    newEdition,
    updatedEditionFormat,
    updatedWish,
    createdItem,
    itemCover: {
      coverUrl: edition.coverUrl ?? null,
      coverSource: edition.coverSource ?? null,
      coverLocked: Boolean(edition.coverLocked),
      coverSelectedAt: edition.coverSelectedAt ?? null,
      spineColor: edition.coverColor ?? null,
      spineAccent: edition.coverAccentColor ?? null,
    },
    undo,
  });

  evictLegacyMemoryUser(ctx.userId);
  revalidatePath("/", "layout");
  return { ok: true, itemId: createdItem.id };
}

export async function dropWishlistItemAction(
  rawInput: unknown
): Promise<{ ok: true } | { ok: false; error: string }> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = dropWishlistSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: "Item inválido." };
  }

  const wishlist = await ctx.repo.getWishlist();
  const wish = wishlist.find((w) => w.id === parsed.data.wishId);
  if (!wish) {
    return { ok: false, error: "Item não encontrado." };
  }

  await recordD1UndoSnapshot(ctx.userId, "Arquivamento de desejo", {
    kind: "wishlist_update",
    previousWish: { ...wish },
  });

  await ctx.repo.updateWishlistItem(wish.id, {
    status: "dropped",
    resolvedAt: new Date().toISOString(),
  });

  evictLegacyMemoryUser(ctx.userId);
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function startReadingFromWishlistAction(
  rawInput: unknown
): Promise<
  { ok: true; workId: string; readingId: string } | { ok: false; error: string }
> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = dropWishlistSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: "Identificador de desejo inválido." };
  }

  const [wishlist, readings, works, editions, shelves, items] =
    await Promise.all([
      ctx.repo.getWishlist(),
      ctx.repo.getReadings(),
      ctx.repo.getWorks(),
      ctx.repo.getEditions(),
      ctx.repo.getShelves(),
      ctx.repo.getLibraryItems(),
    ]);

  const wish = wishlist.find((w) => w.id === parsed.data.wishId);
  if (!wish || wish.status !== "wanted") {
    return {
      ok: false,
      error: "Item da lista de desejos inexistente ou já resolvido.",
    };
  }

  const check = canStartActiveReading(
    wish.workId,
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

  const work = works.find((w) => w.id === wish.workId);
  const nowIso = new Date().toISOString();
  const acquiredOn = formatDateInTimezone(nowIso, ctx.profile.timezone);
  let edition = wish.editionId
    ? editions.find((e) => e.id === wish.editionId)
    : editions.find((e) => e.workId === wish.workId);

  const format = edition?.format ?? "paperback";
  let newEdition: Edition | undefined;
  if (!edition) {
    const dims = estimateBookDimensions(format);
    newEdition = {
      id: `ed-${crypto.randomUUID()}`,
      workId: wish.workId,
      ownerId: ctx.userId,
      title: work?.title ?? "Livro",
      language: "pt-BR",
      format,
      heightMm: dims.heightMm,
      thicknessMm: dims.thicknessMm,
      contributors: work?.contributors ?? [
        { name: "Autor desconhecido", role: "author" },
      ],
      source: "manual",
      createdAt: nowIso,
    };
    edition = newEdition;
  }

  const { updatedWish, createdItem } = applyWishlistPurchase({
    wish,
    editionId: edition.id,
    format,
    shelves,
    newItemId: `item-${crypto.randomUUID()}`,
    acquiredOn,
    nowIso,
  });
  createdItem.shelfPosition = items.filter(
    (it) => it.shelfId === createdItem.shelfId
  ).length;

  const progressUnit =
    format === "audiobook" ? "seconds" : edition.pages ? "pages" : "percent";
  const progressTotal =
    progressUnit === "seconds"
      ? edition.durationSeconds
      : progressUnit === "pages"
        ? edition.pages
        : 100;

  const reading = startRereadRecord({
    newId: `read-${crypto.randomUUID()}`,
    userId: ctx.userId,
    workId: wish.workId,
    editionId: edition.id,
    libraryItemId: createdItem.id,
    format,
    progressUnit,
    progressTotal,
    startedOn: acquiredOn,
    nowIso,
  });

  const undo = buildUndoSnapshotRecord(
    ctx.userId,
    `Início de leitura de "${work?.title ?? "livro"}" (Desejos -> Cabeceira)`,
    {
      kind: "wishlist_purchase",
      previousWish: { ...wish },
      createdEditionId: newEdition?.id,
      createdItemId: createdItem.id,
    }
  );

  await ctx.repo.batchPurchaseWishlistItem({
    newEdition,
    updatedWish,
    createdItem,
    itemCover: {
      coverUrl: edition.coverUrl ?? null,
      coverSource: edition.coverSource ?? null,
      coverLocked: Boolean(edition.coverLocked),
      coverSelectedAt: edition.coverSelectedAt ?? null,
      spineColor: edition.coverColor ?? null,
      spineAccent: edition.coverAccentColor ?? null,
    },
    newReading: reading,
    undo,
  });

  evictLegacyMemoryUser(ctx.userId);
  revalidatePath("/", "layout");
  return { ok: true, workId: wish.workId, readingId: reading.id };
}
