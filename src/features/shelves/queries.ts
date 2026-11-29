import "server-only";
import { cache } from "react";
import {
  loadRequestEditions,
  loadRequestLibraryItemsWithCovers,
  loadRequestReadings,
  loadRequestReviews,
  loadRequestShelves,
  loadRequestWorks,
  requireAuthenticatedRequestContext,
} from "@/server/db/request-context";
import {
  indexEditionsByWorkId,
  resolveWorkCoverEdition,
} from "@/features/catalog/cover-url";
import {
  filterAndSortShelfItems,
  type EnrichedShelfItem,
  type ShelfFilterParams,
} from "@/features/shelves/rules";
import type {
  Edition,
  LibraryItem,
  Reading,
  Review,
  Shelf,
  ShelfKind,
  Work,
} from "@/lib/domain";

function buildEnrichedItems(params: {
  works: Work[];
  editions: Edition[];
  shelves: Shelf[];
  items: LibraryItem[];
  readings: Reading[];
  reviews: Review[];
}): EnrichedShelfItem[] {
  const { works, editions, shelves, items, readings, reviews } = params;
  const editionsById = new Map(editions.map((e) => [e.id, e]));
  const editionsByWorkId = indexEditionsByWorkId(editions);
  const worksById = new Map(works.map((w) => [w.id, w]));
  const shelvesById = new Map(shelves.map((s) => [s.id, s]));
  const reviewsByWorkId = new Map(reviews.map((r) => [r.workId, r]));

  // Agrupa leituras por obra em O(M) em vez de filtrar+ordenar O(N*M) por livro
  const readingsByWorkId = new Map<string, Reading[]>();
  for (const r of readings) {
    const list = readingsByWorkId.get(r.workId);
    if (list) list.push(r);
    else readingsByWorkId.set(r.workId, [r]);
  }
  for (const list of readingsByWorkId.values()) {
    if (list.length > 1) {
      list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    }
  }

  const entries: EnrichedShelfItem[] = [];
  for (const item of items) {
    const rawEdition = editionsById.get(item.editionId);
    const shelf = shelvesById.get(item.shelfId);
    if (!rawEdition || !shelf) continue;
    const work = worksById.get(rawEdition.workId);
    if (!work) continue;
    const edition =
      resolveWorkCoverEdition({
        workId: work.id,
        preferredEditionId: rawEdition.id,
        editions,
        editionsById,
        editionsByWorkId,
      }) ?? rawEdition;

    const workReadings = readingsByWorkId.get(work.id) ?? [];
    const activeReading = workReadings.find(
      (r) => r.status === "reading" || r.status === "paused"
    );
    const latestReading = activeReading ?? workReadings[0];
    const effectiveReadingStatus = latestReading?.status ?? "not_started";
    const primaryAuthor =
      work.contributors.find((c) => c.role === "author")?.name ??
      edition.contributors.find((c) => c.role === "author")?.name ??
      "Autor desconhecido";

    entries.push({
      item,
      edition,
      work,
      shelf,
      latestReading,
      effectiveReadingStatus,
      review: reviewsByWorkId.get(work.id),
      primaryAuthor,
    });
  }

  return entries;
}

const getRequestEnrichedItems = cache(
  async (userId: string): Promise<EnrichedShelfItem[]> => {
    const [works, rawEditions, shelves, itemsRes, readings, reviews] =
      await Promise.all([
        loadRequestWorks(userId),
        loadRequestEditions(userId),
        loadRequestShelves(userId),
        loadRequestLibraryItemsWithCovers(userId),
        loadRequestReadings(userId),
        loadRequestReviews(userId),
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

    return buildEnrichedItems({
      works,
      editions,
      shelves,
      items: itemsRes.items,
      readings,
      reviews,
    });
  }
);

export async function getAllEnrichedItems(): Promise<EnrichedShelfItem[]> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    const ws = ctx.demoWorkspace;
    return buildEnrichedItems({
      works: ws.works,
      editions: ws.editions,
      shelves: ws.shelves,
      items: ws.items,
      readings: ws.readings,
      reviews: ws.reviews,
    });
  }
  return getRequestEnrichedItems(ctx.userId);
}

/**
 * Retorna apenas os `edition_id` que já possuem capa persistida em `cover_files`
 * (sem jamais ler a coluna `bytes` e com ZERO queries no modo Demo).
 */
export async function getStoredCoverFileEditionIds(): Promise<Set<string>> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return new Set<string>();
  }
  const ids = await ctx.repo.getCoverFileEditionIds();
  return new Set(ids);
}

export async function getShelvesOverview(
  activeKind: ShelfKind,
  filters: ShelfFilterParams
): Promise<{
  shelves: Shelf[];
  activeShelf: Shelf;
  items: EnrichedShelfItem[];
  countsByKind: Record<ShelfKind, number>;
  availableGenres: string[];
}> {
  const ctx = await requireAuthenticatedRequestContext();
  const [shelves, all] = await Promise.all([
    ctx.isDemo
      ? Promise.resolve(ctx.demoWorkspace.shelves)
      : loadRequestShelves(ctx.userId),
    getAllEnrichedItems(),
  ]);

  const countsByKind: Record<ShelfKind, number> = {
    physical: 0,
    digital: 0,
    audio: 0,
  };
  const genresSet = new Set<string>();

  for (const entry of all) {
    countsByKind[entry.shelf.kind] += 1;
    if (entry.work.primaryGenre) {
      genresSet.add(entry.work.primaryGenre);
    }
  }

  const activeShelf = shelves.find((s) => s.kind === activeKind) ?? shelves[0]!;
  const inActiveShelf = all.filter((e) => e.shelf.kind === activeKind);

  const effectiveSort = filters.sortMode ?? activeShelf.sortMode;
  const items = filterAndSortShelfItems(inActiveShelf, {
    ...filters,
    sortMode: effectiveSort,
  });

  return {
    shelves,
    activeShelf,
    items,
    countsByKind,
    availableGenres: [...genresSet].sort((a, b) => a.localeCompare(b, "pt-BR")),
  };
}
