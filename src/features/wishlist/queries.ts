import "server-only";
import { cache } from "react";
import {
  loadRequestEditions,
  loadRequestLibraryItems,
  loadRequestWishlist,
  loadRequestWorks,
  requireAuthenticatedRequestContext,
} from "@/server/db/request-context";
import { detectWishlistOwnershipOverlap } from "@/features/wishlist/rules";
import { resolveWorkCoverEdition } from "@/features/catalog/cover-url";
import type { Edition, LibraryItem, WishlistItem, Work } from "@/lib/domain";

export interface EnrichedWishEntry {
  wish: WishlistItem;
  work: Work;
  edition?: Edition;
  primaryAuthor: string;
  overlap: { ownsWork: boolean; ownsExactEdition: boolean };
}

function buildWishlistOverview(params: {
  works: Work[];
  editions: Edition[];
  items: LibraryItem[];
  wishlist: WishlistItem[];
}) {
  const { works, editions, items, wishlist } = params;
  const worksById = new Map(works.map((w) => [w.id, w]));
  const editionsById = new Map(editions.map((e) => [e.id, e]));

  const enrich = (wish: WishlistItem): EnrichedWishEntry | null => {
    const work = worksById.get(wish.workId);
    if (!work) return null;
    const edition = resolveWorkCoverEdition({
      workId: work.id,
      preferredEditionId: wish.editionId,
      editions,
      editionsById,
    });

    const overlap = detectWishlistOwnershipOverlap(
      work.id,
      edition?.id,
      items,
      editions
    );

    return {
      wish,
      work,
      edition,
      primaryAuthor:
        work.contributors.find((c) => c.role === "author")?.name ??
        "Autor desconhecido",
      overlap,
    };
  };

  const all = wishlist
    .map(enrich)
    .filter((x): x is EnrichedWishEntry => x !== null);

  return {
    wanted: all
      .filter((x) => x.wish.status === "wanted")
      .sort((a, b) => b.wish.priority - a.wish.priority),
    purchased: all
      .filter((x) => x.wish.status === "purchased")
      .sort((a, b) =>
        (b.wish.resolvedAt ?? "").localeCompare(a.wish.resolvedAt ?? "")
      ),
    dropped: all.filter((x) => x.wish.status === "dropped"),
  };
}

const getRequestWishlistOverview = cache(async (userId: string) => {
  const [works, editions, items, wishlist] = await Promise.all([
    loadRequestWorks(userId),
    loadRequestEditions(userId),
    loadRequestLibraryItems(userId),
    loadRequestWishlist(userId),
  ]);
  return buildWishlistOverview({ works, editions, items, wishlist });
});

export async function getWishlistOverview(): Promise<{
  wanted: EnrichedWishEntry[];
  purchased: EnrichedWishEntry[];
  dropped: EnrichedWishEntry[];
}> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    const ws = ctx.demoWorkspace;
    return buildWishlistOverview({
      works: ws.works,
      editions: ws.editions,
      items: ws.items,
      wishlist: ws.wishlist,
    });
  }
  return getRequestWishlistOverview(ctx.userId);
}
