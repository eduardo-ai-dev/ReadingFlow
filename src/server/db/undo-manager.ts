import "server-only";
import { getD1Database } from "./connection";
import {
  ormDeleteUndoSnapshot,
  ormGetUndoSnapshot,
  ormUpsertUndoSnapshot,
  type LibraryItemCoverOverride,
} from "./orm-repository";
import type {
  Edition,
  LibraryItem,
  Reading,
  ReadingGoal,
  Review,
  Shelf,
  WishlistItem,
  Work,
} from "@/lib/domain";

const UNDO_TTL_MS = 5 * 60 * 1000;

export type D1UndoPayload =
  | {
      kind: "add_book";
      createdWorkId?: string;
      createdEditionId?: string;
      createdItemId?: string;
      createdWishlistId?: string;
      createdReadingId?: string;
    }
  | {
      kind: "update_book_metadata";
      previousWork: Work;
      previousEdition: Edition;
      previousItem?: LibraryItem;
      previousItemCover?: LibraryItemCoverOverride;
      previousReadings: Reading[];
    }
  | {
      kind: "update_edition_cover";
      previousEditions: Edition[];
      previousItemCovers: Array<{
        itemId: string;
        coverUrl: string | null;
        coverSource: string | null;
        coverLocked: boolean;
        coverSelectedAt: string | null;
        spineColor: string | null;
        spineAccent: string | null;
      }>;
    }
  | {
      kind: "remove_library_item";
      item: LibraryItem;
      cover?: LibraryItemCoverOverride;
      affectedReadingIds: string[];
    }
  | {
      kind: "update_library_item";
      previousItem: LibraryItem;
    }
  | {
      kind: "update_shelf_sort";
      shelfId: string;
      previousSortMode: Shelf["sortMode"];
    }
  | {
      kind: "reorder_shelf";
      shelfId: string;
      previousSortMode: Shelf["sortMode"];
      previousPositions: Array<{ id: string; shelfPosition: number }>;
    }
  | {
      kind: "reading_upsert";
      readingId: string;
      previousReading: Reading | null;
    }
  | {
      kind: "goal_upsert";
      goalId: string;
      previousGoal: ReadingGoal | null;
    }
  | {
      kind: "goal_delete";
      previousGoal: ReadingGoal;
    }
  | {
      kind: "review_upsert";
      reviewId: string;
      previousReview: Review | null;
    }
  | {
      kind: "wishlist_add";
      wishId: string;
      createdWorkId?: string;
      createdEditionId?: string;
    }
  | {
      kind: "wishlist_update";
      previousWish: WishlistItem;
    }
  | {
      kind: "wishlist_purchase";
      previousWish: WishlistItem;
      createdEditionId?: string;
      createdItemId: string;
    };

export function buildUndoSnapshotRecord(
  userId: string,
  label: string,
  payload: D1UndoPayload
) {
  const now = Date.now();
  return {
    id: `undo-${now}`,
    userId,
    label,
    payloadJson: JSON.stringify(payload),
    createdAtMs: now,
    expiresAtMs: now + UNDO_TTL_MS,
  };
}

export async function recordD1UndoSnapshot(
  userId: string,
  label: string,
  payload: D1UndoPayload
): Promise<void> {
  await ormUpsertUndoSnapshot(buildUndoSnapshotRecord(userId, label, payload));
}

export async function getD1UndoBannerInfo(
  userId: string
): Promise<{ id: string; label: string } | null> {
  const snap = await ormGetUndoSnapshot(userId);
  if (!snap) return null;
  if (Date.now() - snap.createdAtMs > 6 * 1000) {
    return null;
  }
  return { id: snap.id, label: snap.label };
}

function buildUpdateWorkStmt(
  d1: ReturnType<typeof getD1Database>,
  userId: string,
  w: Work
) {
  return d1
    .prepare(
      `UPDATE works SET title = ?, original_title = ?, original_language = ?, contributors_json = ?,
       first_published_year = ?, primary_genre = ?, description = ?, fingerprint = ?
       WHERE id = ? AND user_id = ?`
    )
    .bind(
      w.title,
      w.originalTitle ?? null,
      w.originalLanguage ?? "pt-BR",
      JSON.stringify(w.contributors),
      w.firstPublishedYear ?? null,
      w.primaryGenre ?? null,
      w.description ?? null,
      w.fingerprint,
      w.id,
      userId
    );
}

