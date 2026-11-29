import "server-only";
import { cache } from "react";
import {
  loadRequestEditions,
  loadRequestLibraryItemsWithCovers,
  loadRequestReadings,
  loadRequestReviews,
  loadRequestWorks,
  requireAuthenticatedRequestContext,
} from "@/server/db/request-context";
import { computeReadingPercent } from "@/features/reading/rules";
import {
  indexEditionsByWorkId,
  resolveWorkCoverEdition,
} from "@/features/catalog/cover-url";
import type { Edition, LibraryItem, Reading, Review, Work } from "@/lib/domain";

export interface EnrichedReadingEntry {
  reading: Reading;
  work: Work;
  edition?: Edition;
  review?: Review;
  percent: number;
  primaryAuthor: string;
  isReread: boolean;
}

function buildReadingsOverview(params: {
  works: Work[];
  editions: Edition[];
  items: LibraryItem[];
  readings: Reading[];
  reviews: Review[];
}) {
  const { works, editions, items, readings, reviews } = params;
  const worksById = new Map(works.map((w) => [w.id, w]));
  const editionsById = new Map(editions.map((e) => [e.id, e]));
  const editionsByWorkId = indexEditionsByWorkId(editions);
  const reviewsByWorkId = new Map(reviews.map((r) => [r.workId, r]));

  // Count finished chronological order per work to flag rereads
  const finishedByWork = new Map<string, string[]>();
  for (const r of [...readings].sort((a, b) =>
    (a.createdAt ?? "").localeCompare(b.createdAt ?? "")
  )) {
    if (r.status === "finished") {
      const list = finishedByWork.get(r.workId) ?? [];
      list.push(r.id);
      finishedByWork.set(r.workId, list);
    }
  }

  const enriched: EnrichedReadingEntry[] = [];
  for (const reading of [...readings].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt)
  )) {
    const work = worksById.get(reading.workId);
    if (!work) continue;
    const edition = resolveWorkCoverEdition({
      workId: work.id,
      preferredEditionId: reading.editionId,
      editions,
      editionsById,
      editionsByWorkId,
    });

    const percent = computeReadingPercent({
      progressUnit: reading.progressUnit,
      progressValue: reading.progressValue,
      progressTotal:
        reading.progressTotal ??
        (reading.progressUnit === "pages"
          ? edition?.pages
          : reading.progressUnit === "seconds"
            ? edition?.durationSeconds
            : 100),
    });

    const primaryAuthor =
      work.contributors.find((c) => c.role === "author")?.name ??
      "Autor desconhecido";

    const finishedList = finishedByWork.get(work.id) ?? [];
    const isReread =
      reading.status === "finished"
        ? finishedList.indexOf(reading.id) > 0
        : finishedList.length > 0;

    enriched.push({
      reading,
      work,
      edition,
      review: reviewsByWorkId.get(work.id),
      percent,
      primaryAuthor,
      isReread,
    });
  }

  const startedOrFinishedWorkIds = new Set(readings.map((r) => r.workId));
  const unreadOwnedWorks: Array<{
    work: Work;
    edition: Edition;
    itemId: string;
    primaryAuthor: string;
  }> = [];

  for (const item of items) {
    if (item.status !== "owned") continue;
    const edition = editionsById.get(item.editionId);
    if (!edition) continue;
    const work = worksById.get(edition.workId);
    if (!work || startedOrFinishedWorkIds.has(work.id)) continue;
    startedOrFinishedWorkIds.add(work.id);
    unreadOwnedWorks.push({
      work,
      edition,
      itemId: item.id,
      primaryAuthor:
        work.contributors.find((c) => c.role === "author")?.name ??
        "Autor desconhecido",
    });
  }

  return {
    active: enriched.filter((e) => e.reading.status === "reading"),
    paused: enriched.filter((e) => e.reading.status === "paused"),
    finished: enriched.filter((e) => e.reading.status === "finished"),
    abandoned: enriched.filter((e) => e.reading.status === "abandoned"),
    unreadOwnedWorks,
  };
}

const getRequestReadingsOverview = cache(async (userId: string) => {
  const [works, rawEditions, itemsRes, readings, reviews] = await Promise.all([
    loadRequestWorks(userId),
    loadRequestEditions(userId),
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

  return buildReadingsOverview({
    works,
    editions,
    items: itemsRes.items,
    readings,
    reviews,
  });
});

export async function getReadingsOverview(): Promise<{
  active: EnrichedReadingEntry[];
  paused: EnrichedReadingEntry[];
  finished: EnrichedReadingEntry[];
  abandoned: EnrichedReadingEntry[];
  unreadOwnedWorks: Array<{
    work: Work;
    edition: Edition;
    itemId: string;
    primaryAuthor: string;
  }>;
}> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    const ws = ctx.demoWorkspace;
    return buildReadingsOverview({
      works: ws.works,
      editions: ws.editions,
      items: ws.items,
      readings: ws.readings,
      reviews: ws.reviews,
    });
  }
  return getRequestReadingsOverview(ctx.userId);
}
