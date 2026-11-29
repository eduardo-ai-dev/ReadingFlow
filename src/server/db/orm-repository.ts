import "server-only";
import crypto from "node:crypto";
import { eq, and, desc, asc } from "drizzle-orm";
import { getD1Database, getOrmDb, getTestSqliteDatabase } from "./connection";
import { getAuthSecurityConfig } from "@/server/security/auth-config";
import {
  deactivateAllowedEmailInD1,
  isEmailAllowedInD1,
  listAllowedEmailsInD1,
  provisionOrGetAccessUserInD1,
  upsertAllowedEmailInD1,
} from "@/server/security/cloudflare-access-d1";
import { DEFAULT_AMBIENT_PREFERENCES } from "@/features/reading/ambient-catalog";
import { EMPTY_PERSISTED_SHELF_LAYOUT } from "@/features/shelves/arrange-shelves";
import {
  DEFAULT_DENSITY,
  DEFAULT_FX,
  DEFAULT_MOTION,
  DEFAULT_THEME_ID,
} from "@/lib/themes/themes.config";
import {
  usersTable,
  worksTable,
  editionsTable,
  shelvesTable,
  libraryItemsTable,
  readingsTable,
  reviewsTable,
  goalsTable,
  wishlistTable,
  sessionsTable,
  userSettingsTable,
  undoSnapshotsTable,
  importJobsTable,
} from "./schema";
import type {
  Work,
  Edition,
  Shelf,
  LibraryItem,
  Reading,
  Review,
  ReadingGoal,
  WishlistItem,
  ImportJob,
  ImportPendingItem,
  UserProfile,
  UserSettings,
  BookFormat,
  ShelfKind,
  OwnershipStatus,
  ReadingStatus,
  ProgressUnit,
  GoalKind,
  GoalPeriod,
  WishStatus,
  Contributor,
} from "@/lib/domain";

/**
 * readingflow · Repositório Central Orientado a ORM (Drizzle ORM)
 *
 * REGRA RIGOROSA:
 * - Toda e qualquer consulta é montada por meio de métodos e operadores tipados do ORM (select, insert, update, delete, eq, and).
 * - NENHUMA string de SQL é concatenada em hipótese alguma.
 */

// ============================================================================
// USUÁRIOS E SESSÕES
// ============================================================================

export async function ormFindUserByEmail(email: string) {
  const db = getOrmDb();
  const rows = await db
    .select()
    .from(usersTable)
    .where(eq(usersTable.email, email.toLowerCase().trim()));
  return rows[0] ?? null;
}

export async function ormFindUserById(id: string) {
  const db = getOrmDb();
  const rows = await db.select().from(usersTable).where(eq(usersTable.id, id));
  return rows[0] ?? null;
}

export async function ormIsEmailAllowed(
  email: string,
  env: Record<string, string | undefined> = process.env
): Promise<boolean> {
  return isEmailAllowedInD1(getD1Database(), email, env);
}

export async function ormUpsertAllowedEmail(
  email: string,
  note?: string | null,
  active = true
): Promise<string> {
  return upsertAllowedEmailInD1(getD1Database(), email, note, active);
}

export async function ormDeactivateAllowedEmail(email: string): Promise<void> {
  await deactivateAllowedEmailInD1(getD1Database(), email);
}

export async function ormListAllowedEmails() {
  return listAllowedEmailsInD1(getD1Database());
}

export async function ormProvisionAccessUserByEmail(email: string) {
  return provisionOrGetAccessUserInD1(getD1Database(), email);
}

export async function ormCreateUser(user: {
  id: string;
  email: string;
  displayName: string;
  passwordHash: string;
  locale?: string;
  timezone?: string;
  theme?: string;
  density?: string;
  motion?: string;
  fx?: string;
  defaultCurrency?: string;
  threeD?: string;
  goalsCountRereads?: boolean;
  maxSimultaneousReadings?: number;
  telemetryOptOut?: boolean;
  onboardingCompleted?: boolean;
  onboardingGoal?: string | null;
  preferredFormatsJson?: string;
  acceptedTermsVersion?: string;
  acceptedTermsAt: string;
  createdAt: string;
}) {
  const db = getOrmDb();
  await db.insert(usersTable).values(user);
}

export async function ormUpdateUser(
  id: string,
  partial: Partial<{
    displayName: string;
    passwordHash: string;
    locale: string;
    timezone: string;
    theme: string;
    density: string;
    motion: string;
    fx: string;
    defaultCurrency: string;
    threeD: string;
    goalsCountRereads: boolean;
    maxSimultaneousReadings: number;
    telemetryOptOut: boolean;
    onboardingCompleted: boolean;
    onboardingGoal: string | null;
    preferredFormatsJson: string;
  }>
) {
  const db = getOrmDb();
  await db.update(usersTable).set(partial).where(eq(usersTable.id, id));
}

/**
 * Gera o hash irreversível do token de sessão (HMAC-SHA256 com segredo do servidor).
 * O banco D1 nunca armazena o token de sessão em texto puro.
 */
export function hashSessionToken(rawToken: string): string {
  const secret = getAuthSecurityConfig().hmacSecret;
  return crypto
    .createHmac("sha256", secret)
    .update(`rf-session-token:${rawToken}`)
    .digest("hex");
}

function assertNonEmptyUserId(userId: string | undefined | null): string {
  const clean = typeof userId === "string" ? userId.trim() : "";
  if (!clean || clean === "global") {
    throw new Error("user_id obrigatório para operações no repositório.");
  }
  return clean;
}

export async function ormDeleteUser(id: string, accountHmac?: string) {
  const userId = assertNonEmptyUserId(id);
  const d1 = getD1Database();
  const statements = [
    ...(accountHmac
      ? [
          d1
            .prepare(
              "DELETE FROM auth_login_attempts WHERE scope_key = ? OR scope_key LIKE ?"
            )
            .bind(accountHmac, `%:${accountHmac}`),
          d1
            .prepare("DELETE FROM auth_attack_events WHERE account_hmac = ?")
            .bind(accountHmac),
          d1
            .prepare(
              "DELETE FROM auth_secrets WHERE user_id = ? OR account_hmac = ?"
            )
            .bind(userId, accountHmac),
        ]
      : [
          d1.prepare("DELETE FROM auth_secrets WHERE user_id = ?").bind(userId),
        ]),
    d1.prepare("DELETE FROM cover_files WHERE user_id = ?").bind(userId),
    d1.prepare("DELETE FROM undo_snapshots WHERE user_id = ?").bind(userId),
    d1.prepare("DELETE FROM import_jobs WHERE user_id = ?").bind(userId),
    d1.prepare("DELETE FROM user_settings WHERE user_id = ?").bind(userId),
    d1.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId),
    d1.prepare("DELETE FROM wishlist WHERE user_id = ?").bind(userId),
    d1.prepare("DELETE FROM goals WHERE user_id = ?").bind(userId),
    d1.prepare("DELETE FROM reviews WHERE user_id = ?").bind(userId),
    d1.prepare("DELETE FROM readings WHERE user_id = ?").bind(userId),
    d1.prepare("DELETE FROM library_items WHERE user_id = ?").bind(userId),
    d1.prepare("DELETE FROM shelves WHERE user_id = ?").bind(userId),
    d1.prepare("DELETE FROM editions WHERE user_id = ?").bind(userId),
    d1.prepare("DELETE FROM works WHERE user_id = ?").bind(userId),
    d1.prepare("DELETE FROM users WHERE id = ?").bind(userId),
  ];
  await d1.batch(statements);
}

const DEFAULT_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export async function ormCreateSession(
  rawToken: string,
  userId: string,
  ttlMs = DEFAULT_SESSION_TTL_MS
) {
  const safeUserId = assertNonEmptyUserId(userId);
  const db = getOrmDb();
  const now = Date.now();
  const tokenHash = hashSessionToken(rawToken);
  await db.insert(sessionsTable).values({
    tokenHash,
    userId: safeUserId,
    expiresAt: new Date(now + ttlMs).toISOString(),
    createdAt: new Date(now).toISOString(),
  });
}

export async function ormFindSession(rawToken: string) {
  if (!rawToken) return null;
  const db = getOrmDb();
  const tokenHash = hashSessionToken(rawToken);
  const rows = await db
    .select()
    .from(sessionsTable)
    .where(eq(sessionsTable.tokenHash, tokenHash));
  const row = rows[0] ?? null;
  if (!row) return null;
  if (row.expiresAt && new Date(row.expiresAt).getTime() <= Date.now()) {
    await db
      .delete(sessionsTable)
      .where(eq(sessionsTable.tokenHash, tokenHash))
      .catch(() => {});
    return null;
  }
  return row;
}

export async function ormDeleteSession(rawToken: string, userId?: string) {
  if (!rawToken) return;
  const db = getOrmDb();
  const tokenHash = hashSessionToken(rawToken);
  if (userId) {
    await db
      .delete(sessionsTable)
      .where(
        and(
          eq(sessionsTable.tokenHash, tokenHash),
          eq(sessionsTable.userId, assertNonEmptyUserId(userId))
        )
      );
    return;
  }
  await db.delete(sessionsTable).where(eq(sessionsTable.tokenHash, tokenHash));
}

export async function ormDeleteSessionsByUserId(userId: string) {
  const db = getOrmDb();
  await db
    .delete(sessionsTable)
    .where(eq(sessionsTable.userId, assertNonEmptyUserId(userId)));
}

export async function ormDeleteOtherSessions(
  userId: string,
  keepRawToken?: string
): Promise<number> {
  const safeUserId = assertNonEmptyUserId(userId);
  const d1 = getD1Database();
  if (!keepRawToken) {
    const res = await d1
      .prepare("DELETE FROM sessions WHERE user_id = ?")
      .bind(safeUserId)
      .run();
    return Number(res.meta?.changes ?? 0);
  }
  const keepHash = hashSessionToken(keepRawToken);
  const res = await d1
    .prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?")
    .bind(safeUserId, keepHash)
    .run();
  return Number(res.meta?.changes ?? 0);
}

// ============================================================================
// OBRAS E EDIÇÕES
// ============================================================================

export async function ormGetWorks(userId: string): Promise<Work[]> {
  const db = getOrmDb();
  const rows = await db
    .select()
    .from(worksTable)
    .where(eq(worksTable.userId, userId))
    .orderBy(desc(worksTable.createdAt));

  return rows.map((r) => ({
    id: r.id,
    ownerId: r.userId,
    title: r.title,
    originalTitle: r.originalTitle ?? undefined,
    originalLanguage: r.originalLanguage ?? "pt-BR",
    contributors: JSON.parse(r.contributorsJson || "[]") as Contributor[],
    firstPublishedYear: r.firstPublishedYear ?? undefined,
    primaryGenre: r.primaryGenre ?? undefined,
    description: r.description ?? undefined,
    fingerprint: r.fingerprint,
    source: (r.source as Work["source"]) ?? "manual",
    createdAt: r.createdAt,
  }));
}

export async function ormGetWorkById(
  workId: string,
  userId: string
): Promise<Work | null> {
  const db = getOrmDb();
  const rows = await db
    .select()
    .from(worksTable)
    .where(and(eq(worksTable.id, workId), eq(worksTable.userId, userId)));

  const r = rows[0];
  if (!r) return null;

  return {
    id: r.id,
    ownerId: r.userId,
    title: r.title,
    originalTitle: r.originalTitle ?? undefined,
    originalLanguage: r.originalLanguage ?? "pt-BR",
    contributors: JSON.parse(r.contributorsJson || "[]") as Contributor[],
    firstPublishedYear: r.firstPublishedYear ?? undefined,
    primaryGenre: r.primaryGenre ?? undefined,
    description: r.description ?? undefined,
    fingerprint: r.fingerprint,
    source: (r.source as Work["source"]) ?? "manual",
    createdAt: r.createdAt,
  };
}

export async function ormInsertWork(work: Work): Promise<void> {
  const db = getOrmDb();
  await db.insert(worksTable).values({
    id: work.id,
    userId: assertNonEmptyUserId(work.ownerId),
    title: work.title,
    originalTitle: work.originalTitle,
    originalLanguage: work.originalLanguage,
    contributorsJson: JSON.stringify(work.contributors),
    firstPublishedYear: work.firstPublishedYear,
    primaryGenre: work.primaryGenre,
    description: work.description,
    fingerprint: work.fingerprint,
    source: work.source,
    createdAt: work.createdAt,
  });
}

export async function ormGetEditions(userId: string): Promise<Edition[]> {
  const db = getOrmDb();
  const rows = await db
    .select()
    .from(editionsTable)
    .where(eq(editionsTable.userId, userId))
    .orderBy(desc(editionsTable.createdAt));

  return rows.map((r) => ({
    id: r.id,
    workId: r.workId,
    ownerId: r.userId,
    isbn13: r.isbn13 ?? undefined,
    isbn10: r.isbn10 ?? undefined,
    title: r.title,
    subtitle: r.subtitle ?? undefined,
    publisher: r.publisher ?? undefined,
    language: r.language ?? "pt-BR",
    format: r.format as BookFormat,
    pages: r.pages ?? undefined,
    durationSeconds: r.durationSeconds ?? undefined,
    publishedOn: r.publishedOn ?? undefined,
    editionLabel: r.editionLabel ?? undefined,
    heightMm: r.heightMm ?? undefined,
    widthMm: r.widthMm ?? undefined,
    thicknessMm: r.thicknessMm ?? undefined,
    coverUrl: r.coverUrl ?? undefined,
    coverSource: (r.coverSource as Edition["coverSource"]) ?? null,
    coverLocked: Boolean(r.coverLocked),
    coverSelectedAt: r.coverSelectedAt ?? undefined,
    coverColor: r.coverColor ?? undefined,
    coverAccentColor: r.coverAccentColor ?? undefined,
    contributors: JSON.parse(r.contributorsJson || "[]") as Contributor[],
    source: (r.source as Edition["source"]) ?? "manual",
    createdAt: r.createdAt,
  }));
}

export async function ormInsertEdition(edition: Edition): Promise<void> {
  const db = getOrmDb();
  await db.insert(editionsTable).values({
    id: edition.id,
    workId: edition.workId,
    userId: assertNonEmptyUserId(edition.ownerId),
    isbn13: edition.isbn13,
    isbn10: edition.isbn10,
    title: edition.title,
    subtitle: edition.subtitle,
    publisher: edition.publisher,
    format: edition.format,
    pages: edition.pages,
    durationSeconds: edition.durationSeconds,
    publishedOn: edition.publishedOn,
    editionLabel: edition.editionLabel,
    heightMm: edition.heightMm,
    widthMm: edition.widthMm,
    thicknessMm: edition.thicknessMm,
    coverUrl: edition.coverUrl,
    coverSource: edition.coverSource ?? null,
    coverLocked: Boolean(edition.coverLocked),
    coverSelectedAt: edition.coverSelectedAt ?? null,
    coverColor: edition.coverColor,
    coverAccentColor: edition.coverAccentColor,
    contributorsJson: JSON.stringify(edition.contributors),
    language: edition.language,
    source: edition.source ?? "manual",
    createdAt: edition.createdAt,
  });
}

export async function ormDeleteWork(
  workId: string,
  userId: string
): Promise<void> {
  const db = getOrmDb();
  await db
    .delete(worksTable)
    .where(
      and(
        eq(worksTable.id, workId),
        eq(worksTable.userId, assertNonEmptyUserId(userId))
      )
    );
}

