"use server";

import crypto from "node:crypto";
import { revalidatePath } from "next/cache";
import { DEMO_READONLY_ERROR } from "@/lib/auth-demo";
import { requireAuthenticatedRequestContext } from "@/server/db/request-context";
import { evictLegacyMemoryUser } from "@/server/store/memory-repository";
import {
  importCsvBatchSchema,
  restoreBackupSchema,
  rollbackImportSchema,
} from "@/features/portability/schema";
import {
  applyCsvImportBatch,
  restorePortableBackupJson,
  type PortableLibraryState,
} from "@/features/portability/rules";
import type { ImportJob } from "@/lib/domain";

function remapRestoredBackupIds(
  restored: PortableLibraryState,
  targetUserId: string
): PortableLibraryState {
  const workMap = new Map<string, string>();
  const editionMap = new Map<string, string>();
  const shelfMap = new Map<string, string>();
  const itemMap = new Map<string, string>();

  const works = restored.works.map((w) => {
    const nextId = `work-${crypto.randomUUID()}`;
    workMap.set(w.id, nextId);
    return { ...w, id: nextId, ownerId: targetUserId };
  });

  const shelves = restored.shelves.map((s) => {
    const nextId = `shelf-${crypto.randomUUID()}`;
    shelfMap.set(s.id, nextId);
    return { ...s, id: nextId, userId: targetUserId };
  });

  const editions = restored.editions
    .filter((e) => workMap.has(e.workId))
    .map((e) => {
      const nextId = `ed-${crypto.randomUUID()}`;
      editionMap.set(e.id, nextId);
      return {
        ...e,
        id: nextId,
        workId: workMap.get(e.workId)!,
        ownerId: targetUserId,
      };
    });

  const items = restored.items
    .filter((i) => editionMap.has(i.editionId) && shelfMap.has(i.shelfId))
    .map((i) => {
      const nextId = `item-${crypto.randomUUID()}`;
      itemMap.set(i.id, nextId);
      return {
        ...i,
        id: nextId,
        userId: targetUserId,
        editionId: editionMap.get(i.editionId)!,
        shelfId: shelfMap.get(i.shelfId)!,
      };
    });

  const readings = restored.readings
    .filter((r) => workMap.has(r.workId))
    .map((r) => ({
      ...r,
      id: `read-${crypto.randomUUID()}`,
      userId: targetUserId,
      workId: workMap.get(r.workId)!,
      editionId: r.editionId ? editionMap.get(r.editionId) : undefined,
      libraryItemId: r.libraryItemId ? itemMap.get(r.libraryItemId) : undefined,
    }));

  const reviews = restored.reviews
    .filter((rev) => workMap.has(rev.workId))
    .map((rev) => ({
      ...rev,
      id: `rev-${crypto.randomUUID()}`,
      userId: targetUserId,
      workId: workMap.get(rev.workId)!,
    }));

  const goals = restored.goals.map((g) => ({
    ...g,
    id: `goal-${crypto.randomUUID()}`,
    userId: targetUserId,
  }));

  const wishlist = restored.wishlist
    .filter((w) => workMap.has(w.workId))
    .map((w) => ({
      ...w,
      id: `wish-${crypto.randomUUID()}`,
      userId: targetUserId,
      workId: workMap.get(w.workId)!,
      editionId: w.editionId ? editionMap.get(w.editionId) : undefined,
      libraryItemId: w.libraryItemId ? itemMap.get(w.libraryItemId) : undefined,
    }));

  let userSettings = restored.userSettings;
  if (userSettings) {
    const layout = userSettings.shelfLayout;
    const remappedBookShelfMap: Record<string, string> = {};
    for (const [oldItemId, shelfKey] of Object.entries(layout.bookShelfMap)) {
      remappedBookShelfMap[itemMap.get(oldItemId) ?? oldItemId] = shelfKey;
    }
    const remappedCustomOrder: Record<string, string[]> = {};
    for (const [shelfKey, ids] of Object.entries(layout.customOrderByShelf)) {
      remappedCustomOrder[shelfKey] = ids.map((id) => itemMap.get(id) ?? id);
    }
    const remappedFeatured = layout.featuredCoverIds.map(
      (id) => itemMap.get(id) ?? id
    );
    const remappedColorOverrides: Record<string, string> = {};
    for (const [oldItemId, hex] of Object.entries(
      layout.bookColorOverrides ?? {}
    )) {
      remappedColorOverrides[itemMap.get(oldItemId) ?? oldItemId] = hex;
    }
    userSettings = {
      ...userSettings,
      userId: targetUserId,
      shelfLayout: {
        ...layout,
        bookShelfMap: remappedBookShelfMap,
        customOrderByShelf: remappedCustomOrder,
        featuredCoverIds: remappedFeatured,
        bookColorOverrides: remappedColorOverrides,
      },
    };
  }

  return {
    works,
    editions,
    shelves,
    items,
    readings,
    reviews,
    goals,
    wishlist,
    ...(userSettings ? { userSettings } : {}),
  };
}

