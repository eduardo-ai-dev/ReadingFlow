"use server";

import { revalidatePath } from "next/cache";
import { DEMO_READONLY_ERROR } from "@/lib/auth-demo";
import { requireAuthenticatedRequestContext } from "@/server/db/request-context";
import { buildUndoSnapshotRecord } from "@/server/db/undo-manager";
import { evictLegacyMemoryUser } from "@/server/store/memory-repository";
import { deleteUploadedCoversForEdition } from "@/server/store/uploaded-covers";
import {
  removeLibraryItemSchema,
  reorderShelfBooksSchema,
  updateBookSpineColorSchema,
  updateItemOwnershipSchema,
  updateShelfSortSchema,
} from "@/features/shelves/schema";
import {
  clampPaperHsl,
  deriveSpineAccentHex,
} from "@/features/catalog/spine-color-rules";

export async function updateShelfSortModeAction(
  rawInput: unknown
): Promise<{ ok: true } | { ok: false; error: string }> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = updateShelfSortSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: "Ordenação inválida." };
  }

  const shelves = await ctx.repo.getShelves();
  const shelf = shelves.find((s) => s.id === parsed.data.shelfId);
  if (!shelf) {
    return { ok: false, error: "Estante não encontrada." };
  }

  await ctx.repo.updateShelfSortMode(shelf.id, parsed.data.sortMode);
  evictLegacyMemoryUser(ctx.userId);
  revalidatePath("/estantes");
  return { ok: true };
}

export async function removeLibraryItemAction(
  rawInput: unknown
): Promise<
  { ok: true; undoId: string; undoLabel: string } | { ok: false; error: string }
> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = removeLibraryItemSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: "Exemplar inválido." };
  }

  const [itemsResult, editions, readings, wishlist] = await Promise.all([
    ctx.repo.getLibraryItemsWithCoverOverrides(),
    ctx.repo.getEditions(),
    ctx.repo.getReadings(),
    ctx.repo.getWishlist(),
  ]);

  const item = itemsResult.items.find((it) => it.id === parsed.data.itemId);
  if (!item) {
    return { ok: false, error: "Exemplar não encontrado." };
  }

  const edition = editions.find((e) => e.id === item.editionId);
  const undoLabel = edition
    ? `Livro "${edition.title}" removido da estante`
    : "Livro removido da estante";

  const affectedReadingIds = readings
    .filter((r) => r.libraryItemId === item.id)
    .map((r) => r.id);

  const undo = buildUndoSnapshotRecord(ctx.userId, undoLabel, {
    kind: "remove_library_item",
    item,
    cover: itemsResult.coverByEditionId.get(item.editionId),
    affectedReadingIds,
  });

  await ctx.repo.batchRemoveLibraryItem({
    itemId: item.id,
    affectedReadingIds,
    undo,
  });

  const stillReferenced =
    itemsResult.items.some(
      (it) => it.id !== item.id && it.editionId === item.editionId
    ) ||
    wishlist.some(
      (w) => w.editionId === item.editionId && w.status === "wanted"
    );
  if (!stillReferenced) {
    deleteUploadedCoversForEdition(ctx.userId, item.editionId);
  }

  evictLegacyMemoryUser(ctx.userId);
  revalidatePath("/", "layout");
  return { ok: true, undoId: undo.id, undoLabel };
}

export async function updateItemOwnershipAction(
  rawInput: unknown
): Promise<{ ok: true } | { ok: false; error: string }> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = updateItemOwnershipSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: "Situação de posse inválida." };
  }

  const items = await ctx.repo.getLibraryItems();
  const item = items.find((it) => it.id === parsed.data.itemId);
  if (!item) {
    return { ok: false, error: "Exemplar não encontrado." };
  }

  const undo = buildUndoSnapshotRecord(
    ctx.userId,
    "Alteração de situação do exemplar",
    {
      kind: "update_library_item",
      previousItem: item,
    }
  );

  await ctx.repo.batchUpdateLibraryItemStatus({
    itemId: item.id,
    status: parsed.data.status,
    undo,
  });

  evictLegacyMemoryUser(ctx.userId);
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function reorderShelfBooksAction(
  rawInput: unknown
): Promise<{ ok: true } | { ok: false; error: string }> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = reorderShelfBooksSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: "Ordem dos livros inválida." };
  }

  const items = await ctx.repo.getLibraryItems();
  const orderedIds = Array.from(new Set(parsed.data.itemIds));
  const itemsById = new Map(items.map((it) => [it.id, it]));
  const validOrderedItems = orderedIds
    .map((id) => itemsById.get(id))
    .filter((it): it is NonNullable<typeof it> => Boolean(it));

  if (validOrderedItems.length === 0) {
    return { ok: false, error: "Nenhum exemplar encontrado para reordenar." };
  }

  const reorderedSet = new Set(validOrderedItems.map((it) => it.id));
  let cursor = 0;
  const nextItems = items.map((it) => {
    if (!reorderedSet.has(it.id)) return it;
    const replacement = validOrderedItems[cursor++];
    return replacement ?? it;
  });

  // Atualiza shelfPosition em ordem global consistente para preservar ordenação manual e unificada
  const updates: Array<{ id: string; shelfPosition: number }> = [];
  for (let i = 0; i < nextItems.length; i++) {
    const it = nextItems[i]!;
    if (it.shelfPosition !== i) {
      updates.push({ id: it.id, shelfPosition: i });
    }
  }

  await ctx.repo.batchReorderShelfItems(updates);
  evictLegacyMemoryUser(ctx.userId);
  revalidatePath("/estante-3d");
  revalidatePath("/estantes");
  return { ok: true };
}

export async function updateBookSpineColorAction(
  rawInput: unknown
): Promise<
  | { ok: true; spineColor: string; spineAccent: string }
  | { ok: false; error: string }
> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = updateBookSpineColorSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: "Cor de lombada inválida." };
  }

  const [items, editions] = await Promise.all([
    ctx.repo.getLibraryItems(),
    ctx.repo.getEditions(),
  ]);

  const item = items.find((it) => it.id === parsed.data.itemId);
  if (!item) {
    return { ok: false, error: "Livro não encontrado no acervo." };
  }

  const edition = editions.find((ed) => ed.id === item.editionId);
  if (!edition) {
    return { ok: false, error: "Edição não encontrada." };
  }

  const clampedColor = clampPaperHsl(parsed.data.spineColor);
  const derivedAccent = deriveSpineAccentHex(clampedColor, edition.id);
  const matchingItemIds = items
    .filter((it) => it.editionId === edition.id)
    .map((it) => it.id);

  await ctx.repo.batchUpdateBookSpineColor({
    editionId: edition.id,
    itemIds: matchingItemIds,
    spineColor: clampedColor,
    spineAccent: derivedAccent,
  });

  evictLegacyMemoryUser(ctx.userId);
  revalidatePath("/estante-3d");
  revalidatePath("/estante-3d/arrumar");
  return { ok: true, spineColor: clampedColor, spineAccent: derivedAccent };
}
