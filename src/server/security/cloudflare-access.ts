/**
 * readingflow · Validação Criptográfica de JWT do Cloudflare Access (Zero Trust)
 *
 * - Usa exclusivamente Web Crypto API (`crypto.subtle`) nativa do `workerd` e Node 22+
 *   (zero `jsonwebtoken`, zero bibliotecas Node pesadas).
 * - Valida RS256 estrito (`alg === "RS256"`), `kid`, `iss`, `aud` (`string[]` ou `string`),
 *   `exp` e `nbf` com tolerância máxima de 30s, e extrai `email` normalizado.
 * - Cache de JWKS por isolate com TTL de 1 hora + refresh controlado em rotação de chave
 *   (`kid` desconhecido dispara no máximo 1 refetch por janela de 60s, evitando DoS).
 * - Fail-closed obrigatório em produção: se `CF_ACCESS_TEAM_DOMAIN` ou `CF_ACCESS_AUD`
 *   estiverem ausentes/inválidos, rejeita com 503.
 */

export const CF_ACCESS_JWT_HEADER = "cf-access-jwt-assertion";
export const CF_ACCESS_AUTH_COOKIE = "CF_Authorization";

const MAX_JWT_LENGTH = 8192;
const DEFAULT_CLOCK_SKEW_SECONDS = 30;
const JWKS_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hora
const JWKS_FORCED_REFRESH_COOLDOWN_MS = 60 * 1000; // 60 segundos entre refreshes forçados
const JWKS_FETCH_TIMEOUT_MS = 4_000;

const TEAM_DOMAIN_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export type EnvLike = Record<string, string | undefined>;

export interface CloudflareAccessConfig {
  configured: boolean;
  teamDomain: string | null;
  issuer: string | null;
  certsUrl: string | null;
  audiences: string[];
  invalidReason?: string;
}

export interface CloudflareAccessJwtSuccess {
  ok: true;
  email: string;
  sub: string | null;
  kid: string;
  exp: number;
  iat: number | null;
  source: "header" | "cookie";
}

export type CloudflareAccessErrorCode =
  | "access_misconfigured"
  | "missing_jwt"
  | "malformed_jwt"
  | "invalid_alg"
  | "missing_kid"
  | "jwks_unavailable"
  | "unknown_kid"
  | "invalid_signature"
  | "invalid_iss"
  | "invalid_aud"
  | "token_expired"
  | "token_not_yet_valid"
  | "missing_email";

export interface CloudflareAccessJwtFailure {
  ok: false;
  status: 401 | 403 | 503;
  code: CloudflareAccessErrorCode;
  reason: string;
}

export type CloudflareAccessJwtResult =
  CloudflareAccessJwtSuccess | CloudflareAccessJwtFailure;

interface JwksCacheEntry {
  keys: Map<string, CryptoKey>;
  expiresAtMs: number;
  lastForcedRefreshAtMs: number;
  inFlight: Promise<Map<string, CryptoKey>> | null;
}

interface RawJwk {
  kty?: unknown;
  kid?: unknown;
  alg?: unknown;
  use?: unknown;
  n?: unknown;
  e?: unknown;
}

interface JwksPayload {
  keys?: unknown;
}

interface ParsedJwtHeader {
  alg?: unknown;
  kid?: unknown;
  typ?: unknown;
}

interface ParsedJwtPayload {
  iss?: unknown;
  aud?: unknown;
  exp?: unknown;
  nbf?: unknown;
  iat?: unknown;
  email?: unknown;
  sub?: unknown;
}

const jwksCacheByUrl = new Map<string, JwksCacheEntry>();
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function resetCloudflareAccessJwksCacheForTests(): void {
  jwksCacheByUrl.clear();
}

export function normalizeTeamDomain(raw: string | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  let cleaned = raw.trim().toLowerCase();
  if (!cleaned) return null;
  if (cleaned.startsWith("https://")) {
    cleaned = cleaned.slice("https://".length);
  } else if (cleaned.includes("://")) {
    // Rejeita http:// ou esquemas não-HTTPS
    return null;
  }
  cleaned = cleaned.replace(/\/+$/, "");
  if (
    !cleaned ||
    cleaned.includes("/") ||
    cleaned.includes("?") ||
    cleaned.includes("#") ||
    cleaned.includes("@") ||
    cleaned.includes(":") ||
    cleaned.includes("..")
  ) {
    return null;
  }
  if (!TEAM_DOMAIN_RE.test(cleaned)) {
    return null;
  }
  return cleaned;
}

