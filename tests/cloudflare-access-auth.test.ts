import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  getD1AccessCount,
  getD1Database,
  resetD1AccessCount,
} from "@/server/db/connection";
import {
  ormDeactivateAllowedEmail,
  ormFindSession,
  ormFindUserByEmail,
  ormUpsertAllowedEmail,
} from "@/server/db/orm-repository";
import {
  CF_ACCESS_AUTH_COOKIE,
  CF_ACCESS_JWT_HEADER,
  resetCloudflareAccessJwksCacheForTests,
  resolveDevMockIdentity,
  verifyCloudflareAccessJwt,
} from "@/server/security/cloudflare-access";
import {
  ACCESS_SESSION_COOKIE_NAME,
  CF_ACCESS_LOGOUT_PATH,
  createWorkerAccessD1Handler,
  isEmailAllowedInD1,
  provisionOrGetAccessUserInD1,
  reconcileAccessSessionInD1,
} from "@/server/security/cloudflare-access-d1";
import { handleWorkerRequestWithAccessGuard } from "@/server/security/cloudflare-access-guard";
import { subscribeAuthLogSink } from "@/server/security/auth-logger";

const cookieJar = new Map<string, string>();
const headerJar = new Map<string, string>();

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) => {
      const value = cookieJar.get(name);
      return value !== undefined ? { name, value } : undefined;
    },
    set: (name: string, value: string) => {
      cookieJar.set(name, value);
    },
    delete: (name: string) => {
      cookieJar.delete(name);
    },
  })),
  headers: vi.fn(async () => ({
    get: (name: string) => headerJar.get(name.toLowerCase()) ?? null,
  })),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

import { POST as loginPost } from "@/app/api/auth/login/route";
import { POST as signupPost } from "@/app/api/auth/signup/route";
import { POST as passwordResetPost } from "@/app/api/auth/password-reset/route";
import { POST as magicLinkPost } from "@/app/api/auth/magic-link/route";
import { POST as changePasswordPost } from "@/app/api/auth/change-password/route";
import { POST as logoutPost } from "@/app/api/auth/logout/route";
import { GET as coversSearchGet } from "@/app/api/covers/search/route";
import { signInDemoAction, signOutAction } from "@/features/auth/actions";
import { signDemoSessionToken } from "@/server/demo/demo-token";
import { getAuthenticatedRequestContext } from "@/server/db/request-context";

const TEAM_DOMAIN = "readingflow-amigos.cloudflareaccess.com";
const EXPECTED_ISS = `https://${TEAM_DOMAIN}`;
const EXPECTED_AUD = "aud-readingflow-test-tag-0123456789abcdef";

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function encodeJsonBase64Url(obj: unknown): string {
  return toBase64Url(new TextEncoder().encode(JSON.stringify(obj)));
}

interface TestRsaKey {
  kid: string;
  privateKey: CryptoKey;
  publicJwk: Record<string, unknown>;
}

async function generateTestRsaKey(kid: string): Promise<TestRsaKey> {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"]
  );
  const publicJwk = (await crypto.subtle.exportKey(
    "jwk",
    pair.publicKey
  )) as Record<string, unknown>;
  return {
    kid,
    privateKey: pair.privateKey,
    publicJwk: {
      kty: publicJwk.kty,
      n: publicJwk.n,
      e: publicJwk.e,
      kid,
      alg: "RS256",
      use: "sig",
    },
  };
}

async function signTestJwt(
  key: TestRsaKey,
  payloadOverrides: Record<string, unknown> = {},
  headerOverrides: Record<string, unknown> = {}
): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = {
    alg: "RS256",
    typ: "JWT",
    kid: key.kid,
    ...headerOverrides,
  };
  const payload = {
    iss: EXPECTED_ISS,
    aud: [EXPECTED_AUD],
    exp: nowSec + 3600,
    iat: nowSec - 5,
    nbf: nowSec - 5,
    sub: "sub-test-user",
    email: "amigo.a@example.test",
    ...payloadOverrides,
  };
  const signingInput = `${encodeJsonBase64Url(header)}.${encodeJsonBase64Url(payload)}`;
  const sigBuf = await crypto.subtle.sign(
    { name: "RSASSA-PKCS1-v1_5" },
    key.privateKey,
    new TextEncoder().encode(signingInput)
  );
  return `${signingInput}.${toBase64Url(new Uint8Array(sigBuf))}`;
}