export async function ormDeleteEdition(
  editionId: string,
  userId: string
): Promise<void> {
  const db = getOrmDb();
  await db
    .delete(editionsTable)
    .where(
      and(
        eq(editionsTable.id, editionId),
        eq(editionsTable.userId, assertNonEmptyUserId(userId))
      )
    );
}

// ============================================================================
// ESTANTES E EXEMPLARES
// ============================================================================

export async function ormGetShelves(userId: string): Promise<Shelf[]> {
  const db = getOrmDb();
  const rows = await db
    .select()
    .from(shelvesTable)
    .where(eq(shelvesTable.userId, userId))
    .orderBy(asc(shelvesTable.position));

  return rows.map((r) => ({
    id: r.id,
    userId: r.userId,
    name: r.name,
    kind: r.kind as ShelfKind,
    sortMode: r.sortMode as Shelf["sortMode"],
    position: r.position,
  }));
}

export async function ormInsertShelves(shelves: Shelf[]): Promise<void> {
  const db = getOrmDb();
  for (const s of shelves) {
    await db.insert(shelvesTable).values({
      id: s.id,
      userId: s.userId,
      name: s.name,
      kind: s.kind,
      sortMode: s.sortMode,
      position: s.position,
      createdAt: new Date().toISOString(),
    });
  }
}

export async function ormGetLibraryItems(
  userId: string
): Promise<LibraryItem[]> {
  const db = getOrmDb();
  const rows = await db
    .select()
    .from(libraryItemsTable)
    .where(eq(libraryItemsTable.userId, userId))
    .orderBy(asc(libraryItemsTable.shelfPosition));

  return rows.map((r) => ({
    id: r.id,
    userId: r.userId,
    editionId: r.editionId,
    shelfId: r.shelfId,
    shelfPosition: r.shelfPosition,
    status: r.status as OwnershipStatus,
    pricePaid: r.pricePaid ?? undefined,
    currency: r.currency,
    acquiredOn: r.acquiredOn ?? undefined,
    store: r.store ?? undefined,
    condition: (r.condition as LibraryItem["condition"]) ?? undefined,
    notes: r.notes ?? undefined,
    importBatchId: r.importBatchId ?? undefined,
    createdAt: r.createdAt,
  }));
}

export async function ormInsertLibraryItem(
  item: LibraryItem,
  cover?: {
    coverUrl?: string | null;
    coverSource?: string | null;
    coverLocked?: boolean;
    coverSelectedAt?: string | null;
    spineColor?: string | null;
    spineAccent?: string | null;
  }
): Promise<void> {
  const db = getOrmDb();
  await db.insert(libraryItemsTable).values({
    id: item.id,
    userId: assertNonEmptyUserId(item.userId),
    editionId: item.editionId,
    shelfId: item.shelfId,
    shelfPosition: item.shelfPosition,
    status: item.status,
    pricePaid: item.pricePaid,
    currency: item.currency,
    acquiredOn: item.acquiredOn,
    store: item.store,
    condition: item.condition,
    notes: item.notes,
    importBatchId: item.importBatchId ?? null,
    favorite: false,
    coverUrl: cover?.coverUrl ?? null,
    coverSource: cover?.coverSource ?? null,
    coverLocked: Boolean(cover?.coverLocked),
    coverSelectedAt: cover?.coverSelectedAt ?? null,
    spineColor: cover?.spineColor ?? null,
    spineAccent: cover?.spineAccent ?? null,
    createdAt: item.createdAt,
  });
}

export async function ormUpdateLibraryItemCover(
  itemId: string,
  userId: string,
  cover: {
    coverUrl?: string | null;
    coverSource?: string | null;
    coverLocked?: boolean;
    coverSelectedAt?: string | null;
    spineColor?: string | null;
    spineAccent?: string | null;
  }
): Promise<void> {
  const db = getOrmDb();
  await db
    .update(libraryItemsTable)
    .set({
      ...(cover.coverUrl !== undefined ? { coverUrl: cover.coverUrl } : {}),
      ...(cover.coverSource !== undefined
        ? { coverSource: cover.coverSource }
        : {}),
      ...(cover.coverLocked !== undefined
        ? { coverLocked: cover.coverLocked }
        : {}),
      ...(cover.coverSelectedAt !== undefined
        ? { coverSelectedAt: cover.coverSelectedAt }
        : {}),
      ...(cover.spineColor !== undefined
        ? { spineColor: cover.spineColor }
        : {}),
      ...(cover.spineAccent !== undefined
        ? { spineAccent: cover.spineAccent }
        : {}),
    })
    .where(
      and(
        eq(libraryItemsTable.id, itemId),
        eq(libraryItemsTable.userId, assertNonEmptyUserId(userId))
      )
    );
}

// ============================================================================
// LEITURAS
// ============================================================================

export async function ormGetReadings(userId: string): Promise<Reading[]> {
  const db = getOrmDb();
  const rows = await db
    .select()
    .from(readingsTable)
    .where(eq(readingsTable.userId, userId))
    .orderBy(desc(readingsTable.updatedAt));

  return rows.map((r) => ({
    id: r.id,
    userId: r.userId,
    workId: r.workId,
    editionId: r.editionId ?? undefined,
    libraryItemId: r.libraryItemId ?? undefined,
    format: r.format as BookFormat,
    status: r.status as ReadingStatus,
    startedOn: r.startedOn ?? undefined,
    finishedOn: r.finishedOn ?? undefined,
    progressUnit: r.progressUnit as ProgressUnit,
    progressValue: r.progressValue,
    progressTotal: r.progressTotal ?? undefined,
    dailyLogs: r.dailyLogsJson
      ? (JSON.parse(r.dailyLogsJson) as Reading["dailyLogs"])
      : undefined,
    countsForGoals: r.countsForGoals,
    notes: r.notes ?? undefined,
    abandonReason: r.abandonReason ?? undefined,
    importBatchId: r.importBatchId ?? undefined,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  }));
}

export async function ormInsertReading(reading: Reading): Promise<void> {
  const db = getOrmDb();
  await db.insert(readingsTable).values({
    id: reading.id,
    userId: assertNonEmptyUserId(reading.userId),
    workId: reading.workId,
    editionId: reading.editionId ?? null,
    libraryItemId: reading.libraryItemId ?? null,
    format: reading.format,
    status: reading.status,
    startedOn: reading.startedOn ?? null,
    finishedOn: reading.finishedOn ?? null,
    progressUnit: reading.progressUnit,
    progressValue: reading.progressValue,
    progressTotal: reading.progressTotal ?? null,
    dailyLogsJson: JSON.stringify(reading.dailyLogs ?? []),
    countsForGoals: reading.countsForGoals,
    notes: reading.notes ?? null,
    abandonReason: reading.abandonReason ?? null,
    importBatchId: reading.importBatchId ?? null,
    createdAt: reading.createdAt ?? reading.updatedAt,
    updatedAt: reading.updatedAt,
  });
}

export async function ormUpdateReading(
  readingId: string,
  userId: string,
  data: Partial<Reading>
): Promise<void> {
  const db = getOrmDb();
  await db
    .update(readingsTable)
    .set({
      ...(data.editionId !== undefined
        ? { editionId: data.editionId ?? null }
        : {}),
      ...(data.libraryItemId !== undefined
        ? { libraryItemId: data.libraryItemId ?? null }
        : {}),
      ...(data.format !== undefined ? { format: data.format } : {}),
      ...(data.status !== undefined ? { status: data.status } : {}),
      ...(data.progressValue !== undefined
        ? { progressValue: data.progressValue }
        : {}),
      ...(data.progressUnit !== undefined
        ? { progressUnit: data.progressUnit }
        : {}),
      ...(data.progressTotal !== undefined
        ? { progressTotal: data.progressTotal ?? null }
        : {}),
      ...(data.dailyLogs !== undefined
        ? { dailyLogsJson: JSON.stringify(data.dailyLogs ?? []) }
        : {}),
      ...(data.countsForGoals !== undefined
        ? { countsForGoals: data.countsForGoals }
        : {}),
      ...(data.startedOn !== undefined
        ? { startedOn: data.startedOn ?? null }
        : {}),
      ...(data.finishedOn !== undefined
        ? { finishedOn: data.finishedOn ?? null }
        : {}),
      ...(data.notes !== undefined ? { notes: data.notes ?? null } : {}),
      ...(data.abandonReason !== undefined
        ? { abandonReason: data.abandonReason ?? null }
        : {}),
      updatedAt: data.updatedAt ?? new Date().toISOString(),
    })
    .where(
      and(
        eq(readingsTable.id, readingId),
        eq(readingsTable.userId, assertNonEmptyUserId(userId))
      )
    );
}

export async function ormDeleteReading(
  readingId: string,
  userId: string
): Promise<void> {
  const db = getOrmDb();
  await db
    .delete(readingsTable)
    .where(
      and(
        eq(readingsTable.id, readingId),
        eq(readingsTable.userId, assertNonEmptyUserId(userId))
      )
    );
}

// ============================================================================
// AVALIAÇÕES (REVIEWS)
// ============================================================================

export async function ormGetReviews(userId: string): Promise<Review[]> {
  const db = getOrmDb();
  const rows = await db
    .select()
    .from(reviewsTable)
    .where(eq(reviewsTable.userId, userId))
    .orderBy(desc(reviewsTable.updatedAt));

  return rows.map((r) => ({
    id: r.id,
    userId: r.userId,
    workId: r.workId,
    rating: r.rating,
    narrationRating: r.narrationRating ?? undefined,
    body: r.body ?? undefined,
    isPrivate: r.isPrivate,
    importBatchId: r.importBatchId ?? undefined,
    updatedAt: r.updatedAt,
  }));
}

export async function ormUpsertReview(review: Review): Promise<void> {
  const db = getOrmDb();
  const existing = await db
    .select()
    .from(reviewsTable)
    .where(
      and(
        eq(reviewsTable.workId, review.workId),
        eq(reviewsTable.userId, review.userId)
      )
    );

  if (existing.length > 0) {
    await db
      .update(reviewsTable)
      .set({
        rating: review.rating,
        narrationRating: review.narrationRating ?? null,
        body: review.body ?? null,
        isPrivate: review.isPrivate,
        importBatchId: review.importBatchId ?? null,
        updatedAt: review.updatedAt,
      })
      .where(
        and(
          eq(reviewsTable.workId, review.workId),
          eq(reviewsTable.userId, review.userId)
        )
      );
  } else {
    await db.insert(reviewsTable).values({
      id: review.id,
      userId: assertNonEmptyUserId(review.userId),
      workId: review.workId,
      rating: review.rating,
      narrationRating: review.narrationRating ?? null,
      body: review.body ?? null,
      isPrivate: review.isPrivate,
      importBatchId: review.importBatchId ?? null,
      createdAt: review.updatedAt,
      updatedAt: review.updatedAt,
    });
  }
}

// ============================================================================
// METAS (GOALS)
// ============================================================================

export async function ormGetGoals(userId: string): Promise<ReadingGoal[]> {
  const db = getOrmDb();
  const rows = await db
    .select()
    .from(goalsTable)
    .where(eq(goalsTable.userId, userId))
    .orderBy(asc(goalsTable.startsOn));

  return rows.map((r) => ({
    id: r.id,
    userId: r.userId,
    title: r.title,
    kind: r.kind as GoalKind,
    period: r.period as GoalPeriod,
    startsOn: r.startsOn,
    endsOn: r.endsOn,
    targetValue: r.targetValue,
    tolerancePercent: r.tolerancePercent,
    countRereads: r.countRereads,
    formats: r.formatsJson
      ? (JSON.parse(r.formatsJson) as BookFormat[])
      : undefined,
    paused: r.paused,
    pausedAt: r.pausedAt ?? undefined,
    createdAt: r.createdAt,
  }));
}

export async function ormInsertGoal(goal: ReadingGoal): Promise<void> {
  const db = getOrmDb();
  await db.insert(goalsTable).values({
    id: goal.id,
    userId: assertNonEmptyUserId(goal.userId),
    title: goal.title,
    kind: goal.kind,
    period: goal.period,
    startsOn: goal.startsOn,
    endsOn: goal.endsOn,
    targetValue: goal.targetValue,
    tolerancePercent: goal.tolerancePercent,
    countRereads: goal.countRereads,
    formatsJson: goal.formats ? JSON.stringify(goal.formats) : null,
    paused: Boolean(goal.paused),
    pausedAt: goal.pausedAt ?? null,
    createdAt: goal.createdAt,
  });
}

export async function ormUpdateGoal(
  goalId: string,
  userId: string,
  data: Partial<
    Pick<
      ReadingGoal,
      | "title"
      | "targetValue"
      | "endsOn"
      | "paused"
      | "pausedAt"
      | "countRereads"
      | "formats"
    >
  >
): Promise<void> {
  const db = getOrmDb();
  await db
    .update(goalsTable)
    .set({
      ...(data.title !== undefined ? { title: data.title } : {}),
      ...(data.targetValue !== undefined
        ? { targetValue: data.targetValue }
        : {}),
      ...(data.endsOn !== undefined ? { endsOn: data.endsOn } : {}),
      ...(data.paused !== undefined ? { paused: data.paused } : {}),
      ...(data.pausedAt !== undefined
        ? { pausedAt: data.pausedAt ?? null }
        : {}),
      ...(data.countRereads !== undefined
        ? { countRereads: data.countRereads }
        : {}),
      ...(data.formats !== undefined
        ? { formatsJson: data.formats ? JSON.stringify(data.formats) : null }
        : {}),
    })
    .where(
      and(
        eq(goalsTable.id, goalId),
        eq(goalsTable.userId, assertNonEmptyUserId(userId))
      )
    );
}

export async function ormDeleteGoal(
  goalId: string,
  userId: string
): Promise<void> {
  const db = getOrmDb();
  await db
    .delete(goalsTable)
    .where(
      and(
        eq(goalsTable.id, goalId),
        eq(goalsTable.userId, assertNonEmptyUserId(userId))
      )
    );
}

// ============================================================================
// LISTA DE DESEJOS (WISHLIST)
// ============================================================================

export async function ormGetWishlist(userId: string): Promise<WishlistItem[]> {
  const db = getOrmDb();
  const rows = await db
    .select()
    .from(wishlistTable)
    .where(eq(wishlistTable.userId, userId))
    .orderBy(desc(wishlistTable.priority));

  return rows.map((r) => ({
    id: r.id,
    userId: r.userId,
    workId: r.workId,
    editionId: r.editionId ?? undefined,
    priority: r.priority as WishlistItem["priority"],
    targetPrice: r.targetPrice ?? undefined,
    currency: r.currency,
    whereToBuy: r.whereToBuy ?? undefined,
    notes: r.notes ?? undefined,
    status: r.status as WishStatus,
    resolvedAt: r.resolvedAt ?? undefined,
    libraryItemId: r.libraryItemId ?? undefined,
    createdAt: r.createdAt,
  }));
}

export async function ormInsertWishlistItem(item: WishlistItem): Promise<void> {
  const db = getOrmDb();
  await db.insert(wishlistTable).values({
    id: item.id,
    userId: assertNonEmptyUserId(item.userId),
    workId: item.workId,
    editionId: item.editionId ?? null,
    priority: item.priority,
    targetPrice: item.targetPrice ?? null,
    currency: item.currency,
    whereToBuy: item.whereToBuy ?? null,
    notes: item.notes ?? null,
    status: item.status,
    resolvedAt: item.resolvedAt ?? null,
    libraryItemId: item.libraryItemId ?? null,
    createdAt: item.createdAt,
  });
}