export function normalizeAccessEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const clean = raw.trim().toLowerCase();
  if (!clean || clean.length > 254) return null;
  if (!EMAIL_RE.test(clean)) return null;
  return clean;
}

export function getCloudflareAccessConfig(
  env: EnvLike = process.env
): CloudflareAccessConfig {
  const rawDomain = env.CF_ACCESS_TEAM_DOMAIN?.trim();
  const rawAud = env.CF_ACCESS_AUD?.trim();

  if (!rawDomain) {
    return {
      configured: false,
      teamDomain: null,
      issuer: null,
      certsUrl: null,
      audiences: [],
      invalidReason: "missing_team_domain",
    };
  }

  const teamDomain = normalizeTeamDomain(rawDomain);
  if (!teamDomain) {
    return {
      configured: false,
      teamDomain: null,
      issuer: null,
      certsUrl: null,
      audiences: [],
      invalidReason: "invalid_team_domain",
    };
  }

  const audiences = (rawAud ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  if (audiences.length === 0) {
    return {
      configured: false,
      teamDomain,
      issuer: `https://${teamDomain}`,
      certsUrl: `https://${teamDomain}/cdn-cgi/access/certs`,
      audiences: [],
      invalidReason: "missing_aud",
    };
  }

  const rawJwksOverride = env.CF_ACCESS_JWKS_URL?.trim();
  const localJwksOverride =
    rawJwksOverride &&
    (rawJwksOverride.startsWith("http://127.0.0.1:") ||
      rawJwksOverride.startsWith("http://localhost:"))
      ? rawJwksOverride
      : null;

  return {
    configured: true,
    teamDomain,
    issuer: `https://${teamDomain}`,
    certsUrl: localJwksOverride ?? `https://${teamDomain}/cdn-cgi/access/certs`,
    audiences,
  };
}

export function isProductionRuntime(env: EnvLike = process.env): boolean {
  return (env.NODE_ENV ?? process.env.NODE_ENV) === "production";
}

export interface DevMockIdentityResolution {
  enabled: boolean;
  blockedInProduction: boolean;
  email: string | null;
}

/**
 * Resolve identidade simulada estritamente para desenvolvimento local.
 * - Só ativa quando `NODE_ENV !== "production"` E `AUTH_DEV_ALLOW_MOCK === "1"` E `AUTH_DEV_MOCK_EMAIL` válido.
 * - Em `NODE_ENV === "production"`: SEMPRE ignorado (`blockedInProduction: true` se alguma dessas vars estiver setada).
 */
export function resolveDevMockIdentity(
  env: EnvLike = process.env
): DevMockIdentityResolution {
  const rawAllow = env.AUTH_DEV_ALLOW_MOCK?.trim();
  const rawEmail = env.AUTH_DEV_MOCK_EMAIL?.trim();
  const anyMockVarPresent = Boolean(rawAllow || rawEmail);

  if (isProductionRuntime(env)) {
    return {
      enabled: false,
      blockedInProduction: anyMockVarPresent,
      email: null,
    };
  }

  if (rawAllow !== "1") {
    return { enabled: false, blockedInProduction: false, email: null };
  }

  const email = normalizeAccessEmail(rawEmail);
  if (!email) {
    return { enabled: false, blockedInProduction: false, email: null };
  }

  return { enabled: true, blockedInProduction: false, email };
}

/**
 * Indica se a validação do Cloudflare Access está ativa para a requisição.
 * - Em produção: SEMPRE `true` (fail-closed; ausência de config gera 503).
 * - Fora de produção: `true` se `CF_ACCESS_ENFORCE=true/1` ou se `CF_ACCESS_TEAM_DOMAIN`
 *   e `CF_ACCESS_AUD` estiverem definidos.
 */
export function isCloudflareAccessEnforced(
  env: EnvLike = process.env
): boolean {
  const enforceRaw = env.CF_ACCESS_ENFORCE?.trim().toLowerCase();
  if (enforceRaw === "true" || enforceRaw === "1") {
    return true;
  }
  if (isProductionRuntime(env)) {
    if (env.AUTH_LOCAL_ENABLED?.trim().toLowerCase() === "true") {
      return false;
    }
    return true;
  }
  if (enforceRaw === "false" || enforceRaw === "0") {
    return false;
  }
  return Boolean(
    env.CF_ACCESS_TEAM_DOMAIN?.trim() && env.CF_ACCESS_AUD?.trim()
  );
}

export function parseCookieValue(
  cookieHeader: string | null | undefined,
  cookieName: string
): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) continue;
    const name = part.slice(0, eqIdx).trim();
    if (name === cookieName) {
      const value = part.slice(eqIdx + 1).trim();
      if (!value) return null;
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    }
  }
  return null;
}

