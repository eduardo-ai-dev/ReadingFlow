import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { DEMO_SESSION_COOKIE_NAME, isDemoEnabled } from "@/lib/auth-demo";
import { isLocalAuthEnabled } from "@/lib/auth-mode";
import { verifyDemoSessionToken } from "@/server/demo/demo-token";
import { getD1Database } from "@/server/db/connection";
import { logAuthEvent } from "@/server/security/auth-logger";
import {
  extractCloudflareAccessJwt,
  isCloudflareAccessEnforced,
  resolveDevMockIdentity,
  verifyCloudflareAccessJwt,
} from "@/server/security/cloudflare-access";
import {
  isEmailAllowedInD1,
  provisionOrGetAccessUserInD1,
  reconcileAccessSessionInD1,
} from "@/server/security/cloudflare-access-d1";
import {
  createUserRepository,
  mapSettingsRowToUserSettings,
  mapUserRowToProfile,
  ormFindSession,
  type ScopedUserRepository,
} from "@/server/db/orm-repository";
import {
  DEMO_USER_ID,
  SESSION_COOKIE_NAME,
  createDefaultShelves,
  createDefaultUserSettings,
  getDemoWorkspaceSnapshot,
  type UserWorkspaceData,
} from "@/server/store/memory-repository";
import type {
  Edition,
  LibraryItem,
  Reading,
  ReadingGoal,
  Review,
  Shelf,
  UserProfile,
  UserSettings,
  WishlistItem,
  Work,
} from "@/lib/domain";

export class AccessDeniedError extends Error {
  readonly statusCode: 401 | 403 | 503;

  constructor(
    message = "Acesso restrito via Cloudflare Access.",
    statusCode: 401 | 403 | 503 = 403
  ) {
    super(message);
    this.name = "AccessDeniedError";
    this.statusCode = statusCode;
  }
}

export type RequestSession =
  | {
      kind: "user";
      userId: string;
      sessionToken: string;
      sessionCreatedAtMs: number;
      authSource?: "cloudflare-access" | "local" | "dev-mock";
    }
  | {
      kind: "demo";
      userId: typeof DEMO_USER_ID;
    }
  | null;

async function readSafeHeaders(): Promise<{
  get(name: string): string | null;
} | null> {
  try {
    if (typeof headers === "function") {
      return await headers();
    }
  } catch {
    // Em testes unitários que mockam apenas `cookies()`, `headers()` pode não estar disponível
  }
  return null;
}

/**
 * Resolve a sessão ativa do pedido atual usando `React.cache()` (escopo estrito de requisição).
 * - Com Cloudflare Access ativo (sempre em produção): revalida criptograficamente o JWT RS256,
 *   confirma `allowed_emails` no D1 antes de provisionar ou ler dados, provisiona de forma
 *   idempotente e aplica a regra anti-mistura revogando qualquer `rf_session_id` de outro usuário.
 * - Fora do Access (dev/testes): valida `rf_session_id` no D1 ou `rf_demo_session` (quando habilitado).
 */
