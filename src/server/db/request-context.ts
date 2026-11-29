import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { DEMO_SESSION_COOKIE_NAME } from "@/lib/auth-demo";
import { verifyDemoSessionToken } from "@/server/demo/demo-token";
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

export type RequestSession =
  | {
      kind: "user";
      userId: string;
      sessionToken: string;
      sessionCreatedAtMs: number;
    }
  | {
      kind: "demo";
      userId: typeof DEMO_USER_ID;
    }
  | null;

/**
 * Resolve a sessão ativa do pedido atual usando `React.cache()` (escopo estrito de requisição).
 * - Para contas reais (`rf_session_id`): valida `token_hash` diretamente no Cloudflare D1 (zero `globalThis`).
 * - Para demonstração (`rf_demo_session`): valida cookie HMAC stateless (ZERO acessos ao D1).
 */
export const getRequestSession = cache(async (): Promise<RequestSession> => {
  const cookieStore = await cookies();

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
        };
      }
    } catch {
      // Erro de banco não concede sessão
    }
  }

  const rawDemoCookie = cookieStore.get(DEMO_SESSION_COOKIE_NAME)?.value;
  if (rawDemoCookie) {
    const verified = verifyDemoSessionToken(rawDemoCookie);
    if (verified.valid) {
      return { kind: "demo", userId: DEMO_USER_ID };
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
