import "server-only";
import { cache } from "react";
import {
  getRequestUserSettings,
  loadRequestGoals,
  loadRequestLibraryItems,
  loadRequestReadings,
  requireAuthenticatedRequestContext,
} from "@/server/db/request-context";
import {
  evaluateOnboardingGuide,
  type OnboardingGuideEvaluation,
} from "@/features/onboarding/rules";
import type {
  LibraryItem,
  OnboardingGuideState,
  Reading,
  ReadingGoal,
} from "@/lib/domain";

function buildOnboardingSummary(params: {
  items: LibraryItem[];
  goals: ReadingGoal[];
  readings: Reading[];
  state?: OnboardingGuideState;
  isDemoAccount: boolean;
}): OnboardingGuideEvaluation {
  const { items, goals, readings, state, isDemoAccount } = params;
  const ownedBooksCount = items.filter(
    (item) => item.status === "owned" || item.status === "lent"
  ).length;
  const goalsCount = goals.length;
  const sessionsCount = readings.reduce((acc, reading) => {
    if (reading.dailyLogs && reading.dailyLogs.length > 0) {
      return acc + reading.dailyLogs.length;
    }
    if (
      reading.status === "finished" ||
      reading.status === "reading" ||
      reading.status === "paused"
    ) {
      return acc + 1;
    }
    return acc;
  }, 0);

  return evaluateOnboardingGuide({
    ownedBooksCount,
    goalsCount,
    sessionsCount,
    state,
    isDemoAccount,
  });
}

const getRequestOnboardingGuideSummary = cache(async (userId: string) => {
  const [settings, items, goals, readings] = await Promise.all([
    getRequestUserSettings(),
    loadRequestLibraryItems(userId),
    loadRequestGoals(userId),
    loadRequestReadings(userId),
  ]);

  return buildOnboardingSummary({
    items,
    goals,
    readings,
    state: settings?.onboardingGuide,
    isDemoAccount: false,
  });
});

export async function getOnboardingGuideSummary(): Promise<OnboardingGuideEvaluation> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    const ws = ctx.demoWorkspace;
    return buildOnboardingSummary({
      items: ws.items,
      goals: ws.goals,
      readings: ws.readings,
      state: ws.settings?.onboardingGuide,
      isDemoAccount: true,
    });
  }
  return getRequestOnboardingGuideSummary(ctx.userId);
}
