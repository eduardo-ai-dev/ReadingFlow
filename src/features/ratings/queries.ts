import "server-only";
import { cache } from "react";
import {
  loadRequestEditions,
  loadRequestLibraryItemsWithCovers,
  loadRequestReviews,
  loadRequestWorks,
  requireAuthenticatedRequestContext,
} from "@/server/db/request-context";
import {
  buildAutomaticRanking,
  type RankedWorkEntry,
} from "@/features/ratings/rules";
import {
  indexEditionsByWorkId,
  resolveWorkCoverEdition,
} from "@/features/catalog/cover-url";
import type { Edition, Review, Work } from "@/lib/domain";

function buildRankingView(params: {
  works: Work[];
  editions: Edition[];
  reviews: Review[];
}) {
  const { works, editions, reviews } = params;
  const worksById = new Map(works.map((w) => [w.id, w]));
  const editionsByWorkId = indexEditionsByWorkId(editions);
  const ranked = buildAutomaticRanking(reviews, worksById);

  return ranked.map((entry) => {
    const ed = resolveWorkCoverEdition({
      workId: entry.work.id,
      editions,
      editionsByWorkId,
    });
    return {
      ...entry,
      primaryAuthor:
        entry.work.contributors.find((c) => c.role === "author")?.name ??
        "Autor desconhecido",
      coverUrl: ed?.coverUrl,
      spineColor: ed?.coverColor,
      spineAccent: ed?.coverAccentColor,
      seed: ed?.isbn13 ?? entry.work.id,
    };
  });
}

const getRequestAutomaticRankingView = cache(async (userId: string) => {
  const [works, rawEditions, itemsRes, reviews] = await Promise.all([
    loadRequestWorks(userId),
    loadRequestEditions(userId),
    loadRequestLibraryItemsWithCovers(userId),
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

  return buildRankingView({ works, editions, reviews });
});

export async function getAutomaticRankingView(): Promise<
  Array<
    RankedWorkEntry & {
      primaryAuthor: string;
      coverUrl?: string;
      spineColor?: string;
      spineAccent?: string;
      seed?: string;
    }
  >
> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    const ws = ctx.demoWorkspace;
    return buildRankingView({
      works: ws.works,
      editions: ws.editions,
      reviews: ws.reviews,
    });
  }
  return getRequestAutomaticRankingView(ctx.userId);
}
