import { NextResponse, type NextRequest } from "next/server";
import { DEMO_READONLY_CODE, DEMO_READONLY_ERROR } from "@/lib/auth-demo";
import { getAuthenticatedRequestContext } from "@/server/db/request-context";
import {
  formatCoverEtag,
  matchesIfNoneMatch,
} from "@/server/catalog/cover-files";

type RouteParams = {
  params: Promise<{
    userId: string;
    editionId: string;
    fileName: string;
  }>;
};

const PRIVATE_NO_STORE = { "Cache-Control": "private, no-store" };
const IMAGE_CSP = "default-src 'none'; sandbox";
const IMAGE_CACHE_CONTROL = "private, max-age=86400, must-revalidate";

/**
 * Entrega autenticada e privada de capas persistidas em `cover_files` no Cloudflare D1.
 * - Rejeita anônimo (401) e sessão demonstrativa (403, com ZERO queries em `cover_files`).
 * - Deriva o dono exclusivamente da sessão no servidor; divergência em `[userId]` ou
 *   inexistência retornam `404` (evita enumeração IDOR).
 * - Única rota do sistema autorizada a ler a coluna `cover_files.bytes`.
 * - Suporta `ETag` (`"<sha256>"`) + `If-None-Match` → `304 Not Modified`.
 */
export async function GET(
  request: NextRequest,
  context: RouteParams
): Promise<NextResponse> {
  const ctx = await getAuthenticatedRequestContext();
  if (!ctx) {
    return NextResponse.json(
      { error: "Sessão não autenticada." },
      { status: 401, headers: PRIVATE_NO_STORE }
    );
  }

  if (ctx.isDemo) {
    return NextResponse.json(
      { error: DEMO_READONLY_ERROR, code: DEMO_READONLY_CODE },
      { status: 403, headers: PRIVATE_NO_STORE }
    );
  }

  const { userId, editionId } = await context.params;
  if (ctx.userId !== userId) {
    // Retorna 404 (não 403) para não vazar se existe arquivo para outro userId (anti-IDOR)
    return NextResponse.json(
      { error: "Arquivo de capa não encontrado." },
      { status: 404, headers: PRIVATE_NO_STORE }
    );
  }

  const record = await ctx.repo.getCoverFileByEdition(editionId);
  if (!record) {
    return NextResponse.json(
      { error: "Arquivo de capa não encontrado." },
      { status: 404, headers: PRIVATE_NO_STORE }
    );
  }

  const etag = formatCoverEtag(record.sha256);
  const ifNoneMatch = request.headers.get("if-none-match");
  if (matchesIfNoneMatch(ifNoneMatch, etag)) {
    return new NextResponse(null, {
      status: 304,
      headers: {
        ETag: etag,
        "Cache-Control": IMAGE_CACHE_CONTROL,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": IMAGE_CSP,
      },
    });
  }

  const body = new Uint8Array(record.bytes.byteLength);
  body.set(record.bytes);

  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": record.contentType,
      "Content-Length": String(body.byteLength),
      ETag: etag,
      "Cache-Control": IMAGE_CACHE_CONTROL,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": IMAGE_CSP,
    },
  });
}