export async function importCsvBatchAction(
  rawInput: unknown
): Promise<{ ok: true; job: ImportJob } | { ok: false; error: string }> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = importCsvBatchSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Arquivo CSV inválido.",
    };
  }

  const [works, editions, items, readings, reviews, goals, wishlist, shelves] =
    await Promise.all([
      ctx.repo.getWorks(),
      ctx.repo.getEditions(),
      ctx.repo.getLibraryItems(),
      ctx.repo.getReadings(),
      ctx.repo.getReviews(),
      ctx.repo.getGoals(),
      ctx.repo.getWishlist(),
      ctx.repo.getShelves(),
    ]);

  const batchId = `imp-${crypto.randomUUID().slice(0, 8)}`;
  const nowIso = new Date().toISOString();

  const { nextState, job } = applyCsvImportBatch({
    csvText: parsed.data.csvText,
    source: parsed.data.source,
    userId: ctx.userId,
    batchId,
    nowIso,
    state: {
      works,
      editions,
      items,
      readings,
      reviews,
      goals,
      wishlist,
      shelves,
    },
  });

  const createdWorkIdSet = new Set(job.createdWorkIds);
  const createdEditionIdSet = new Set(job.createdEditionIds);
  const createdItemIdSet = new Set(job.createdItemIds);
  const createdReadingIdSet = new Set(job.createdReadingIds);
  const createdReviewIdSet = new Set(job.createdReviewIds);

  await ctx.repo.batchApplyCsvImport({
    newWorks: nextState.works.filter((w) => createdWorkIdSet.has(w.id)),
    newEditions: nextState.editions.filter((e) =>
      createdEditionIdSet.has(e.id)
    ),
    newItems: nextState.items.filter((i) => createdItemIdSet.has(i.id)),
    newReadings: nextState.readings.filter((r) =>
      createdReadingIdSet.has(r.id)
    ),
    newReviews: nextState.reviews.filter((rev) =>
      createdReviewIdSet.has(rev.id)
    ),
    job,
  });

  evictLegacyMemoryUser(ctx.userId);
  revalidatePath("/", "layout");
  return { ok: true, job };
}

export async function rollbackImportBatchAction(
  rawInput: unknown
): Promise<{ ok: true } | { ok: false; error: string }> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = rollbackImportSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: "Lote de importação inválido." };
  }

  const jobs = await ctx.repo.getImportJobs();
  const job = jobs.find((j) => j.id === parsed.data.jobId);
  if (!job || job.status === "rolled_back") {
    return { ok: false, error: "Lote não encontrado ou já desfeito." };
  }

  await ctx.repo.batchRollbackImportJob(job);
  evictLegacyMemoryUser(ctx.userId);
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function restoreBackupJsonAction(
  rawInput: unknown
): Promise<{ ok: true; restoredWorks: number } | { ok: false; error: string }> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = restoreBackupSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Backup JSON inválido.",
    };
  }

  try {
    const parsedRestored = restorePortableBackupJson(
      parsed.data.rawJson,
      ctx.userId
    );
    const currentShelves =
      parsedRestored.shelves.length > 0
        ? parsedRestored.shelves
        : await ctx.repo.getShelves();

    const remapped = remapRestoredBackupIds(
      { ...parsedRestored, shelves: currentShelves },
      ctx.userId
    );

    await ctx.repo.batchRestoreBackup({
      works: remapped.works,
      editions: remapped.editions,
      shelves: remapped.shelves,
      items: remapped.items,
      readings: remapped.readings,
      reviews: remapped.reviews,
      goals: remapped.goals,
      wishlist: remapped.wishlist,
      userSettings: remapped.userSettings,
    });

    evictLegacyMemoryUser(ctx.userId);
    revalidatePath("/", "layout");
    return { ok: true, restoredWorks: remapped.works.length };
  } catch {
    return {
      ok: false,
      error:
        "Não foi possível ler o backup. Confira se o arquivo foi exportado pelo ReadingFlow (readingflow-backup-v1).",
    };
  }
}
