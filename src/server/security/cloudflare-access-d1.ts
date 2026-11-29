import { getAuthSecurityConfig } from "./auth-config";
import { logAuthEvent } from "./auth-logger";
import {
  isProductionRuntime,
  normalizeAccessEmail,
  parseCookieValue,
  type EnvLike,
} from "./cloudflare-access";

/**
 * readingflow · Allowlist, Provisionamento Idempotente e Sessão Curta (D1 + Web Crypto)
 *
 * Sem `"server-only"` para poder ser usado tanto no Worker externo (`custom-worker.ts`)
 * quanto em `request-context.ts` (defesa em profundidade) e testes em `workerd`.
 * Todas as queries são parametrizadas (`?`) — zero concatenação de SQL.
 */

export const ACCESS_SESSION_COOKIE_NAME = "rf_session_id";
export const ACCESS_SESSION_TTL_MS = 4 * 60 * 60 * 1000; // 4 horas (janela recomendada 2–8h)
export const ACCESS_SESSION_TTL_SECONDS = Math.floor(
  ACCESS_SESSION_TTL_MS / 1000
);
export const CF_ACCESS_LOGOUT_PATH = "/cdn-cgi/access/logout";

export interface AccessD1PreparedStatementLike {
  bind(...values: unknown[]): AccessD1PreparedStatementLike;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<{
    results: T[];
    success: boolean;
    meta: Record<string, unknown>;
  }>;
  all<T = Record<string, unknown>>(): Promise<{
    results: T[];
    success: boolean;
    meta: Record<string, unknown>;
  }>;
}

export interface AccessD1DatabaseLike {
  prepare(query: string): AccessD1PreparedStatementLike;
  batch<T = unknown>(
    statements: AccessD1PreparedStatementLike[]
  ): Promise<
    Array<{
      results: T[];
      success: boolean;
      meta: Record<string, unknown>;
    }>
  >;
}

const textEncoder = new TextEncoder();

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return hex;
}

function generateRandomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

/**
 * Calcula HMAC-SHA256 idêntico a `hashSessionToken` (`orm-repository.ts`) usando Web Crypto API.
 */
export async function computeAccessSessionTokenHash(
  rawToken: string,
  env?: EnvLike
): Promise<string> {
  const secret =
    env?.AUTH_HMAC_SECRET?.trim() || getAuthSecurityConfig().hmacSecret;
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await globalThis.crypto.subtle.sign(
    "HMAC",
    key,
    textEncoder.encode(`rf-session-token:${rawToken}`)
  );
  return bytesToHex(new Uint8Array(sig));
}

function parseEnvAllowlist(env?: EnvLike): Set<string> {
  const raw = env?.CF_ACCESS_ALLOWED_EMAILS ?? "";
  const set = new Set<string>();
  for (const part of raw.split(",")) {
    const normalized = normalizeAccessEmail(part);
    if (normalized) {
      set.add(normalized);
    }
  }
  return set;
}

/**
 * Verifica se o e-mail normalizado está autorizado:
 * 1) complementarmente via `CF_ACCESS_ALLOWED_EMAILS` (CSV opcional no ambiente), ou
 * 2) na tabela `allowed_emails` do D1 com `active = 1`.
 */
export async function isEmailAllowedInD1(
  d1: AccessD1DatabaseLike,
  rawEmail: string,
  env?: EnvLike
): Promise<boolean> {
  const email = normalizeAccessEmail(rawEmail);
  if (!email) return false;

  const envAllowed = parseEnvAllowlist(env);
  if (envAllowed.has(email)) {
    return true;
  }

  const row = await d1
    .prepare("SELECT active FROM allowed_emails WHERE email = ? LIMIT 1")
    .bind(email)
    .first<{ active?: number | boolean }>();

  return Boolean(row && Number(row.active) === 1);
}