function makeJwksFetch(keysProvider: () => TestRsaKey[]) {
  const fn = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    expect(url).toBe(`https://${TEAM_DOMAIN}/cdn-cgi/access/certs`);
    return new Response(
      JSON.stringify({
        keys: keysProvider().map((k) => k.publicJwk),
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  });
  return fn as unknown as typeof fetch & { mock: { calls: unknown[][] } };
}

describe("Passo 3 — Cloudflare Access RS256, Allowlist, Anti-Mistura, Flags e Isolamento", () => {
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = [
    "NODE_ENV",
    "CF_ACCESS_TEAM_DOMAIN",
    "CF_ACCESS_AUD",
    "CF_ACCESS_ENFORCE",
    "CF_ACCESS_ALLOWED_EMAILS",
    "AUTH_LOCAL_ENABLED",
    "DEMO_ENABLED",
    "AUTH_DEV_ALLOW_MOCK",
    "AUTH_DEV_MOCK_EMAIL",
    "AUTH_HMAC_SECRET",
  ] as const;

  let key1: TestRsaKey;
  let key2: TestRsaKey;

  beforeEach(async () => {
    for (const k of envKeys) {
      savedEnv[k] = process.env[k];
    }
    cookieJar.clear();
    headerJar.clear();
    resetCloudflareAccessJwksCacheForTests();
    resetD1AccessCount();

    if (!key1) key1 = await generateTestRsaKey("kid-primary-2026");
    if (!key2) key2 = await generateTestRsaKey("kid-rotated-2026");
  });

  afterEach(() => {
    const mutableEnv = process.env as Record<string, string | undefined>;
    for (const k of envKeys) {
      if (savedEnv[k] === undefined) {
        delete mutableEnv[k];
      } else {
        mutableEnv[k] = savedEnv[k];
      }
    }
    cookieJar.clear();
    headerJar.clear();
    resetCloudflareAccessJwksCacheForTests();
    vi.restoreAllMocks();
  });

  it("1. Validação criptográfica RS256 + JWKS: rejeita ausente, adulterado, alg:none/HS256, expirado, nbf futuro, aud/iss errados e suporta rotação de chave com cooldown anti-DoS", async () => {
    let activeKeys = [key1];
    const fetchJwks = makeJwksFetch(() => activeKeys);
    const env = {
      NODE_ENV: "production",
      CF_ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
      CF_ACCESS_AUD: EXPECTED_AUD,
    };

    // 1a. JWT válido (header)
    const validJwt = await signTestJwt(key1, {
      email: "  Amigo.Valido@Example.Test ",
    });
    const okRes = await verifyCloudflareAccessJwt({
      token: validJwt,
      env,
      fetchFn: fetchJwks,
    });
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.email).toBe("amigo.valido@example.test");
      expect(okRes.kid).toBe(key1.kid);
    }
    expect(fetchJwks.mock.calls.length).toBe(1);

    // 1b. JWT ausente -> 401
    const missing = await verifyCloudflareAccessJwt({
      token: null,
      env,
      fetchFn: fetchJwks,
    });
    expect(missing).toMatchObject({
      ok: false,
      status: 401,
      code: "missing_jwt",
    });

    // 1c. Payload adulterado -> 403 invalid_signature
    const [h, p, s] = validJwt.split(".");
    const tamperedPayload = encodeJsonBase64Url({
      iss: EXPECTED_ISS,
      aud: [EXPECTED_AUD],
      exp: Math.floor(Date.now() / 1000) + 3600,
      email: "invasor@example.test",
    });
    const tampered = await verifyCloudflareAccessJwt({
      token: `${h}.${tamperedPayload}.${s}`,
      env,
      fetchFn: fetchJwks,
    });
    expect(tampered).toMatchObject({
      ok: false,
      status: 403,
      code: "invalid_signature",
    });

    // 1d. Assinatura adulterada -> 403 invalid_signature
    const badSig = await verifyCloudflareAccessJwt({
      token: `${h}.${p}.${s?.slice(0, -4)}AAAA`,
      env,
      fetchFn: fetchJwks,
    });
    expect(badSig).toMatchObject({
      ok: false,
      status: 403,
      code: "invalid_signature",
    });

    // 1e. alg: "none" e alg: "HS256" -> 403 invalid_alg
    const algNone = `${encodeJsonBase64Url({ alg: "none", kid: key1.kid })}.${p}.AAAA`;
    expect(
      await verifyCloudflareAccessJwt({
        token: algNone,
        env,
        fetchFn: fetchJwks,
      })
    ).toMatchObject({ ok: false, status: 403, code: "invalid_alg" });

    const algHs256 = `${encodeJsonBase64Url({ alg: "HS256", kid: key1.kid })}.${p}.AAAA`;
    expect(
      await verifyCloudflareAccessJwt({
        token: algHs256,
        env,
        fetchFn: fetchJwks,
      })
    ).toMatchObject({ ok: false, status: 403, code: "invalid_alg" });

    // 1f. Expirado além de 30s -> 401 token_expired
    const expiredJwt = await signTestJwt(key1, {
      exp: Math.floor(Date.now() / 1000) - 60,
    });
    expect(
      await verifyCloudflareAccessJwt({
        token: expiredJwt,
        env,
        fetchFn: fetchJwks,
      })
    ).toMatchObject({ ok: false, status: 401, code: "token_expired" });

    // 1g. nbf no futuro além de 30s -> 401 token_not_yet_valid
    const futureNbfJwt = await signTestJwt(key1, {
      nbf: Math.floor(Date.now() / 1000) + 120,
    });
    expect(
      await verifyCloudflareAccessJwt({
        token: futureNbfJwt,
        env,
        fetchFn: fetchJwks,
      })
    ).toMatchObject({ ok: false, status: 401, code: "token_not_yet_valid" });

    // 1h. aud errado (array e string) -> 403 invalid_aud
    const wrongAudJwt = await signTestJwt(key1, { aud: ["aud-errada"] });
    expect(
      await verifyCloudflareAccessJwt({
        token: wrongAudJwt,
        env,
        fetchFn: fetchJwks,
      })
    ).toMatchObject({ ok: false, status: 403, code: "invalid_aud" });

    // 1i. iss errado -> 403 invalid_iss
    const wrongIssJwt = await signTestJwt(key1, {
      iss: "https://outro-time.cloudflareaccess.com",
    });
    expect(
      await verifyCloudflareAccessJwt({
        token: wrongIssJwt,
        env,
        fetchFn: fetchJwks,
      })
    ).toMatchObject({ ok: false, status: 403, code: "invalid_iss" });

    // 1j. Rotação de chave: novo kid dispara 1 refetch e valida com sucesso
    activeKeys = [key1, key2];
    const rotatedJwt = await signTestJwt(key2, {
      email: "amigo.rotacao@example.test",
    });
    const baseNow = Date.now() + 65_000;
    const rotatedRes = await verifyCloudflareAccessJwt({
      token: rotatedJwt,
      env,
      nowMs: baseNow,
      fetchFn: fetchJwks,
    });
    expect(rotatedRes.ok).toBe(true);
    expect(fetchJwks.mock.calls.length).toBe(2);

    // 1k. Cooldown anti-DoS: kids forjados repetidos dentro de 60s NÃO disparam novo fetch
    const forgedKidJwt = await signTestJwt(
      key2,
      {},
      { kid: "kid-desconhecido-ataque" }
    );
    const unknownRes = await verifyCloudflareAccessJwt({
      token: forgedKidJwt,
      env,
      nowMs: baseNow + 10_000,
      fetchFn: fetchJwks,
    });
    expect(unknownRes).toMatchObject({
      ok: false,
      status: 403,
      code: "unknown_kid",
    });
    expect(fetchJwks.mock.calls.length).toBe(2);
  });

  it("2. Fail-closed em produção (503 se AUD/TEAM_DOMAIN ausentes) e rotas internas (/api/internal/loadtest, /dev/themes) sempre 404 mesmo com JWT válido", async () => {
    const fetchJwks = makeJwksFetch(() => [key1]);
    const validJwt = await signTestJwt(key1, {
      email: "amigo.interno@example.test",
    });

    // Fail-closed sem CF_ACCESS_AUD em produção -> 503
    const misconfigResp = await handleWorkerRequestWithAccessGuard(
      new Request("https://readingflow.example.test/painel", {
        headers: { [CF_ACCESS_JWT_HEADER]: validJwt },
      }),
      async () => new Response("SHOULD_NOT_RUN", { status: 200 }),
      {
        workerEnv: {
          NODE_ENV: "production",
          CF_ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
          CF_ACCESS_AUD: "",
        },
        fetchFn: fetchJwks,
      }
    );
    expect(misconfigResp.status).toBe(503);

    // Rotas internas/dev -> 404 em produção mesmo com JWT válido e e-mail na allowlist
    const d1 = getD1Database();
    await ormUpsertAllowedEmail("amigo.interno@example.test", "Teste interno");
    const prodEnv = {
      NODE_ENV: "production",
      CF_ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
      CF_ACCESS_AUD: EXPECTED_AUD,
      DB: d1,
    };
    const onAuth = createWorkerAccessD1Handler();

    for (const blockedPath of [
      "/api/internal/loadtest",
      "/api/internal/loadtest?mode=whoami",
      "/dev/themes",
    ]) {
      const delegate = vi.fn(async () => new Response("LEAK", { status: 200 }));
      const resp = await handleWorkerRequestWithAccessGuard(
        new Request(`https://readingflow.example.test${blockedPath}`, {
          headers: { [CF_ACCESS_JWT_HEADER]: validJwt },
        }),
        delegate,
        {
          workerEnv: prodEnv,
          fetchFn: fetchJwks,
          onAuthenticatedEmail: onAuth,
        }
      );
      expect(resp.status).toBe(404);
      expect(delegate).not.toHaveBeenCalled();
    }
  });

  it("3. Allowlist (allowed_emails) bloqueia e-mail ausente ou inativo com 403 ANTES de criar usuário; primeiro login simultâneo provisiona de forma idempotente", async () => {
    const fetchJwks = makeJwksFetch(() => [key1]);
    const d1 = getD1Database();
    const onAuth = createWorkerAccessD1Handler();
    const prodEnv = {
      NODE_ENV: "production",
      CF_ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
      CF_ACCESS_AUD: EXPECTED_AUD,
      DB: d1,
    };

    // 3a. E-mail fora da allowlist -> 403 e ZERO linha criada em `users`
    const strangerEmail = "estranho.bloqueado@example.test";
    const strangerJwt = await signTestJwt(key1, { email: strangerEmail });
    const delegate = vi.fn(async () => new Response("OK", { status: 200 }));

    const blockedResp = await handleWorkerRequestWithAccessGuard(
      new Request("https://readingflow.example.test/api/session", {
        headers: { [CF_ACCESS_JWT_HEADER]: strangerJwt },
      }),
      delegate,
      {
        workerEnv: prodEnv,
        fetchFn: fetchJwks,
        onAuthenticatedEmail: onAuth,
      }
    );
    expect(blockedResp.status).toBe(403);
    expect(delegate).not.toHaveBeenCalled();
    expect(await ormFindUserByEmail(strangerEmail)).toBeNull();

    // 3b. E-mail desativado (`active = 0`) -> 403
    const revokedEmail = "ex.amigo@example.test";
    await ormUpsertAllowedEmail(revokedEmail, "Revogado", true);
    await ormDeactivateAllowedEmail(revokedEmail);
    expect(await isEmailAllowedInD1(d1, revokedEmail)).toBe(false);

    const revokedJwt = await signTestJwt(key1, { email: revokedEmail });
    const revokedResp = await handleWorkerRequestWithAccessGuard(
      new Request("https://readingflow.example.test/api/session", {
        headers: { [CF_ACCESS_JWT_HEADER]: revokedJwt },
      }),
      delegate,
      {
        workerEnv: prodEnv,
        fetchFn: fetchJwks,
        onAuthenticatedEmail: onAuth,
      }
    );
    expect(revokedResp.status).toBe(403);
    expect(await ormFindUserByEmail(revokedEmail)).toBeNull();

    // 3c. Primeiro login simultâneo (2 requisições paralelas) -> provisionamento idempotente
    const newFriendEmail = "amigo.concorrente@example.test";
    await ormUpsertAllowedEmail(newFriendEmail, "Amigo 1");
    const [u1, u2] = await Promise.all([
      provisionOrGetAccessUserInD1(d1, newFriendEmail),
      provisionOrGetAccessUserInD1(d1, newFriendEmail),
    ]);
    expect(u1.id).toBe(u2.id);

    const shelfRows = await d1
      .prepare("SELECT id, kind FROM shelves WHERE user_id = ?")
      .bind(u1.id)
      .all();
    expect(shelfRows.results.length).toBe(3);

    // 3d. Cookie CF_Authorization também é aceito se assinatura RS256 for válida
    const cookieJwt = await signTestJwt(key1, { email: newFriendEmail });
    const cookieResp = await handleWorkerRequestWithAccessGuard(
      new Request("https://readingflow.example.test/painel", {
        headers: { Cookie: `${CF_ACCESS_AUTH_COOKIE}=${cookieJwt}` },
      }),
      async () => new Response("OK", { status: 200 }),
      {
        workerEnv: prodEnv,
        fetchFn: fetchJwks,
        onAuthenticatedEmail: onAuth,
      }
    );
    expect(cookieResp.status).toBe(200);
    const setCookie = cookieResp.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${ACCESS_SESSION_COOKIE_NAME}=`);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Secure");
  });

  it("4. Isolamento A/B + Regra Anti-Mistura + Logout completo (/cdn-cgi/access/logout)", async () => {
    const fetchJwks = makeJwksFetch(() => [key1]);
    const d1 = getD1Database();
    const onAuth = createWorkerAccessD1Handler();
    const emailA = "leitor.a.access@example.test";
    const emailB = "leitor.b.access@example.test";
    await ormUpsertAllowedEmail(emailA, "Amigo A");
    await ormUpsertAllowedEmail(emailB, "Amigo B");

    const userA = await provisionOrGetAccessUserInD1(d1, emailA);
    const userB = await provisionOrGetAccessUserInD1(d1, emailB);
    expect(userA.id).not.toBe(userB.id);

    // Cria sessão de A no D1
    const sessA = await reconcileAccessSessionInD1({
      d1,
      userId: userA.id,
      existingRawToken: null,
      env: { NODE_ENV: "production" },
    });
    expect(await ormFindSession(sessA.sessionToken)).not.toBeNull();

    // Agora chega requisição autenticada como B no Access, carregando cookie rf_session_id antigo de A!
    const jwtB = await signTestJwt(key1, { email: emailB });
    const respB = await handleWorkerRequestWithAccessGuard(
      new Request("https://readingflow.example.test/painel", {
        headers: {
          [CF_ACCESS_JWT_HEADER]: jwtB,
          Cookie: `${ACCESS_SESSION_COOKIE_NAME}=${sessA.sessionToken}`,
        },
      }),
      async () => new Response("OK_B", { status: 200 }),
      {
        workerEnv: {
          NODE_ENV: "production",
          CF_ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
          CF_ACCESS_AUD: EXPECTED_AUD,
          DB: d1,
        },
        fetchFn: fetchJwks,
        onAuthenticatedEmail: onAuth,
      }
    );
    expect(respB.status).toBe(200);
    // Sessão antiga de A deve ter sido REVOGADA imediatamente no D1 (anti-mistura)
    expect(await ormFindSession(sessA.sessionToken)).toBeNull();

    // Extrai novo cookie de B e valida no D1 que pertence a B
    const setCookieB = respB.headers.get("set-cookie") ?? "";
    const matchB = setCookieB.match(/rf_session_id=([^;]+)/);
    expect(matchB?.[1]).toBeTruthy();
    const tokenB = matchB![1]!;
    const foundB = await ormFindSession(tokenB);
    expect(foundB?.userId).toBe(userB.id);

    // Logout via POST /api/auth/logout revoga sessão no D1 e aponta para /cdn-cgi/access/logout
    process.env.CF_ACCESS_ENFORCE = "true";
    const logoutReq = new NextRequest(
      "https://readingflow.example.test/api/auth/logout",
      {
        method: "POST",
        headers: { Cookie: `${ACCESS_SESSION_COOKIE_NAME}=${tokenB}` },
      }
    );
    const logoutResp = await logoutPost(logoutReq);
    expect(logoutResp.status).toBe(200);
    const logoutBody = (await logoutResp.json()) as {
      ok: boolean;
      redirectTo: string;
    };
    expect(logoutBody).toEqual({ ok: true, redirectTo: CF_ACCESS_LOGOUT_PATH });
    expect(await ormFindSession(tokenB)).toBeNull();

    // Logout via Server Action também revoga sessão e retorna /cdn-cgi/access/logout
    const sessB2 = await reconcileAccessSessionInD1({
      d1,
      userId: userB.id,
      existingRawToken: null,
      env: { NODE_ENV: "production" },
    });
    cookieJar.set(ACCESS_SESSION_COOKIE_NAME, sessB2.sessionToken);
    const signOutRes = await signOutAction();
    expect(signOutRes).toEqual({ ok: true, redirectTo: CF_ACCESS_LOGOUT_PATH });
    expect(await ormFindSession(sessB2.sessionToken)).toBeNull();
  });

  it("5. AUTH_LOCAL_ENABLED=false bloqueia todas as 5 rotas locais com 404 (zero D1, zero PBKDF2) e DEMO_ENABLED=false bloqueia demo e /api/covers/search", async () => {
    process.env.AUTH_LOCAL_ENABLED = "false";
    process.env.DEMO_ENABLED = "false";
    resetD1AccessCount();

    const makePost = (path: string, body: unknown) =>
      new NextRequest(`https://readingflow.example.test${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

    const t0 = performance.now();
    const responses = await Promise.all([
      loginPost(
        makePost("/api/auth/login", {
          email: "a@example.test",
          password: "SenhaMuitoLongaSegura123!",
        })
      ),
      signupPost(
        makePost("/api/auth/signup", {
          email: "a@example.test",
          password: "SenhaMuitoLongaSegura123!",
          confirmMinimumAge16: true,
          acceptTerms: true,
        })
      ),
      passwordResetPost(
        makePost("/api/auth/password-reset", { email: "a@example.test" })
      ),
      magicLinkPost(
        makePost("/api/auth/magic-link", { email: "a@example.test" })
      ),
      changePasswordPost(
        makePost("/api/auth/change-password", {
          newPassword: "SenhaMuitoLongaSegura456!",
        })
      ),
    ]);
    const elapsedMs = performance.now() - t0;

    for (const res of responses) {
      expect(res.status).toBe(404);
      const data = (await res.json()) as { ok: boolean; code?: string };
      expect(data.ok).toBe(false);
      expect(data.code).toBe("local_auth_disabled");
    }
    // Zero acessos ao D1 e sem custo de PBKDF2 / equalização
    expect(getD1AccessCount()).toBe(0);
    expect(elapsedMs).toBeLessThan(200);

    // DEMO_ENABLED=false bloqueia entrada demo e cookie demo no /api/covers/search
    const demoSignIn = await signInDemoAction();
    expect(demoSignIn.ok).toBe(false);

    const signedDemo = signDemoSessionToken();
    cookieJar.set("rf_demo_session", signedDemo.token);
    const coversReq = new NextRequest(
      "https://readingflow.example.test/api/covers/search?title=Dom+Casmurro"
    );
    const coversResp = await coversSearchGet(coversReq);
    expect([401, 403]).toContain(coversResp.status);
    expect(getD1AccessCount()).toBe(0);
  });

  it("6. Dev mock impossível em produção (rejeita + emite warning sanitizado sem vazar JWT nem e-mail em claro) e funcional apenas fora de produção", async () => {
    const capturedLogs: string[] = [];
    const unsubscribe = subscribeAuthLogSink((serialized) => {
      capturedLogs.push(serialized);
    });

    try {
      const secretEmail = "leitor.secreto.teste@example.test";
      const validJwt = await signTestJwt(key1, { email: secretEmail });
      const fetchJwks = makeJwksFetch(() => [key1]);

      // Em produção, AUTH_DEV_ALLOW_MOCK=1 + AUTH_DEV_MOCK_EMAIL é ignorado e gera warning sanitizado
      const prodMock = resolveDevMockIdentity({
        NODE_ENV: "production",
        AUTH_DEV_ALLOW_MOCK: "1",
        AUTH_DEV_MOCK_EMAIL: secretEmail,
      });
      expect(prodMock).toEqual({
        enabled: false,
        blockedInProduction: true,
        email: null,
      });

      const prodResp = await handleWorkerRequestWithAccessGuard(
        new Request("https://readingflow.example.test/painel", {
          // Sem JWT! Tentando entrar apenas com dev mock em produção
        }),
        async () => new Response("SHOULD_NOT_PASS", { status: 200 }),
        {
          workerEnv: {
            NODE_ENV: "production",
            CF_ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
            CF_ACCESS_AUD: EXPECTED_AUD,
            AUTH_DEV_ALLOW_MOCK: "1",
            AUTH_DEV_MOCK_EMAIL: secretEmail,
          },
          fetchFn: fetchJwks,
        }
      );
      expect(prodResp.status).toBe(401);

      // Também testa falha com JWT presente para garantir que nenhum log vaza JWT ou e-mail
      await handleWorkerRequestWithAccessGuard(
        new Request("https://readingflow.example.test/painel", {
          headers: { [CF_ACCESS_JWT_HEADER]: `${validJwt}tampered` },
        }),
        async () => new Response("SHOULD_NOT_PASS", { status: 200 }),
        {
          workerEnv: {
            NODE_ENV: "production",
            CF_ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
            CF_ACCESS_AUD: EXPECTED_AUD,
          },
          fetchFn: fetchJwks,
        }
      );

      expect(
        capturedLogs.some((line) => line.includes("access_dev_mock_blocked"))
      ).toBe(true);
      for (const line of capturedLogs) {
        expect(line).not.toContain(secretEmail);
        expect(line).not.toMatch(
          /eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/
        );
      }

      // Em desenvolvimento local (NODE_ENV=development), dev mock funciona no caminho real de D1
      const devMock = resolveDevMockIdentity({
        NODE_ENV: "development",
        AUTH_DEV_ALLOW_MOCK: "1",
        AUTH_DEV_MOCK_EMAIL: "dev.local@example.test",
      });
      expect(devMock).toEqual({
        enabled: true,
        blockedInProduction: false,
        email: "dev.local@example.test",
      });

      const mutableEnv = process.env as Record<string, string | undefined>;
      mutableEnv.NODE_ENV = "development";
      mutableEnv.AUTH_DEV_ALLOW_MOCK = "1";
      mutableEnv.AUTH_DEV_MOCK_EMAIL = "dev.local@example.test";
      const devCtx = await getAuthenticatedRequestContext();
      expect(devCtx).not.toBeNull();
      expect(devCtx?.isDemo).toBe(false);
      expect(devCtx?.profile.email).toBe("dev.local@example.test");
    } finally {
      unsubscribe();
    }
  });

  it("7. Desempenho RS256 com Web Crypto (JWKS cacheado): p95 <= 8 ms", async () => {
    const fetchJwks = makeJwksFetch(() => [key1]);
    const env = {
      NODE_ENV: "production",
      CF_ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
      CF_ACCESS_AUD: EXPECTED_AUD,
    };
    const jwt = await signTestJwt(key1, { email: "bench.jwt@example.test" });

    // Aquecimento (cold JWKS)
    const coldStart = performance.now();
    const first = await verifyCloudflareAccessJwt({
      token: jwt,
      env,
      fetchFn: fetchJwks,
    });
    const coldMs = performance.now() - coldStart;
    expect(first.ok).toBe(true);
    expect(coldMs).toBeGreaterThanOrEqual(0);

    // 50 verificações com JWKS cacheado no isolate
    const samples: number[] = [];
    for (let i = 0; i < 50; i += 1) {
      const t0 = performance.now();
      const res = await verifyCloudflareAccessJwt({
        token: jwt,
        env,
        fetchFn: fetchJwks,
      });
      samples.push(performance.now() - t0);
      expect(res.ok).toBe(true);
    }
    samples.sort((a, b) => a - b);
    const p50 = samples[Math.floor(samples.length * 0.5)] ?? 0;
    const p95 = samples[Math.floor(samples.length * 0.95)] ?? 0;

    console.info(
      `[bench-jwt-rs256] cold=${coldMs.toFixed(2)}ms · cached p50=${p50.toFixed(3)}ms · cached p95=${p95.toFixed(3)}ms`
    );
    expect(fetchJwks.mock.calls.length).toBe(1);
    expect(p95).toBeLessThan(8);
  });
});
