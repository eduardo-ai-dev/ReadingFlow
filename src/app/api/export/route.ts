import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { DEMO_READONLY_CODE, DEMO_READONLY_ERROR } from "@/lib/auth-demo";
import { getAuthenticatedRequestContext } from "@/server/db/request-context";
import { mapSettingsRowToUserSettings } from "@/server/db/orm-repository";
import { createPortableBackupJson } from "@/features/portability/rules";
import { serializeRowsToSafeCsv } from "@/server/security/csv";
import { formatDateInTimezone } from "@/lib/dates";

const exportQuerySchema = z.object({
  format: z
    .enum(["json", "csv", "template"], {
      error:
        "Formato de exportação inválido. Utilize 'json', 'csv' ou 'template'.",
    })
    .default("json"),
  entity: z
    .enum(["all", "books", "readings", "wishlist"], {
      error:
        "Entidade de exportação inválida. Utilize 'all', 'books', 'readings' ou 'wishlist'.",
    })
    .default("all"),
});

export async function GET(request: NextRequest): Promise<NextResponse> {
  const queryParams = {
    format: request.nextUrl.searchParams.get("format") ?? "json",
    entity: request.nextUrl.searchParams.get("entity") ?? "all",
  };

  const parsed = exportQuerySchema.safeParse(queryParams);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ?? "Parâmetros de rota inválidos.",
      },
      { status: 400 }
    );
  }

  const { format, entity } = parsed.data;

  if (format === "template") {
    const csvTemplate = serializeRowsToSafeCsv(
      [
        "titulo",
        "autor",
        "isbn13",
        "formato",
        "paginas",
        "estado",
        "concluido_em",
        "nota",
      ],
      [
        [
          "Memórias Póstumas de Brás Cubas",
          "Machado de Assis",
          "9788535911664",
          "paperback",
          "368",
          "finished",
          "2026-08-15",
          "5",
        ],
      ]
    );
    return new NextResponse(csvTemplate, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition":
          'attachment; filename="readingflow-modelo-importacao.csv"',
      },
    });
  }

  const ctx = await getAuthenticatedRequestContext();
  if (!ctx) {
    return NextResponse.json(
      { error: "Não autenticado." },
      { status: 401, headers: { "Cache-Control": "private, no-store" } }
    );
  }
  if (ctx.isDemo) {
    return NextResponse.json(
      { error: DEMO_READONLY_ERROR, code: DEMO_READONLY_CODE },
      { status: 403, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  const dateStamp = formatDateInTimezone(new Date(), ctx.profile.timezone);
  const privateCacheHeader = { "Cache-Control": "private, no-store" };

  if (format === "csv") {
    if (entity === "readings") {
      const [works, readings] = await Promise.all([
        ctx.repo.getWorks(),
        ctx.repo.getReadings(),
      ]);
      const worksById = new Map(works.map((w) => [w.id, w]));
      const headers = [
        "id_obra",
        "titulo",
        "formato",
        "estado",
        "iniciado_em",
        "concluido_em",
        "progresso_unidade",
        "progresso_valor",
      ];
      const rows = readings.map((r) => {
        const work = worksById.get(r.workId);
        return [
          r.workId,
          work?.title ?? "",
          r.format,
          r.status,
          r.startedOn ?? "",
          r.finishedOn ?? "",
          r.progressUnit,
          String(r.progressValue),
        ];
      });
      const csv = serializeRowsToSafeCsv(headers, rows);
      return new NextResponse(csv, {
        status: 200,
        headers: {
          ...privateCacheHeader,
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="readingflow-leituras-${dateStamp}.csv"`,
        },
      });
    }

    if (entity === "wishlist") {
      const [works, wishlist] = await Promise.all([
        ctx.repo.getWorks(),
        ctx.repo.getWishlist(),
      ]);
      const worksById = new Map(works.map((w) => [w.id, w]));
      const headers = [
        "id_desejo",
        "titulo",
        "prioridade",
        "preco_alvo",
        "moeda",
        "notas",
      ];
      const rows = wishlist.map((w) => {
        const work = worksById.get(w.workId);
        return [
          w.id,
          work?.title ?? "",
          String(w.priority),
          w.targetPrice ? String(w.targetPrice) : "",
          w.currency,
          w.notes ?? "",
        ];
      });
      const csv = serializeRowsToSafeCsv(headers, rows);
      return new NextResponse(csv, {
        status: 200,
        headers: {
          ...privateCacheHeader,
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="readingflow-desejos-${dateStamp}.csv"`,
        },
      });
    }

    // Padrão: livros (lido diretamente do D1 com metadados de capa por usuário)
    const [works, rawEditions, shelves, itemsRes, reviews] = await Promise.all([
      ctx.repo.getWorks(),
      ctx.repo.getEditions(),
      ctx.repo.getShelves(),
      ctx.repo.getLibraryItemsWithCoverOverrides(),
      ctx.repo.getReviews(),
    ]);
    const editions = rawEditions.map((ed) => {
      const ov = itemsRes.coverByEditionId.get(ed.id);
      if (!ov) return ed;
      return {
        ...ed,
        coverUrl: ov.coverUrl ?? ed.coverUrl,
        coverSource: ov.coverSource ?? ed.coverSource,
        coverLocked: ov.coverLocked || Boolean(ed.coverLocked),
        coverSelectedAt: ov.coverSelectedAt ?? ed.coverSelectedAt,
        coverColor: ov.spineColor ?? ed.coverColor,
        coverAccentColor: ov.spineAccent ?? ed.coverAccentColor,
      };
    });
    const worksById = new Map(works.map((w) => [w.id, w]));
    const editionsById = new Map(editions.map((e) => [e.id, e]));
    const shelvesById = new Map(shelves.map((s) => [s.id, s]));
    const reviewsByWorkId = new Map(reviews.map((r) => [r.workId, r]));

    const rows = itemsRes.items.map((item) => {
      const edition = editionsById.get(item.editionId);
      const work = edition ? worksById.get(edition.workId) : undefined;
      const shelf = shelvesById.get(item.shelfId);
      const primaryAuthor =
        work?.contributors.find((c) => c.role === "author")?.name ?? "";
      const review = work ? reviewsByWorkId.get(work.id) : undefined;

      return [
        work?.title ?? edition?.title ?? "Sem título",
        primaryAuthor,
        edition?.isbn13 ?? "",
        edition?.format ?? "paperback",
        shelf?.name ?? "Estante",
        item.status,
        edition?.pages ? String(edition.pages) : "",
        item.pricePaid !== undefined ? String(item.pricePaid) : "",
        item.currency,
        item.notes ?? "",
        review?.rating ? String(review.rating) : "",
        edition?.coverUrl ?? "",
        edition?.coverSource ?? "",
        edition?.coverLocked ? "sim" : "nao",
        edition?.coverSelectedAt ?? "",
      ];
    });

    const headers = [
      "titulo",
      "autor",
      "isbn13",
      "formato",
      "estante",
      "posse",
      "paginas",
      "preco_pago",
      "moeda",
      "notas",
      "avaliacao",
      "capa_url",
      "capa_fonte",
      "capa_travada",
      "capa_escolhida_em",
    ];

    const csvContent = serializeRowsToSafeCsv(headers, rows);
    return new NextResponse(csvContent, {
      status: 200,
      headers: {
        ...privateCacheHeader,
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="readingflow-livros-${dateStamp}.csv"`,
      },
    });
  }

  // Backup JSON completo e restaurável lido diretamente do D1
  const hydrated = await ctx.repo.loadWorkspace();
  if (!hydrated) {
    return NextResponse.json(
      { error: "Não autenticado." },
      { status: 401, headers: privateCacheHeader }
    );
  }
  const userSettings = mapSettingsRowToUserSettings(
    hydrated.settingsRow,
    ctx.profile
  );
  const backupJson = createPortableBackupJson({
    exportedAtIso: new Date().toISOString(),
    state: {
      works: hydrated.works,
      editions: hydrated.editions,
      items: hydrated.items,
      readings: hydrated.readings,
      reviews: hydrated.reviews,
      goals: hydrated.goals,
      wishlist: hydrated.wishlist,
      shelves: hydrated.shelves,
      userSettings,
    },
  });
  return new NextResponse(backupJson, {
    status: 200,
    headers: {
      ...privateCacheHeader,
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="readingflow-backup-${dateStamp}.json"`,
    },
  });
}
