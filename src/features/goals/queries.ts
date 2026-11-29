import "server-only";
import { cache } from "react";
import {
  loadRequestEditions,
  loadRequestGoals,
  loadRequestReadings,
  loadRequestWorks,
  requireAuthenticatedRequestContext,
} from "@/server/db/request-context";
import {
  computeActivityHistorySpanDays,
  evaluateReadingGoal,
  type GoalEvaluation,
} from "@/features/goals/rules";
import { daysBetweenInclusive, formatDateInTimezone } from "@/lib/dates";
import {
  MONTH_NAMES_PT_BR,
  computeActiveDaysMetrics,
  computeDailyPaceOnActiveDays,
  computeReadingFrequencyPerWeek,
  deriveDailyReadingLedger,
} from "@/lib/reading-metrics";
import type {
  Edition,
  Reading,
  ReadingGoal,
  UserProfile,
  Work,
} from "@/lib/domain";

export interface EvaluatedGoalEntry {
  goal: ReadingGoal;
  evaluation: GoalEvaluation;
}

function buildEvaluatedGoals(params: {
  profile: UserProfile;
  works: Work[];
  editions: Edition[];
  readings: Reading[];
  goals: ReadingGoal[];
}): {
  todayYmd: string;
  timezone: string;
  entries: EvaluatedGoalEntry[];
} {
  const { profile, works, editions, readings, goals } = params;
  const todayYmd = formatDateInTimezone(new Date(), profile.timezone);
  const worksById = new Map(works.map((w) => [w.id, w]));
  const editionsById = new Map(editions.map((e) => [e.id, e]));

  const currentYearMonth = todayYmd.slice(0, 7);
  const monthStartYmd = `${currentYearMonth}-01`;
  const monthIdx = Number.parseInt(todayYmd.slice(5, 7), 10) - 1;
  const monthNameLower = (MONTH_NAMES_PT_BR[monthIdx] ?? "mês").toLowerCase();
  const ledger = deriveDailyReadingLedger(
    readings,
    worksById,
    editionsById,
    profile.timezone
  );
  const monthPeriod = computeActiveDaysMetrics(
    ledger,
    monthStartYmd,
    `${currentYearMonth}-31`
  );
  const monthElapsedDays = Math.max(
    1,
    daysBetweenInclusive(monthStartYmd, todayYmd)
  );
  const activeDailyPacePages = computeDailyPaceOnActiveDays({
    totalPages: monthPeriod.totalPages,
    activeDays: monthPeriod.activeDays,
    periodLabel: monthNameLower,
  }).value;
  const readingFrequencyPerWeek = computeReadingFrequencyPerWeek({
    activeDays: monthPeriod.activeDays,
    elapsedDays: monthElapsedDays,
    periodLabel: monthNameLower,
  }).value;

  const activityDaysCount = computeActivityHistorySpanDays(
    readings,
    editionsById,
    todayYmd,
    profile.timezone
  );

  const entries = [...goals]
    .sort((a, b) => b.startsOn.localeCompare(a.startsOn))
    .map((goal) => ({
      goal,
      evaluation: evaluateReadingGoal({
        goal,
        readings,
        editionsById,
        todayYmd,
        activeDailyPacePages,
        readingFrequencyPerWeek,
        activityDaysCount,
        timeZone: profile.timezone,
      }),
    }));

  return {
    todayYmd,
    timezone: profile.timezone,
    entries,
  };
}

const getRequestEvaluatedGoals = cache(
  async (userId: string, profile: UserProfile) => {
    const [works, editions, readings, goals] = await Promise.all([
      loadRequestWorks(userId),
      loadRequestEditions(userId),
      loadRequestReadings(userId),
      loadRequestGoals(userId),
    ]);
    return buildEvaluatedGoals({ profile, works, editions, readings, goals });
  }
);

export async function getEvaluatedGoals(): Promise<{
  todayYmd: string;
  timezone: string;
  entries: EvaluatedGoalEntry[];
}> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    const ws = ctx.demoWorkspace;
    return buildEvaluatedGoals({
      profile: ws.profile,
      works: ws.works,
      editions: ws.editions,
      readings: ws.readings,
      goals: ws.goals,
    });
  }
  return getRequestEvaluatedGoals(ctx.userId, ctx.profile);
}
