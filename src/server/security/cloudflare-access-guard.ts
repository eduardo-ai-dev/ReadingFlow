import { logAuthEvent } from "./auth-logger";
import {
  extractCloudflareAccessJwt,
  isCloudflareAccessEnforced,
  isProductionRuntime,
  resolveDevMockIdentity,
  verifyCloudflareAccessJwt,
  type EnvLike,
} from "./cloudflare-access";

const SECURITY_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

export function isBlockedProductionInternalPath(pathname: string): boolean {
  return (
    pathname === "/api/internal/loadtest" ||
    pathname.startsWith("/api/internal/loadtest/") ||
    pathname === "/dev/themes" ||
    pathname.startsWith("/dev/themes/")
  );
}

function buildErrorResponse(
  request: Request,
  status: 401 | 403 | 404 | 503,
  code: string,
  message: string
): Response {
  const accept = request.headers.get("accept") ?? "";
  const pathname = new URL(request.url).pathname;
  const wantsJson =
    pathname.startsWith("/api/") ||
    accept.includes("application/json") ||
    request.method !== "GET";

  if (wantsJson) {
    return new Response(JSON.stringify({ ok: false, code, error: message }), {
      status,
      headers: {
        ...SECURITY_HEADERS,
        "Content-Type": "application/json; charset=utf-8",
      },
    });
  }

  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ReadingFlow · Acesso restrito</title><style>body{margin:0;min-height:100dvh;display:grid;place-items:center;background:#F6F1EA;color:#241C18;font-family:system-ui,-apple-system,sans-serif;padding:24px}main{max-width:440px;background:#FAF6F0;border:1px solid #8C7B6E;border-radius:12px;padding:28px;box-shadow:0 12px 32px rgba(36,28,24,.08)}h1{margin:0 0 10px;font-size:1.25rem;color:#3E1F18}p{margin:0;line-height:1.5;font-size:.95rem;color:#5B4D44}</style></head><body><main><h1>Acesso restrito</h1><p>${message}</p></main></body></html>`;

  return new Response(html, {
    status,
    headers: {
      ...SECURITY_HEADERS,
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

function collectRuntimeEnv(workerEnv?: Record<string, unknown>): EnvLike {
  const merged: EnvLike = {};
  if (typeof process !== "undefined" && process.env) {
    for (const [key, value] of Object.entries(process.env)) {
      if (typeof value === "string") {
        merged[key] = value;
      }
    }
  }
  if (workerEnv) {
    for (const [key, value] of Object.entries(workerEnv)) {
      if (typeof value === "string") {
        merged[key] = value;
      }
    }
  }
  return merged;
}

export interface WorkerAccessGuardOptions {
  workerEnv?: Record<string, unknown>;
  fetchFn?: typeof fetch;
  nowMs?: number;
  /**
   * Gancho opcional (ativado na Etapa 2) para validar allowlist no D1 e
   * emitir/rotacionar sessão curta `rf_session_id` no nível da resposta HTTP.
   */
  onAuthenticatedEmail?: (params: {
    email: string;
    request: Request;
    env: EnvLike;
    workerEnv?: Record<string, unknown>;
  }) => Promise<
    | { ok: true; setCookieHeaders?: string[] }
    | { ok: false; status: 403 | 503; code: string; message: string }
  >;
}

/**
 * Guard de entrada do Cloudflare Worker (escopo: Worker inteiro).
 * - Bloqueia rotas internas/dev (`/api/internal/loadtest`, `/dev/themes`) em produção com 404 mesmo com JWT válido.
 * - Valida criptograficamente o JWT RS256 do Cloudflare Access (fail-closed em produção).
 * - Nunca redireciona para login local nem vaza JWT/e-mail em claro nos logs.
 */
export async function handleWorkerRequestWithAccessGuard(
  request: Request,
  delegate: (request: Request) => Promise<Response>,
  options: WorkerAccessGuardOptions = {}
): Promise<Response> {
  const env = collectRuntimeEnv(options.workerEnv);
  const url = new URL(request.url);
  const isProd = isProductionRuntime(env);

  // Rotas internas/dev SEMPRE retornam 404 em produção, independentemente de JWT válido
  if (isProd && isBlockedProductionInternalPath(url.pathname)) {
    return buildErrorResponse(
      request,
      404,
      "not_found",
      "Recurso não encontrado."
    );
  }

  const requestId =
    request.headers.get("x-request-id") ?? globalThis.crypto.randomUUID();
  const userAgent = request.headers.get("user-agent");
  const clientIp =
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-real-ip") ??
    null;

  const devMock = resolveDevMockIdentity(env);
  if (devMock.blockedInProduction) {
    logAuthEvent({
      event: "access_dev_mock_blocked",
      requestId,
      clientIp,
      userAgent,
      internalReason: "dev_mock_ignored_in_production",
      meta: { path: url.pathname },
    });
  }

  if (!isCloudflareAccessEnforced(env)) {
    return delegate(request);
  }

  const extracted = extractCloudflareAccessJwt(request.headers);
  const verified = await verifyCloudflareAccessJwt({
    token: extracted?.token ?? null,
    source: extracted?.source,
    env,
    fetchFn: options.fetchFn,
    nowMs: options.nowMs,
  });

  if (!verified.ok) {
    logAuthEvent({
      event:
        verified.code === "access_misconfigured"
          ? "access_misconfigured"
          : "access_auth_failed",
      requestId,
      clientIp,
      userAgent,
      internalReason: verified.code,
      meta: {
        status: verified.status,
        path: url.pathname,
      },
    });

    if (verified.status === 503) {
      return buildErrorResponse(
        request,
        503,
        verified.code,
        "Autenticação Cloudflare Access não configurada ou indisponível no momento."
      );
    }
    if (verified.status === 401) {
      return buildErrorResponse(
        request,
        401,
        verified.code,
        "Sessão do Cloudflare Access ausente ou expirada. Autentique-se novamente pelo Access."
      );
    }
    return buildErrorResponse(
      request,
      403,
      verified.code,
      "Credencial do Cloudflare Access inválida ou não autorizada."
    );
  }

  let extraCookies: string[] = [];
  if (options.onAuthenticatedEmail) {
    const allowedResult = await options.onAuthenticatedEmail({
      email: verified.email,
      request,
      env,
      workerEnv: options.workerEnv,
    });
    if (!allowedResult.ok) {
      logAuthEvent({
        event:
          allowedResult.status === 503
            ? "access_misconfigured"
            : "access_allowlist_denied",
        requestId,
        clientIp,
        userAgent,
        internalReason: allowedResult.code,
        meta: {
          status: allowedResult.status,
          path: url.pathname,
        },
      });
      return buildErrorResponse(
        request,
        allowedResult.status,
        allowedResult.code,
        allowedResult.message
      );
    }
    extraCookies = allowedResult.setCookieHeaders ?? [];
  }

  const response = await delegate(request);
  if (extraCookies.length === 0) {
    return response;
  }

  const headers = new Headers(response.headers);
  for (const cookieVal of extraCookies) {
    headers.append("Set-Cookie", cookieVal);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
