"use server";

import crypto from "node:crypto";
import { revalidatePath } from "next/cache";
import { DEMO_READONLY_ERROR } from "@/lib/auth-demo";
import { requireAuthenticatedRequestContext } from "@/server/db/request-context";
import { buildUndoSnapshotRecord } from "@/server/db/undo-manager";
import { evictLegacyMemoryUser } from "@/server/store/memory-repository";
import {
  abandonReadingSchema,
  finishReadingSchema,
  startReadingSchema,
  togglePauseReadingSchema,
  updateReadingProgressSchema,
} from "@/features/reading/schema";
import {
  canStartActiveReading,
  convertReadingProgress,
  finishReadingRecord,
  startRereadRecord,
  syncDailyLogsForProgressDelta,
} from "@/features/reading/rules";
import {
  resolveReadingAudioSecondsContribution,
  resolveReadingPagesContribution,
} from "@/features/goals/rules";
import { daysBetweenInclusive, formatDateInTimezone } from "@/lib/dates";
import type { ProgressUnit, Reading } from "@/lib/domain";
import { sanitizePlainText } from "@/server/security/sanitize";

const userReadingLocks = new Map<string, Promise<unknown>>();

async function withUserReadingLock<T>(
  userId: string,
  fn: () => Promise<T>
): Promise<T> {
  const prev = userReadingLocks.get(userId) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => gate);
  userReadingLocks.set(userId, chained);

  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (userReadingLocks.get(userId) === chained) {
      userReadingLocks.delete(userId);
    }
  }
}

function cloneReading(r: Reading): Reading {
  return {
    ...r,
    dailyLogs: r.dailyLogs ? r.dailyLogs.map((l) => ({ ...l })) : undefined,
  };
}

export async function startReadingAction(
  rawInput: unknown
): Promise<{ ok: true; readingId: string } | { ok: false; error: string }> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = startReadingSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: "Dados inválidos para iniciar leitura." };
  }

  return withUserReadingLock(ctx.userId, async () => {
    const data = parsed.data;
    const [work, editions, readings] = await Promise.all([
      ctx.repo.getWorkById(data.workId),
      ctx.repo.getEditions(),
      ctx.repo.getReadings(),
    ]);
    if (!work) {
      return { ok: false, error: "Obra não encontrada." };
    }

    const check = canStartActiveReading(
      work.id,
      readings,
      ctx.profile.maxSimultaneousReadings
    );
    if (!check.allowed) {
      return {
        ok: false,
        error:
          check.reason === "already_active_for_work"
            ? "Já existe uma leitura ativa ou pausada desta obra."
            : `Limite de ${ctx.profile.maxSimultaneousReadings} leituras simultâneas atingido (ajuste em Configurações).`,
      };
    }

    const edition = data.editionId
      ? editions.find((e) => e.id === data.editionId)
      : editions.find((e) => e.workId === work.id);

    const format = data.format ?? edition?.format ?? "paperback";
    const progressUnit =
      format === "audiobook" ? "seconds" : edition?.pages ? "pages" : "percent";
    const progressTotal =
      progressUnit === "seconds"
        ? edition?.durationSeconds
        : progressUnit === "pages"
          ? edition?.pages
          : 100;

    const nowIso = new Date().toISOString();
    const startedOn =
      data.startedOn ?? formatDateInTimezone(nowIso, ctx.profile.timezone);

    const created = startRereadRecord({
      newId: `read-${crypto.randomUUID()}`,
      userId: ctx.userId,
      workId: work.id,
      editionId: edition?.id,
      libraryItemId: data.libraryItemId,
      format,
      progressUnit,
      progressTotal,
      startedOn,
      nowIso,
    });
    created.countsForGoals = data.countsForGoals;

    const undo = buildUndoSnapshotRecord(
      ctx.userId,
      `Início de leitura de "${work.title}"`,
      {
        kind: "reading_upsert",
        readingId: created.id,
        previousReading: null,
      }
    );

    await ctx.repo.batchInsertReadingWithUndo({ reading: created, undo });
    evictLegacyMemoryUser(ctx.userId);
    revalidatePath("/", "layout");
    return { ok: true, readingId: created.id };
  });
}

export async function updateReadingProgressAction(rawInput: unknown): Promise<
  | {
      ok: true;
      progressUnit: ProgressUnit;
      progressValue: number;
      progressTotal?: number;
      undoId?: string;
      undoLabel?: string;
      todayYmd: string;
      deltaPages: number;
    }
  | { ok: false; error: string }
> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = updateReadingProgressSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: "Progresso informado é inválido." };
  }

  return withUserReadingLock(ctx.userId, async () => {
    const data = parsed.data;
    const [readings, editions] = await Promise.all([
      ctx.repo.getReadings(),
      ctx.repo.getEditions(),
    ]);

    const reading = readings.find((r) => r.id === data.readingId);
    if (!reading) {
      return { ok: false, error: "Registro de leitura não encontrado." };
    }

    const previousSnapshot = cloneReading(reading);
    const edition = reading.editionId
      ? editions.find((e) => e.id === reading.editionId)
      : editions.find((e) => e.workId === reading.workId);

    const editionsById = new Map(editions.map((e) => [e.id, e]));
    const previousPages = resolveReadingPagesContribution(
      reading,
      editionsById
    );
    const previousSeconds = resolveReadingAudioSecondsContribution(
      reading,
      editionsById
    );
    const previousValue = reading.progressValue;
    const previousUnit = reading.progressUnit;
    const previousYmd =
      (reading.updatedAt
        ? formatDateInTimezone(reading.updatedAt, ctx.profile.timezone)
        : undefined) ||
      reading.startedOn ||
      formatDateInTimezone(new Date(), ctx.profile.timezone);

    // Validação prévia antes de gravar snapshot de desfazer
    let nextUnit: ProgressUnit;
    let nextValue: number;
    let nextTotal: number | undefined;

    if (
      data.convertFromPreviousUnit &&
      data.progressUnit !== reading.progressUnit
    ) {
      const converted = convertReadingProgress(
        {
          progressUnit: reading.progressUnit,
          progressValue: reading.progressValue,
          progressTotal: reading.progressTotal,
        },
        data.progressUnit,
        {
          pages: edition?.pages,
          durationSeconds: edition?.durationSeconds,
        }
      );
      nextUnit = converted.progressUnit;
      nextValue = converted.progressValue;
      nextTotal = converted.progressTotal;
    } else {
      if (!Number.isInteger(data.progressValue)) {
        return {
          ok: false,
          error: "Informe um número inteiro sem casas decimais.",
        };
      }

      const resolvedTotal =
        data.progressTotal ??
        (data.progressUnit === "percent"
          ? 100
          : data.progressUnit === "pages"
            ? (edition?.pages ?? reading.progressTotal)
            : (edition?.durationSeconds ?? reading.progressTotal));

      if (data.progressUnit === "percent" && data.progressValue > 100) {
        return {
          ok: false,
          error: "A porcentagem não pode exceder 100%.",
        };
      }

      if (resolvedTotal && data.progressValue > resolvedTotal) {
        return {
          ok: false,
          error:
            data.progressUnit === "pages"
              ? `O número de páginas não pode exceder o total do livro (${resolvedTotal} pág.).`
              : `O tempo informado excede a duração total da obra (${Math.round(resolvedTotal / 60)} min).`,
        };
      }

      nextUnit = data.progressUnit;
      nextValue = data.progressValue;
      nextTotal = resolvedTotal;
    }

    let undoId: string | undefined;
    let undoLabel: string | undefined;
    let undoRecord: ReturnType<typeof buildUndoSnapshotRecord> | undefined;

    if (!data.convertFromPreviousUnit) {
      if (nextUnit === "pages") {
        const delta =
          nextValue - (previousUnit === "pages" ? previousValue : 0);
        const totalSuffix = nextTotal ? ` de ${nextTotal}` : "";
        undoLabel =
          delta > 0
            ? `+${delta} ${delta === 1 ? "página registrada" : "páginas registradas"}: ${nextValue}${totalSuffix}`
            : `Progresso atualizado: ${nextValue}${totalSuffix} páginas`;
      } else if (nextUnit === "percent") {
        undoLabel = `Progresso atualizado: ${nextValue}%`;
      } else {
        undoLabel = `Tempo ouvido atualizado: ${Math.round(nextValue / 60)} min`;
      }
      undoRecord = buildUndoSnapshotRecord(ctx.userId, undoLabel, {
        kind: "reading_upsert",
        readingId: reading.id,
        previousReading: previousSnapshot,
      });
      undoId = undoRecord.id;
    }

    const nowIso = new Date().toISOString();
    const todayYmd = formatDateInTimezone(nowIso, ctx.profile.timezone);
    const updatedReading: Reading = {
      ...reading,
      progressUnit: nextUnit,
      progressValue: nextValue,
      progressTotal: nextTotal,
      updatedAt: nowIso,
    };

    const nextPages = resolveReadingPagesContribution(
      updatedReading,
      editionsById
    );
    const nextSeconds = resolveReadingAudioSecondsContribution(
      updatedReading,
      editionsById
    );
    updatedReading.dailyLogs = syncDailyLogsForProgressDelta({
      existingLogs: reading.dailyLogs,
      previousYmd,
      todayYmd,
      previousPages,
      nextPages,
      previousSeconds,
      nextSeconds,
    });

    if (data.sessionNotes && data.sessionNotes.trim().length > 0) {
      const cleanSessionNote = sanitizePlainText(data.sessionNotes, 2000);
      if (cleanSessionNote) {
        updatedReading.notes = reading.notes
          ? `${reading.notes}\n\n${cleanSessionNote}`.slice(-4000)
          : cleanSessionNote;
      }
    }

    await ctx.repo.batchUpdateReadingWithUndo({
      reading: updatedReading,
      undo: undoRecord,
    });
    evictLegacyMemoryUser(ctx.userId);
    revalidatePath("/", "layout");
    return {
      ok: true,
      progressUnit: updatedReading.progressUnit,
      progressValue: updatedReading.progressValue,
      progressTotal: updatedReading.progressTotal,
      undoId,
      undoLabel,
      todayYmd,
      deltaPages: Math.max(0, nextPages - previousPages),
    };
  });
}