function buildUpdateEditionStmt(
  d1: ReturnType<typeof getD1Database>,
  userId: string,
  ed: Edition
) {
  return d1
    .prepare(
      `UPDATE editions SET isbn13 = ?, isbn10 = ?, title = ?, subtitle = ?, publisher = ?,
       format = ?, pages = ?, duration_seconds = ?, published_on = ?, edition_label = ?,
       height_mm = ?, width_mm = ?, thickness_mm = ?, cover_url = ?, cover_source = ?,
       cover_locked = ?, cover_selected_at = ?, cover_color = ?, spine_accent = ?,
       contributors_json = ?, language = ?
       WHERE id = ? AND user_id = ?`
    )
    .bind(
      ed.isbn13 ?? null,
      ed.isbn10 ?? null,
      ed.title,
      ed.subtitle ?? null,
      ed.publisher ?? null,
      ed.format,
      ed.pages ?? null,
      ed.durationSeconds ?? null,
      ed.publishedOn ?? null,
      ed.editionLabel ?? null,
      ed.heightMm ?? null,
      ed.widthMm ?? null,
      ed.thicknessMm ?? null,
      ed.coverUrl ?? null,
      ed.coverSource ?? null,
      ed.coverLocked ? 1 : 0,
      ed.coverSelectedAt ?? null,
      ed.coverColor ?? null,
      ed.coverAccentColor ?? null,
      JSON.stringify(ed.contributors),
      ed.language,
      ed.id,
      userId
    );
}

function buildUpdateReadingStmt(
  d1: ReturnType<typeof getD1Database>,
  userId: string,
  r: Reading
) {
  return d1
    .prepare(
      `UPDATE readings SET edition_id = ?, library_item_id = ?, format = ?, status = ?,
       started_on = ?, finished_on = ?, progress_unit = ?, progress_value = ?,
       progress_total = ?, daily_logs_json = ?, counts_for_goals = ?, notes = ?,
       abandon_reason = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`
    )
    .bind(
      r.editionId ?? null,
      r.libraryItemId ?? null,
      r.format,
      r.status,
      r.startedOn ?? null,
      r.finishedOn ?? null,
      r.progressUnit,
      r.progressValue,
      r.progressTotal ?? null,
      JSON.stringify(r.dailyLogs ?? []),
      r.countsForGoals ? 1 : 0,
      r.notes ?? null,
      r.abandonReason ?? null,
      r.updatedAt,
      r.id,
      userId
    );
}

