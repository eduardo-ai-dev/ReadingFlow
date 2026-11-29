"use server";

import crypto from "node:crypto";
import { revalidatePath } from "next/cache";
import { DEMO_READONLY_ERROR } from "@/lib/auth-demo";
import { requireAuthenticatedRequestContext } from "@/server/db/request-context";
import { recordD1UndoSnapshot } from "@/server/db/undo-manager";
import { evictLegacyMemoryUser } from "@/server/store/memory-repository";
import {
  deleteReviewSchema,
  upsertReviewSchema,
} from "@/features/ratings/schema";
import { sanitizePlainText } from "@/server/security/sanitize";

export async function upsertReviewAction(
  rawInput: unknown
): Promise<{ ok: true } | { ok: false; error: string }> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = upsertReviewSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Avaliação inválida.",
    };
  }

  const data = parsed.data;
  const [work, reviews] = await Promise.all([
    ctx.repo.getWorkById(data.workId),
    ctx.repo.getReviews(),
  ]);
  if (!work) {
    return { ok: false, error: "Obra não encontrada." };
  }

  const nowIso = new Date().toISOString();
  const existing = reviews.find((r) => r.workId === work.id);

  await ctx.repo.upsertReview({
    id: existing?.id ?? `rev-${crypto.randomUUID()}`,
    workId: work.id,
    rating: data.rating,
    narrationRating: data.narrationRating,
    body: data.body ? sanitizePlainText(data.body, 2000) : undefined,
    isPrivate: existing?.isPrivate ?? true,
    updatedAt: nowIso,
  });

  evictLegacyMemoryUser(ctx.userId);
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function deleteReviewAction(
  rawInput: unknown
): Promise<{ ok: true } | { ok: false; error: string }> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = deleteReviewSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: "Avaliação inválida." };
  }

  const reviews = await ctx.repo.getReviews();
  const existing = reviews.find((r) => r.workId === parsed.data.workId);
  if (existing) {
    await recordD1UndoSnapshot(ctx.userId, "Remoção de avaliação", {
      kind: "review_upsert",
      reviewId: existing.id,
      previousReview: { ...existing },
    });
    await ctx.repo.deleteReview(existing.id);
  }

  evictLegacyMemoryUser(ctx.userId);
  revalidatePath("/", "layout");
  return { ok: true };
}