export async function ormDeleteWishlistItem(
  wishId: string,
  userId: string
): Promise<void> {
  const db = getOrmDb();
  await db
    .delete(wishlistTable)
    .where(
      and(
        eq(wishlistTable.id, wishId),
        eq(wishlistTable.userId, assertNonEmptyUserId(userId))
      )
    );
}

export async function ormGetUserSettings(userId: string) {
  const db = getOrmDb();
  const rows = await db
    .select()
    .from(userSettingsTable)
    .where(eq(userSettingsTable.userId, userId));
  return rows[0] ?? null;
}

export async function ormUpsertUserSettings(settings: {
  userId: string;
  theme: string;
  density: string;
  motion: string;
  fx: string;
  shelfLayoutJson: string;
  ambientPreferencesJson: string;
  focusDefaultMode: string;
  hapticsEnabled?: boolean;
  onboardingGuideJson?: string;
  updatedAt: string;
}) {
  const db = getOrmDb();
  const safeUserId = assertNonEmptyUserId(settings.userId);
  const existing = await ormGetUserSettings(safeUserId);
  if (existing) {
    await db
      .update(userSettingsTable)
      .set({
        theme: settings.theme,
        density: settings.density,
        motion: settings.motion,
        fx: settings.fx,
        shelfLayoutJson: settings.shelfLayoutJson,
        ambientPreferencesJson: settings.ambientPreferencesJson,
        focusDefaultMode: settings.focusDefaultMode,
        ...(settings.hapticsEnabled !== undefined
          ? { hapticsEnabled: settings.hapticsEnabled }
          : {}),
        ...(settings.onboardingGuideJson !== undefined
          ? { onboardingGuideJson: settings.onboardingGuideJson }
          : {}),
        updatedAt: settings.updatedAt,
      })
      .where(eq(userSettingsTable.userId, safeUserId));
  } else {
    await db.insert(userSettingsTable).values({
      ...settings,
      userId: safeUserId,
      hapticsEnabled: settings.hapticsEnabled ?? true,
      onboardingGuideJson: settings.onboardingGuideJson ?? "{}",
    });
  }
}

// ============================================================================
// UNDO SNAPSHOTS & IMPORT JOBS (PERSISTIDOS EM D1)
// ============================================================================

export interface UndoSnapshotRecord {
  id: string;
  userId: string;
  label: string;
  payloadJson: string;
  createdAtMs: number;
  expiresAtMs: number;
}

export async function ormUpsertUndoSnapshot(
  snapshot: UndoSnapshotRecord
): Promise<void> {
  const safeUserId = assertNonEmptyUserId(snapshot.userId);
  const d1 = getD1Database();
  await d1
    .prepare(
      `INSERT INTO undo_snapshots (user_id, id, label, payload_json, created_at_ms, expires_at_ms)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         id = excluded.id,
         label = excluded.label,
         payload_json = excluded.payload_json,
         created_at_ms = excluded.created_at_ms,
         expires_at_ms = excluded.expires_at_ms`
    )
    .bind(
      safeUserId,
      snapshot.id,
      snapshot.label,
      snapshot.payloadJson,
      snapshot.createdAtMs,
      snapshot.expiresAtMs
    )
    .run();
}

export async function ormGetUndoSnapshot(
  userId: string
): Promise<UndoSnapshotRecord | null> {
  const safeUserId = assertNonEmptyUserId(userId);
  const db = getOrmDb();
  const rows = await db
    .select()
    .from(undoSnapshotsTable)
    .where(eq(undoSnapshotsTable.userId, safeUserId));
  const row = rows[0];
  if (!row) return null;
  if (row.expiresAtMs <= Date.now()) {
    await db
      .delete(undoSnapshotsTable)
      .where(eq(undoSnapshotsTable.userId, safeUserId));
    return null;
  }
  return {
    id: row.id,
    userId: row.userId,
    label: row.label,
    payloadJson: row.payloadJson,
    createdAtMs: row.createdAtMs,
    expiresAtMs: row.expiresAtMs,
  };
}

export async function ormDeleteUndoSnapshot(userId: string): Promise<void> {
  const safeUserId = assertNonEmptyUserId(userId);
  const db = getOrmDb();
  await db
    .delete(undoSnapshotsTable)
    .where(eq(undoSnapshotsTable.userId, safeUserId));
}

export async function ormGetImportJobs(userId: string): Promise<ImportJob[]> {
  const safeUserId = assertNonEmptyUserId(userId);
  const db = getOrmDb();
  const rows = await db
    .select()
    .from(importJobsTable)
    .where(eq(importJobsTable.userId, safeUserId))
    .orderBy(desc(importJobsTable.createdAt));

  return rows.map((r) => {
    const createdIds = JSON.parse(r.createdIdsJson || "{}") as {
      workIds?: string[];
      editionIds?: string[];
      itemIds?: string[];
      readingIds?: string[];
      reviewIds?: string[];
    };
    return {
      id: r.id,
      userId: r.userId,
      source: (r.source as ImportJob["source"]) || "template",
      status: (r.status as ImportJob["status"]) || "done",
      totalRows: r.totalRows,
      importedRows: r.importedRows,
      skippedDuplicates: r.skippedDuplicates,
      failedRows: r.failedRows,
      pendingReview: JSON.parse(
        r.pendingReviewJson || "[]"
      ) as ImportPendingItem[],
      createdWorkIds: createdIds.workIds ?? [],
      createdEditionIds: createdIds.editionIds ?? [],
      createdItemIds: createdIds.itemIds ?? [],
      createdReadingIds: createdIds.readingIds ?? [],
      createdReviewIds: createdIds.reviewIds ?? [],
      createdAt: r.createdAt,
    };
  });
}

export async function ormInsertImportJob(job: ImportJob): Promise<void> {
  const db = getOrmDb();
  await db.insert(importJobsTable).values({
    id: job.id,
    userId: assertNonEmptyUserId(job.userId),
    source: job.source,
    status: job.status,
    totalRows: job.totalRows,
    importedRows: job.importedRows,
    skippedDuplicates: job.skippedDuplicates,
    failedRows: job.failedRows,
    pendingReviewJson: JSON.stringify(job.pendingReview),
    createdIdsJson: JSON.stringify({
      workIds: job.createdWorkIds,
      editionIds: job.createdEditionIds,
      itemIds: job.createdItemIds,
      readingIds: job.createdReadingIds,
      reviewIds: job.createdReviewIds,
    }),
    createdAt: job.createdAt,
  });
}

export async function ormUpdateImportJobStatus(
  jobId: string,
  userId: string,
  status: ImportJob["status"]
): Promise<void> {
  const db = getOrmDb();
  await db
    .update(importJobsTable)
    .set({ status })
    .where(
      and(
        eq(importJobsTable.id, jobId),
        eq(importJobsTable.userId, assertNonEmptyUserId(userId))
      )
    );
}

// ============================================================================
// CARGA INICIAL E SINCRONIZAÇÃO DE WORKSPACE
// ============================================================================

export async function ormSeedWorkspace(ws: {
  profile: UserProfile;
  passwordHashSim: string;
  works: Work[];
  editions: Edition[];
  shelves: Shelf[];
  items: LibraryItem[];
  wishlist: WishlistItem[];
  readings: Reading[];
  reviews: Review[];
  goals: ReadingGoal[];
}): Promise<void> {
  const existing = await ormFindUserById(ws.profile.id);
  if (existing) {
    return;
  }

  const testSqlite = getTestSqliteDatabase();
  if (testSqlite) {
    testSqlite.exec("BEGIN IMMEDIATE;");
  }
  try {
    await ormCreateUser({
      id: ws.profile.id,
      email: ws.profile.email,
      displayName: ws.profile.displayName,
      passwordHash: ws.passwordHashSim,
      locale: ws.profile.locale,
      timezone: ws.profile.timezone,
      theme: ws.profile.theme,
      defaultCurrency: ws.profile.defaultCurrency,
      threeD: ws.profile.threeD,
      goalsCountRereads: ws.profile.goalsCountRereads,
      maxSimultaneousReadings: ws.profile.maxSimultaneousReadings,
      telemetryOptOut: ws.profile.telemetryOptOut,
      onboardingCompleted: ws.profile.onboardingCompleted,
      acceptedTermsVersion: ws.profile.acceptedTermsVersion,
      acceptedTermsAt: ws.profile.acceptedTermsAt,
      createdAt: new Date().toISOString(),
    });

    for (const w of ws.works) {
      await ormInsertWork(w);
    }
    for (const ed of ws.editions) {
      await ormInsertEdition(ed);
    }
    await ormInsertShelves(ws.shelves);
    const editionsById = new Map(ws.editions.map((e) => [e.id, e]));
    for (const it of ws.items) {
      const ed = editionsById.get(it.editionId);
      await ormInsertLibraryItem(it, {
        coverUrl: ed?.coverUrl ?? null,
        coverSource: ed?.coverSource ?? null,
        coverLocked: Boolean(ed?.coverLocked),
        coverSelectedAt: ed?.coverSelectedAt ?? null,
        spineColor: ed?.coverColor ?? null,
        spineAccent: ed?.coverAccentColor ?? null,
      });
    }
    for (const r of ws.readings) {
      await ormInsertReading(r);
    }
    for (const rev of ws.reviews) {
      await ormUpsertReview(rev);
    }
    for (const g of ws.goals) {
      await ormInsertGoal(g);
    }
    for (const wish of ws.wishlist) {
      await ormInsertWishlistItem(wish);
    }
    if (testSqlite) {
      testSqlite.exec("COMMIT;");
    }
  } catch (err) {
    if (testSqlite) {
      try {
        testSqlite.exec("ROLLBACK;");
      } catch {
        // ignora se a transação já foi desfeita
      }
    }
    throw err;
  }
}

export interface HydratedD1Workspace {
  user: NonNullable<Awaited<ReturnType<typeof ormFindUserById>>>;
  works: Work[];
  editions: Edition[];
  shelves: Shelf[];
  items: LibraryItem[];
  readings: Reading[];
  reviews: Review[];
  goals: ReadingGoal[];
  wishlist: WishlistItem[];
  settingsRow: Awaited<ReturnType<typeof ormGetUserSettings>>;
}

/**
 * Reidrata o workspace completo de um usuário real a partir do Cloudflare D1,
 * permitindo que qualquer isolate do Worker restaure a sessão após cold start.
 * Aplica escolhas de capa/lombada gravadas por usuário em `library_items`.
 */
export async function ormLoadUserWorkspace(
  userId: string
): Promise<HydratedD1Workspace | null> {
  const safeUserId = assertNonEmptyUserId(userId);
  const user = await ormFindUserById(safeUserId);
  if (!user) return null;

  const db = getOrmDb();
  const [
    works,
    editions,
    shelves,
    rawItemRows,
    readings,
    reviews,
    goals,
    wishlist,
    settingsRow,
  ] = await Promise.all([
    ormGetWorks(safeUserId),
    ormGetEditions(safeUserId),
    ormGetShelves(safeUserId),
    db
      .select()
      .from(libraryItemsTable)
      .where(eq(libraryItemsTable.userId, safeUserId))
      .orderBy(asc(libraryItemsTable.shelfPosition)),
    ormGetReadings(safeUserId),
    ormGetReviews(safeUserId),
    ormGetGoals(safeUserId),
    ormGetWishlist(safeUserId),
    ormGetUserSettings(safeUserId),
  ]);

  const itemCoverByEditionId = new Map<
    string,
    {
      coverUrl?: string;
      coverSource?: Edition["coverSource"];
      coverLocked: boolean;
      coverSelectedAt?: string;
      spineColor?: string;
      spineAccent?: string;
    }
  >();

  const items: LibraryItem[] = rawItemRows.map((r) => {
    if (
      r.coverUrl ||
      r.coverLocked ||
      r.spineColor ||
      r.spineAccent ||
      r.coverSource
    ) {
      itemCoverByEditionId.set(r.editionId, {
        coverUrl: r.coverUrl ?? undefined,
        coverSource: (r.coverSource as Edition["coverSource"]) ?? null,
        coverLocked: Boolean(r.coverLocked),
        coverSelectedAt: r.coverSelectedAt ?? undefined,
        spineColor: r.spineColor ?? undefined,
        spineAccent: r.spineAccent ?? undefined,
      });
    }
    return {
      id: r.id,
      userId: r.userId,
      editionId: r.editionId,
      shelfId: r.shelfId,
      shelfPosition: r.shelfPosition,
      status: r.status as OwnershipStatus,
      pricePaid: r.pricePaid ?? undefined,
      currency: r.currency,
      acquiredOn: r.acquiredOn ?? undefined,
      store: r.store ?? undefined,
      condition: (r.condition as LibraryItem["condition"]) ?? undefined,
      notes: r.notes ?? undefined,
      importBatchId: r.importBatchId ?? undefined,
      createdAt: r.createdAt,
    };
  });

  // Prioriza escolha de capa/lombada salva por usuário em `library_items`
  const scopedEditions = editions.map((ed) => {
    const override = itemCoverByEditionId.get(ed.id);
    if (!override) return ed;
    return {
      ...ed,
      coverUrl: override.coverUrl ?? ed.coverUrl,
      coverSource: override.coverSource ?? ed.coverSource,
      coverLocked: override.coverLocked || Boolean(ed.coverLocked),
      coverSelectedAt: override.coverSelectedAt ?? ed.coverSelectedAt,
      coverColor: override.spineColor ?? ed.coverColor,
      coverAccentColor: override.spineAccent ?? ed.coverAccentColor,
    };
  });

  return {
    user,
    works,
    editions: scopedEditions,
    shelves,
    items,
    readings,
    reviews,
    goals,
    wishlist,
    settingsRow,
  };
}

export function mapUserRowToProfile(
  row: typeof usersTable.$inferSelect
): UserProfile {
  let preferredFormats: ShelfKind[] = ["physical", "digital", "audio"];
  if (row.preferredFormatsJson) {
    try {
      const parsed = JSON.parse(row.preferredFormatsJson);
      if (Array.isArray(parsed) && parsed.length > 0) {
        preferredFormats = parsed as ShelfKind[];
      }
    } catch {
      // mantém padrão
    }
  }
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    locale: "pt-BR",
    timezone: row.timezone || "America/Sao_Paulo",
    defaultCurrency: (row.defaultCurrency as "BRL" | "USD" | "EUR") || "BRL",
    theme: (row.theme as UserProfile["theme"]) || DEFAULT_THEME_ID,
    density: (row.density as UserProfile["density"]) || DEFAULT_DENSITY,
    motion: (row.motion as UserProfile["motion"]) || DEFAULT_MOTION,
    fx: (row.fx as UserProfile["fx"]) || DEFAULT_FX,
    threeD: (row.threeD as UserProfile["threeD"]) || "auto",
    goalsCountRereads: Boolean(row.goalsCountRereads),
    maxSimultaneousReadings: row.maxSimultaneousReadings ?? 5,
    telemetryOptOut: Boolean(row.telemetryOptOut),
    onboardingCompleted: Boolean(row.onboardingCompleted),
    onboardingGoal:
      (row.onboardingGoal as UserProfile["onboardingGoal"]) ?? undefined,
    preferredFormats,
    acceptedTermsVersion: row.acceptedTermsVersion || "1.0",
    acceptedTermsAt: row.acceptedTermsAt,
  };
}