export async function executeD1Undo(
  userId: string
): Promise<{ ok: true; undoneLabel: string } | { ok: false; error: string }> {
  const snap = await ormGetUndoSnapshot(userId);
  if (!snap) {
    return { ok: false, error: "Não há ação recente para desfazer." };
  }

  let payload: D1UndoPayload;
  try {
    payload = JSON.parse(snap.payloadJson) as D1UndoPayload;
  } catch {
    await ormDeleteUndoSnapshot(userId);
    return { ok: false, error: "Não foi possível restaurar a ação anterior." };
  }

  const d1 = getD1Database();
  const stmts: ReturnType<typeof d1.prepare>[] = [];

  switch (payload.kind) {
    case "add_book": {
      if (payload.createdReadingId) {
        stmts.push(
          d1
            .prepare("DELETE FROM readings WHERE id = ? AND user_id = ?")
            .bind(payload.createdReadingId, userId)
        );
      }
      if (payload.createdItemId) {
        stmts.push(
          d1
            .prepare("DELETE FROM library_items WHERE id = ? AND user_id = ?")
            .bind(payload.createdItemId, userId)
        );
      }
      if (payload.createdWishlistId) {
        stmts.push(
          d1
            .prepare("DELETE FROM wishlist WHERE id = ? AND user_id = ?")
            .bind(payload.createdWishlistId, userId)
        );
      }
      if (payload.createdEditionId) {
        stmts.push(
          d1
            .prepare("DELETE FROM editions WHERE id = ? AND user_id = ?")
            .bind(payload.createdEditionId, userId)
        );
      }
      if (payload.createdWorkId) {
        stmts.push(
          d1
            .prepare("DELETE FROM works WHERE id = ? AND user_id = ?")
            .bind(payload.createdWorkId, userId)
        );
      }
      break;
    }

    case "update_book_metadata": {
      stmts.push(buildUpdateWorkStmt(d1, userId, payload.previousWork));
      stmts.push(buildUpdateEditionStmt(d1, userId, payload.previousEdition));
      if (payload.previousItem) {
        const it = payload.previousItem;
        const cov = payload.previousItemCover;
        stmts.push(
          d1
            .prepare(
              `UPDATE library_items SET shelf_id = ?, shelf_position = ?, status = ?,
               acquired_on = ?, price_paid = ?, currency = ?, store = ?, condition = ?, notes = ?,
               cover_url = ?, cover_source = ?, cover_locked = ?, cover_selected_at = ?,
               spine_color = ?, spine_accent = ?
               WHERE id = ? AND user_id = ?`
            )
            .bind(
              it.shelfId,
              it.shelfPosition,
              it.status,
              it.acquiredOn ?? null,
              it.pricePaid ?? null,
              it.currency,
              it.store ?? null,
              it.condition ?? null,
              it.notes ?? null,
              cov?.coverUrl ?? null,
              cov?.coverSource ?? null,
              cov?.coverLocked ? 1 : 0,
              cov?.coverSelectedAt ?? null,
              cov?.spineColor ?? null,
              cov?.spineAccent ?? null,
              it.id,
              userId
            )
        );
      }
      for (const r of payload.previousReadings) {
        stmts.push(buildUpdateReadingStmt(d1, userId, r));
      }
      break;
    }

    case "update_edition_cover": {
      for (const ed of payload.previousEditions) {
        stmts.push(buildUpdateEditionStmt(d1, userId, ed));
      }
      for (const cov of payload.previousItemCovers) {
        stmts.push(
          d1
            .prepare(
              `UPDATE library_items SET cover_url = ?, cover_source = ?, cover_locked = ?,
               cover_selected_at = ?, spine_color = ?, spine_accent = ?
               WHERE id = ? AND user_id = ?`
            )
            .bind(
              cov.coverUrl,
              cov.coverSource,
              cov.coverLocked ? 1 : 0,
              cov.coverSelectedAt,
              cov.spineColor,
              cov.spineAccent,
              cov.itemId,
              userId
            )
        );
      }
      break;
    }

    case "remove_library_item": {
      const it = payload.item;
      const cov = payload.cover;
      stmts.push(
        d1
          .prepare(
            `INSERT INTO library_items (
              id, user_id, edition_id, shelf_id, shelf_position, status, price_paid, currency,
              acquired_on, store, condition, notes, import_batch_id, favorite,
              cover_url, cover_source, cover_locked, cover_selected_at, spine_color, spine_accent, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(
            it.id,
            userId,
            it.editionId,
            it.shelfId,
            it.shelfPosition,
            it.status,
            it.pricePaid ?? null,
            it.currency,
            it.acquiredOn ?? null,
            it.store ?? null,
            it.condition ?? null,
            it.notes ?? null,
            it.importBatchId ?? null,
            cov?.coverUrl ?? null,
            cov?.coverSource ?? null,
            cov?.coverLocked ? 1 : 0,
            cov?.coverSelectedAt ?? null,
            cov?.spineColor ?? null,
            cov?.spineAccent ?? null,
            it.createdAt
          )
      );
      for (const rid of payload.affectedReadingIds) {
        stmts.push(
          d1
            .prepare(
              "UPDATE readings SET library_item_id = ? WHERE id = ? AND user_id = ?"
            )
            .bind(it.id, rid, userId)
        );
      }
      break;
    }

    case "update_library_item": {
      const it = payload.previousItem;
      stmts.push(
        d1
          .prepare(
            `UPDATE library_items SET shelf_id = ?, shelf_position = ?, status = ?,
             acquired_on = ?, price_paid = ?, currency = ?, store = ?, condition = ?, notes = ?
             WHERE id = ? AND user_id = ?`
          )
          .bind(
            it.shelfId,
            it.shelfPosition,
            it.status,
            it.acquiredOn ?? null,
            it.pricePaid ?? null,
            it.currency,
            it.store ?? null,
            it.condition ?? null,
            it.notes ?? null,
            it.id,
            userId
          )
      );
      break;
    }

    case "update_shelf_sort": {
      stmts.push(
        d1
          .prepare(
            "UPDATE shelves SET sort_mode = ? WHERE id = ? AND user_id = ?"
          )
          .bind(payload.previousSortMode, payload.shelfId, userId)
      );
      break;
    }

    case "reorder_shelf": {
      stmts.push(
        d1
          .prepare(
            "UPDATE shelves SET sort_mode = ? WHERE id = ? AND user_id = ?"
          )
          .bind(payload.previousSortMode, payload.shelfId, userId)
      );
      for (const pos of payload.previousPositions) {
        stmts.push(
          d1
            .prepare(
              "UPDATE library_items SET shelf_position = ? WHERE id = ? AND user_id = ?"
            )
            .bind(pos.shelfPosition, pos.id, userId)
        );
      }
      break;
    }

    case "reading_upsert": {
      if (payload.previousReading) {
        stmts.push(buildUpdateReadingStmt(d1, userId, payload.previousReading));
      } else {
        stmts.push(
          d1
            .prepare("DELETE FROM readings WHERE id = ? AND user_id = ?")
            .bind(payload.readingId, userId)
        );
      }
      break;
    }

    case "goal_upsert": {
      if (payload.previousGoal) {
        const g = payload.previousGoal;
        stmts.push(
          d1
            .prepare(
              `UPDATE goals SET title = ?, target_value = ?, ends_on = ?, paused = ?,
               paused_at = ?, count_rereads = ?, formats_json = ?
               WHERE id = ? AND user_id = ?`
            )
            .bind(
              g.title,
              g.targetValue,
              g.endsOn,
              g.paused ? 1 : 0,
              g.pausedAt ?? null,
              g.countRereads ? 1 : 0,
              g.formats ? JSON.stringify(g.formats) : null,
              g.id,
              userId
            )
        );
      } else {
        stmts.push(
          d1
            .prepare("DELETE FROM goals WHERE id = ? AND user_id = ?")
            .bind(payload.goalId, userId)
        );
      }
      break;
    }

    case "goal_delete": {
      const g = payload.previousGoal;
      stmts.push(
        d1
          .prepare(
            `INSERT INTO goals (
              id, user_id, title, kind, period, starts_on, ends_on, target_value,
              tolerance_percent, count_rereads, formats_json, paused, paused_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(
            g.id,
            userId,
            g.title,
            g.kind,
            g.period,
            g.startsOn,
            g.endsOn,
            g.targetValue,
            g.tolerancePercent,
            g.countRereads ? 1 : 0,
            g.formats ? JSON.stringify(g.formats) : null,
            g.paused ? 1 : 0,
            g.pausedAt ?? null,
            g.createdAt
          )
      );
      break;
    }

    case "review_upsert": {
      if (payload.previousReview) {
        const rev = payload.previousReview;
        stmts.push(
          d1
            .prepare(
              `INSERT INTO reviews (
                id, user_id, work_id, rating, narration_rating, body, is_private, import_batch_id, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET
                rating = excluded.rating,
                narration_rating = excluded.narration_rating,
                body = excluded.body,
                is_private = excluded.is_private,
                updated_at = excluded.updated_at`
            )
            .bind(
              rev.id,
              userId,
              rev.workId,
              rev.rating,
              rev.narrationRating ?? null,
              rev.body ?? null,
              rev.isPrivate ? 1 : 0,
              rev.importBatchId ?? null,
              rev.updatedAt,
              rev.updatedAt
            )
        );
      } else {
        stmts.push(
          d1
            .prepare("DELETE FROM reviews WHERE id = ? AND user_id = ?")
            .bind(payload.reviewId, userId)
        );
      }
      break;
    }

    case "wishlist_add": {
      stmts.push(
        d1
          .prepare("DELETE FROM wishlist WHERE id = ? AND user_id = ?")
          .bind(payload.wishId, userId)
      );
      if (payload.createdEditionId) {
        stmts.push(
          d1
            .prepare("DELETE FROM editions WHERE id = ? AND user_id = ?")
            .bind(payload.createdEditionId, userId)
        );
      }
      if (payload.createdWorkId) {
        stmts.push(
          d1
            .prepare("DELETE FROM works WHERE id = ? AND user_id = ?")
            .bind(payload.createdWorkId, userId)
        );
      }
      break;
    }

    case "wishlist_update": {
      const w = payload.previousWish;
      stmts.push(
        d1
          .prepare(
            `UPDATE wishlist SET edition_id = ?, priority = ?, target_price = ?, currency = ?,
             where_to_buy = ?, notes = ?, status = ?, resolved_at = ?, library_item_id = ?
             WHERE id = ? AND user_id = ?`
          )
          .bind(
            w.editionId ?? null,
            w.priority,
            w.targetPrice ?? null,
            w.currency,
            w.whereToBuy ?? null,
            w.notes ?? null,
            w.status,
            w.resolvedAt ?? null,
            w.libraryItemId ?? null,
            w.id,
            userId
          )
      );
      break;
    }

    case "wishlist_purchase": {
      const w = payload.previousWish;
      stmts.push(
        d1
          .prepare("DELETE FROM library_items WHERE id = ? AND user_id = ?")
          .bind(payload.createdItemId, userId)
      );
      stmts.push(
        d1
          .prepare(
            `UPDATE wishlist SET edition_id = ?, priority = ?, target_price = ?, currency = ?,
             where_to_buy = ?, notes = ?, status = ?, resolved_at = ?, library_item_id = ?
             WHERE id = ? AND user_id = ?`
          )
          .bind(
            w.editionId ?? null,
            w.priority,
            w.targetPrice ?? null,
            w.currency,
            w.whereToBuy ?? null,
            w.notes ?? null,
            w.status,
            w.resolvedAt ?? null,
            w.libraryItemId ?? null,
            w.id,
            userId
          )
      );
      if (payload.createdEditionId) {
        stmts.push(
          d1
            .prepare("DELETE FROM editions WHERE id = ? AND user_id = ?")
            .bind(payload.createdEditionId, userId)
        );
      }
      break;
    }
  }

  stmts.push(
    d1.prepare("DELETE FROM undo_snapshots WHERE user_id = ?").bind(userId)
  );

  await d1.batch(stmts);
  return { ok: true, undoneLabel: snap.label };
}