export async function togglePauseReadingAction(
  rawInput: unknown
): Promise<{ ok: true } | { ok: false; error: string }> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = togglePauseReadingSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: "Leitura inválida." };
  }

  return withUserReadingLock(ctx.userId, async () => {
    const readings = await ctx.repo.getReadings();
    const reading = readings.find((r) => r.id === parsed.data.readingId);
    if (!reading) {
      return { ok: false, error: "Leitura não encontrada." };
    }

    const nextStatus =
      reading.status === "reading"
        ? "paused"
        : reading.status === "paused"
          ? "reading"
          : reading.status;

    await ctx.repo.updateReading(reading.id, {
      status: nextStatus,
      updatedAt: new Date().toISOString(),
    });
    evictLegacyMemoryUser(ctx.userId);
    revalidatePath("/", "layout");
    return { ok: true };
  });
}

export interface ReadingCompletionStats {
  workId: string;
  title: string;
  author: string;
  daysCount: number;
  pagesTotal: number | null;
  pagesPerDay: number | null;
  existingRating?: number;
}

export async function finishReadingAction(rawInput: unknown): Promise<
  | {
      ok: true;
      undoId: string;
      label: string;
      completionStats?: ReadingCompletionStats;
    }
  | { ok: false; error: string }
> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = finishReadingSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: "Dados de conclusão inválidos." };
  }

  return withUserReadingLock(ctx.userId, async () => {
    const [readings, works, editions, reviews] = await Promise.all([
      ctx.repo.getReadings(),
      ctx.repo.getWorks(),
      ctx.repo.getEditions(),
      ctx.repo.getReviews(),
    ]);

    const reading = readings.find((r) => r.id === parsed.data.readingId);
    if (!reading) {
      return { ok: false, error: "Leitura não encontrada." };
    }

    const work = works.find((w) => w.id === reading.workId);
    const author =
      work?.contributors.find((c) => c.role === "author")?.name ??
      "Autor desconhecido";
    const existingReview = reviews.find((rev) => rev.workId === reading.workId);
    const editionsById = new Map(editions.map((e) => [e.id, e]));

    const buildCompletionStats = (
      finishedRec: Reading
    ): ReadingCompletionStats => {
      const finishYmd =
        finishedRec.finishedOn ??
        formatDateInTimezone(new Date(), ctx.profile.timezone);
      const startYmd = finishedRec.startedOn ?? finishYmd;
      const daysCount = Math.max(
        1,
        daysBetweenInclusive(
          startYmd <= finishYmd ? startYmd : finishYmd,
          finishYmd
        )
      );
      const pagesTotalRaw = resolveReadingPagesContribution(
        finishedRec,
        editionsById
      );
      const pagesTotal = pagesTotalRaw > 0 ? pagesTotalRaw : null;
      const pagesPerDay =
        pagesTotal !== null
          ? Math.max(1, Math.round(pagesTotal / daysCount))
          : null;

      return {
        workId: reading.workId,
        title: work?.title ?? "Livro concluído",
        author,
        daysCount,
        pagesTotal,
        pagesPerDay,
        existingRating: existingReview?.rating,
      };
    };

    if (reading.status === "finished") {
      const existingUndo = await ctx.repo.getUndoSnapshot();
      return {
        ok: true,
        undoId: existingUndo?.id ?? `undo-${Date.now()}`,
        label:
          existingUndo?.label ??
          (work ? `Livro "${work.title}" concluído` : "Livro concluído"),
        completionStats: buildCompletionStats(reading),
      };
    }

    const previousSnapshot = cloneReading(reading);
    const prevProgressText =
      reading.progressUnit === "pages"
        ? `pág. ${reading.progressValue}${reading.progressTotal ? `/${reading.progressTotal}` : ""}`
        : reading.progressUnit === "seconds"
          ? `${Math.round(reading.progressValue / 60)} min`
          : `${reading.progressValue}%`;

    const undoLabel = work
      ? `Livro concluído: "${work.title}" (anterior: ${prevProgressText})`
      : `Livro concluído (anterior: ${prevProgressText})`;

    let finishedRecord: Reading;
    try {
      const nowIso = new Date().toISOString();
      const previousPages = resolveReadingPagesContribution(
        reading,
        editionsById
      );
      const previousSeconds = resolveReadingAudioSecondsContribution(
        reading,
        editionsById
      );
      const previousYmd =
        (reading.updatedAt
          ? formatDateInTimezone(reading.updatedAt, ctx.profile.timezone)
          : undefined) ||
        reading.startedOn ||
        formatDateInTimezone(nowIso, ctx.profile.timezone);

      const finished = finishReadingRecord(reading, {
        finishedOn: parsed.data.finishedOn,
        nowIso,
        timezone: ctx.profile.timezone,
      });
      const nextPages = resolveReadingPagesContribution(finished, editionsById);
      const nextSeconds = resolveReadingAudioSecondsContribution(
        finished,
        editionsById
      );
      finished.dailyLogs = syncDailyLogsForProgressDelta({
        existingLogs: reading.dailyLogs,
        previousYmd,
        todayYmd:
          finished.finishedOn ??
          formatDateInTimezone(nowIso, ctx.profile.timezone),
        previousPages,
        nextPages,
        previousSeconds,
        nextSeconds,
      });
      finishedRecord = finished;
    } catch (err) {
      return {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : "Não foi possível concluir a leitura.",
      };
    }

    const undo = buildUndoSnapshotRecord(ctx.userId, undoLabel, {
      kind: "reading_upsert",
      readingId: reading.id,
      previousReading: previousSnapshot,
    });

    await ctx.repo.batchUpdateReadingWithUndo({
      reading: finishedRecord,
      undo,
    });
    evictLegacyMemoryUser(ctx.userId);
    revalidatePath("/", "layout");
    return {
      ok: true,
      undoId: undo.id,
      label: undoLabel,
      completionStats: buildCompletionStats(finishedRecord),
    };
  });
}