export function extractCloudflareAccessJwt(
  headers: { get(name: string): string | null } | null | undefined,
  cookieSource?:
    string | null | { get(name: string): { value: string } | undefined }
): { token: string; source: "header" | "cookie" } | null {
  const fromHeader = headers?.get(CF_ACCESS_JWT_HEADER)?.trim();
  if (fromHeader) {
    return { token: fromHeader, source: "header" };
  }

  let fromCookie: string | null = null;
  if (typeof cookieSource === "string") {
    fromCookie = parseCookieValue(cookieSource, CF_ACCESS_AUTH_COOKIE);
  } else if (cookieSource && typeof cookieSource.get === "function") {
    fromCookie = cookieSource.get(CF_ACCESS_AUTH_COOKIE)?.value?.trim() || null;
  } else if (headers) {
    fromCookie = parseCookieValue(headers.get("cookie"), CF_ACCESS_AUTH_COOKIE);
  }

  if (fromCookie) {
    return { token: fromCookie, source: "cookie" };
  }
  return null;
}

function decodeBase64UrlToBytes(input: string): Uint8Array | null {
  if (!input || !/^[A-Za-z0-9_-]+$/.test(input)) {
    return null;
  }
  const padded = input
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(input.length / 4) * 4, "=");
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function decodeBase64UrlJson<T>(segment: string): T | null {
  const bytes = decodeBase64UrlToBytes(segment);
  if (!bytes) return null;
  try {
    const parsed: unknown = JSON.parse(textDecoder.decode(bytes));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as T;
  } catch {
    return null;
  }
}

async function importRsaVerifyKey(jwk: RawJwk): Promise<CryptoKey | null> {
  if (
    jwk.kty !== "RSA" ||
    typeof jwk.kid !== "string" ||
    !jwk.kid.trim() ||
    typeof jwk.n !== "string" ||
    typeof jwk.e !== "string"
  ) {
    return null;
  }
  if (jwk.alg !== undefined && jwk.alg !== "RS256") {
    return null;
  }
  if (jwk.use !== undefined && jwk.use !== "sig") {
    return null;
  }

  try {
    return await globalThis.crypto.subtle.importKey(
      "jwk",
      {
        kty: "RSA",
        n: jwk.n,
        e: jwk.e,
        alg: "RS256",
        ext: true,
      },
      {
        name: "RSASSA-PKCS1-v1_5",
        hash: { name: "SHA-256" },
      },
      false,
      ["verify"]
    );
  } catch {
    return null;
  }
}

async function parseAndImportJwksPayload(
  payload: JwksPayload
): Promise<Map<string, CryptoKey>> {
  if (!payload || !Array.isArray(payload.keys)) {
    throw new Error("jwks_invalid_payload");
  }

  const imported = new Map<string, CryptoKey>();
  for (const rawKey of payload.keys) {
    if (!rawKey || typeof rawKey !== "object") continue;
    const candidate = rawKey as RawJwk;
    const kid = typeof candidate.kid === "string" ? candidate.kid.trim() : "";
    if (!kid) continue;
    const cryptoKey = await importRsaVerifyKey(candidate);
    if (cryptoKey) {
      imported.set(kid, cryptoKey);
    }
  }

  if (imported.size === 0) {
    throw new Error("jwks_no_valid_rsa_keys");
  }
  return imported;
}

async function fetchJwksKeys(
  certsUrl: string,
  fetchFn: typeof fetch
): Promise<Map<string, CryptoKey>> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), JWKS_FETCH_TIMEOUT_MS);

  try {
    const response = await fetchFn(certsUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`jwks_http_${response.status}`);
    }
    const payload = (await response.json()) as JwksPayload;
    return await parseAndImportJwksPayload(payload);
  } finally {
    clearTimeout(timeoutId);
  }
}

