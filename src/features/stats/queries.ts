import "server-only";
import { cache } from "react";
import {
  loadRequestEditions,
  loadRequestLibraryItems,
  loadRequestReadings,
  loadRequestReviews,
  loadRequestWorks,
  requireAuthenticatedRequestContext,
} from "@/server/db/request-context";
import {
  computeLibraryStatistics,
  type LibraryStatistics,
} from "@/features/stats/rules";
import { formatDateInTimezone } from "@/lib/dates";

export type StatsPreset =
  "current_year" | "current_month" | "all_time" | "custom";

const loadStatsCollections = cache(async (userId: string) => {
  const [works, editions, items, readings, reviews] = await Promise.all([
    loadRequestWorks(userId),
    loadRequestEditions(userId),
    loadRequestLibraryItems(userId),
    loadRequestReadings(userId),
    loadRequestReviews(userId),
  ]);
  return { works, editions, items, readings, reviews };
});

export async function getStatisticsView(params?: {
  preset?: StatsPreset;
  startYmd?: string;
  endYmd?: string;
}): Promise<{
  preset: StatsPreset;
  periodStartYmd: string;
  periodEndYmd: string;
  timezone: string;
  countRereads: boolean;
  stats: LibraryStatistics;
}> {
  const ctx = await requireAuthenticatedRequestContext();
  const profile = ctx.profile;
  const todayYmd = formatDateInTimezone(new Date(), profile.timezone);
  const year = todayYmd.slice(0, 4);
  const yearMonth = todayYmd.slice(0, 7);

  const preset = params?.preset ?? "current_year";
  let periodStartYmd = `${year}-01-01`;
  let periodEndYmd = `${year}-12-31`;

  if (preset === "current_month") {
    periodStartYmd = `${yearMonth}-01`;
    periodEndYmd = `${yearMonth}-31`;
  } else if (preset === "all_time") {
    periodStartYmd = "1900-01-01";
    periodEndYmd = "2100-12-31";
  } else if (preset === "custom" && params?.startYmd && params?.endYmd) {
    periodStartYmd = params.startYmd;
    periodEndYmd = params.endYmd;
  }

  const data = ctx.isDemo
    ? {
        works: ctx.demoWorkspace.works,
        editions: ctx.demoWorkspace.editions,
        items: ctx.demoWorkspace.items,
        readings: ctx.demoWorkspace.readings,
        reviews: ctx.demoWorkspace.reviews,
      }
    : await loadStatsCollections(ctx.userId);

  const stats = computeLibraryStatistics({
    works: data.works,
    editions: data.editions,
    items: data.items,
    readings: data.readings,
    reviews: data.reviews,
    countRereads: profile.goalsCountRereads,
    periodStartYmd,
    periodEndYmd,
    timeZone: profile.timezone,
  });

  return {
    preset,
    periodStartYmd,
    periodEndYmd,
    timezone: profile.timezone,
    countRereads: profile.goalsCountRereads,
    stats,
  };
}
