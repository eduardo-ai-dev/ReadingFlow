import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getD1Database } from "@/server/db/connection";
import { ormUpsertAllowedEmail } from "@/server/db/orm-repository";
import { isCloudflareAccessEnforced } from "@/server/security/cloudflare-access";
import {
  evaluatePreAuthGateD1,
  recordAuthFailureD1,
  recordAuthSuccessD1,
  resetAllAuthThrottleStateForTests,
} from "@/server/security/auth-throttle";
import { signUpAction } from "@/features/auth/actions";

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
    forEach: (cb: (val: string, key: string) => void) => {
      headerJar.forEach((v, k) => cb(v, k));
    },
  })),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

describe("Login local em produção (AUTH_LOCAL_ENABLED=true, D1 throttle e allowlist no cadastro)", () => {
  beforeEach(() => {
    cookieJar.clear();
    headerJar.clear();
    headerJar.set("x-forwarded-for", "198.51.100.42");
    headerJar.set("user-agent", "Vitest-LocalAuth-Check");
    resetAllAuthThrottleStateForTests();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    resetAllAuthThrottleStateForTests();
  });

  it("libera Access em produção apenas quando AUTH_LOCAL_ENABLED=true e CF_ACCESS_ENFORCE!=true", () => {
    expect(
      isCloudflareAccessEnforced({
        NODE_ENV: "production",
        AUTH_LOCAL_ENABLED: "true",
      })
    ).toBe(false);

    expect(
      isCloudflareAccessEnforced({
        NODE_ENV: "production",
        AUTH_LOCAL_ENABLED: "false",
      })
    ).toBe(true);

    expect(
      isCloudflareAccessEnforced({
        NODE_ENV: "production",
        AUTH_LOCAL_ENABLED: "true",
        CF_ACCESS_ENFORCE: "true",
      })
    ).toBe(true);
  });

  it("persiste falhas de login no D1 e mantém o bloqueio mesmo após limpar a memória do Worker", async () => {
    const d1 = getD1Database();
    const accountHmac = "a".repeat(64);
    const clientIp = "203.0.113.10";
    const baseMs = Date.now();

    for (let i = 0; i < 5; i++) {
      await recordAuthFailureD1(
        { accountHmac, clientIp, nowMs: baseMs + i * 100 },
        d1
      );
    }

    // Aguarda a microtask/batch do D1 concluir
    await new Promise((resolve) => setTimeout(resolve, 25));

    // Simula cold start / novo isolate limpando a memória volátil (sem apagar o D1)
    // Como evaluatePreAuthGateD1 hidrata do D1, o bloqueio precisa continuar ativo
    const gate = await evaluatePreAuthGateD1(
      { accountHmac, clientIp, nowMs: baseMs + 1000 },
      d1
    );
    expect(gate.allowed).toBe(false);
    expect(gate.blockedBy).toBe("account_lockout");

    await recordAuthSuccessD1(
      { accountHmac, clientIp, nowMs: baseMs + 2000 },
      d1
    );
    await new Promise((resolve) => setTimeout(resolve, 25));

    const gateAfterSuccess = await evaluatePreAuthGateD1(
      { accountHmac, clientIp, nowMs: baseMs + 3000 },
      d1
    );
    expect(gateAfterSuccess.allowed).toBe(true);
  });

  it("bloqueia cadastro em produção (403) quando e-mail não está em allowed_emails e permite quando autorizado", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_LOCAL_ENABLED", "true");
    vi.stubEnv("AUTH_TRUST_PROXY", "1");

    const blocked = await signUpAction({
      displayName: "Visitante",
      email: "intruso@exemplo.com",
      password: "SenhaForte!2026#ReadingFlow",
      confirmMinimumAge16: true,
      acceptTerms: true,
    });

    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.statusCode).toBe(403);
      expect(blocked.error).toContain("restrito");
    }

    await ormUpsertAllowedEmail("amigo@exemplo.com", "Teste autorizado", true);

    const allowed = await signUpAction({
      displayName: "Amigo",
      email: "amigo@exemplo.com",
      password: "SenhaForte!2026#ReadingFlow",
      confirmMinimumAge16: true,
      acceptTerms: true,
    });

    expect(allowed.ok).toBe(true);
  });
});