export async function upsertAllowedEmailInD1(
  d1: AccessD1DatabaseLike,
  rawEmail: string,
  note?: string | null,
  active = true
): Promise<string> {
  const email = normalizeAccessEmail(rawEmail);
  if (!email) {
    throw new Error("E-mail inválido para allowlist.");
  }
  const now = new Date().toISOString();
  const activeInt = active ? 1 : 0;
  await d1
    .prepare(
      `INSERT INTO allowed_emails (email, note, created_at, active)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(email) DO UPDATE SET
         note = COALESCE(excluded.note, allowed_emails.note),
         active = excluded.active`
    )
    .bind(email, note ?? null, now, activeInt)
    .run();
  return email;
}

export async function deactivateAllowedEmailInD1(
  d1: AccessD1DatabaseLike,
  rawEmail: string
): Promise<void> {
  const email = normalizeAccessEmail(rawEmail);
  if (!email) return;
  await d1
    .prepare("UPDATE allowed_emails SET active = 0 WHERE email = ?")
    .bind(email)
    .run();
}

export async function listAllowedEmailsInD1(d1: AccessD1DatabaseLike): Promise<
  Array<{
    email: string;
    note: string | null;
    createdAt: string;
    active: boolean;
  }>
> {
  const res = await d1
    .prepare(
      "SELECT email, note, created_at, active FROM allowed_emails ORDER BY created_at DESC"
    )
    .all<{
      email: string;
      note: string | null;
      created_at: string;
      active: number;
    }>();
  return res.results.map((row) => ({
    email: row.email,
    note: row.note ?? null,
    createdAt: row.created_at,
    active: Number(row.active) === 1,
  }));
}