export const getRequestSession = cache(async (): Promise<RequestSession> => {
  const cookieStore = await cookies();
  const hdrs = await readSafeHeaders();
  const extractedJwt = extractCloudflareAccessJwt(hdrs, cookieStore);
  const accessEnforced = isCloudflareAccessEnforced(process.env);
  const localAuthEnabled = isLocalAuthEnabled(process.env);
  const devMock = resolveDevMockIdentity(process.env);

  if (devMock.blockedInProduction) {
    logAuthEvent({
      event: "access_dev_mock_blocked",
      internalReason: "dev_mock_ignored_in_production",
      meta: { layer: "request-context" },
    });
  }

  if (accessEnforced || (!localAuthEnabled && extractedJwt)) {
    const verified = await verifyCloudflareAccessJwt({
      token: extractedJwt?.token ?? null,
      source: extractedJwt?.source,
      env: process.env,
    });

    if (!verified.ok) {
      logAuthEvent({
        event:
          verified.code === "access_misconfigured"
            ? "access_misconfigured"
            : "access_auth_failed",
        internalReason: verified.code,
        meta: { layer: "request-context", status: verified.status },
      });
      return null;
    }

    try {
      const d1 = getD1Database();
      const allowed = await isEmailAllowedInD1(d1, verified.email, process.env);
      if (!allowed) {
        logAuthEvent({
          event: "access_allowlist_denied",
          internalReason: "email_not_allowed",
          meta: { layer: "request-context", status: 403 },
        });
        return null;
      }

      const user = await provisionOrGetAccessUserInD1(d1, verified.email);
      const existingRawToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
      const reconciled = await reconcileAccessSessionInD1({
        d1,
        userId: user.id,
        existingRawToken,
        env: process.env,
        issueNewIfMissing: false,
      });

      return {
        kind: "user",
        userId: user.id,
        sessionToken: reconciled.sessionToken,
        sessionCreatedAtMs: reconciled.sessionCreatedAtMs,
        authSource: "cloudflare-access",
      };
    } catch {
      return null;
    }
  }

  if (devMock.enabled && devMock.email) {
    try {
      const d1 = getD1Database();
      const user = await provisionOrGetAccessUserInD1(d1, devMock.email);
      const existingRawToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
      const reconciled = await reconcileAccessSessionInD1({
        d1,
        userId: user.id,
        existingRawToken,
        env: process.env,
        issueNewIfMissing: false,
      });
      return {
        kind: "user",
        userId: user.id,
        sessionToken: reconciled.sessionToken,
        sessionCreatedAtMs: reconciled.sessionCreatedAtMs,
        authSource: "dev-mock",
      };
    } catch {
      return null;
    }
  }

  const rawToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (rawToken) {
    try {
      const sessionRow = await ormFindSession(rawToken);
      if (sessionRow && sessionRow.userId !== DEMO_USER_ID) {
        return {
          kind: "user",
          userId: sessionRow.userId,
          sessionToken: rawToken,
          sessionCreatedAtMs:
            new Date(sessionRow.createdAt).getTime() || Date.now(),
          authSource: "local",
        };
      }
    } catch {
      // Erro de banco não concede sessão
    }
  }

  if (isDemoEnabled(process.env)) {
    const rawDemoCookie = cookieStore.get(DEMO_SESSION_COOKIE_NAME)?.value;
    if (rawDemoCookie) {
      const verified = verifyDemoSessionToken(rawDemoCookie);
      if (verified.valid) {
        return { kind: "demo", userId: DEMO_USER_ID };
      }
    }
  }

  return null;
});

/**
 * Carrega apenas a linha do perfil do usuário (`users` por PK), evitando hidratar todo o acervo
 * em layouts, cabeçalhos e `/api/session`. Para sessão demo, retorna o perfil estático sem tocar D1.
 */
export const getRequestUserProfile = cache(
  async (): Promise<UserProfile | null> => {
    const session = await getRequestSession();
    if (!session) return null;
    if (session.kind === "demo") {
      return getDemoWorkspaceSnapshot().profile;
    }
    const repo = createUserRepository(session.userId);
    const userRow = await repo.getUser();
    if (!userRow) return null;
    return mapUserRowToProfile(userRow);
  }
);

export const getRequestUserSettings = cache(
  async (): Promise<UserSettings | null> => {
    const session = await getRequestSession();
    if (!session) return null;
    if (session.kind === "demo") {
      const demo = getDemoWorkspaceSnapshot();
      return demo.settings ?? createDefaultUserSettings(demo.profile);
    }
    const profile = await getRequestUserProfile();
    if (!profile) return null;
    const repo = createUserRepository(session.userId);
    const row = await repo.getUserSettings();
    return mapSettingsRowToUserSettings(row, profile);
  }
);