async function getJwksKeyByKid(params: {
  certsUrl: string;
  kid: string;
  nowMs: number;
  fetchFn: typeof fetch;
  localJwksJson?: string | null;
}): Promise<{ key: CryptoKey | null; unavailable: boolean }> {
  const { certsUrl, kid, nowMs, fetchFn, localJwksJson } = params;
  if (localJwksJson && certsUrl.startsWith("http://127.0.0.1:")) {
    try {
      const parsed = JSON.parse(localJwksJson) as JwksPayload;
      const keys = await parseAndImportJwksPayload(parsed);
      return { key: keys.get(kid) ?? null, unavailable: false };
    } catch {
      return { key: null, unavailable: true };
    }
  }
  let entry = jwksCacheByUrl.get(certsUrl);

  const loadIntoCache = async (
    isForcedRotation: boolean
  ): Promise<Map<string, CryptoKey>> => {
    if (entry?.inFlight) {
      return entry.inFlight;
    }
    const existingEntry = entry;
    const promise = fetchJwksKeys(certsUrl, fetchFn)
      .then((keys) => {
        const updated: JwksCacheEntry = {
          keys,
          expiresAtMs: nowMs + JWKS_CACHE_TTL_MS,
          lastForcedRefreshAtMs: isForcedRotation
            ? nowMs
            : (existingEntry?.lastForcedRefreshAtMs ?? 0),
          inFlight: null,
        };
        jwksCacheByUrl.set(certsUrl, updated);
        entry = updated;
        return keys;
      })
      .catch((err) => {
        if (existingEntry) {
          existingEntry.inFlight = null;
          if (isForcedRotation) {
            existingEntry.lastForcedRefreshAtMs = nowMs;
          }
        }
        throw err;
      });

    if (existingEntry) {
      existingEntry.inFlight = promise;
    } else {
      entry = {
        keys: new Map(),
        expiresAtMs: 0,
        lastForcedRefreshAtMs: isForcedRotation ? nowMs : 0,
        inFlight: promise,
      };
      jwksCacheByUrl.set(certsUrl, entry);
    }

    return promise;
  };

  if (!entry || entry.expiresAtMs <= nowMs || entry.keys.size === 0) {
    try {
      const keys = await loadIntoCache(false);
      return { key: keys.get(kid) ?? null, unavailable: false };
    } catch {
      return { key: null, unavailable: true };
    }
  }

  const cachedKey = entry.keys.get(kid);
  if (cachedKey) {
    return { key: cachedKey, unavailable: false };
  }

  // `kid` desconhecido: permite no máximo 1 refetch forçado por janela de 60s (rotação segura sem DoS)
  const canForceRefresh =
    nowMs - entry.lastForcedRefreshAtMs >= JWKS_FORCED_REFRESH_COOLDOWN_MS;
  if (!canForceRefresh) {
    return { key: null, unavailable: false };
  }

  try {
    const refreshed = await loadIntoCache(true);
    return { key: refreshed.get(kid) ?? null, unavailable: false };
  } catch {
    return { key: null, unavailable: true };
  }
}

function matchesAudience(
  audClaim: unknown,
  expectedAudiences: string[]
): boolean {
  if (typeof audClaim === "string") {
    return expectedAudiences.includes(audClaim);
  }
  if (Array.isArray(audClaim)) {
    return audClaim.some(
      (item) => typeof item === "string" && expectedAudiences.includes(item)
    );
  }
  return false;
}

export interface VerifyCloudflareAccessJwtOptions {
  token: string | null | undefined;
  source?: "header" | "cookie";
  env?: EnvLike;
  nowMs?: number;
  clockSkewSeconds?: number;
  fetchFn?: typeof fetch;
}

/**
 * Valida criptograficamente um JWT RS256 emitido pelo Cloudflare Access.
 * Nunca lança exceção em falhas esperadas — retorna resultado discriminado com status HTTP adequado.
 */