export function mapSettingsRowToUserSettings(
  row: typeof userSettingsTable.$inferSelect | null,
  profile: UserProfile
): UserSettings {
  const defaults: UserSettings = {
    userId: profile.id,
    theme: profile.theme ?? DEFAULT_THEME_ID,
    density: profile.density ?? DEFAULT_DENSITY,
    motion: profile.motion ?? DEFAULT_MOTION,
    fx: profile.fx ?? DEFAULT_FX,
    shelfLayout: structuredClone(EMPTY_PERSISTED_SHELF_LAYOUT),
    ambientPreferences: structuredClone(
      profile.focusAmbientPreferences ?? DEFAULT_AMBIENT_PREFERENCES
    ),
    focusDefaultMode: "free",
    hapticsEnabled: true,
    onboardingGuide: {
      dismissed: false,
      reopened: false,
      completedSteps: [],
    },
    updatedAt: new Date().toISOString(),
  };
  if (!row) return defaults;
  try {
    return {
      ...defaults,
      theme: (row.theme as UserSettings["theme"]) || defaults.theme,
      density: (row.density as UserSettings["density"]) || defaults.density,
      motion: (row.motion as UserSettings["motion"]) || defaults.motion,
      fx: (row.fx as UserSettings["fx"]) || defaults.fx,
      shelfLayout: row.shelfLayoutJson
        ? JSON.parse(row.shelfLayoutJson)
        : defaults.shelfLayout,
      ambientPreferences: row.ambientPreferencesJson
        ? JSON.parse(row.ambientPreferencesJson)
        : defaults.ambientPreferences,
      focusDefaultMode:
        (row.focusDefaultMode as UserSettings["focusDefaultMode"]) ||
        defaults.focusDefaultMode,
      hapticsEnabled:
        row.hapticsEnabled !== undefined && row.hapticsEnabled !== null
          ? Boolean(row.hapticsEnabled)
          : defaults.hapticsEnabled,
      onboardingGuide: row.onboardingGuideJson
        ? JSON.parse(row.onboardingGuideJson)
        : defaults.onboardingGuide,
      updatedAt: row.updatedAt,
    };
  } catch {
    return defaults;
  }
}

export interface LibraryItemCoverOverride {
  coverUrl?: string;
  coverSource?: Edition["coverSource"];
  coverLocked: boolean;
  coverSelectedAt?: string;
  spineColor?: string;
  spineAccent?: string;
}

export async function ormGetLibraryItemsWithCoverOverrides(
  userId: string
): Promise<{
  items: LibraryItem[];
  coverByEditionId: Map<string, LibraryItemCoverOverride>;
}> {
  const safeUserId = assertNonEmptyUserId(userId);
  const db = getOrmDb();
  const rawItemRows = await db
    .select()
    .from(libraryItemsTable)
    .where(eq(libraryItemsTable.userId, safeUserId))
    .orderBy(asc(libraryItemsTable.shelfPosition));

  const coverByEditionId = new Map<string, LibraryItemCoverOverride>();
  const items: LibraryItem[] = rawItemRows.map((r) => {
    if (
      r.coverUrl ||
      r.coverLocked ||
      r.spineColor ||
      r.spineAccent ||
      r.coverSource
    ) {
      coverByEditionId.set(r.editionId, {
        coverUrl: r.coverUrl ?? undefined,
        coverSource: (r.coverSource as Edition["coverSource"]) ?? null,
        coverLocked: Boolean(r.coverLocked),
        coverSelectedAt: r.coverSelectedAt ?? undefined,
        spineColor: r.spineColor ?? undefined,
        spineAccent: r.spineAccent ?? undefined,
      });
    }
    return {
      id: r.id,
      userId: r.userId,
      editionId: r.editionId,
      shelfId: r.shelfId,
      shelfPosition: r.shelfPosition,
      status: r.status as OwnershipStatus,
      pricePaid: r.pricePaid ?? undefined,
      currency: r.currency,
      acquiredOn: r.acquiredOn ?? undefined,
      store: r.store ?? undefined,
      condition: (r.condition as LibraryItem["condition"]) ?? undefined,
      notes: r.notes ?? undefined,
      createdAt: r.createdAt,
    };
  });

  return { items, coverByEditionId };
}

export async function ormUpdateWork(
  workId: string,
  userId: string,
  partial: Partial<
    Pick<
      Work,
      | "title"
      | "originalTitle"
      | "originalLanguage"
      | "contributors"
      | "firstPublishedYear"
      | "primaryGenre"
      | "description"
      | "fingerprint"
    >
  >
): Promise<void> {
  const db = getOrmDb();
  await db
    .update(worksTable)
    .set({
      ...(partial.title !== undefined ? { title: partial.title } : {}),
      ...(partial.originalTitle !== undefined
        ? { originalTitle: partial.originalTitle ?? null }
        : {}),
      ...(partial.originalLanguage !== undefined
        ? { originalLanguage: partial.originalLanguage ?? null }
        : {}),
      ...(partial.contributors !== undefined
        ? { contributorsJson: JSON.stringify(partial.contributors) }
        : {}),
      ...(partial.firstPublishedYear !== undefined
        ? { firstPublishedYear: partial.firstPublishedYear ?? null }
        : {}),
      ...(partial.primaryGenre !== undefined
        ? { primaryGenre: partial.primaryGenre ?? null }
        : {}),
      ...(partial.description !== undefined
        ? { description: partial.description ?? null }
        : {}),
      ...(partial.fingerprint !== undefined
        ? { fingerprint: partial.fingerprint }
        : {}),
    })
    .where(
      and(
        eq(worksTable.id, workId),
        eq(worksTable.userId, assertNonEmptyUserId(userId))
      )
    );
}

export async function ormUpdateEdition(
  editionId: string,
  userId: string,
  partial: Partial<
    Pick<
      Edition,
      | "isbn13"
      | "isbn10"
      | "title"
      | "subtitle"
      | "publisher"
      | "format"
      | "pages"
      | "durationSeconds"
      | "publishedOn"
      | "editionLabel"
      | "heightMm"
      | "widthMm"
      | "thicknessMm"
      | "coverUrl"
      | "coverSource"
      | "coverLocked"
      | "coverSelectedAt"
      | "coverColor"
      | "coverAccentColor"
      | "contributors"
      | "language"
    >
  >
): Promise<void> {
  const db = getOrmDb();
  await db
    .update(editionsTable)
    .set({
      ...(partial.isbn13 !== undefined
        ? { isbn13: partial.isbn13 ?? null }
        : {}),
      ...(partial.isbn10 !== undefined
        ? { isbn10: partial.isbn10 ?? null }
        : {}),
      ...(partial.title !== undefined ? { title: partial.title } : {}),
      ...(partial.subtitle !== undefined
        ? { subtitle: partial.subtitle ?? null }
        : {}),
      ...(partial.publisher !== undefined
        ? { publisher: partial.publisher ?? null }
        : {}),
      ...(partial.format !== undefined ? { format: partial.format } : {}),
      ...(partial.pages !== undefined ? { pages: partial.pages ?? null } : {}),
      ...(partial.durationSeconds !== undefined
        ? { durationSeconds: partial.durationSeconds ?? null }
        : {}),
      ...(partial.publishedOn !== undefined
        ? { publishedOn: partial.publishedOn ?? null }
        : {}),
      ...(partial.editionLabel !== undefined
        ? { editionLabel: partial.editionLabel ?? null }
        : {}),
      ...(partial.heightMm !== undefined
        ? { heightMm: partial.heightMm ?? null }
        : {}),
      ...(partial.widthMm !== undefined
        ? { widthMm: partial.widthMm ?? null }
        : {}),
      ...(partial.thicknessMm !== undefined
        ? { thicknessMm: partial.thicknessMm ?? null }
        : {}),
      ...(partial.coverUrl !== undefined
        ? { coverUrl: partial.coverUrl ?? null }
        : {}),
      ...(partial.coverSource !== undefined
        ? { coverSource: partial.coverSource ?? null }
        : {}),
      ...(partial.coverLocked !== undefined
        ? { coverLocked: Boolean(partial.coverLocked) }
        : {}),
      ...(partial.coverSelectedAt !== undefined
        ? { coverSelectedAt: partial.coverSelectedAt ?? null }
        : {}),
      ...(partial.coverColor !== undefined
        ? { coverColor: partial.coverColor ?? null }
        : {}),
      ...(partial.coverAccentColor !== undefined
        ? { coverAccentColor: partial.coverAccentColor ?? null }
        : {}),
      ...(partial.contributors !== undefined
        ? { contributorsJson: JSON.stringify(partial.contributors) }
        : {}),
      ...(partial.language !== undefined ? { language: partial.language } : {}),
    })
    .where(
      and(
        eq(editionsTable.id, editionId),
        eq(editionsTable.userId, assertNonEmptyUserId(userId))
      )
    );
}

export async function ormUpdateLibraryItem(
  itemId: string,
  userId: string,
  partial: Partial<
    Pick<
      LibraryItem,
      | "shelfId"
      | "shelfPosition"
      | "status"
      | "pricePaid"
      | "currency"
      | "acquiredOn"
      | "store"
      | "condition"
      | "notes"
    >
  >
): Promise<void> {
  const db = getOrmDb();
  await db
    .update(libraryItemsTable)
    .set({
      ...(partial.shelfId !== undefined ? { shelfId: partial.shelfId } : {}),
      ...(partial.shelfPosition !== undefined
        ? { shelfPosition: partial.shelfPosition }
        : {}),
      ...(partial.status !== undefined ? { status: partial.status } : {}),
      ...(partial.pricePaid !== undefined
        ? { pricePaid: partial.pricePaid ?? null }
        : {}),
      ...(partial.currency !== undefined ? { currency: partial.currency } : {}),
      ...(partial.acquiredOn !== undefined
        ? { acquiredOn: partial.acquiredOn ?? null }
        : {}),
      ...(partial.store !== undefined ? { store: partial.store ?? null } : {}),
      ...(partial.condition !== undefined
        ? { condition: partial.condition ?? null }
        : {}),
      ...(partial.notes !== undefined ? { notes: partial.notes ?? null } : {}),
    })
    .where(
      and(
        eq(libraryItemsTable.id, itemId),
        eq(libraryItemsTable.userId, assertNonEmptyUserId(userId))
      )
    );
}

export async function ormDeleteLibraryItem(
  itemId: string,
  userId: string
): Promise<void> {
  const db = getOrmDb();
  await db
    .delete(libraryItemsTable)
    .where(
      and(
        eq(libraryItemsTable.id, itemId),
        eq(libraryItemsTable.userId, assertNonEmptyUserId(userId))
      )
    );
}

export async function ormUpdateShelfSortMode(
  shelfId: string,
  userId: string,
  sortMode: Shelf["sortMode"]
): Promise<void> {
  const db = getOrmDb();
  await db
    .update(shelvesTable)
    .set({ sortMode })
    .where(
      and(
        eq(shelvesTable.id, shelfId),
        eq(shelvesTable.userId, assertNonEmptyUserId(userId))
      )
    );
}

export async function ormDeleteReview(
  reviewId: string,
  userId: string
): Promise<void> {
  const db = getOrmDb();
  await db
    .delete(reviewsTable)
    .where(
      and(
        eq(reviewsTable.id, reviewId),
        eq(reviewsTable.userId, assertNonEmptyUserId(userId))
      )
    );
}

export async function ormUpdateWishlistItem(
  wishId: string,
  userId: string,
  partial: Partial<
    Pick<
      WishlistItem,
      | "editionId"
      | "priority"
      | "targetPrice"
      | "currency"
      | "whereToBuy"
      | "notes"
      | "status"
      | "resolvedAt"
      | "libraryItemId"
    >
  >
): Promise<void> {
  const db = getOrmDb();
  await db
    .update(wishlistTable)
    .set({
      ...(partial.editionId !== undefined
        ? { editionId: partial.editionId ?? null }
        : {}),
      ...(partial.priority !== undefined ? { priority: partial.priority } : {}),
      ...(partial.targetPrice !== undefined
        ? { targetPrice: partial.targetPrice ?? null }
        : {}),
      ...(partial.currency !== undefined ? { currency: partial.currency } : {}),
      ...(partial.whereToBuy !== undefined
        ? { whereToBuy: partial.whereToBuy ?? null }
        : {}),
      ...(partial.notes !== undefined ? { notes: partial.notes ?? null } : {}),
      ...(partial.status !== undefined ? { status: partial.status } : {}),
      ...(partial.resolvedAt !== undefined
        ? { resolvedAt: partial.resolvedAt ?? null }
        : {}),
      ...(partial.libraryItemId !== undefined
        ? { libraryItemId: partial.libraryItemId ?? null }
        : {}),
    })
    .where(
      and(
        eq(wishlistTable.id, wishId),
        eq(wishlistTable.userId, assertNonEmptyUserId(userId))
      )
    );
}

/**
 * Busca enxuta de detalhe de livro (`/livros/[id]`) sem hidratar todo o acervo do usuário.
 * Aceita `id` sendo `work.id`, `library_items.id` ou `editions.id`.
 */