export async function abandonReadingAction(
  rawInput: unknown
): Promise<{ ok: true } | { ok: false; error: string }> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = abandonReadingSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: "Dados de abandono inválidos." };
  }

  return withUserReadingLock(ctx.userId, async () => {
    const readings = await ctx.repo.getReadings();
    const reading = readings.find((r) => r.id === parsed.data.readingId);
    if (!reading) {
      return { ok: false, error: "Leitura não encontrada." };
    }

    const work = await ctx.repo.getWorkById(reading.workId);
    const previousSnapshot = cloneReading(reading);
    const updatedReading: Reading = {
      ...reading,
      status: "abandoned",
      abandonReason: parsed.data.abandonReason
        ? sanitizePlainText(parsed.data.abandonReason, 500)
        : undefined,
      updatedAt: new Date().toISOString(),
    };

    const undo = buildUndoSnapshotRecord(
      ctx.userId,
      `Abandono de leitura${work ? ` de "${work.title}"` : ""}`,
      {
        kind: "reading_upsert",
        readingId: reading.id,
        previousReading: previousSnapshot,
      }
    );

    await ctx.repo.batchUpdateReadingWithUndo({
      reading: updatedReading,
      undo,
    });
    evictLegacyMemoryUser(ctx.userId);
    revalidatePath("/", "layout");
    return { ok: true };
  });
}
