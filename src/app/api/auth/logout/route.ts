import { NextResponse, type NextRequest } from "next/server";
import { DEMO_SESSION_COOKIE_NAME } from "@/lib/auth-demo";
import { SESSION_COOKIE_NAME } from "@/server/store/memory-repository";
import { ormDeleteSession } from "@/server/db/orm-repository";
import { logAuthEvent } from "@/server/security/auth-logger";
import {
  isCloudflareAccessEnforced,
  isProductionRuntime,
} from "@/server/security/cloudflare-access";
import {
  CF_ACCESS_LOGOUT_PATH,
  formatExpiredCookieHeader,
} from "@/server/security/cloudflare-access-d1";

export const dynamic = "force-dynamic";

/**
 * POST /api/auth/logout
 * Revoga `rf_session_id` no D1, limpa os cookies da aplicação e retorna o destino
 * completo de logout (`/cdn-cgi/access/logout` quando Cloudflare Access está ativo).
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const rawToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (rawToken) {
    await ormDeleteSession(rawToken).catch(() => {});
  }

  const accessEnforced = isCloudflareAccessEnforced(process.env);
  const isProd = isProductionRuntime(process.env);
  const redirectTo = accessEnforced ? CF_ACCESS_LOGOUT_PATH : "/";

  if (accessEnforced) {
    logAuthEvent({
      event: "access_logout",
      requestId: request.headers.get("x-request-id") ?? undefined,
      internalReason: "api_logout",
    });
  }

  const response = NextResponse.json(
    { ok: true, redirectTo },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store, max-age=0",
        "X-Content-Type-Options": "nosniff",
      },
    }
  );
  response.headers.append(
    "Set-Cookie",
    formatExpiredCookieHeader(SESSION_COOKIE_NAME, isProd)
  );
  response.headers.append(
    "Set-Cookie",
    formatExpiredCookieHeader(DEMO_SESSION_COOKIE_NAME, isProd)
  );
  return response;
}