export async function ormGetBookDetailById(
  userId: string,
  id: string
): Promise<{
  work: Work;
  editions: Edition[];
  primaryEditionId?: string;
  items: Array<LibraryItem & { shelf?: Shelf }>;
  readings: Reading[];
  review?: Review;
  wishlistItem?: WishlistItem;
} | null> {
  const safeUserId = assertNonEmptyUserId(userId);
  const db = getOrmDb();

  let workId: string | null = null;
  let preferredEditionId: string | undefined;

  const [directWorkRows, directItemRows, directEditionRows] = await Promise.all(
    [
      db
        .select()
        .from(worksTable)
        .where(and(eq(worksTable.id, id), eq(worksTable.userId, safeUserId))),
      db
        .select()
        .from(libraryItemsTable)
        .where(
          and(
            eq(libraryItemsTable.id, id),
            eq(libraryItemsTable.userId, safeUserId)
          )
        ),
      db
        .select()
        .from(editionsTable)
        .where(
          and(eq(editionsTable.id, id), eq(editionsTable.userId, safeUserId))
        ),
    ]
  );

  let workRow = directWorkRows[0] ?? null;
  if (workRow) {
    workId = workRow.id;
  } else if (directItemRows[0]) {
    const itemEdRows = await db
      .select()
      .from(editionsTable)
      .where(
        and(
          eq(editionsTable.id, directItemRows[0].editionId),
          eq(editionsTable.userId, safeUserId)
        )
      );
    if (itemEdRows[0]) {
      preferredEditionId = itemEdRows[0].id;
      workId = itemEdRows[0].workId;
    }
  } else if (directEditionRows[0]) {
    preferredEditionId = directEditionRows[0].id;
    workId = directEditionRows[0].workId;
  }

  if (!workId) return null;
  if (!workRow) {
    const found = await db
      .select()
      .from(worksTable)
      .where(and(eq(worksTable.id, workId), eq(worksTable.userId, safeUserId)));
    workRow = found[0] ?? null;
  }
  if (!workRow) return null;

  const [editionRows, readingRows, reviewRows, wishRows, shelves] =
    await Promise.all([
      db
        .select()
        .from(editionsTable)
        .where(
          and(
            eq(editionsTable.workId, workId),
            eq(editionsTable.userId, safeUserId)
          )
        ),
      db
        .select()
        .from(readingsTable)
        .where(
          and(
            eq(readingsTable.workId, workId),
            eq(readingsTable.userId, safeUserId)
          )
        )
        .orderBy(desc(readingsTable.updatedAt)),
      db
        .select()
        .from(reviewsTable)
        .where(
          and(
            eq(reviewsTable.workId, workId),
            eq(reviewsTable.userId, safeUserId)
          )
        ),
      db
        .select()
        .from(wishlistTable)
        .where(
          and(
            eq(wishlistTable.workId, workId),
            eq(wishlistTable.userId, safeUserId)
          )
        ),
      ormGetShelves(safeUserId),
    ]);

  const itemRowsNested = await Promise.all(
    editionRows.map((ed) =>
      db
        .select()
        .from(libraryItemsTable)
        .where(
          and(
            eq(libraryItemsTable.userId, safeUserId),
            eq(libraryItemsTable.editionId, ed.id)
          )
        )
    )
  );
  const rawItems = itemRowsNested.flat();
  const coverByEd = new Map<string, LibraryItemCoverOverride>();
  for (const r of rawItems) {
    if (
      r.coverUrl ||
      r.coverLocked ||
      r.spineColor ||
      r.spineAccent ||
      r.coverSource
    ) {
      coverByEd.set(r.editionId, {
        coverUrl: r.coverUrl ?? undefined,
        coverSource: (r.coverSource as Edition["coverSource"]) ?? null,
        coverLocked: Boolean(r.coverLocked),
        coverSelectedAt: r.coverSelectedAt ?? undefined,
        spineColor: r.spineColor ?? undefined,
        spineAccent: r.spineAccent ?? undefined,
      });
    }
  }

  const work: Work = {
    id: workRow.id,
    ownerId: workRow.userId,
    title: workRow.title,
    originalTitle: workRow.originalTitle ?? undefined,
    originalLanguage: workRow.originalLanguage ?? "pt-BR",
    contributors: JSON.parse(workRow.contributorsJson || "[]") as Contributor[],
    firstPublishedYear: workRow.firstPublishedYear ?? undefined,
    primaryGenre: workRow.primaryGenre ?? undefined,
    description: workRow.description ?? undefined,
    fingerprint: workRow.fingerprint,
    source: (workRow.source as Work["source"]) ?? "manual",
    createdAt: workRow.createdAt,
  };

  const editions: Edition[] = editionRows.map((r) => {
    const ov = coverByEd.get(r.id);
    return {
      id: r.id,
      workId: r.workId,
      ownerId: r.userId,
      isbn13: r.isbn13 ?? undefined,
      isbn10: r.isbn10 ?? undefined,
      title: r.title,
      subtitle: r.subtitle ?? undefined,
      publisher: r.publisher ?? undefined,
      language: r.language ?? "pt-BR",
      format: r.format as BookFormat,
      pages: r.pages ?? undefined,
      durationSeconds: r.durationSeconds ?? undefined,
      publishedOn: r.publishedOn ?? undefined,
      editionLabel: r.editionLabel ?? undefined,
      heightMm: r.heightMm ?? undefined,
      widthMm: r.widthMm ?? undefined,
      thicknessMm: r.thicknessMm ?? undefined,
      coverUrl: ov?.coverUrl ?? r.coverUrl ?? undefined,
      coverSource:
        ov?.coverSource ?? (r.coverSource as Edition["coverSource"]) ?? null,
      coverLocked: Boolean(ov?.coverLocked || r.coverLocked),
      coverSelectedAt: ov?.coverSelectedAt ?? r.coverSelectedAt ?? undefined,
      coverColor: ov?.spineColor ?? r.coverColor ?? undefined,
      coverAccentColor: ov?.spineAccent ?? r.coverAccentColor ?? undefined,
      contributors: JSON.parse(r.contributorsJson || "[]") as Contributor[],
      source: (r.source as Edition["source"]) ?? "manual",
      createdAt: r.createdAt,
    };
  });

  const shelvesById = new Map(shelves.map((s) => [s.id, s]));
  const items = rawItems.map((r) => ({
    id: r.id,
    userId: r.userId,
    editionId: r.editionId,
    shelfId: r.shelfId,
    shelfPosition: r.shelfPosition,
    status: r.status as OwnershipStatus,
    pricePaid: r.pricePaid ?? undefined,
    currency: r.currency,
    acquiredOn: r.acquiredOn ?? undefined,
    store: r.store ?? undefined,
    condition: (r.condition as LibraryItem["condition"]) ?? undefined,
    notes: r.notes ?? undefined,
    importBatchId: r.importBatchId ?? undefined,
    createdAt: r.createdAt,
    shelf: shelvesById.get(r.shelfId),
  }));

  const readings: Reading[] = readingRows.map((r) => ({
    id: r.id,
    userId: r.userId,
    workId: r.workId,
    editionId: r.editionId ?? undefined,
    libraryItemId: r.libraryItemId ?? undefined,
    format: r.format as BookFormat,
    status: r.status as ReadingStatus,
    startedOn: r.startedOn ?? undefined,
    finishedOn: r.finishedOn ?? undefined,
    progressUnit: r.progressUnit as ProgressUnit,
    progressValue: r.progressValue,
    progressTotal: r.progressTotal ?? undefined,
    dailyLogs: r.dailyLogsJson
      ? (JSON.parse(r.dailyLogsJson) as Reading["dailyLogs"])
      : undefined,
    countsForGoals: r.countsForGoals,
    notes: r.notes ?? undefined,
    abandonReason: r.abandonReason ?? undefined,
    importBatchId: r.importBatchId ?? undefined,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  }));

  const revRow = reviewRows[0];
  const review: Review | undefined = revRow
    ? {
        id: revRow.id,
        userId: revRow.userId,
        workId: revRow.workId,
        rating: revRow.rating,
        narrationRating: revRow.narrationRating ?? undefined,
        body: revRow.body ?? undefined,
        isPrivate: revRow.isPrivate,
        importBatchId: revRow.importBatchId ?? undefined,
        updatedAt: revRow.updatedAt,
      }
    : undefined;

  const activeWishRow = wishRows.find((w) => w.status === "wanted");
  const wishlistItem: WishlistItem | undefined = activeWishRow
    ? {
        id: activeWishRow.id,
        userId: activeWishRow.userId,
        workId: activeWishRow.workId,
        editionId: activeWishRow.editionId ?? undefined,
        priority: activeWishRow.priority as WishlistItem["priority"],
        targetPrice: activeWishRow.targetPrice ?? undefined,
        currency: activeWishRow.currency,
        whereToBuy: activeWishRow.whereToBuy ?? undefined,
        notes: activeWishRow.notes ?? undefined,
        status: activeWishRow.status as WishStatus,
        resolvedAt: activeWishRow.resolvedAt ?? undefined,
        libraryItemId: activeWishRow.libraryItemId ?? undefined,
        createdAt: activeWishRow.createdAt,
      }
    : undefined;

  return {
    work,
    editions,
    primaryEditionId: preferredEditionId,
    items,
    readings,
    review,
    wishlistItem,
  };
}

export async function ormFindEditionByIsbn(
  userId: string,
  isbn13: string
): Promise<{ edition: Edition; work: Work | null } | null> {
  const safeUserId = assertNonEmptyUserId(userId);
  const db = getOrmDb();
  const rows = await db
    .select()
    .from(editionsTable)
    .where(
      and(
        eq(editionsTable.userId, safeUserId),
        eq(editionsTable.isbn13, isbn13)
      )
    );
  const r = rows[0];
  if (!r) return null;
  const work = await ormGetWorkById(r.workId, safeUserId);
  return {
    edition: {
      id: r.id,
      workId: r.workId,
      ownerId: r.userId,
      isbn13: r.isbn13 ?? undefined,
      isbn10: r.isbn10 ?? undefined,
      title: r.title,
      subtitle: r.subtitle ?? undefined,
      publisher: r.publisher ?? undefined,
      language: r.language ?? "pt-BR",
      format: r.format as BookFormat,
      pages: r.pages ?? undefined,
      durationSeconds: r.durationSeconds ?? undefined,
      publishedOn: r.publishedOn ?? undefined,
      editionLabel: r.editionLabel ?? undefined,
      heightMm: r.heightMm ?? undefined,
      widthMm: r.widthMm ?? undefined,
      thicknessMm: r.thicknessMm ?? undefined,
      coverUrl: r.coverUrl ?? undefined,
      coverSource: (r.coverSource as Edition["coverSource"]) ?? null,
      coverLocked: Boolean(r.coverLocked),
      coverSelectedAt: r.coverSelectedAt ?? undefined,
      coverColor: r.coverColor ?? undefined,
      coverAccentColor: r.coverAccentColor ?? undefined,
      contributors: JSON.parse(r.contributorsJson || "[]") as Contributor[],
      source: (r.source as Edition["source"]) ?? "manual",
      createdAt: r.createdAt,
    },
    work,
  };
}

export type CoverFileAllowedContentType =
  "image/webp" | "image/jpeg" | "image/png";

export interface CoverFileUpsertInput {
  id: string;
  editionId: string;
  contentType: CoverFileAllowedContentType;
  bytes: Uint8Array;
  byteSize: number;
  sha256: string;
  createdAt: string;
  updatedAt: string;
}

export interface CoverFileRecord {
  id: string;
  userId: string;
  editionId: string;
  contentType: CoverFileAllowedContentType;
  bytes: Uint8Array;
  byteSize: number;
  sha256: string;
  createdAt: string;
  updatedAt: string;
}

export interface CoverQuotaUsage {
  count: number;
  totalBytes: number;
}

function normalizeD1Blob(raw: unknown): Uint8Array | null {
  if (!raw) return null;
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (Array.isArray(raw)) {
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) {
      out[i] = Number(raw[i]) & 0xff;
    }
    return out;
  }
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  return null;
}

function normalizeCoverFileContentType(
  raw: unknown
): CoverFileAllowedContentType | null {
  if (raw === "image/webp" || raw === "image/jpeg" || raw === "image/png") {
    return raw;
  }
  return null;
}

function buildUpsertCoverFileStmt(
  d1: ReturnType<typeof getD1Database>,
  safeUserId: string,
  file: CoverFileUpsertInput
) {
  return d1
    .prepare(
      `INSERT INTO cover_files (
        id, user_id, edition_id, content_type, bytes, byte_size, sha256, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, edition_id) DO UPDATE SET
        id = excluded.id,
        content_type = excluded.content_type,
        bytes = excluded.bytes,
        byte_size = excluded.byte_size,
        sha256 = excluded.sha256,
        updated_at = excluded.updated_at`
    )
    .bind(
      file.id,
      safeUserId,
      file.editionId,
      file.contentType,
      file.bytes,
      file.byteSize,
      file.sha256,
      file.createdAt,
      file.updatedAt
    );
}

/**
 * ÚNICA consulta autorizada a ler a coluna `bytes` de `cover_files`.
 * Deve ser chamada exclusivamente pela rota dedicada `/api/covers/file/...`.
 */
export async function ormGetCoverFileByEdition(
  userId: string,
  editionId: string
): Promise<CoverFileRecord | null> {
  const safeUserId = assertNonEmptyUserId(userId);
  const safeEditionId = editionId.trim();
  if (!safeEditionId) return null;

  const d1 = getD1Database();
  const row = await d1
    .prepare(
      `SELECT id, user_id, edition_id, content_type, bytes, byte_size, sha256, created_at, updated_at
       FROM cover_files
       WHERE user_id = ? AND edition_id = ?
       LIMIT 1`
    )
    .bind(safeUserId, safeEditionId)
    .first<Record<string, unknown>>();

  if (!row) return null;
  const contentType = normalizeCoverFileContentType(row.content_type);
  const bytes = normalizeD1Blob(row.bytes);
  if (!contentType || !bytes || bytes.byteLength === 0) return null;

  return {
    id: String(row.id ?? ""),
    userId: String(row.user_id ?? safeUserId),
    editionId: String(row.edition_id ?? safeEditionId),
    contentType,
    bytes,
    byteSize: Number(row.byte_size ?? bytes.byteLength),
    sha256: String(row.sha256 ?? ""),
    createdAt: String(row.created_at ?? ""),
    updatedAt: String(row.updated_at ?? ""),
  };
}

/** Verifica existência em `cover_files` sem jamais ler `bytes`. */
export async function ormHasCoverFileForEdition(
  userId: string,
  editionId: string
): Promise<boolean> {
  const safeUserId = assertNonEmptyUserId(userId);
  const safeEditionId = editionId.trim();
  if (!safeEditionId) return false;

  const d1 = getD1Database();
  const row = await d1
    .prepare(
      `SELECT 1 AS found FROM cover_files WHERE user_id = ? AND edition_id = ? LIMIT 1`
    )
    .bind(safeUserId, safeEditionId)
    .first<{ found: number }>();

  return Boolean(row?.found);
}

/** Lista IDs de edições que possuem arquivo em `cover_files`, sem ler `bytes`. */
export async function ormGetCoverFileEditionIds(
  userId: string
): Promise<string[]> {
  const safeUserId = assertNonEmptyUserId(userId);
  const d1 = getD1Database();
  const res = await d1
    .prepare(`SELECT edition_id FROM cover_files WHERE user_id = ?`)
    .bind(safeUserId)
    .all<{ edition_id: string }>();

  return (res.results ?? [])
    .map((r) => String(r.edition_id ?? ""))
    .filter(Boolean);
}

/** Lê apenas `byte_size` de uma edição existente (para cálculo delta de cota), sem ler `bytes`. */
export async function ormGetCoverFileByteSize(
  userId: string,
  editionId: string
): Promise<number | null> {
  const safeUserId = assertNonEmptyUserId(userId);
  const safeEditionId = editionId.trim();
  if (!safeEditionId) return null;

  const d1 = getD1Database();
  const row = await d1
    .prepare(
      `SELECT byte_size FROM cover_files WHERE user_id = ? AND edition_id = ? LIMIT 1`
    )
    .bind(safeUserId, safeEditionId)
    .first<{ byte_size: number }>();

  return row ? Number(row.byte_size ?? 0) : null;
}

/** Calcula uso de cota do usuário (contagem + bytes totais) via índice, sem ler `bytes`. */
export async function ormGetUserCoverQuotaUsage(
  userId: string
): Promise<CoverQuotaUsage> {
  const safeUserId = assertNonEmptyUserId(userId);
  const d1 = getD1Database();
  const row = await d1
    .prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(byte_size), 0) AS total_bytes
       FROM cover_files
       WHERE user_id = ?`
    )
    .bind(safeUserId)
    .first<{ cnt: number; total_bytes: number }>();

  return {
    count: Number(row?.cnt ?? 0),
    totalBytes: Number(row?.total_bytes ?? 0),
  };
}

/** Calcula uso global de armazenamento de capas no D1, sem ler `bytes`. */
export async function ormGetGlobalCoverQuotaUsage(): Promise<CoverQuotaUsage> {
  const d1 = getD1Database();
  const row = await d1
    .prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(byte_size), 0) AS total_bytes
       FROM cover_files`
    )
    .first<{ cnt: number; total_bytes: number }>();

  return {
    count: Number(row?.cnt ?? 0),
    totalBytes: Number(row?.total_bytes ?? 0),
  };
}

export async function ormDeleteCoverFileByEdition(
  userId: string,
  editionId: string
): Promise<void> {
  const safeUserId = assertNonEmptyUserId(userId);
  const safeEditionId = editionId.trim();
  if (!safeEditionId) return;

  const d1 = getD1Database();
  await d1
    .prepare(`DELETE FROM cover_files WHERE user_id = ? AND edition_id = ?`)
    .bind(safeUserId, safeEditionId)
    .run();
}