function buildDefaultDisplayName(email: string): string {
  const localPart = email.split("@")[0]?.trim() ?? "";
  const cleaned = localPart
    .replace(/[._+-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  if (!cleaned) return "Leitor";
  return cleaned
    .split(" ")
    .map((word) => (word[0] ? word[0].toUpperCase() + word.slice(1) : ""))
    .join(" ");
}

export interface ProvisionedAccessUser {
  id: string;
  email: string;
  displayName: string;
  createdNow: boolean;
}

/**
 * Provisiona ou recupera o usuário por e-mail de forma idempotente (segura contra
 * duas requisições simultâneas no primeiro login via `ON CONFLICT(email) DO NOTHING`)
 * e garante a existência das 3 estantes padrão no D1.
 */
export async function provisionOrGetAccessUserInD1(
  d1: AccessD1DatabaseLike,
  rawEmail: string
): Promise<ProvisionedAccessUser> {
  const email = normalizeAccessEmail(rawEmail);
  if (!email) {
    throw new Error("E-mail inválido para provisionamento.");
  }

  const existing = await d1
    .prepare(
      "SELECT id, email, display_name FROM users WHERE email = ? LIMIT 1"
    )
    .bind(email)
    .first<{ id: string; email: string; display_name: string }>();

  if (existing) {
    return {
      id: existing.id,
      email: existing.email,
      displayName: existing.display_name,
      createdNow: false,
    };
  }

  const candidateId = `usr_${generateRandomHex(12)}`;
  const displayName = buildDefaultDisplayName(email);
  const now = new Date().toISOString();

  // `password_hash` recebe sentinela inoperante (não é um hash PBKDF2/scrypt válido)
  const insertRes = await d1
    .prepare(
      `INSERT INTO users (
         id, email, display_name, password_hash,
         locale, timezone, theme, density, motion, fx,
         default_currency, three_d, goals_count_rereads, max_simultaneous_readings,
         telemetry_opt_out, onboarding_completed, onboarding_goal,
         preferred_formats_json, accepted_terms_version, accepted_terms_at, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(email) DO NOTHING`
    )
    .bind(
      candidateId,
      email,
      displayName,
      "cf-access-only",
      "pt-BR",
      "America/Sao_Paulo",
      "caderno",
      "comfortable",
      "system",
      "full",
      "BRL",
      "auto",
      0,
      5,
      0,
      0,
      null,
      '["physical","digital","audio"]',
      "1.0",
      now,
      now
    )
    .run();

  const canonical = await d1
    .prepare(
      "SELECT id, email, display_name FROM users WHERE email = ? LIMIT 1"
    )
    .bind(email)
    .first<{ id: string; email: string; display_name: string }>();

  if (!canonical) {
    throw new Error("Falha ao localizar usuário após provisionamento no D1.");
  }

  const userId = canonical.id;
  const createdNow = Number(insertRes.meta?.changes ?? 0) > 0;

  // Garante as 3 estantes padrão de forma idempotente (segura sob concorrência)
  await d1.batch([
    d1
      .prepare(
        `INSERT INTO shelves (id, user_id, name, kind, sort_mode, position, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING`
      )
      .bind(
        `shelf-phys-${userId}`,
        userId,
        "Estante Física",
        "physical",
        "manual",
        0,
        now
      ),
    d1
      .prepare(
        `INSERT INTO shelves (id, user_id, name, kind, sort_mode, position, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING`
      )
      .bind(
        `shelf-dig-${userId}`,
        userId,
        "Estante Digital",
        "digital",
        "manual",
        1,
        now
      ),
    d1
      .prepare(
        `INSERT INTO shelves (id, user_id, name, kind, sort_mode, position, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING`
      )
      .bind(
        `shelf-aud-${userId}`,
        userId,
        "Audiobooks",
        "audio",
        "manual",
        2,
        now
      ),
  ]);

  return {
    id: canonical.id,
    email: canonical.email,
    displayName: canonical.display_name,
    createdNow,
  };
}

export function formatSessionSetCookieHeader(
  rawToken: string,
  isProd: boolean
): string {
  const parts = [
    `${ACCESS_SESSION_COOKIE_NAME}=${rawToken}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${ACCESS_SESSION_TTL_SECONDS}`,
  ];
  if (isProd) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function formatExpiredCookieHeader(
  name: string,
  isProd: boolean
): string {
  const parts = [`${name}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (isProd) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export interface ReconcileAccessSessionResult {
  sessionToken: string;
  sessionCreatedAtMs: number;
  revokedMismatchedSession: boolean;
  setCookieHeader: string | null;
}

/**
 * Sincroniza a sessão curta `rf_session_id` do app com o `userId` resolvido do JWT do Access.
 * Regra anti-mistura: se o cookie `rf_session_id` apontar para outro `userId`, revoga a
 * sessão antiga no D1 imediatamente e emite uma nova sessão curta para o usuário do JWT.
 */
export async function reconcileAccessSessionInD1(params: {
  d1: AccessD1DatabaseLike;
  userId: string;
  existingRawToken: string | null | undefined;
  env?: EnvLike;
  issueNewIfMissing?: boolean;
  requestId?: string;
}): Promise<ReconcileAccessSessionResult> {
  const { d1, userId, existingRawToken, env } = params;
  const issueNewIfMissing = params.issueNewIfMissing ?? true;
  const isProd = isProductionRuntime(env);
  const nowMs = Date.now();
  let revokedMismatchedSession = false;

  if (existingRawToken) {
    const existingHash = await computeAccessSessionTokenHash(
      existingRawToken,
      env
    );
    const row = await d1
      .prepare(
        "SELECT token_hash, user_id, expires_at, created_at FROM sessions WHERE token_hash = ? LIMIT 1"
      )
      .bind(existingHash)
      .first<{
        token_hash: string;
        user_id: string;
        expires_at: string;
        created_at: string;
      }>();

    if (row) {
      const expiresMs = new Date(row.expires_at).getTime();
      if (row.user_id !== userId) {
        // Regra anti-mistura: revoga imediatamente a sessão antiga de outro usuário no D1
        await d1
          .prepare("DELETE FROM sessions WHERE token_hash = ?")
          .bind(existingHash)
          .run();
        revokedMismatchedSession = true;
        logAuthEvent({
          event: "access_session_rotated",
          requestId: params.requestId,
          internalReason: "anti_mix_user_mismatch",
        });
      } else if (Number.isFinite(expiresMs) && expiresMs > nowMs) {
        return {
          sessionToken: existingRawToken,
          sessionCreatedAtMs: new Date(row.created_at).getTime() || nowMs,
          revokedMismatchedSession: false,
          setCookieHeader: null,
        };
      } else {
        await d1
          .prepare("DELETE FROM sessions WHERE token_hash = ?")
          .bind(existingHash)
          .run();
      }
    }
  }

  if (!issueNewIfMissing) {
    return {
      sessionToken: "",
      sessionCreatedAtMs: nowMs,
      revokedMismatchedSession,
      setCookieHeader: null,
    };
  }

  const newRawToken = `rf_acc_${generateRandomHex(24)}`;
  const newTokenHash = await computeAccessSessionTokenHash(newRawToken, env);
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + ACCESS_SESSION_TTL_MS).toISOString();

  await d1
    .prepare(
      "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)"
    )
    .bind(newTokenHash, userId, expiresAt, createdAt)
    .run();

  return {
    sessionToken: newRawToken,
    sessionCreatedAtMs: nowMs,
    revokedMismatchedSession,
    setCookieHeader: formatSessionSetCookieHeader(newRawToken, isProd),
  };
}

export async function revokeAccessSessionByTokenInD1(
  d1: AccessD1DatabaseLike,
  rawToken: string | null | undefined,
  env?: EnvLike
): Promise<boolean> {
  if (!rawToken) return false;
  const tokenHash = await computeAccessSessionTokenHash(rawToken, env);
  const res = await d1
    .prepare("DELETE FROM sessions WHERE token_hash = ?")
    .bind(tokenHash)
    .run();
  return Number(res.meta?.changes ?? 0) > 0;
}

/**
 * Callback completo para `handleWorkerRequestWithAccessGuard` (usado em `custom-worker.ts`):
 * - Valida `allowed_emails` no D1 antes de criar usuário ou ler dados de domínio (403 se ausente/inativo).
 * - Provisiona usuário + 3 estantes padrão de forma idempotente no primeiro acesso.
 * - Reconcilia sessão curta `rf_session_id` aplicando a regra anti-mistura.
 */
export function createWorkerAccessD1Handler() {
  return async (params: {
    email: string;
    request: Request;
    env: EnvLike;
    workerEnv?: Record<string, unknown>;
  }): Promise<
    | { ok: true; setCookieHeaders?: string[] }
    | { ok: false; status: 403 | 503; code: string; message: string }
  > => {
    const d1 = params.workerEnv?.DB as AccessD1DatabaseLike | undefined;
    if (!d1 || typeof d1.prepare !== "function") {
      return {
        ok: false,
        status: 503,
        code: "db_binding_missing",
        message: "Serviço de banco de dados indisponível no momento.",
      };
    }

    const allowed = await isEmailAllowedInD1(d1, params.email, params.env);
    if (!allowed) {
      return {
        ok: false,
        status: 403,
        code: "email_not_allowed",
        message:
          "Este e-mail ainda não está liberado no ReadingFlow. Peça acesso ao administrador.",
      };
    }

    const user = await provisionOrGetAccessUserInD1(d1, params.email);
    const existingRawToken = parseCookieValue(
      params.request.headers.get("cookie"),
      ACCESS_SESSION_COOKIE_NAME
    );

    const requestId =
      params.request.headers.get("x-request-id") ??
      globalThis.crypto.randomUUID();
    const session = await reconcileAccessSessionInD1({
      d1,
      userId: user.id,
      existingRawToken,
      env: params.env,
      issueNewIfMissing: true,
      requestId,
    });

    return {
      ok: true,
      setCookieHeaders: session.setCookieHeader
        ? [session.setCookieHeader]
        : [],
    };
  };
}
