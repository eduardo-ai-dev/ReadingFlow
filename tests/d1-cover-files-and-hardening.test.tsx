import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { NextRequest } from "next/server";
import sharp from "sharp";
import {
  addBookToLibraryAction,
  updateEditionCoverAction,
} from "@/features/catalog/actions";
import { removeLibraryItemAction } from "@/features/shelves/actions";
import { deleteMyAccountAction } from "@/features/auth/actions";
import { GET as getPrivateCoverRoute } from "@/app/api/covers/file/[userId]/[editionId]/[fileName]/route";
import { POST as postCoverUploadRoute } from "@/app/api/covers/upload/route";
import { POST as postCoverImportRoute } from "@/app/api/covers/search/route";
import { GET as getExportRoute } from "@/app/api/export/route";
import {
  createUserRepository,
  ormCreateSession,
  ormSeedWorkspace,
} from "@/server/db/orm-repository";
import { getTestSqliteDatabase } from "@/server/db/connection";
import {
  createDefaultShelves,
  createDefaultUserSettings,
  DEMO_SESSION_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  type UserWorkspaceData,
} from "@/server/store/memory-repository";
import { signDemoSessionToken } from "@/server/demo/demo-token";
import {
  evaluateCoverQuotaLimits,
  prepareCoverFileFromBytes,
} from "@/server/catalog/cover-files";
import { importCoverFromExternalUrl } from "@/server/catalog/cover-url-import";
import {
  deduplicateCoverCandidates,
  isUnambiguousCoverMatch,
  scoreCoverCandidate,
  type CoverSearchCandidate,
} from "@/features/catalog/cover-search-rules";
import { resetCoverSearchRuntimeCaches } from "@/server/catalog/cover-search";
import { hydrateBookCoverMetadata } from "@/server/catalog/hydrate";
import { CoverEditionPicker } from "@/components/CoverEditionPicker";
import { getDashboardEditorialData } from "@/features/dashboard/queries";
import {
  getAllEnrichedItems,
  getStoredCoverFileEditionIds,
} from "@/features/shelves/queries";

const cookieJar = new Map<string, string>();

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = cookieJar.get(name);
      return value ? { name, value } : undefined;
    },
    set: (name: string, value: string) => {
      cookieJar.set(name, value);
    },
    delete: (name: string) => {
      cookieJar.delete(name);
    },
  }),
  headers: async () => new Headers(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
}));

