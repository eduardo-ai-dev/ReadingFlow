import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const cookieJar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      cookieJar.has(name) ? { value: cookieJar.get(name)! } : undefined,
    set: (name: string, value: string) => cookieJar.set(name, value),
    delete: (name: string) => cookieJar.delete(name),
  }),
  headers: async () => new Headers(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

import {
  deleteMyAccountAction,
  signInDemoAction,
  signUpAction,
  undoLastAction,
  updateAmbientPreferencesAction,
  updateProfileAction,
  updateThemePreferencesAction,
} from "@/features/auth/actions";
import {
  addBookToLibraryAction,
  updateBookMetadataAction,
  updateEditionCoverAction,
} from "@/features/catalog/actions";
import { getBookDetailById } from "@/features/catalog/queries";
import {
  reorderShelfBooksAction,
  updateBookSpineColorAction,
  updateShelfSortModeAction,
} from "@/features/shelves/actions";
import {
  getAllEnrichedItems,
  getShelvesOverview,
} from "@/features/shelves/queries";
import {
  finishReadingAction,
  startReadingAction,
  updateReadingProgressAction,
} from "@/features/reading/actions";
import { getReadingsOverview } from "@/features/reading/queries";
import { getDashboardEditorialData } from "@/features/dashboard/queries";
import {
  createGoalAction,
  togglePauseGoalAction,
  updateGoalAction,
} from "@/features/goals/actions";
import { getEvaluatedGoals } from "@/features/goals/queries";
import { upsertReviewAction } from "@/features/ratings/actions";
import { getAutomaticRankingView } from "@/features/ratings/queries";
import { getStatisticsView } from "@/features/stats/queries";
import {
  addWishlistItemAction,
  purchaseWishlistItemAction,
} from "@/features/wishlist/actions";
import { getWishlistOverview } from "@/features/wishlist/queries";
import {
  saveShelfCustomizationAction,
  updateHapticsPreferenceAction,
  updateOnboardingGuideAction,
} from "@/features/settings/actions";
import { getUserSettings } from "@/features/settings/queries";
import { saveSuggestionToWishlistAction } from "@/features/suggestions/actions";
import {
  importCsvBatchAction,
  rollbackImportBatchAction,
} from "@/features/portability/actions";
import { getImportJobsHistory } from "@/features/portability/queries";
import { GET as getExportRoute } from "@/app/api/export/route";
import {
  createUserRepository,
  ormFindUserByEmail,
} from "@/server/db/orm-repository";
import { getTestSqliteDatabase } from "@/server/db/connection";
import { computeAccountHmac } from "@/server/security/secrets";
import { recordAuthFailureAtomic } from "@/server/security/auth-throttle";
import { DEFAULT_SHELF_THEME_CONFIG } from "@/features/shelves/arrange-shelves";

function simulateWorkersColdStart(): void {
  const g = globalThis as Record<string, unknown>;
  delete g.__readingFlowMemoryStore;
}

describe("Passo 1 — Persistência D1 entre cold starts em todos os 9 módulos + A-24 + Demo", () => {
  beforeEach(() => {
    cookieJar.clear();
  });

  it("persiste e lê intacto após wipe total de globalThis em todos os 9 módulos (catalog, shelves, reading+undo, goals, ratings, wishlist, settings, suggestions, portability)", async () => {
    const email = `coldstart-${Date.now()}@teste.local`;
    const signup = await signUpAction({
      displayName: "Leitor Cold Start",
      email,
      password: "SenhaForte!Cold2026",
      acceptTerms: true,
      confirmMinimumAge16: true,
    });
    expect(signup.ok).toBe(true);

    const dbUser = await ormFindUserByEmail(email);
    expect(dbUser).not.toBeNull();
    const userId = dbUser!.id;
    const repo = createUserRepository(userId);

    // 1. CATALOG: cadastro + edição + capa travada
    const added1 = await addBookToLibraryAction({
      title: "Grande Sertão: Veredas",
      primaryAuthor: "João Guimarães Rosa",
      isbn: "9788535931983",
      format: "hardcover",
      pages: 560,
      primaryGenre: "Clássico",
      skipAutoCover: true,
    });
    expect(added1.ok).toBe(true);
    if (!added1.ok) return;

    const added2 = await addBookToLibraryAction({
      title: "Dom Casmurro",
      primaryAuthor: "Machado de Assis",
      format: "paperback",
      pages: 256,
      skipAutoCover: true,
    });
    expect(added2.ok).toBe(true);
    if (!added2.ok) return;

    const metaUpd = await updateBookMetadataAction({
      workId: added1.workId,
      editionId: added1.editionId,
      itemId: added1.itemId,
      title: "Grande Sertão: Veredas (Ed. Crítica)",
      primaryAuthor: "João Guimarães Rosa",
      format: "hardcover",
      pages: 580,
      primaryGenre: "Clássico Brasileiro",
    });
    expect(metaUpd.ok).toBe(true);

    const coverUnlock = await updateEditionCoverAction({
      editionId: added1.editionId,
      coverUrl: null,
      coverSource: null,
      sourceAction: "unlock",
    });
    expect(coverUnlock.ok).toBe(true);

    simulateWorkersColdStart();
    const detail = await getBookDetailById(added1.workId);
    expect(detail?.work.title).toBe("Grande Sertão: Veredas (Ed. Crítica)");
    expect(detail?.primaryEdition.pages).toBe(580);

    // 2. SHELVES: sortMode, reordenação e cor da lombada
    const shelves = await repo.getShelves();
    const physicalShelf = shelves.find((s) => s.kind === "physical")!;
    expect(
      (
        await updateShelfSortModeAction({
          shelfId: physicalShelf.id,
          sortMode: "title",
        })
      ).ok
    ).toBe(true);
    expect(
      (
        await reorderShelfBooksAction({
          itemIds: [added2.itemId!, added1.itemId!],
        })
      ).ok
    ).toBe(true);
    expect(
      (
        await updateBookSpineColorAction({
          itemId: added1.itemId!,
          spineColor: "#6E1E2A",
        })
      ).ok
    ).toBe(true);

    simulateWorkersColdStart();
    const overview = await getShelvesOverview("physical", {});
    expect(overview.activeShelf.sortMode).toBe("title");
    const enriched = await getAllEnrichedItems();
    expect(enriched[0]?.item.id).toBe(added2.itemId);
    const book1Enriched = enriched.find((e) => e.item.id === added1.itemId);
    expect(book1Enriched?.edition.coverColor).toBeTruthy();

    // 3. READING + UNDO PERSISTIDO NO D1 (sobrevive a cold start!)
    const started = await startReadingAction({
      workId: added1.workId,
      editionId: added1.editionId,
      libraryItemId: added1.itemId,
      countsForGoals: true,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    const prog = await updateReadingProgressAction({
      readingId: started.readingId,
      progressUnit: "pages",
      progressValue: 120,
      sessionNotes: "Capítulo inicial excelente.",
    });
    expect(prog.ok).toBe(true);

    // Cold start ANTES de desfazer -> undoLastAction lê undo_snapshots do D1 e reverte!
    simulateWorkersColdStart();
    const undoneProg = await undoLastAction();
    expect(undoneProg.ok).toBe(true);

    simulateWorkersColdStart();
    const afterUndoReadings = await getReadingsOverview();
    const revertedReading = afterUndoReadings.active.find(
      (r) => r.reading.id === started.readingId
    );
    expect(revertedReading?.reading.progressValue).toBe(0);

    // Avança de novo e conclui
    expect(
      (
        await updateReadingProgressAction({
          readingId: started.readingId,
          progressUnit: "pages",
          progressValue: 200,
        })
      ).ok
    ).toBe(true);
    expect(
      (await finishReadingAction({ readingId: started.readingId })).ok
    ).toBe(true);

    simulateWorkersColdStart();
    const afterFinish = await getReadingsOverview();
    expect(
      afterFinish.finished.some((r) => r.reading.id === started.readingId)
    ).toBe(true);
    const dashboard = await getDashboardEditorialData();
    expect(dashboard.collectionOverview.counts.finished).toBe(1);

    // 4. GOALS: criar, ajustar e pausar
    const createdGoal = await createGoalAction({
      title: "Meta 2026 Cold Start",
      kind: "books",
      period: "year",
      year: new Date().getUTCFullYear(),
      targetValue: 12,
      countRereads: false,
    });
    expect(createdGoal.ok).toBe(true);
    if (!createdGoal.ok) return;

    expect(
      (
        await updateGoalAction({
          goalId: createdGoal.goalId,
          targetValue: 18,
        })
      ).ok
    ).toBe(true);
    expect(
      (
        await togglePauseGoalAction({
          goalId: createdGoal.goalId,
          paused: true,
        })
      ).ok
    ).toBe(true);

    simulateWorkersColdStart();
    const goalsView = await getEvaluatedGoals();
    const persistedGoal = goalsView.entries.find(
      (e) => e.goal.id === createdGoal.goalId
    );
    expect(persistedGoal?.goal.targetValue).toBe(18);
    expect(persistedGoal?.goal.paused).toBe(true);

    // 5. RATINGS & STATS
    expect(
      (
        await upsertReviewAction({
          workId: added1.workId,
          rating: 5,
          body: "Obra-prima absoluta.",
        })
      ).ok
    ).toBe(true);

    simulateWorkersColdStart();
    const ranking = await getAutomaticRankingView();
    expect(ranking[0]?.work.id).toBe(added1.workId);
    expect(ranking[0]?.review.rating).toBe(5);
    const stats = await getStatisticsView({ preset: "all_time" });
    expect(stats.stats.finishedReadingsCount).toBe(1);

    // 6. WISHLIST + COMPRA ATÔMICA
    const addedWish = await addWishlistItemAction({
      title: "Vidas Secas",
      primaryAuthor: "Graciliano Ramos",
      format: "paperback",
      priority: 5,
      targetPrice: 49.9,
      whereToBuy: "Livraria da Vila",
    });
    expect(addedWish.ok).toBe(true);
    if (!addedWish.ok) return;

    simulateWorkersColdStart();
    const wishBefore = await getWishlistOverview();
    expect(wishBefore.wanted.some((w) => w.wish.id === addedWish.wishId)).toBe(
      true
    );

    const purchased = await purchaseWishlistItemAction({
      wishId: addedWish.wishId,
      format: "paperback",
      pricePaid: 42.5,
      store: "Livraria da Vila",
    });
    expect(purchased.ok).toBe(true);

    simulateWorkersColdStart();
    const wishAfter = await getWishlistOverview();
    expect(
      wishAfter.purchased.some((w) => w.wish.id === addedWish.wishId)
    ).toBe(true);

    // 7. SETTINGS (Estante 3D, tema, som ambiente, haptics, guia, perfil)
    expect(
      (
        await saveShelfCustomizationAction({
          layout: {
            shelfOrder: ["estante-a"],
            customShelves: [{ key: "estante-a", title: "Estante A" }],
            bookShelfMap: { [added1.itemId!]: "estante-a" },
            shelfMeta: {
              "estante-a": { title: "Estante A", displayAsTitle: true },
            },
            customOrderByShelf: { "estante-a": [added1.itemId!] },
            featuredCoverIds: [added1.itemId!],
            bookColorOverrides: {},
            themeConfig: {
              ...DEFAULT_SHELF_THEME_CONFIG,
              material: "bordo",
              ledWarm3000K: true,
            },
          },
        })
      ).ok
    ).toBe(true);
    expect(
      (
        await updateThemePreferencesAction({
          theme: "dark-academia",
          density: "compact",
          fx: "min",
        })
      ).ok
    ).toBe(true);
    expect(
      (
        await updateAmbientPreferencesAction({
          selectedIds: ["chuva-suave"],
          volumes: { "chuva-suave": 0.6 },
          masterVolume: 0.85,
          continueAcrossPages: true,
        })
      ).ok
    ).toBe(true);
    expect(
      (await updateHapticsPreferenceAction({ hapticsEnabled: false })).ok
    ).toBe(true);
    expect(
      (
        await updateOnboardingGuideAction({
          action: "complete_step",
          stepId: "first_book",
        })
      ).ok
    ).toBe(true);
    expect(
      (await updateProfileAction({ displayName: "Leitor Persistido" })).ok
    ).toBe(true);

    simulateWorkersColdStart();
    const persistedSettings = await getUserSettings();
    expect(persistedSettings.theme).toBe("dark-academia");
    expect(persistedSettings.fx).toBe("min");
    expect(persistedSettings.hapticsEnabled).toBe(false);
    expect(persistedSettings.ambientPreferences.selectedIds).toEqual([
      "chuva-suave",
    ]);
    expect(persistedSettings.shelfLayout.themeConfig?.material).toBe("bordo");
    expect(persistedSettings.onboardingGuide?.completedSteps).toContain(
      "first_book"
    );

    // 8. SUGGESTIONS
    const savedSug = await saveSuggestionToWishlistAction({
      title: "Quarto de Despejo",
      author: "Carolina Maria de Jesus",
      genre: "Memórias",
      priority: 4,
    });
    expect(savedSug.ok).toBe(true);
    if (!savedSug.ok) return;

    simulateWorkersColdStart();
    const wishWithSug = await getWishlistOverview();
    expect(wishWithSug.wanted.some((w) => w.wish.id === savedSug.wishId)).toBe(
      true
    );

    // 9. PORTABILITY (Import CSV + Rollback + /api/export lendo do D1)
    const csvImport = await importCsvBatchAction({
      source: "template",
      csvText:
        "titulo,autor,isbn13,formato,paginas,estado,concluido_em,nota\nCapitães da Areia,Jorge Amado,9788535914061,paperback,280,finished,2026-05-10,4.5",
    });
    expect(csvImport.ok).toBe(true);
    if (!csvImport.ok) return;

    simulateWorkersColdStart();
    const jobs = await getImportJobsHistory();
    expect(jobs.some((j) => j.id === csvImport.job.id)).toBe(true);

    const exportJsonRes = await getExportRoute(
      new NextRequest("http://localhost:3000/api/export?format=json")
    );
    expect(exportJsonRes.status).toBe(200);
    const exportedJson = await exportJsonRes.text();
    expect(exportedJson).toContain("Capitães da Areia");

    expect(
      (await rollbackImportBatchAction({ jobId: csvImport.job.id })).ok
    ).toBe(true);

    simulateWorkersColdStart();
    const jobsAfterRollback = await getImportJobsHistory();
    expect(
      jobsAfterRollback.find((j) => j.id === csvImport.job.id)?.status
    ).toBe("rolled_back");

    // A-24: Exclusão atômica apaga TODAS as tabelas + auth_login_attempts
    const accountHmac = computeAccountHmac(email);
    recordAuthFailureAtomic({
      accountHmac,
      clientIp: "198.51.100.20",
      knownDeviceId: null,
    });

    const deleted = await deleteMyAccountAction({
      confirmationPhrase: "EXCLUIR MINHA CONTA",
    });
    expect(deleted.ok).toBe(true);

    const sqlite = getTestSqliteDatabase()!;
    const remainingUser = sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM users WHERE id = ?")
      .get(userId) as { cnt: number };
    const remainingAttempts = sqlite
      .prepare(
        "SELECT COUNT(*) AS cnt FROM auth_login_attempts WHERE scope_key = ? OR scope_key LIKE ?"
      )
      .get(accountHmac, `%:${accountHmac}`) as { cnt: number };
    const remainingUndo = sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM undo_snapshots WHERE user_id = ?")
      .get(userId) as { cnt: number };
    const remainingJobs = sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM import_jobs WHERE user_id = ?")
      .get(userId) as { cnt: number };
    expect(remainingUser.cnt).toBe(0);
    expect(remainingAttempts.cnt).toBe(0);
    expect(remainingUndo.cnt).toBe(0);
    expect(remainingJobs.cnt).toBe(0);
  });

  it("A-24 propaga erro real do D1 em deleteMyAccountAction sem fingir sucesso nem apagar cookie", async () => {
    const email = `delete-fail-${Date.now()}@teste.local`;
    const signup = await signUpAction({
      displayName: "Leitor Falha Delete",
      email,
      password: "SenhaForte!Fail2026",
      acceptTerms: true,
      confirmMinimumAge16: true,
    });
    expect(signup.ok).toBe(true);
    const originalCookie = cookieJar.get("rf_session_id");
    expect(originalCookie).toBeTruthy();

    // Simula erro transitório no D1 bloqueando DELETE na tabela users via trigger temporário
    const sqlite = getTestSqliteDatabase()!;
    sqlite.exec(`
      CREATE TEMP TRIGGER fail_user_delete_test
      BEFORE DELETE ON users
      BEGIN
        SELECT RAISE(ABORT, 'D1_TRANSIENT_FAILURE');
      END;
    `);
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await deleteMyAccountAction({
        confirmationPhrase: "EXCLUIR MINHA CONTA",
      });
      expect(res.ok).toBe(false);
      // Cookie de sessão preservado porque a exclusão no banco falhou e sofreu rollback
      expect(cookieJar.get("rf_session_id")).toBe(originalCookie);
      expect(await ormFindUserByEmail(email)).not.toBeNull();
    } finally {
      sqlite.exec("DROP TRIGGER IF EXISTS temp.fail_user_delete_test;");
      errSpy.mockRestore();
    }
  });

  it("mantém o modo Demo 100% stateless, somente leitura e com zero acessos ao D1", async () => {
    const demoLogin = await signInDemoAction();
    expect(demoLogin.ok).toBe(true);

    const sqlite = getTestSqliteDatabase()!;
    const prepareSpy = vi.spyOn(sqlite, "prepare");
    try {
      const [items, readings, goals, ranking, stats, wishlist, settings] =
        await Promise.all([
          getAllEnrichedItems(),
          getReadingsOverview(),
          getEvaluatedGoals(),
          getAutomaticRankingView(),
          getStatisticsView(),
          getWishlistOverview(),
          getUserSettings(),
        ]);

      expect(items.length).toBeGreaterThan(0);
      expect(readings.active.length).toBeGreaterThan(0);
      expect(goals.entries.length).toBeGreaterThan(0);
      expect(ranking.length).toBeGreaterThan(0);
      expect(stats.stats.uniqueOwnedWorks).toBeGreaterThan(0);
      expect(wishlist.wanted.length).toBeGreaterThan(0);
      expect(settings.userId).toBe("user-demo-acervo");

      // ZERO chamadas SQL no banco durante toda a leitura do modo Demo!
      expect(prepareSpy).not.toHaveBeenCalled();

      // Qualquer escrita no Demo continua bloqueada
      const blocked = await addBookToLibraryAction({
        title: "Bloqueado no Demo",
        primaryAuthor: "Autor",
        format: "paperback",
        skipAutoCover: true,
      });
      expect(blocked.ok).toBe(false);
      expect(prepareSpy).not.toHaveBeenCalled();
    } finally {
      prepareSpy.mockRestore();
    }
  });
});