export type AuthenticatedRequestContext =
  | {
      isDemo: true;
      userId: typeof DEMO_USER_ID;
      profile: UserProfile;
      repo: null;
      demoWorkspace: UserWorkspaceData;
    }
  | {
      isDemo: false;
      userId: string;
      profile: UserProfile;
      repo: ScopedUserRepository;
      demoWorkspace: null;
    };

export const getAuthenticatedRequestContext = cache(
  async (): Promise<AuthenticatedRequestContext | null> => {
    const session = await getRequestSession();
    if (!session) return null;
    if (session.kind === "demo") {
      const demoWorkspace = getDemoWorkspaceSnapshot();
      return {
        isDemo: true,
        userId: DEMO_USER_ID,
        profile: demoWorkspace.profile,
        repo: null,
        demoWorkspace,
      };
    }
    const repo = createUserRepository(session.userId);
    const userRow = await repo.getUser();
    if (!userRow) return null;
    return {
      isDemo: false,
      userId: session.userId,
      profile: mapUserRowToProfile(userRow),
      repo,
      demoWorkspace: null,
    };
  }
);

export async function requireAuthenticatedRequestContext(): Promise<AuthenticatedRequestContext> {
  const ctx = await getAuthenticatedRequestContext();
  if (!ctx) {
    if (isCloudflareAccessEnforced(process.env)) {
      throw new AccessDeniedError(
        "Acesso negado. Autentique-se pelo Cloudflare Access com um e-mail autorizado.",
        403
      );
    }
    redirect("/entrar");
  }
  return ctx;
}

// ============================================================================
// Carregadores enxutos por tabela em escopo de requisição (`React.cache`)
// ============================================================================

export const loadRequestWorks = cache(
  async (userId: string): Promise<Work[]> => {
    return createUserRepository(userId).getWorks();
  }
);

export const loadRequestLibraryItemsWithCovers = cache(
  async (userId: string) => {
    return createUserRepository(userId).getLibraryItemsWithCoverOverrides();
  }
);

export const loadRequestEditions = cache(
  async (userId: string): Promise<Edition[]> => {
    const repo = createUserRepository(userId);
    const [editions, itemsData] = await Promise.all([
      repo.getEditions(),
      loadRequestLibraryItemsWithCovers(userId),
    ]);
    return editions.map((ed) => {
      const override = itemsData.coverByEditionId.get(ed.id);
      if (!override) return ed;
      return {
        ...ed,
        coverUrl:
          override.coverUrl !== undefined ? override.coverUrl : ed.coverUrl,
        coverSource:
          override.coverSource !== undefined
            ? override.coverSource
            : ed.coverSource,
        coverLocked: override.coverLocked || Boolean(ed.coverLocked),
        coverSelectedAt: override.coverSelectedAt ?? ed.coverSelectedAt,
        coverColor: override.spineColor ?? ed.coverColor,
        coverAccentColor: override.spineAccent ?? ed.coverAccentColor,
      };
    });
  }
);

export const loadRequestLibraryItems = cache(
  async (userId: string): Promise<LibraryItem[]> => {
    const data = await loadRequestLibraryItemsWithCovers(userId);
    return data.items;
  }
);

export const loadRequestShelves = cache(
  async (userId: string): Promise<Shelf[]> => {
    const rows = await createUserRepository(userId).getShelves();
    return rows.length > 0 ? rows : createDefaultShelves(userId);
  }
);

export const loadRequestReadings = cache(
  async (userId: string): Promise<Reading[]> => {
    return createUserRepository(userId).getReadings();
  }
);

export const loadRequestReviews = cache(
  async (userId: string): Promise<Review[]> => {
    return createUserRepository(userId).getReviews();
  }
);

export const loadRequestGoals = cache(
  async (userId: string): Promise<ReadingGoal[]> => {
    return createUserRepository(userId).getGoals();
  }
);

export const loadRequestWishlist = cache(
  async (userId: string): Promise<WishlistItem[]> => {
    return createUserRepository(userId).getWishlist();
  }
);