export async function verifyCloudflareAccessJwt(
  options: VerifyCloudflareAccessJwtOptions
): Promise<CloudflareAccessJwtResult> {
  const env = options.env ?? process.env;
  const config = getCloudflareAccessConfig(env);

  if (!config.configured || !config.issuer || !config.certsUrl) {
    return {
      ok: false,
      status: 503,
      code: "access_misconfigured",
      reason: config.invalidReason ?? "missing_access_config",
    };
  }

  const token = options.token?.trim();
  if (!token) {
    return {
      ok: false,
      status: 401,
      code: "missing_jwt",
      reason: "missing_jwt",
    };
  }

  if (token.length > MAX_JWT_LENGTH) {
    return {
      ok: false,
      status: 403,
      code: "malformed_jwt",
      reason: "jwt_too_large",
    };
  }

  const segments = token.split(".");
  if (segments.length !== 3) {
    return {
      ok: false,
      status: 403,
      code: "malformed_jwt",
      reason: "invalid_segment_count",
    };
  }

  const [headerB64, payloadB64, signatureB64] = segments as [
    string,
    string,
    string,
  ];
  const header = decodeBase64UrlJson<ParsedJwtHeader>(headerB64);
  const payload = decodeBase64UrlJson<ParsedJwtPayload>(payloadB64);
  const signatureBytes = decodeBase64UrlToBytes(signatureB64);

  if (
    !header ||
    !payload ||
    !signatureBytes ||
    signatureBytes.byteLength === 0
  ) {
    return {
      ok: false,
      status: 403,
      code: "malformed_jwt",
      reason: "invalid_jwt_encoding",
    };
  }

  // Rejeição explícita de `alg: "none"`, `HS256` ou qualquer algoritmo diferente de RS256
  if (header.alg !== "RS256") {
    return {
      ok: false,
      status: 403,
      code: "invalid_alg",
      reason: "unsupported_alg",
    };
  }

  const kid = typeof header.kid === "string" ? header.kid.trim() : "";
  if (!kid || kid.length > 128) {
    return {
      ok: false,
      status: 403,
      code: "missing_kid",
      reason: "missing_kid",
    };
  }

  const nowMs = options.nowMs ?? Date.now();
  const fetchFn = options.fetchFn ?? globalThis.fetch;

  const { key, unavailable } = await getJwksKeyByKid({
    certsUrl: config.certsUrl,
    kid,
    nowMs,
    fetchFn,
    localJwksJson:
      env.LOADTEST_ALLOW === "1" ? (env.CF_ACCESS_JWKS_JSON ?? null) : null,
  });

  if (unavailable) {
    return {
      ok: false,
      status: 503,
      code: "jwks_unavailable",
      reason: "jwks_fetch_failed",
    };
  }

  if (!key) {
    return {
      ok: false,
      status: 403,
      code: "unknown_kid",
      reason: "unknown_kid",
    };
  }

  const signingInputBytes = textEncoder.encode(`${headerB64}.${payloadB64}`);
  const signatureCopy = new Uint8Array(signatureBytes.byteLength);
  signatureCopy.set(signatureBytes);

  let signatureValid = false;
  try {
    signatureValid = await globalThis.crypto.subtle.verify(
      { name: "RSASSA-PKCS1-v1_5" },
      key,
      signatureCopy,
      signingInputBytes
    );
  } catch {
    signatureValid = false;
  }

  if (!signatureValid) {
    return {
      ok: false,
      status: 403,
      code: "invalid_signature",
      reason: "invalid_signature",
    };
  }

  // Claims validados estritamente após verificação criptográfica da assinatura
  if (typeof payload.iss !== "string" || payload.iss !== config.issuer) {
    return {
      ok: false,
      status: 403,
      code: "invalid_iss",
      reason: "issuer_mismatch",
    };
  }

  if (!matchesAudience(payload.aud, config.audiences)) {
    return {
      ok: false,
      status: 403,
      code: "invalid_aud",
      reason: "audience_mismatch",
    };
  }

  const clockSkewSec = Math.min(
    Math.max(0, options.clockSkewSeconds ?? DEFAULT_CLOCK_SKEW_SECONDS),
    DEFAULT_CLOCK_SKEW_SECONDS
  );
  const nowSec = Math.floor(nowMs / 1000);

  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) {
    return {
      ok: false,
      status: 401,
      code: "token_expired",
      reason: "missing_exp",
    };
  }
  if (nowSec - clockSkewSec > payload.exp) {
    return {
      ok: false,
      status: 401,
      code: "token_expired",
      reason: "token_expired",
    };
  }

  if (payload.nbf !== undefined) {
    if (typeof payload.nbf !== "number" || !Number.isFinite(payload.nbf)) {
      return {
        ok: false,
        status: 401,
        code: "token_not_yet_valid",
        reason: "invalid_nbf",
      };
    }
    if (nowSec + clockSkewSec < payload.nbf) {
      return {
        ok: false,
        status: 401,
        code: "token_not_yet_valid",
        reason: "nbf_in_future",
      };
    }
  }

  const email = normalizeAccessEmail(payload.email);
  if (!email) {
    return {
      ok: false,
      status: 403,
      code: "missing_email",
      reason: "missing_or_invalid_email",
    };
  }

  return {
    ok: true,
    email,
    sub: typeof payload.sub === "string" ? payload.sub : null,
    kid,
    exp: payload.exp,
    iat:
      typeof payload.iat === "number" && Number.isFinite(payload.iat)
        ? payload.iat
        : null,
    source: options.source ?? "header",
  };
}