export async function ormBatchCreateCatalogEntry(params: {
  userId: string;
  newWork?: Work;
  newEdition?: Edition;
  upsertCoverFile?: CoverFileUpsertInput;
  newItem?: {
    item: LibraryItem;
    cover?: {
      coverUrl?: string | null;
      coverSource?: string | null;
      coverLocked?: boolean;
      coverSelectedAt?: string | null;
      spineColor?: string | null;
      spineAccent?: string | null;
    };
  };
  newWishlist?: WishlistItem;
  newReading?: Reading;
  undo?: UndoSnapshotRecord;
}): Promise<void> {
  const safeUserId = assertNonEmptyUserId(params.userId);
  const d1 = getD1Database();
  const stmts: ReturnType<typeof d1.prepare>[] = [];

  if (params.newWork) {
    const w = params.newWork;
    stmts.push(
      d1
        .prepare(
          `INSERT INTO works (
            id, user_id, title, original_title, original_language, contributors_json,
            first_published_year, primary_genre, description, fingerprint, source, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          w.id,
          safeUserId,
          w.title,
          w.originalTitle ?? null,
          w.originalLanguage ?? "pt-BR",
          JSON.stringify(w.contributors),
          w.firstPublishedYear ?? null,
          w.primaryGenre ?? null,
          w.description ?? null,
          w.fingerprint,
          w.source,
          w.createdAt
        )
    );
  }

  if (params.newEdition) {
    const ed = params.newEdition;
    stmts.push(
      d1
        .prepare(
          `INSERT INTO editions (
            id, work_id, user_id, isbn13, isbn10, title, subtitle, publisher, format,
            pages, duration_seconds, published_on, edition_label, height_mm, width_mm, thickness_mm,
            cover_url, cover_source, cover_locked, cover_selected_at, cover_color, spine_accent,
            contributors_json, language, source, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          ed.id,
          ed.workId,
          safeUserId,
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
          ed.source ?? "manual",
          ed.createdAt
        )
    );
  }

  if (params.upsertCoverFile) {
    stmts.push(
      buildUpsertCoverFileStmt(d1, safeUserId, params.upsertCoverFile)
    );
  }

  if (params.newWishlist) {
    const wish = params.newWishlist;
    stmts.push(
      d1
        .prepare(
          `INSERT INTO wishlist (
            id, user_id, work_id, edition_id, priority, target_price, currency,
            where_to_buy, notes, status, resolved_at, library_item_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          wish.id,
          safeUserId,
          wish.workId,
          wish.editionId ?? null,
          wish.priority,
          wish.targetPrice ?? null,
          wish.currency,
          wish.whereToBuy ?? null,
          wish.notes ?? null,
          wish.status,
          wish.resolvedAt ?? null,
          wish.libraryItemId ?? null,
          wish.createdAt
        )
    );
  }

  if (params.newItem) {
    const { item, cover } = params.newItem;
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
          item.id,
          safeUserId,
          item.editionId,
          item.shelfId,
          item.shelfPosition,
          item.status,
          item.pricePaid ?? null,
          item.currency,
          item.acquiredOn ?? null,
          item.store ?? null,
          item.condition ?? null,
          item.notes ?? null,
          item.importBatchId ?? null,
          cover?.coverUrl ?? null,
          cover?.coverSource ?? null,
          cover?.coverLocked ? 1 : 0,
          cover?.coverSelectedAt ?? null,
          cover?.spineColor ?? null,
          cover?.spineAccent ?? null,
          item.createdAt
        )
    );
  }

  if (params.newReading) {
    const r = params.newReading;
    stmts.push(
      d1
        .prepare(
          `INSERT INTO readings (
            id, user_id, work_id, edition_id, library_item_id, format, status,
            started_on, finished_on, progress_unit, progress_value, progress_total,
            daily_logs_json, counts_for_goals, notes, abandon_reason, import_batch_id,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          r.id,
          safeUserId,
          r.workId,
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
          r.importBatchId ?? null,
          r.createdAt,
          r.updatedAt
        )
    );
  }

  if (params.undo) {
    const u = params.undo;
    stmts.push(
      d1
        .prepare(
          `INSERT INTO undo_snapshots (user_id, id, label, payload_json, created_at_ms, expires_at_ms)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             id = excluded.id,
             label = excluded.label,
             payload_json = excluded.payload_json,
             created_at_ms = excluded.created_at_ms,
             expires_at_ms = excluded.expires_at_ms`
        )
        .bind(
          safeUserId,
          u.id,
          u.label,
          u.payloadJson,
          u.createdAtMs,
          u.expiresAtMs
        )
    );
  }

  if (stmts.length > 0) {
    await d1.batch(stmts);
  }
}

export async function ormBatchUpdateBookMetadata(params: {
  userId: string;
  work: Work;
  edition: Edition;
  coverChanged: boolean;
  upsertCoverFile?: CoverFileUpsertInput;
  deleteCoverFileEditionId?: string;
  item?: LibraryItem;
  affectedEditionItemIds?: string[];
  updatedReadings?: Reading[];
  undo?: UndoSnapshotRecord;
}): Promise<void> {
  const safeUserId = assertNonEmptyUserId(params.userId);
  const d1 = getD1Database();
  const stmts: ReturnType<typeof d1.prepare>[] = [];

  const w = params.work;
  stmts.push(
    d1
      .prepare(
        `UPDATE works SET title = ?, primary_genre = ?, description = ?, contributors_json = ?, fingerprint = ?
         WHERE id = ? AND user_id = ?`
      )
      .bind(
        w.title,
        w.primaryGenre ?? null,
        w.description ?? null,
        JSON.stringify(w.contributors),
        w.fingerprint,
        w.id,
        safeUserId
      )
  );

  const ed = params.edition;
  stmts.push(
    d1
      .prepare(
        `UPDATE editions SET isbn13 = ?, isbn10 = ?, title = ?, publisher = ?, format = ?,
         pages = ?, duration_seconds = ?, height_mm = ?, thickness_mm = ?,
         cover_url = ?, cover_source = ?, cover_locked = ?, cover_selected_at = ?,
         cover_color = ?, spine_accent = ?, contributors_json = ?
         WHERE id = ? AND user_id = ?`
      )
      .bind(
        ed.isbn13 ?? null,
        ed.isbn10 ?? null,
        ed.title,
        ed.publisher ?? null,
        ed.format,
        ed.pages ?? null,
        ed.durationSeconds ?? null,
        ed.heightMm ?? null,
        ed.thicknessMm ?? null,
        ed.coverUrl ?? null,
        ed.coverSource ?? null,
        ed.coverLocked ? 1 : 0,
        ed.coverSelectedAt ?? null,
        ed.coverColor ?? null,
        ed.coverAccentColor ?? null,
        JSON.stringify(ed.contributors),
        ed.id,
        safeUserId
      )
  );

  if (params.upsertCoverFile) {
    stmts.push(
      buildUpsertCoverFileStmt(d1, safeUserId, params.upsertCoverFile)
    );
  } else if (params.deleteCoverFileEditionId) {
    stmts.push(
      d1
        .prepare(`DELETE FROM cover_files WHERE user_id = ? AND edition_id = ?`)
        .bind(safeUserId, params.deleteCoverFileEditionId)
    );
  }

  if (params.coverChanged && params.affectedEditionItemIds) {
    for (const itemId of params.affectedEditionItemIds) {
      stmts.push(
        d1
          .prepare(
            `UPDATE library_items SET cover_url = ?, cover_source = ?, cover_locked = ?,
             cover_selected_at = ?, spine_color = ?, spine_accent = ?
             WHERE id = ? AND user_id = ?`
          )
          .bind(
            ed.coverUrl ?? null,
            ed.coverSource ?? null,
            ed.coverLocked ? 1 : 0,
            ed.coverSelectedAt ?? null,
            ed.coverColor ?? null,
            ed.coverAccentColor ?? null,
            itemId,
            safeUserId
          )
      );
    }
  }

  if (params.item) {
    const it = params.item;
    stmts.push(
      d1
        .prepare(
          `UPDATE library_items SET shelf_id = ?, acquired_on = ?, price_paid = ?, store = ?, notes = ?
           WHERE id = ? AND user_id = ?`
        )
        .bind(
          it.shelfId,
          it.acquiredOn ?? null,
          it.pricePaid ?? null,
          it.store ?? null,
          it.notes ?? null,
          it.id,
          safeUserId
        )
    );
  }

  if (params.updatedReadings) {
    for (const r of params.updatedReadings) {
      stmts.push(
        d1
          .prepare(
            `UPDATE readings SET progress_total = ?, progress_value = ?, updated_at = ?
             WHERE id = ? AND user_id = ?`
          )
          .bind(
            r.progressTotal ?? null,
            r.progressValue,
            r.updatedAt,
            r.id,
            safeUserId
          )
      );
    }
  }

  if (params.undo) {
    const u = params.undo;
    stmts.push(
      d1
        .prepare(
          `INSERT INTO undo_snapshots (user_id, id, label, payload_json, created_at_ms, expires_at_ms)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             id = excluded.id,
             label = excluded.label,
             payload_json = excluded.payload_json,
             created_at_ms = excluded.created_at_ms,
             expires_at_ms = excluded.expires_at_ms`
        )
        .bind(
          safeUserId,
          u.id,
          u.label,
          u.payloadJson,
          u.createdAtMs,
          u.expiresAtMs
        )
    );
  }

  await d1.batch(stmts);
}

export async function ormBatchUpdateEditionCovers(params: {
  userId: string;
  editions: Edition[];
  itemCoverUpdates: Array<{
    itemId: string;
    coverUrl: string | null;
    coverSource: string | null;
    coverLocked: boolean;
    coverSelectedAt: string | null;
    spineColor: string | null;
    spineAccent: string | null;
  }>;
  upsertCoverFile?: CoverFileUpsertInput;
  deleteCoverFileEditionIds?: string[];
  undo?: UndoSnapshotRecord;
}): Promise<void> {
  const safeUserId = assertNonEmptyUserId(params.userId);
  const d1 = getD1Database();
  const stmts: ReturnType<typeof d1.prepare>[] = [];

  for (const ed of params.editions) {
    stmts.push(
      d1
        .prepare(
          `UPDATE editions SET cover_url = ?, cover_source = ?, cover_locked = ?,
           cover_selected_at = ?, cover_color = ?, spine_accent = ?, pages = ?
           WHERE id = ? AND user_id = ?`
        )
        .bind(
          ed.coverUrl ?? null,
          ed.coverSource ?? null,
          ed.coverLocked ? 1 : 0,
          ed.coverSelectedAt ?? null,
          ed.coverColor ?? null,
          ed.coverAccentColor ?? null,
          ed.pages ?? null,
          ed.id,
          safeUserId
        )
    );
  }

  for (const upd of params.itemCoverUpdates) {
    stmts.push(
      d1
        .prepare(
          `UPDATE library_items SET cover_url = ?, cover_source = ?, cover_locked = ?,
           cover_selected_at = ?, spine_color = ?, spine_accent = ?
           WHERE id = ? AND user_id = ?`
        )
        .bind(
          upd.coverUrl,
          upd.coverSource,
          upd.coverLocked ? 1 : 0,
          upd.coverSelectedAt,
          upd.spineColor,
          upd.spineAccent,
          upd.itemId,
          safeUserId
        )
    );
  }

  if (params.upsertCoverFile) {
    stmts.push(
      buildUpsertCoverFileStmt(d1, safeUserId, params.upsertCoverFile)
    );
  }

  if (params.deleteCoverFileEditionIds?.length) {
    for (const delEditionId of params.deleteCoverFileEditionIds) {
      stmts.push(
        d1
          .prepare(
            `DELETE FROM cover_files WHERE user_id = ? AND edition_id = ?`
          )
          .bind(safeUserId, delEditionId)
      );
    }
  }

  if (params.undo) {
    const u = params.undo;
    stmts.push(
      d1
        .prepare(
          `INSERT INTO undo_snapshots (user_id, id, label, payload_json, created_at_ms, expires_at_ms)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             id = excluded.id,
             label = excluded.label,
             payload_json = excluded.payload_json,
             created_at_ms = excluded.created_at_ms,
             expires_at_ms = excluded.expires_at_ms`
        )
        .bind(
          safeUserId,
          u.id,
          u.label,
          u.payloadJson,
          u.createdAtMs,
          u.expiresAtMs
        )
    );
  }

  if (stmts.length > 0) {
    await d1.batch(stmts);
  }
}

export async function ormBatchRemoveLibraryItem(params: {
  userId: string;
  itemId: string;
  affectedReadingIds: string[];
  deleteCoverFileEditionId?: string;
  undo?: UndoSnapshotRecord;
}): Promise<void> {
  const safeUserId = assertNonEmptyUserId(params.userId);
  const d1 = getD1Database();
  const stmts: ReturnType<typeof d1.prepare>[] = [
    d1
      .prepare("DELETE FROM library_items WHERE id = ? AND user_id = ?")
      .bind(params.itemId, safeUserId),
  ];
  if (params.deleteCoverFileEditionId) {
    stmts.push(
      d1
        .prepare("DELETE FROM cover_files WHERE user_id = ? AND edition_id = ?")
        .bind(safeUserId, params.deleteCoverFileEditionId)
    );
  }
  for (const rid of params.affectedReadingIds) {
    stmts.push(
      d1
        .prepare(
          "UPDATE readings SET library_item_id = NULL WHERE id = ? AND user_id = ?"
        )
        .bind(rid, safeUserId)
    );
  }
  if (params.undo) {
    const u = params.undo;
    stmts.push(
      d1
        .prepare(
          `INSERT INTO undo_snapshots (user_id, id, label, payload_json, created_at_ms, expires_at_ms)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             id = excluded.id,
             label = excluded.label,
             payload_json = excluded.payload_json,
             created_at_ms = excluded.created_at_ms,
             expires_at_ms = excluded.expires_at_ms`
        )
        .bind(
          safeUserId,
          u.id,
          u.label,
          u.payloadJson,
          u.createdAtMs,
          u.expiresAtMs
        )
    );
  }
  await d1.batch(stmts);
}

export async function ormBatchUpdateLibraryItemStatus(params: {
  userId: string;
  itemId: string;
  status: OwnershipStatus;
  undo?: UndoSnapshotRecord;
}): Promise<void> {
  const safeUserId = assertNonEmptyUserId(params.userId);
  const d1 = getD1Database();
  const stmts: ReturnType<typeof d1.prepare>[] = [
    d1
      .prepare(
        "UPDATE library_items SET status = ? WHERE id = ? AND user_id = ?"
      )
      .bind(params.status, params.itemId, safeUserId),
  ];
  if (params.undo) {
    const u = params.undo;
    stmts.push(
      d1
        .prepare(
          `INSERT INTO undo_snapshots (user_id, id, label, payload_json, created_at_ms, expires_at_ms)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             id = excluded.id,
             label = excluded.label,
             payload_json = excluded.payload_json,
             created_at_ms = excluded.created_at_ms,
             expires_at_ms = excluded.expires_at_ms`
        )
        .bind(
          safeUserId,
          u.id,
          u.label,
          u.payloadJson,
          u.createdAtMs,
          u.expiresAtMs
        )
    );
  }
  await d1.batch(stmts);
}

export async function ormBatchReorderShelfItems(params: {
  userId: string;
  updates: Array<{ id: string; shelfPosition: number }>;
}): Promise<void> {
  if (params.updates.length === 0) return;
  const safeUserId = assertNonEmptyUserId(params.userId);
  const d1 = getD1Database();
  const stmts = params.updates.map((u) =>
    d1
      .prepare(
        "UPDATE library_items SET shelf_position = ? WHERE id = ? AND user_id = ?"
      )
      .bind(u.shelfPosition, u.id, safeUserId)
  );
  await d1.batch(stmts);
}

export async function ormBatchUpdateBookSpineColor(params: {
  userId: string;
  editionId: string;
  itemIds: string[];
  spineColor: string;
  spineAccent: string;
}): Promise<void> {
  const safeUserId = assertNonEmptyUserId(params.userId);
  const d1 = getD1Database();
  const stmts: ReturnType<typeof d1.prepare>[] = [
    d1
      .prepare(
        "UPDATE editions SET cover_color = ?, spine_accent = ? WHERE id = ? AND user_id = ?"
      )
      .bind(
        params.spineColor,
        params.spineAccent,
        params.editionId,
        safeUserId
      ),
  ];
  for (const itemId of params.itemIds) {
    stmts.push(
      d1
        .prepare(
          "UPDATE library_items SET spine_color = ?, spine_accent = ? WHERE id = ? AND user_id = ?"
        )
        .bind(params.spineColor, params.spineAccent, itemId, safeUserId)
    );
  }
  await d1.batch(stmts);
}

export async function ormBatchInsertReadingWithUndo(params: {
  userId: string;
  reading: Reading;
  undo?: UndoSnapshotRecord;
}): Promise<void> {
  const safeUserId = assertNonEmptyUserId(params.userId);
  const d1 = getD1Database();
  const r = params.reading;
  const stmts: ReturnType<typeof d1.prepare>[] = [
    d1
      .prepare(
        `INSERT INTO readings (
          id, user_id, work_id, edition_id, library_item_id, format, status,
          started_on, finished_on, progress_unit, progress_value, progress_total,
          daily_logs_json, counts_for_goals, notes, abandon_reason, import_batch_id,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        r.id,
        safeUserId,
        r.workId,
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
        r.importBatchId ?? null,
        r.createdAt,
        r.updatedAt
      ),
  ];

  if (params.undo) {
    const u = params.undo;
    stmts.push(
      d1
        .prepare(
          `INSERT INTO undo_snapshots (user_id, id, label, payload_json, created_at_ms, expires_at_ms)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             id = excluded.id,
             label = excluded.label,
             payload_json = excluded.payload_json,
             created_at_ms = excluded.created_at_ms,
             expires_at_ms = excluded.expires_at_ms`
        )
        .bind(
          safeUserId,
          u.id,
          u.label,
          u.payloadJson,
          u.createdAtMs,
          u.expiresAtMs
        )
    );
  }

  await d1.batch(stmts);
}

export async function ormBatchUpdateReadingWithUndo(params: {
  userId: string;
  reading: Reading;
  undo?: UndoSnapshotRecord;
}): Promise<void> {
  const safeUserId = assertNonEmptyUserId(params.userId);
  const d1 = getD1Database();
  const r = params.reading;
  const stmts: ReturnType<typeof d1.prepare>[] = [
    d1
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
        safeUserId
      ),
  ];

  if (params.undo) {
    const u = params.undo;
    stmts.push(
      d1
        .prepare(
          `INSERT INTO undo_snapshots (user_id, id, label, payload_json, created_at_ms, expires_at_ms)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             id = excluded.id,
             label = excluded.label,
             payload_json = excluded.payload_json,
             created_at_ms = excluded.created_at_ms,
             expires_at_ms = excluded.expires_at_ms`
        )
        .bind(
          safeUserId,
          u.id,
          u.label,
          u.payloadJson,
          u.createdAtMs,
          u.expiresAtMs
        )
    );
  }

  await d1.batch(stmts);
}

export async function ormBatchPurchaseWishlistItem(params: {
  userId: string;
  newEdition?: Edition;
  updatedEditionFormat?: { editionId: string; format: BookFormat };
  updatedWish: WishlistItem;
  createdItem: LibraryItem;
  itemCover?: {
    coverUrl?: string | null;
    coverSource?: string | null;
    coverLocked?: boolean;
    coverSelectedAt?: string | null;
    spineColor?: string | null;
    spineAccent?: string | null;
  };
  newReading?: Reading;
  undo?: UndoSnapshotRecord;
}): Promise<void> {
  const safeUserId = assertNonEmptyUserId(params.userId);
  const d1 = getD1Database();
  const stmts: ReturnType<typeof d1.prepare>[] = [];

  if (params.newEdition) {
    const ed = params.newEdition;
    stmts.push(
      d1
        .prepare(
          `INSERT INTO editions (
            id, work_id, user_id, isbn13, isbn10, title, subtitle, publisher, format,
            pages, duration_seconds, published_on, edition_label, height_mm, width_mm, thickness_mm,
            cover_url, cover_source, cover_locked, cover_selected_at, cover_color, spine_accent,
            contributors_json, language, source, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          ed.id,
          ed.workId,
          safeUserId,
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
          ed.source ?? "manual",
          ed.createdAt
        )
    );
  } else if (params.updatedEditionFormat) {
    stmts.push(
      d1
        .prepare("UPDATE editions SET format = ? WHERE id = ? AND user_id = ?")
        .bind(
          params.updatedEditionFormat.format,
          params.updatedEditionFormat.editionId,
          safeUserId
        )
    );
  }

  const it = params.createdItem;
  const cov = params.itemCover;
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
        safeUserId,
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

  const w = params.updatedWish;
  stmts.push(
    d1
      .prepare(
        `UPDATE wishlist SET edition_id = ?, status = ?, resolved_at = ?, library_item_id = ?
         WHERE id = ? AND user_id = ?`
      )
      .bind(
        w.editionId ?? null,
        w.status,
        w.resolvedAt ?? null,
        w.libraryItemId ?? null,
        w.id,
        safeUserId
      )
  );

  if (params.newReading) {
    const r = params.newReading;
    stmts.push(
      d1
        .prepare(
          `INSERT INTO readings (
            id, user_id, work_id, edition_id, library_item_id, format, status,
            started_on, finished_on, progress_unit, progress_value, progress_total,
            daily_logs_json, counts_for_goals, notes, abandon_reason, import_batch_id,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          r.id,
          safeUserId,
          r.workId,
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
          r.importBatchId ?? null,
          r.createdAt,
          r.updatedAt
        )
    );
  }

  if (params.undo) {
    const u = params.undo;
    stmts.push(
      d1
        .prepare(
          `INSERT INTO undo_snapshots (user_id, id, label, payload_json, created_at_ms, expires_at_ms)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             id = excluded.id,
             label = excluded.label,
             payload_json = excluded.payload_json,
             created_at_ms = excluded.created_at_ms,
             expires_at_ms = excluded.expires_at_ms`
        )
        .bind(
          safeUserId,
          u.id,
          u.label,
          u.payloadJson,
          u.createdAtMs,
          u.expiresAtMs
        )
    );
  }

  await d1.batch(stmts);
}

export async function ormBatchSaveShelfCustomization(params: {
  userId: string;
  positionUpdates: Array<{ id: string; shelfPosition: number }>;
  spineUpdates: Array<{
    editionId: string;
    itemIds: string[];
    spineColor: string;
    spineAccent: string;
  }>;
  settings: {
    theme: string;
    density: string;
    motion: string;
    fx: string;
    shelfLayoutJson: string;
    ambientPreferencesJson: string;
    focusDefaultMode: string;
    hapticsEnabled: boolean;
    onboardingGuideJson: string;
    updatedAt: string;
  };
}): Promise<void> {
  const safeUserId = assertNonEmptyUserId(params.userId);
  const d1 = getD1Database();
  const stmts: ReturnType<typeof d1.prepare>[] = [];

  for (const pos of params.positionUpdates) {
    stmts.push(
      d1
        .prepare(
          "UPDATE library_items SET shelf_position = ? WHERE id = ? AND user_id = ?"
        )
        .bind(pos.shelfPosition, pos.id, safeUserId)
    );
  }

  for (const sp of params.spineUpdates) {
    stmts.push(
      d1
        .prepare(
          "UPDATE editions SET cover_color = ?, spine_accent = ? WHERE id = ? AND user_id = ?"
        )
        .bind(sp.spineColor, sp.spineAccent, sp.editionId, safeUserId)
    );
    for (const itemId of sp.itemIds) {
      stmts.push(
        d1
          .prepare(
            "UPDATE library_items SET spine_color = ?, spine_accent = ? WHERE id = ? AND user_id = ?"
          )
          .bind(sp.spineColor, sp.spineAccent, itemId, safeUserId)
      );
    }
  }

  const s = params.settings;
  stmts.push(
    d1
      .prepare(
        `INSERT INTO user_settings (
          user_id, theme, density, motion, fx, shelf_layout_json, ambient_preferences_json,
          focus_default_mode, haptics_enabled, onboarding_guide_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          theme = excluded.theme,
          density = excluded.density,
          motion = excluded.motion,
          fx = excluded.fx,
          shelf_layout_json = excluded.shelf_layout_json,
          ambient_preferences_json = excluded.ambient_preferences_json,
          focus_default_mode = excluded.focus_default_mode,
          haptics_enabled = excluded.haptics_enabled,
          onboarding_guide_json = excluded.onboarding_guide_json,
          updated_at = excluded.updated_at`
      )
      .bind(
        safeUserId,
        s.theme,
        s.density,
        s.motion,
        s.fx,
        s.shelfLayoutJson,
        s.ambientPreferencesJson,
        s.focusDefaultMode,
        s.hapticsEnabled ? 1 : 0,
        s.onboardingGuideJson,
        s.updatedAt
      )
  );

  await d1.batch(stmts);
}

async function executeD1Batched(
  d1: ReturnType<typeof getD1Database>,
  stmts: ReturnType<typeof d1.prepare>[]
): Promise<void> {
  const CHUNK_SIZE = 100;
  for (let i = 0; i < stmts.length; i += CHUNK_SIZE) {
    await d1.batch(stmts.slice(i, i + CHUNK_SIZE));
  }
}

export async function ormBatchApplyCsvImport(params: {
  userId: string;
  newWorks: Work[];
  newEditions: Edition[];
  newItems: LibraryItem[];
  newReadings: Reading[];
  newReviews: Review[];
  job: ImportJob;
}): Promise<void> {
  const safeUserId = assertNonEmptyUserId(params.userId);
  const d1 = getD1Database();
  const stmts: ReturnType<typeof d1.prepare>[] = [];
  const editionsById = new Map(params.newEditions.map((e) => [e.id, e]));

  for (const w of params.newWorks) {
    stmts.push(
      d1
        .prepare(
          `INSERT INTO works (
            id, user_id, title, original_title, original_language, contributors_json,
            first_published_year, primary_genre, description, fingerprint, source, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          w.id,
          safeUserId,
          w.title,
          w.originalTitle ?? null,
          w.originalLanguage ?? "pt-BR",
          JSON.stringify(w.contributors),
          w.firstPublishedYear ?? null,
          w.primaryGenre ?? null,
          w.description ?? null,
          w.fingerprint,
          w.source,
          w.createdAt
        )
    );
  }

  for (const ed of params.newEditions) {
    stmts.push(
      d1
        .prepare(
          `INSERT INTO editions (
            id, work_id, user_id, isbn13, isbn10, title, subtitle, publisher, format,
            pages, duration_seconds, published_on, edition_label, height_mm, width_mm, thickness_mm,
            cover_url, cover_source, cover_locked, cover_selected_at, cover_color, spine_accent,
            contributors_json, language, source, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          ed.id,
          ed.workId,
          safeUserId,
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
          ed.source ?? "import",
          ed.createdAt
        )
    );
  }

  for (const it of params.newItems) {
    const ed = editionsById.get(it.editionId);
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
          safeUserId,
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
          ed?.coverUrl ?? null,
          ed?.coverSource ?? null,
          ed?.coverLocked ? 1 : 0,
          ed?.coverSelectedAt ?? null,
          ed?.coverColor ?? null,
          ed?.coverAccentColor ?? null,
          it.createdAt
        )
    );
  }

  for (const r of params.newReadings) {
    stmts.push(
      d1
        .prepare(
          `INSERT INTO readings (
            id, user_id, work_id, edition_id, library_item_id, format, status,
            started_on, finished_on, progress_unit, progress_value, progress_total,
            daily_logs_json, counts_for_goals, notes, abandon_reason, import_batch_id,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          r.id,
          safeUserId,
          r.workId,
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
          r.importBatchId ?? null,
          r.createdAt,
          r.updatedAt
        )
    );
  }

  for (const rev of params.newReviews) {
    stmts.push(
      d1
        .prepare(
          `INSERT INTO reviews (
            id, user_id, work_id, rating, narration_rating, body, is_private,
            import_batch_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          rev.id,
          safeUserId,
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
  }

  const job = params.job;
  stmts.push(
    d1
      .prepare(
        `INSERT INTO import_jobs (
          id, user_id, source, status, total_rows, imported_rows, skipped_duplicates,
          failed_rows, pending_review_json, created_ids_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        job.id,
        safeUserId,
        job.source,
        job.status,
        job.totalRows,
        job.importedRows,
        job.skippedDuplicates,
        job.failedRows,
        JSON.stringify(job.pendingReview),
        JSON.stringify({
          workIds: job.createdWorkIds,
          editionIds: job.createdEditionIds,
          itemIds: job.createdItemIds,
          readingIds: job.createdReadingIds,
          reviewIds: job.createdReviewIds,
        }),
        job.createdAt
      )
  );

  await executeD1Batched(d1, stmts);
}

export async function ormBatchRollbackImportJob(params: {
  userId: string;
  job: ImportJob;
}): Promise<void> {
  const safeUserId = assertNonEmptyUserId(params.userId);
  const d1 = getD1Database();
  const stmts: ReturnType<typeof d1.prepare>[] = [];

  for (const id of params.job.createdReviewIds) {
    stmts.push(
      d1
        .prepare("DELETE FROM reviews WHERE id = ? AND user_id = ?")
        .bind(id, safeUserId)
    );
  }
  for (const id of params.job.createdReadingIds) {
    stmts.push(
      d1
        .prepare("DELETE FROM readings WHERE id = ? AND user_id = ?")
        .bind(id, safeUserId)
    );
  }
  for (const id of params.job.createdItemIds) {
    stmts.push(
      d1
        .prepare("DELETE FROM library_items WHERE id = ? AND user_id = ?")
        .bind(id, safeUserId)
    );
  }
  for (const id of params.job.createdEditionIds) {
    stmts.push(
      d1
        .prepare("DELETE FROM editions WHERE id = ? AND user_id = ?")
        .bind(id, safeUserId)
    );
  }
  for (const id of params.job.createdWorkIds) {
    stmts.push(
      d1
        .prepare("DELETE FROM works WHERE id = ? AND user_id = ?")
        .bind(id, safeUserId)
    );
  }
  stmts.push(
    d1
      .prepare(
        "UPDATE import_jobs SET status = 'rolled_back' WHERE id = ? AND user_id = ?"
      )
      .bind(params.job.id, safeUserId)
  );

  await executeD1Batched(d1, stmts);
}

export async function ormBatchRestoreBackup(params: {
  userId: string;
  works: Work[];
  editions: Edition[];
  shelves: Shelf[];
  items: LibraryItem[];
  readings: Reading[];
  reviews: Review[];
  goals: ReadingGoal[];
  wishlist: WishlistItem[];
  userSettings?: UserSettings;
}): Promise<void> {
  const safeUserId = assertNonEmptyUserId(params.userId);
  const d1 = getD1Database();
  const stmts: ReturnType<typeof d1.prepare>[] = [
    d1.prepare("DELETE FROM cover_files WHERE user_id = ?").bind(safeUserId),
    d1.prepare("DELETE FROM undo_snapshots WHERE user_id = ?").bind(safeUserId),
    d1.prepare("DELETE FROM wishlist WHERE user_id = ?").bind(safeUserId),
    d1.prepare("DELETE FROM goals WHERE user_id = ?").bind(safeUserId),
    d1.prepare("DELETE FROM reviews WHERE user_id = ?").bind(safeUserId),
    d1.prepare("DELETE FROM readings WHERE user_id = ?").bind(safeUserId),
    d1.prepare("DELETE FROM library_items WHERE user_id = ?").bind(safeUserId),
    d1.prepare("DELETE FROM shelves WHERE user_id = ?").bind(safeUserId),
    d1.prepare("DELETE FROM editions WHERE user_id = ?").bind(safeUserId),
    d1.prepare("DELETE FROM works WHERE user_id = ?").bind(safeUserId),
  ];

  const editionsById = new Map(params.editions.map((e) => [e.id, e]));
  const nowIso = new Date().toISOString();

  for (const s of params.shelves) {
    stmts.push(
      d1
        .prepare(
          `INSERT INTO shelves (id, user_id, name, kind, sort_mode, position, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(s.id, safeUserId, s.name, s.kind, s.sortMode, s.position, nowIso)
    );
  }

  for (const w of params.works) {
    stmts.push(
      d1
        .prepare(
          `INSERT INTO works (
            id, user_id, title, original_title, original_language, contributors_json,
            first_published_year, primary_genre, description, fingerprint, source, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          w.id,
          safeUserId,
          w.title,
          w.originalTitle ?? null,
          w.originalLanguage ?? "pt-BR",
          JSON.stringify(w.contributors),
          w.firstPublishedYear ?? null,
          w.primaryGenre ?? null,
          w.description ?? null,
          w.fingerprint,
          w.source,
          w.createdAt
        )
    );
  }

  for (const ed of params.editions) {
    stmts.push(
      d1
        .prepare(
          `INSERT INTO editions (
            id, work_id, user_id, isbn13, isbn10, title, subtitle, publisher, format,
            pages, duration_seconds, published_on, edition_label, height_mm, width_mm, thickness_mm,
            cover_url, cover_source, cover_locked, cover_selected_at, cover_color, spine_accent,
            contributors_json, language, source, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          ed.id,
          ed.workId,
          safeUserId,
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
          ed.source ?? "manual",
          ed.createdAt
        )
    );
  }

  for (const it of params.items) {
    const ed = editionsById.get(it.editionId);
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
          safeUserId,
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
          ed?.coverUrl ?? null,
          ed?.coverSource ?? null,
          ed?.coverLocked ? 1 : 0,
          ed?.coverSelectedAt ?? null,
          ed?.coverColor ?? null,
          ed?.coverAccentColor ?? null,
          it.createdAt
        )
    );
  }

  for (const r of params.readings) {
    stmts.push(
      d1
        .prepare(
          `INSERT INTO readings (
            id, user_id, work_id, edition_id, library_item_id, format, status,
            started_on, finished_on, progress_unit, progress_value, progress_total,
            daily_logs_json, counts_for_goals, notes, abandon_reason, import_batch_id,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          r.id,
          safeUserId,
          r.workId,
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
          r.importBatchId ?? null,
          r.createdAt,
          r.updatedAt
        )
    );
  }

  for (const rev of params.reviews) {
    stmts.push(
      d1
        .prepare(
          `INSERT INTO reviews (
            id, user_id, work_id, rating, narration_rating, body, is_private,
            import_batch_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          rev.id,
          safeUserId,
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
  }

  for (const g of params.goals) {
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
          safeUserId,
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
  }

  for (const wish of params.wishlist) {
    stmts.push(
      d1
        .prepare(
          `INSERT INTO wishlist (
            id, user_id, work_id, edition_id, priority, target_price, currency,
            where_to_buy, notes, status, resolved_at, library_item_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          wish.id,
          safeUserId,
          wish.workId,
          wish.editionId ?? null,
          wish.priority,
          wish.targetPrice ?? null,
          wish.currency,
          wish.whereToBuy ?? null,
          wish.notes ?? null,
          wish.status,
          wish.resolvedAt ?? null,
          wish.libraryItemId ?? null,
          wish.createdAt
        )
    );
  }

  if (params.userSettings) {
    const s = params.userSettings;
    stmts.push(
      d1
        .prepare(
          `UPDATE users SET theme = ?, density = ?, motion = ?, fx = ? WHERE id = ?`
        )
        .bind(s.theme, s.density, s.motion, s.fx, safeUserId)
    );
    stmts.push(
      d1
        .prepare(
          `INSERT INTO user_settings (
            user_id, theme, density, motion, fx, shelf_layout_json, ambient_preferences_json,
            focus_default_mode, haptics_enabled, onboarding_guide_json, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET
            theme = excluded.theme,
            density = excluded.density,
            motion = excluded.motion,
            fx = excluded.fx,
            shelf_layout_json = excluded.shelf_layout_json,
            ambient_preferences_json = excluded.ambient_preferences_json,
            focus_default_mode = excluded.focus_default_mode,
            haptics_enabled = excluded.haptics_enabled,
            onboarding_guide_json = excluded.onboarding_guide_json,
            updated_at = excluded.updated_at`
        )
        .bind(
          safeUserId,
          s.theme,
          s.density,
          s.motion,
          s.fx,
          JSON.stringify(s.shelfLayout),
          JSON.stringify(s.ambientPreferences),
          s.focusDefaultMode,
          s.hapticsEnabled === false ? 0 : 1,
          JSON.stringify(
            s.onboardingGuide ?? {
              dismissed: false,
              reopened: false,
              completedSteps: [],
            }
          ),
          s.updatedAt || nowIso
        )
    );
  }

  await executeD1Batched(d1, stmts);
}

/**
 * Fábrica de repositório D1 estritamente escopada a um único `userId` (`repo(userId)`).
 * Toda leitura e mutação fixa o `userId` no servidor, bloqueando acesso cruzado entre contas.
 */
export function createUserRepository(rawUserId: string) {
  const userId = assertNonEmptyUserId(rawUserId);

  return {
    userId,
    getUser: () => ormFindUserById(userId),
    updateUser: (partial: Parameters<typeof ormUpdateUser>[1]) =>
      ormUpdateUser(userId, partial),
    deleteUser: (accountHmac?: string) => ormDeleteUser(userId, accountHmac),

    createSession: (rawToken: string, ttlMs?: number) =>
      ormCreateSession(rawToken, userId, ttlMs),
    deleteSession: (rawToken: string) => ormDeleteSession(rawToken, userId),
    deleteAllSessions: () => ormDeleteSessionsByUserId(userId),

    getWorks: () => ormGetWorks(userId),
    getWorkById: (workId: string) => ormGetWorkById(workId, userId),
    insertWork: (work: Omit<Work, "ownerId">) =>
      ormInsertWork({ ...work, ownerId: userId }),
    updateWork: (
      workId: string,
      partial: Parameters<typeof ormUpdateWork>[2]
    ) => ormUpdateWork(workId, userId, partial),
    deleteWork: (workId: string) => ormDeleteWork(workId, userId),

    getEditions: () => ormGetEditions(userId),
    insertEdition: (edition: Omit<Edition, "ownerId">) =>
      ormInsertEdition({ ...edition, ownerId: userId }),
    updateEdition: (
      editionId: string,
      partial: Parameters<typeof ormUpdateEdition>[2]
    ) => ormUpdateEdition(editionId, userId, partial),
    deleteEdition: (editionId: string) => ormDeleteEdition(editionId, userId),

    getShelves: () => ormGetShelves(userId),
    insertShelves: (shelves: Array<Omit<Shelf, "userId">>) =>
      ormInsertShelves(shelves.map((s) => ({ ...s, userId }))),
    updateShelfSortMode: (shelfId: string, sortMode: Shelf["sortMode"]) =>
      ormUpdateShelfSortMode(shelfId, userId, sortMode),

    getLibraryItems: () => ormGetLibraryItems(userId),
    getLibraryItemsWithCoverOverrides: () =>
      ormGetLibraryItemsWithCoverOverrides(userId),
    insertLibraryItem: (
      item: Omit<LibraryItem, "userId">,
      cover?: Parameters<typeof ormInsertLibraryItem>[1]
    ) => ormInsertLibraryItem({ ...item, userId }, cover),
    updateLibraryItem: (
      itemId: string,
      partial: Parameters<typeof ormUpdateLibraryItem>[2]
    ) => ormUpdateLibraryItem(itemId, userId, partial),
    updateLibraryItemCover: (
      itemId: string,
      cover: Parameters<typeof ormUpdateLibraryItemCover>[2]
    ) => ormUpdateLibraryItemCover(itemId, userId, cover),
    deleteLibraryItem: (itemId: string) => ormDeleteLibraryItem(itemId, userId),

    getReadings: () => ormGetReadings(userId),
    insertReading: (reading: Omit<Reading, "userId">) =>
      ormInsertReading({ ...reading, userId }),
    updateReading: (readingId: string, data: Partial<Reading>) =>
      ormUpdateReading(readingId, userId, data),
    deleteReading: (readingId: string) => ormDeleteReading(readingId, userId),

    getReviews: () => ormGetReviews(userId),
    upsertReview: (review: Omit<Review, "userId">) =>
      ormUpsertReview({ ...review, userId }),
    deleteReview: (reviewId: string) => ormDeleteReview(reviewId, userId),

    getGoals: () => ormGetGoals(userId),
    insertGoal: (goal: Omit<ReadingGoal, "userId">) =>
      ormInsertGoal({ ...goal, userId }),
    updateGoal: (goalId: string, data: Parameters<typeof ormUpdateGoal>[2]) =>
      ormUpdateGoal(goalId, userId, data),
    deleteGoal: (goalId: string) => ormDeleteGoal(goalId, userId),

    getWishlist: () => ormGetWishlist(userId),
    insertWishlistItem: (item: Omit<WishlistItem, "userId">) =>
      ormInsertWishlistItem({ ...item, userId }),
    updateWishlistItem: (
      wishId: string,
      partial: Parameters<typeof ormUpdateWishlistItem>[2]
    ) => ormUpdateWishlistItem(wishId, userId, partial),
    deleteWishlistItem: (wishId: string) =>
      ormDeleteWishlistItem(wishId, userId),

    getUserSettings: () => ormGetUserSettings(userId),
    upsertUserSettings: (
      settings: Omit<Parameters<typeof ormUpsertUserSettings>[0], "userId">
    ) => ormUpsertUserSettings({ ...settings, userId }),

    getUndoSnapshot: () => ormGetUndoSnapshot(userId),
    upsertUndoSnapshot: (snapshot: Omit<UndoSnapshotRecord, "userId">) =>
      ormUpsertUndoSnapshot({ ...snapshot, userId }),
    deleteUndoSnapshot: () => ormDeleteUndoSnapshot(userId),

    getImportJobs: () => ormGetImportJobs(userId),
    insertImportJob: (job: Omit<ImportJob, "userId">) =>
      ormInsertImportJob({ ...job, userId }),
    updateImportJobStatus: (jobId: string, status: ImportJob["status"]) =>
      ormUpdateImportJobStatus(jobId, userId, status),

    getCoverFileByEdition: (editionId: string) =>
      ormGetCoverFileByEdition(userId, editionId),
    hasCoverFileForEdition: (editionId: string) =>
      ormHasCoverFileForEdition(userId, editionId),
    getCoverFileEditionIds: () => ormGetCoverFileEditionIds(userId),
    getCoverFileByteSize: (editionId: string) =>
      ormGetCoverFileByteSize(userId, editionId),
    getUserCoverQuotaUsage: () => ormGetUserCoverQuotaUsage(userId),
    getGlobalCoverQuotaUsage: () => ormGetGlobalCoverQuotaUsage(),
    deleteCoverFileByEdition: (editionId: string) =>
      ormDeleteCoverFileByEdition(userId, editionId),

    getBookDetailById: (id: string) => ormGetBookDetailById(userId, id),
    findEditionByIsbn: (isbn13: string) => ormFindEditionByIsbn(userId, isbn13),
    batchCreateCatalogEntry: (
      params: Omit<Parameters<typeof ormBatchCreateCatalogEntry>[0], "userId">
    ) => ormBatchCreateCatalogEntry({ ...params, userId }),
    batchUpdateBookMetadata: (
      params: Omit<Parameters<typeof ormBatchUpdateBookMetadata>[0], "userId">
    ) => ormBatchUpdateBookMetadata({ ...params, userId }),
    batchUpdateEditionCovers: (
      params: Omit<Parameters<typeof ormBatchUpdateEditionCovers>[0], "userId">
    ) => ormBatchUpdateEditionCovers({ ...params, userId }),
    batchRemoveLibraryItem: (
      params: Omit<Parameters<typeof ormBatchRemoveLibraryItem>[0], "userId">
    ) => ormBatchRemoveLibraryItem({ ...params, userId }),
    batchUpdateLibraryItemStatus: (
      params: Omit<
        Parameters<typeof ormBatchUpdateLibraryItemStatus>[0],
        "userId"
      >
    ) => ormBatchUpdateLibraryItemStatus({ ...params, userId }),
    batchReorderShelfItems: (
      updates: Array<{ id: string; shelfPosition: number }>
    ) => ormBatchReorderShelfItems({ userId, updates }),
    batchUpdateBookSpineColor: (
      params: Omit<Parameters<typeof ormBatchUpdateBookSpineColor>[0], "userId">
    ) => ormBatchUpdateBookSpineColor({ ...params, userId }),
    batchInsertReadingWithUndo: (
      params: Omit<
        Parameters<typeof ormBatchInsertReadingWithUndo>[0],
        "userId"
      >
    ) => ormBatchInsertReadingWithUndo({ ...params, userId }),
    batchUpdateReadingWithUndo: (
      params: Omit<
        Parameters<typeof ormBatchUpdateReadingWithUndo>[0],
        "userId"
      >
    ) => ormBatchUpdateReadingWithUndo({ ...params, userId }),
    batchPurchaseWishlistItem: (
      params: Omit<Parameters<typeof ormBatchPurchaseWishlistItem>[0], "userId">
    ) => ormBatchPurchaseWishlistItem({ ...params, userId }),
    batchSaveShelfCustomization: (
      params: Omit<
        Parameters<typeof ormBatchSaveShelfCustomization>[0],
        "userId"
      >
    ) => ormBatchSaveShelfCustomization({ ...params, userId }),
    batchApplyCsvImport: (
      params: Omit<Parameters<typeof ormBatchApplyCsvImport>[0], "userId">
    ) => ormBatchApplyCsvImport({ ...params, userId }),
    batchRollbackImportJob: (job: ImportJob) =>
      ormBatchRollbackImportJob({ userId, job }),
    batchRestoreBackup: (
      params: Omit<Parameters<typeof ormBatchRestoreBackup>[0], "userId">
    ) => ormBatchRestoreBackup({ ...params, userId }),
    loadWorkspace: () => ormLoadUserWorkspace(userId),
  };
}

export type ScopedUserRepository = ReturnType<typeof createUserRepository>;