async function createIsolatedAccount(tag: string) {
  const userId = `user-p2-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const email = `${tag}-${Math.random().toString(36).slice(2, 8)}@teste.readingflow.local`;
  const nowIso = new Date().toISOString();
  const profile: UserWorkspaceData["profile"] = {
    id: userId,
    email,
    displayName: `Leitor ${tag}`,
    locale: "pt-BR",
    timezone: "America/Sao_Paulo",
    theme: "caderno",
    defaultCurrency: "BRL",
    threeD: "auto",
    goalsCountRereads: false,
    maxSimultaneousReadings: 5,
    telemetryOptOut: true,
    onboardingCompleted: true,
    preferredFormats: ["physical", "digital", "audio"],
    acceptedTermsVersion: "2026-04-01",
    acceptedTermsAt: nowIso,
  };
  const ws: UserWorkspaceData = {
    profile,
    passwordHashSim: "v1$salt$hash",
    works: [],
    editions: [],
    shelves: createDefaultShelves(userId),
    items: [],
    wishlist: [],
    readings: [],
    reviews: [],
    goals: [],
    importJobs: [],
    settings: createDefaultUserSettings(profile),
  };
  await ormSeedWorkspace(ws);
  const token = `tok-${userId}`;
  await ormCreateSession(token, userId);
  return { userId, email, token };
}

function useSession(token: string | null) {
  cookieJar.clear();
  if (token) {
    cookieJar.set(SESSION_COOKIE_NAME, token);
  }
}

function useDemoSession() {
  process.env.DEMO_ENABLED = "true";
  cookieJar.clear();
  const signed = signDemoSessionToken();
  cookieJar.set(DEMO_SESSION_COOKIE_NAME, signed.token);
}

function simulateWorkerColdStart() {
  const g = globalThis as unknown as Record<string, unknown>;
  delete g.__readingFlowMemoryStore;
  delete g.__readingFlowCoverSearchState;
  delete g.__readingFlowUserCoverBucket;
}

function parseCoverRouteParams(coverUrl: string) {
  const [pathname] = coverUrl.split("?");
  const parts = pathname!.split("/");
  return {
    params: Promise.resolve({
      userId: parts[4]!,
      editionId: parts[5]!,
      fileName: parts[6]!,
    }),
  };
}

let validSmallWebpBuffer: Uint8Array;
let validSmallWebpDataUrl: string;
let validSmallPngBuffer: Uint8Array;
let validSmallPngDataUrl: string;

beforeEach(async () => {
  cookieJar.clear();
  resetCoverSearchRuntimeCaches();
  if (!validSmallWebpBuffer) {
    const w = await sharp({
      create: { width: 220, height: 330, channels: 3, background: "#6E1E2A" },
    })
      .webp({ quality: 80 })
      .toBuffer();
    validSmallWebpBuffer = new Uint8Array(w);
    validSmallWebpDataUrl = `data:image/webp;base64,${w.toString("base64")}`;

    const p = await sharp({
      create: { width: 200, height: 300, channels: 3, background: "#2D5A43" },
    })
      .png()
      .toBuffer();
    validSmallPngBuffer = new Uint8Array(p);
    validSmallPngDataUrl = `data:image/png;base64,${p.toString("base64")}`;
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Passo 2 — cover_files no D1, SSRF, cotas, limpeza de órfãos e blindagem contra capa errada", () => {
  it("1. Upload e capa por link sobrevivem a cold start com bytes idênticos, ETag, 304 e headers de segurança", async () => {
    const userA = await createIsolatedAccount("cold-cover");
    useSession(userA.token);

    // Upload inicial no cadastro (<= 100 KB WebP)
    const created = await addBookToLibraryAction({
      title: "Grande Sertão: Veredas",
      primaryAuthor: "João Guimarães Rosa",
      format: "hardcover",
      pages: 560,
      coverUrl: validSmallWebpDataUrl,
      coverSource: "upload",
      skipAutoCover: true,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const expectedSha = createHash("sha256")
      .update(validSmallWebpBuffer)
      .digest("hex");
    expect(created.coverUrl).toBe(
      `/api/covers/file/${userA.userId}/${created.editionId}/cover.webp?v=${expectedSha.slice(0, 8)}`
    );

    // Simula cold start completo (limpa todos os globals __readingFlow*)
    simulateWorkerColdStart();

    const routeParams = parseCoverRouteParams(created.coverUrl!);
    const res1 = await getPrivateCoverRoute(
      new NextRequest(`http://localhost:3000${created.coverUrl}`),
      routeParams
    );
    expect(res1.status).toBe(200);
    expect(res1.headers.get("content-type")).toBe("image/webp");
    expect(res1.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res1.headers.get("content-security-policy")).toBe(
      "default-src 'none'; sandbox"
    );
    expect(res1.headers.get("cache-control")).toBe(
      "private, max-age=86400, must-revalidate"
    );
    const etag1 = res1.headers.get("etag");
    expect(etag1).toBe(`"${expectedSha}"`);

    const returnedBytes = new Uint8Array(await res1.arrayBuffer());
    expect(Buffer.compare(returnedBytes, validSmallWebpBuffer)).toBe(0);

    // If-None-Match -> 304 Not Modified sem corpo
    const res304 = await getPrivateCoverRoute(
      new NextRequest(`http://localhost:3000${created.coverUrl}`, {
        headers: { "if-none-match": etag1! },
      }),
      routeParams
    );
    expect(res304.status).toBe(304);

    // Troca via POST /api/covers/upload com origem "url" (capa importada por link) -> cache-busting ?v= muda
    const uploadRes = await postCoverUploadRoute(
      new NextRequest("http://localhost:3000/api/covers/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          editionId: created.editionId,
          dataUrl: validSmallPngDataUrl,
          source: "url",
        }),
      })
    );
    expect(uploadRes.status).toBe(200);
    const uploadJson = (await uploadRes.json()) as {
      ok: boolean;
      coverUrl: string;
      coverSource: string;
      coverLocked: boolean;
      sha256: string;
    };
    expect(uploadJson.ok).toBe(true);
    expect(uploadJson.coverSource).toBe("url");
    expect(uploadJson.coverLocked).toBe(true);
    expect(uploadJson.coverUrl).not.toBe(created.coverUrl);

    simulateWorkerColdStart();
    const resAfterUrl = await getPrivateCoverRoute(
      new NextRequest(`http://localhost:3000${uploadJson.coverUrl}`),
      parseCoverRouteParams(uploadJson.coverUrl)
    );
    expect(resAfterUrl.status).toBe(200);
    expect(resAfterUrl.headers.get("content-type")).toBe("image/png");
    const pngBytes = new Uint8Array(await resAfterUrl.arrayBuffer());
    expect(Buffer.compare(pngBytes, validSmallPngBuffer)).toBe(0);
  });

  it("2. Isolamento A/B (404 anti-IDOR), anônimo (401) e Demo (403 com 0 queries em cover_files)", async () => {
    const userA = await createIsolatedAccount("idor-a");
    const userB = await createIsolatedAccount("idor-b");

    useSession(userA.token);
    const createdA = await addBookToLibraryAction({
      title: "Dom Casmurro",
      primaryAuthor: "Machado de Assis",
      format: "paperback",
      pages: 256,
      coverUrl: validSmallWebpDataUrl,
      coverSource: "upload",
      skipAutoCover: true,
    });
    expect(createdA.ok).toBe(true);
    if (!createdA.ok) return;

    const paramsA = parseCoverRouteParams(createdA.coverUrl!);

    // Usuário B tentando ler capa de A -> 404 (não 403, evita enumeração IDOR)
    useSession(userB.token);
    const resB = await getPrivateCoverRoute(
      new NextRequest(`http://localhost:3000${createdA.coverUrl}`),
      paramsA
    );
    expect(resB.status).toBe(404);

    // Usuário B tentando sobrescrever edição de A via /api/covers/upload -> 404
    const uploadHijack = await postCoverUploadRoute(
      new NextRequest("http://localhost:3000/api/covers/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          editionId: createdA.editionId,
          dataUrl: validSmallPngDataUrl,
          source: "upload",
        }),
      })
    );
    expect(uploadHijack.status).toBe(404);

    // Anônimo -> 401
    useSession(null);
    const resAnonFile = await getPrivateCoverRoute(
      new NextRequest(`http://localhost:3000${createdA.coverUrl}`),
      paramsA
    );
    expect(resAnonFile.status).toBe(401);
    const resAnonUpload = await postCoverUploadRoute(
      new NextRequest("http://localhost:3000/api/covers/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          editionId: createdA.editionId,
          dataUrl: validSmallPngDataUrl,
        }),
      })
    );
    expect(resAnonUpload.status).toBe(401);

    // Modo Demo -> 403 em file, upload e import por link + ZERO queries em cover_files
    useDemoSession();
    const sqlite = getTestSqliteDatabase()!;
    const prepareSpy = vi.spyOn(sqlite, "prepare");

    const resDemoFile = await getPrivateCoverRoute(
      new NextRequest(`http://localhost:3000${createdA.coverUrl}`),
      paramsA
    );
    expect(resDemoFile.status).toBe(403);

    const resDemoUpload = await postCoverUploadRoute(
      new NextRequest("http://localhost:3000/api/covers/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          editionId: createdA.editionId,
          dataUrl: validSmallPngDataUrl,
        }),
      })
    );
    expect(resDemoUpload.status).toBe(403);

    const resDemoImport = await postCoverImportRoute(
      new NextRequest("http://localhost:3000/api/covers/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: "https://covers.openlibrary.org/b/id/1-L.jpg",
        }),
      })
    );
    expect(resDemoImport.status).toBe(403);

    const demoCoverQueries = prepareSpy.mock.calls.filter(([sql]) =>
      String(sql).toLowerCase().includes("cover_files")
    );
    expect(demoCoverQueries).toHaveLength(0);
  });

  it("3. Limpeza de órfãos: troca para 'sem capa'/externa, exclusão de livro e exclusão de conta apagam cover_files", async () => {
    const userA = await createIsolatedAccount("cleanup-a");
    const userB = await createIsolatedAccount("cleanup-b");

    // Usuário B também cria um livro com capa para garantir que exclusão de A não afeta B
    useSession(userB.token);
    const bookB = await addBookToLibraryAction({
      title: "Vidas Secas",
      primaryAuthor: "Graciliano Ramos",
      format: "paperback",
      pages: 176,
      coverUrl: validSmallWebpDataUrl,
      coverSource: "upload",
      skipAutoCover: true,
    });
    expect(bookB.ok).toBe(true);
    if (!bookB.ok) return;

    useSession(userA.token);
    const repoA = createUserRepository(userA.userId);

    // Livro 1: upload -> trocar para "sem capa" -> apaga linha em cover_files e mantém cover_locked = true
    const book1 = await addBookToLibraryAction({
      title: "Capitães da Areia",
      primaryAuthor: "Jorge Amado",
      format: "paperback",
      pages: 280,
      coverUrl: validSmallWebpDataUrl,
      coverSource: "upload",
      skipAutoCover: true,
    });
    expect(book1.ok).toBe(true);
    if (!book1.ok) return;
    expect(await repoA.hasCoverFileForEdition(book1.editionId)).toBe(true);

    const toNone = await updateEditionCoverAction({
      editionId: book1.editionId,
      coverUrl: null,
      coverSource: null,
      sourceAction: "manual",
    });
    expect(toNone.ok).toBe(true);
    if (toNone.ok) expect(toNone.coverLocked).toBe(true);
    expect(await repoA.hasCoverFileForEdition(book1.editionId)).toBe(false);

    // Reenvia upload e troca para capa externa -> apaga linha antiga em cover_files
    const reup = await updateEditionCoverAction({
      editionId: book1.editionId,
      coverUrl: validSmallPngDataUrl,
      coverSource: "upload",
      sourceAction: "manual",
    });
    expect(reup.ok).toBe(true);
    expect(await repoA.hasCoverFileForEdition(book1.editionId)).toBe(true);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(new Uint8Array(validSmallPngBuffer), {
        status: 200,
        headers: { "Content-Type": "image/png" },
      })
    );
    const toExternal = await updateEditionCoverAction({
      editionId: book1.editionId,
      coverUrl: "https://covers.openlibrary.org/b/id/777777-L.jpg",
      coverSource: "openlibrary",
      sourceAction: "manual",
    });
    expect(toExternal.ok).toBe(true);
    expect(await repoA.hasCoverFileForEdition(book1.editionId)).toBe(false);

    // Livro 2: upload -> excluir exemplar -> apaga cover_files atomicamente
    const book2 = await addBookToLibraryAction({
      title: "O Cortiço",
      primaryAuthor: "Aluísio Azevedo",
      format: "paperback",
      pages: 240,
      coverUrl: validSmallWebpDataUrl,
      coverSource: "upload",
      skipAutoCover: true,
    });
    expect(book2.ok).toBe(true);
    if (!book2.ok) return;
    expect(await repoA.hasCoverFileForEdition(book2.editionId)).toBe(true);

    const removed2 = await removeLibraryItemAction({ itemId: book2.itemId! });
    expect(removed2.ok).toBe(true);
    expect(await repoA.hasCoverFileForEdition(book2.editionId)).toBe(false);

    // Livro 3: upload -> excluir conta -> apaga todas as linhas de A em cover_files sem afetar B
    const book3 = await addBookToLibraryAction({
      title: "Iracema",
      primaryAuthor: "José de Alencar",
      format: "paperback",
      pages: 140,
      coverUrl: validSmallWebpDataUrl,
      coverSource: "upload",
      skipAutoCover: true,
    });
    expect(book3.ok).toBe(true);
    if (!book3.ok) return;
    expect(await repoA.hasCoverFileForEdition(book3.editionId)).toBe(true);

    const deletedAcc = await deleteMyAccountAction({
      confirmationPhrase: "EXCLUIR MINHA CONTA",
    });
    expect(deletedAcc.ok).toBe(true);

    const sqlite = getTestSqliteDatabase()!;
    const leftA = sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM cover_files WHERE user_id = ?")
      .get(userA.userId) as { cnt: number };
    const leftB = sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM cover_files WHERE user_id = ?")
      .get(userB.userId) as { cnt: number };
    expect(leftA.cnt).toBe(0);
    expect(leftB.cnt).toBe(1);
  });

  it("4. Proteção SSRF em profundidade, bloqueio de SVG/magic bytes falsos e teto de 100 KB / 5 MB / 5 s", async () => {
    const blockedUrls = [
      "http://covers.openlibrary.org/b/id/1-L.jpg",
      "file:///etc/passwd",
      "ftp://covers.openlibrary.org/b/id/1-L.jpg",
      "https://127.0.0.1/cover.jpg",
      "https://10.0.0.1/cover.jpg",
      "https://169.254.169.254/latest/meta-data/",
      "https://[::1]/cover.jpg",
      "https://localhost/cover.jpg",
      "https://covers.openlibrary.org:8443/b/id/1-L.jpg",
      "https://user:pass@covers.openlibrary.org/b/id/1-L.jpg",
    ];
    for (const url of blockedUrls) {
      const res = await importCoverFromExternalUrl({
        url,
        userId: "u-ssrf",
        fetchImpl: async () => {
          throw new Error("Não deveria ter feito fetch em URL bloqueada!");
        },
      });
      expect(res.ok, `deveria bloquear ${url}`).toBe(false);
    }

    // Redirect de HTTPS público -> IP privado bloqueado
    const redirectToPrivate = await importCoverFromExternalUrl({
      url: "https://covers.openlibrary.org/b/id/1-L.jpg",
      userId: "u-ssrf",
      fetchImpl: async () =>
        new Response(null, {
          status: 302,
          headers: { Location: "https://169.254.169.254/latest/meta-data/" },
        }),
    });
    expect(redirectToPrivate.ok).toBe(false);
    if (!redirectToPrivate.ok)
      expect(redirectToPrivate.code).toBe("ssrf_blocked");

    // Redirect de HTTPS público -> downgrade http:// bloqueado
    const redirectToHttp = await importCoverFromExternalUrl({
      url: "https://covers.openlibrary.org/b/id/1-L.jpg",
      userId: "u-ssrf",
      fetchImpl: async () =>
        new Response(null, {
          status: 301,
          headers: { Location: "http://covers.openlibrary.org/b/id/1-L.jpg" },
        }),
    });
    expect(redirectToHttp.ok).toBe(false);
    if (!redirectToHttp.ok) expect(redirectToHttp.code).toBe("non_https");

    // Stream > 5 MB abortado mesmo sem header Content-Length
    const hugeStream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 6; i += 1) {
          controller.enqueue(new Uint8Array(1024 * 1024));
        }
        controller.close();
      },
    });
    const tooLargeRes = await importCoverFromExternalUrl({
      url: "https://covers.openlibrary.org/b/id/huge-L.jpg",
      userId: "u-ssrf",
      fetchImpl: async () =>
        new Response(hugeStream, {
          status: 200,
          headers: { "Content-Type": "image/jpeg" },
        }),
    });
    expect(tooLargeRes.ok).toBe(false);
    if (!tooLargeRes.ok) expect(tooLargeRes.code).toBe("too_large");

    // Timeout rígido
    const timeoutRes = await importCoverFromExternalUrl({
      url: "https://covers.openlibrary.org/b/id/slow-L.jpg",
      userId: "u-ssrf",
      timeoutMs: 30,
      fetchImpl: async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(
              Object.assign(new Error("Timed out"), { name: "TimeoutError" })
            );
          });
        }),
    });
    expect(timeoutRes.ok).toBe(false);
    if (!timeoutRes.ok) expect(timeoutRes.code).toBe("timeout");

    // SVG bloqueado
    const svgRes = await importCoverFromExternalUrl({
      url: "https://covers.openlibrary.org/b/id/xss.svg",
      userId: "u-ssrf",
      fetchImpl: async () =>
        new Response("<svg xmlns='http://www.w3.org/2000/svg'></svg>", {
          status: 200,
          headers: { "Content-Type": "image/svg+xml" },
        }),
    });
    expect(svgRes.ok).toBe(false);
    if (!svgRes.ok) expect(svgRes.code).toBe("invalid_content_type");

    // Texto disfarçado com header image/webp (magic bytes inválidos)
    const fakeWebpRes = await importCoverFromExternalUrl({
      url: "https://covers.openlibrary.org/b/id/fake.webp",
      userId: "u-ssrf",
      fetchImpl: async () =>
        new Response("isto nao e uma imagem webp de verdade", {
          status: 200,
          headers: { "Content-Type": "image/webp" },
        }),
    });
    expect(fakeWebpRes.ok).toBe(false);
    if (!fakeWebpRes.ok) expect(fakeWebpRes.code).toBe("invalid_image");

    // Validador de upload bloqueia SVG, magic bytes falsos e payload > 100 KB (413)
    const fakeBytes = new TextEncoder().encode(
      "<html><script>alert(1)</script></html>"
    );
    const badMagic = await prepareCoverFileFromBytes({
      userId: "u1",
      editionId: "ed1",
      declaredMime: "image/webp",
      bytes: fakeBytes,
    });
    expect(badMagic.ok).toBe(false);
    if (!badMagic.ok) expect(badMagic.status).toBe(400);

    const svgUpload = await prepareCoverFileFromBytes({
      userId: "u1",
      editionId: "ed1",
      declaredMime: "image/svg+xml",
      bytes: new TextEncoder().encode("<svg></svg>"),
    });
    expect(svgUpload.ok).toBe(false);
    if (!svgUpload.ok) expect(svgUpload.status).toBe(400);

    const over100Kb = new Uint8Array(102_401);
    over100Kb.set(validSmallWebpBuffer.subarray(0, 32), 0);
    const overLimit = await prepareCoverFileFromBytes({
      userId: "u1",
      editionId: "ed1",
      declaredMime: "image/webp",
      bytes: over100Kb,
    });
    expect(overLimit.ok).toBe(false);
    if (!overLimit.ok) expect(overLimit.status).toBe(413);
  });

  it("5. Orçamento: cover_files.bytes NUNCA é lido em listagens/export e cotas bloqueiam excesso + emitem alerta >= 70%", async () => {
    const userA = await createIsolatedAccount("budget-a");
    useSession(userA.token);

    const created = await addBookToLibraryAction({
      title: "Memórias Póstumas de Brás Cubas",
      primaryAuthor: "Machado de Assis",
      format: "hardcover",
      pages: 280,
      coverUrl: validSmallWebpDataUrl,
      coverSource: "upload",
      skipAutoCover: true,
    });
    expect(created.ok).toBe(true);

    const sqlite = getTestSqliteDatabase()!;
    const prepareSpy = vi.spyOn(sqlite, "prepare");

    // Executa consultas de painel, estantes/estante 3D, ids de cover_files e /api/export
    await getDashboardEditorialData();
    await getAllEnrichedItems();
    await getStoredCoverFileEditionIds();
    const expRes = await getExportRoute(
      new NextRequest("http://localhost:3000/api/export?format=json")
    );
    expect(expRes.status).toBe(200);

    // Garante que NENHUMA query executada leu `cover_files.bytes` ou `SELECT * FROM cover_files`
    for (const [sqlRaw] of prepareSpy.mock.calls) {
      const sql = String(sqlRaw).toLowerCase();
      if (sql.includes("cover_files")) {
        expect(sql).not.toMatch(/\bbytes\b/);
        expect(sql).not.toMatch(/select\s+\*/);
      }
    }

    // EXPLAIN QUERY PLAN da consulta de cota usa índice (sem ler bytes)
    const plan = sqlite
      .prepare(
        "EXPLAIN QUERY PLAN SELECT COUNT(*) AS cnt, COALESCE(SUM(byte_size), 0) AS total_bytes FROM cover_files WHERE user_id = ?"
      )
      .all(userA.userId) as Array<{ detail: string }>;
    expect(
      plan.some((p) => p.detail.includes("idx_cover_files_user_size"))
    ).toBe(true);

    // Cotas: bloqueia excesso de contagem por usuário, bytes por usuário, teto global e alerta >= 70%
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const overUserFiles = evaluateCoverQuotaLimits({
      userUsage: { count: 300, totalBytes: 10 * 1024 * 1024 },
      globalUsage: { count: 300, totalBytes: 10 * 1024 * 1024 },
      existingEditionByteSize: null,
      incomingBytes: 40_000,
    });
    expect(overUserFiles.ok).toBe(false);
    if (!overUserFiles.ok) expect(overUserFiles.code).toBe("user_count_limit");

    // Substituir capa da mesma edição NÃO estoura limite de contagem (count permanece 300)
    const replaceAtLimit = evaluateCoverQuotaLimits({
      userUsage: { count: 300, totalBytes: 10 * 1024 * 1024 },
      globalUsage: { count: 300, totalBytes: 10 * 1024 * 1024 },
      existingEditionByteSize: 50_000,
      incomingBytes: 40_000,
    });
    expect(replaceAtLimit.ok).toBe(true);

    const overUserBytes = evaluateCoverQuotaLimits({
      userUsage: { count: 10, totalBytes: 30 * 1024 * 1024 - 10_000 },
      globalUsage: { count: 10, totalBytes: 30 * 1024 * 1024 - 10_000 },
      existingEditionByteSize: null,
      incomingBytes: 50_000,
    });
    expect(overUserBytes.ok).toBe(false);
    if (!overUserBytes.ok) expect(overUserBytes.code).toBe("user_bytes_limit");

    const alert70 = evaluateCoverQuotaLimits({
      userUsage: { count: 1, totalBytes: 10_000 },
      globalUsage: {
        count: 8000,
        totalBytes: Math.floor(0.71 * 1024 * 1024 * 1024),
      },
      existingEditionByteSize: null,
      incomingBytes: 40_000,
    });
    expect(alert70.ok).toBe(true);
    if (alert70.ok) expect(alert70.alertTriggered).toBe(true);
    expect(warnSpy).toHaveBeenCalledWith(
      "[cover-files/quota]",
      expect.objectContaining({ event: "global_storage_alert_threshold" })
    );

    const overGlobal = evaluateCoverQuotaLimits({
      userUsage: { count: 1, totalBytes: 10_000 },
      globalUsage: { count: 12000, totalBytes: 1024 * 1024 * 1024 - 10_000 },
      existingEditionByteSize: null,
      incomingBytes: 50_000,
    });
    expect(overGlobal.ok).toBe(false);
    if (!overGlobal.ok) expect(overGlobal.code).toBe("global_bytes_limit");
  });

  it("6. Regressão contra capa errada: rejeita falsos positivos, respeita cover_locked/cover_files e ignora respostas atrasadas (race condition)", async () => {
    // 6a. Falsos positivos clássicos são rejeitados -> caem em "sem capa"
    const domCasmurroVsOdisseia: CoverSearchCandidate = {
      id: "wrong-odisseia",
      source: "google",
      title: "Odisseia",
      authors: ["Homero"],
      isbn: "9788563560278",
      coverUrl: "https://books.google.com/books/content?id=odisseia&zoom=2",
      width: 400,
      height: 600,
    };
    const scoreWrong = scoreCoverCandidate(
      {
        title: "Dom Casmurro",
        author: "Machado de Assis",
        isbn: "9788563560278",
      },
      domCasmurroVsOdisseia
    );
    expect(scoreWrong.matchScore).toBe(0);
    expect(scoreWrong.autoApplicable).toBe(false);

    // Título curto/homônimo ("A Hora") não aceita "A Hora da Estrela" de outro autor
    const shortWrong: CoverSearchCandidate = {
      id: "wrong-short",
      source: "openlibrary",
      title: "A Hora da Estrela",
      authors: ["Clarice Lispector"],
      coverUrl: "https://covers.openlibrary.org/b/id/555-L.jpg",
      width: 400,
      height: 600,
    };
    const shortDeduped = deduplicateCoverCandidates([shortWrong], 8, {
      title: "A Hora",
      author: "Autor Desconhecido",
    });
    expect(shortDeduped).toHaveLength(0);

    // Obras distintas com palavra em comum ("Memórias") são rejeitadas
    const memoriasSargento: CoverSearchCandidate = {
      id: "wrong-memorias",
      source: "google",
      title: "Memórias de um Sargento de Milícias",
      authors: ["Manuel Antônio de Almeida"],
      coverUrl: "https://books.google.com/books/content?id=sargento&zoom=2",
      width: 400,
      height: 600,
    };
    const memoriasDeduped = deduplicateCoverCandidates([memoriasSargento], 8, {
      title: "Memórias Póstumas de Brás Cubas",
      author: "Machado de Assis",
    });
    expect(memoriasDeduped).toHaveLength(0);

    // Placeholder 1x1 / Google image_not_available rejeitado
    const placeholderCand: CoverSearchCandidate = {
      id: "placeholder-1x1",
      source: "openlibrary",
      title: "Dom Casmurro",
      authors: ["Machado de Assis"],
      coverUrl: "https://covers.openlibrary.org/b/id/1-L.jpg",
      width: 1,
      height: 1,
    };
    expect(
      isUnambiguousCoverMatch(
        { title: "Dom Casmurro", author: "Machado de Assis" },
        [placeholderCand]
      )
    ).toBeNull();

    // hydrateBookCoverMetadata nunca retorna capa incerta ("menos pior"): devolve null
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            items: [
              {
                id: "ambig-1",
                volumeInfo: {
                  title: "Dom Casmurro — Guia de Estudo e Resumo",
                  authors: ["Editora Vestibular"],
                  imageLinks: {
                    thumbnail:
                      "https://books.google.com/books/content?id=ambig&zoom=1",
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
    );
    const hydrated = await hydrateBookCoverMetadata({
      title: "Dom Casmurro",
      author: "Machado de Assis",
    });
    expect(hydrated.coverUrl).toBeNull();
    vi.restoreAllMocks();

    // 6b. Backfill no servidor recusa sobrescrever quando edição tem cover_locked=true ou cover_files
    const userBackfill = await createIsolatedAccount("bf-guard");
    useSession(userBackfill.token);
    const bookLocked = await addBookToLibraryAction({
      title: "Quincas Borba",
      primaryAuthor: "Machado de Assis",
      format: "paperback",
      pages: 272,
      coverUrl: validSmallWebpDataUrl,
      coverSource: "upload",
      skipAutoCover: true,
    });
    expect(bookLocked.ok).toBe(true);
    if (!bookLocked.ok) return;

    const bfBlocked = await updateEditionCoverAction({
      editionId: bookLocked.editionId,
      coverUrl: "https://covers.openlibrary.org/b/id/88888-L.jpg",
      coverSource: "openlibrary",
      sourceAction: "backfill",
    });
    expect(bfBlocked.ok).toBe(false);

    // 6c. Race condition no CoverEditionPicker: resposta atrasada do Livro 1 NUNCA aplica no Livro 2
    let resolveBook1!: (res: Response) => void;
    let resolveBook2!: (res: Response) => void;

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("Livro+Antigo") || url.includes("Livro%20Antigo")) {
          return new Promise<Response>((resolve) => {
            resolveBook1 = resolve;
          });
        }
        return new Promise<Response>((resolve) => {
          resolveBook2 = resolve;
        });
      });

    const onApply = vi.fn();
    const { rerender } = render(
      <CoverEditionPicker
        title="Livro Antigo"
        author="Autor Um"
        selectedCoverUrl={null}
        autoSearch
        onApply={onApply}
      />
    );

    // Aguarda disparar a busca do Livro 1
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    // Usuário troca rapidamente para o Livro 2 ANTES da resposta do Livro 1 chegar
    rerender(
      <CoverEditionPicker
        title="Livro Novo"
        author="Autor Dois"
        selectedCoverUrl={null}
        autoSearch
        onApply={onApply}
      />
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    // Resposta do Livro 2 chega primeiro
    resolveBook2(
      new Response(
        JSON.stringify({
          candidates: [
            {
              id: "cand-novo",
              source: "openlibrary",
              title: "Livro Novo",
              authors: ["Autor Dois"],
              coverUrl: "https://covers.openlibrary.org/b/id/222222-L.jpg",
              autoApplicable: true,
              confidence: 0.96,
              matchScore: 95,
            },
          ],
          degraded: false,
          googleRateLimited: false,
          fallbackToManualUpload: false,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    await waitFor(() => {
      expect(onApply).toHaveBeenCalledWith(
        expect.objectContaining({
          coverUrl: "https://covers.openlibrary.org/b/id/222222-L.jpg",
        })
      );
    });

    // Agora a resposta ATRASADA do Livro 1 finalmente resolve -> deve ser 100% ignorada!
    resolveBook1(
      new Response(
        JSON.stringify({
          candidates: [
            {
              id: "cand-antigo",
              source: "openlibrary",
              title: "Livro Antigo",
              authors: ["Autor Um"],
              coverUrl: "https://covers.openlibrary.org/b/id/111111-L.jpg",
              autoApplicable: true,
              confidence: 0.96,
              matchScore: 95,
            },
          ],
          degraded: false,
          googleRateLimited: false,
          fallbackToManualUpload: false,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    // Aguarda um ciclo e confirma que a capa do Livro 1 NUNCA foi aplicada no Livro 2
    await new Promise((r) => setTimeout(r, 80));
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply).not.toHaveBeenCalledWith(
      expect.objectContaining({
        coverUrl: "https://covers.openlibrary.org/b/id/111111-L.jpg",
      })
    );
  });
});
