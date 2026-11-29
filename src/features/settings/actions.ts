"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { DEMO_READONLY_ERROR } from "@/lib/auth-demo";
import { requireAuthenticatedRequestContext } from "@/server/db/request-context";
import { mapSettingsRowToUserSettings } from "@/server/db/orm-repository";
import { evictLegacyMemoryUser } from "@/server/store/memory-repository";
import {
  EMPTY_PERSISTED_SHELF_LAYOUT,
  parsePersistedShelfLayout,
  type PersistedShelfLayout,
} from "@/features/shelves/arrange-shelves";
import {
  clampPaperHsl,
  deriveSpineAccentHex,
} from "@/features/catalog/spine-color-rules";
import {
  normalizeAmbientPreferences,
  type AmbientPreferences,
} from "@/features/reading/ambient-catalog";
import type { OnboardingGuideState, UserSettings } from "@/lib/domain";

const saveShelfCustomizationSchema = z.object({
  layout: z.unknown().nullable(),
  orderedItemIds: z.array(z.string().min(1)).max(5000).optional(),
  colorOverridesByItemId: z
    .record(z.string().min(1), z.string().regex(/^#[0-9A-Fa-f]{6}$/))
    .optional(),
});

function serializeSettingsForD1(settings: UserSettings) {
  return {
    theme: settings.theme,
    density: settings.density,
    motion: settings.motion,
    fx: settings.fx,
    shelfLayoutJson: JSON.stringify(settings.shelfLayout),
    ambientPreferencesJson: JSON.stringify(settings.ambientPreferences),
    focusDefaultMode: settings.focusDefaultMode,
    hapticsEnabled: settings.hapticsEnabled ?? true,
    onboardingGuideJson: JSON.stringify(
      settings.onboardingGuide ?? {
        dismissed: false,
        reopened: false,
        completedSteps: [],
      }
    ),
    updatedAt: settings.updatedAt,
  };
}

/**
 * Operação ÚNICA de salvamento da personalização da Estante 3D vinculada à conta:
 * persiste `shelfLayout` em `user_settings`, reordena exemplares próprios e aplica
 * cores manuais de lombada na mesma operação atômica (`d1.batch()`).
 */
export async function saveShelfCustomizationAction(
  rawInput: unknown
): Promise<
  | { ok: true; layout: PersistedShelfLayout; updatedAt: string }
  | { ok: false; error: string }
> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = saveShelfCustomizationSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      error: "Configuração da estante inválida. Verifique os dados enviados.",
    };
  }

  const normalizedLayout: PersistedShelfLayout =
    parsed.data.layout === null
      ? structuredClone(EMPTY_PERSISTED_SHELF_LAYOUT)
      : parsePersistedShelfLayout(JSON.stringify(parsed.data.layout));

  const [items, editions, settingsRow] = await Promise.all([
    parsed.data.orderedItemIds?.length || parsed.data.colorOverridesByItemId
      ? ctx.repo.getLibraryItems()
      : Promise.resolve([]),
    parsed.data.colorOverridesByItemId
      ? ctx.repo.getEditions()
      : Promise.resolve([]),
    ctx.repo.getUserSettings(),
  ]);

  // 1. Reordenação atômica restrita aos exemplares da conta autenticada
  const positionUpdates: Array<{ id: string; shelfPosition: number }> = [];
  if (parsed.data.orderedItemIds && parsed.data.orderedItemIds.length > 0) {
    const uniqueOrderedIds = Array.from(new Set(parsed.data.orderedItemIds));
    const ownedItemsById = new Map(
      items.filter((it) => it.userId === ctx.userId).map((it) => [it.id, it])
    );
    const validOrdered = uniqueOrderedIds
      .map((id) => ownedItemsById.get(id))
      .filter((it): it is NonNullable<typeof it> => Boolean(it));

    if (validOrdered.length > 0) {
      const reorderedSet = new Set(validOrdered.map((it) => it.id));
      let cursor = 0;
      const reordered = items.map((it) => {
        if (!reorderedSet.has(it.id)) return it;
        return validOrdered[cursor++] ?? it;
      });
      for (let i = 0; i < reordered.length; i += 1) {
        const it = reordered[i]!;
        if (it.shelfPosition !== i) {
          positionUpdates.push({ id: it.id, shelfPosition: i });
        }
      }
    }
  }

  // 2. Cores manuais de lombada restritas às edições próprias da conta
  const spineUpdates: Array<{
    editionId: string;
    itemIds: string[];
    spineColor: string;
    spineAccent: string;
  }> = [];
  if (parsed.data.colorOverridesByItemId) {
    for (const [itemId, rawHex] of Object.entries(
      parsed.data.colorOverridesByItemId
    )) {
      const item = items.find(
        (it) => it.id === itemId && it.userId === ctx.userId
      );
      if (!item) continue;
      const edition = editions.find(
        (e) =>
          e.id === item.editionId &&
          (e.ownerId === null || e.ownerId === ctx.userId)
      );
      if (!edition) continue;
      const clamped = clampPaperHsl(rawHex);
      const accent = deriveSpineAccentHex(
        clamped,
        edition.isbn13 ?? edition.workId ?? edition.id
      );
      const matchingItemIds = items
        .filter((it) => it.editionId === edition.id)
        .map((it) => it.id);
      spineUpdates.push({
        editionId: edition.id,
        itemIds: matchingItemIds,
        spineColor: clamped,
        spineAccent: accent,
      });
    }
  }

  // 3. Persiste o layout completo em user_settings da conta via d1.batch()
  const currentSettings = mapSettingsRowToUserSettings(
    settingsRow,
    ctx.profile
  );
  const updatedAt = new Date().toISOString();
  const nextSettings: UserSettings = {
    ...currentSettings,
    shelfLayout: normalizedLayout,
    updatedAt,
  };

  await ctx.repo.batchSaveShelfCustomization({
    positionUpdates,
    spineUpdates,
    settings: serializeSettingsForD1(nextSettings),
  });

  evictLegacyMemoryUser(ctx.userId);
  revalidatePath("/estante-3d");
  revalidatePath("/estante-3d/arrumar");
  revalidatePath("/painel");

  return {
    ok: true,
    layout: structuredClone(normalizedLayout),
    updatedAt,
  };
}

const importLegacyLocalSchema = z.object({
  shelfLayoutRaw: z.string().max(400_000).optional(),
  ambientPreferences: z.unknown().optional(),
});

/**
 * Importação única de dados antigos que estavam apenas em `localStorage` para a conta autenticada.
 */
export async function importLegacyLocalSettingsAction(
  rawInput: unknown
): Promise<
  { ok: true; settings: UserSettings } | { ok: false; error: string }
> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = importLegacyLocalSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: "Dados locais legados inválidos." };
  }

  const settingsRow = await ctx.repo.getUserSettings();
  const settings = mapSettingsRowToUserSettings(settingsRow, ctx.profile);
  let changed = false;

  if (parsed.data.shelfLayoutRaw) {
    const importedLayout = parsePersistedShelfLayout(
      parsed.data.shelfLayoutRaw
    );
    settings.shelfLayout = importedLayout;
    changed = true;
  }

  if (parsed.data.ambientPreferences) {
    const normalized = normalizeAmbientPreferences(
      parsed.data.ambientPreferences as Partial<AmbientPreferences>
    );
    settings.ambientPreferences = normalized;
    changed = true;
  }

  if (changed) {
    settings.updatedAt = new Date().toISOString();
    await ctx.repo.upsertUserSettings(serializeSettingsForD1(settings));
    evictLegacyMemoryUser(ctx.userId);
    revalidatePath("/", "layout");
  }

  return { ok: true, settings: structuredClone(settings) };
}

const updateOnboardingGuideSchema = z.object({
  action: z.enum(["dismiss", "reopen", "complete_step"]),
  stepId: z.enum(["first_book", "annual_goal", "focus_corner"]).optional(),
});

/**
 * Persiste o estado do guia de primeiros passos em `user_settings` da conta autenticada.
 */
export async function updateOnboardingGuideAction(
  rawInput: unknown
): Promise<
  | { ok: true; onboardingGuide: OnboardingGuideState }
  | { ok: false; error: string }
> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = updateOnboardingGuideSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      error: "Ação de primeiros passos inválida.",
    };
  }

  const settingsRow = await ctx.repo.getUserSettings();
  const settings = mapSettingsRowToUserSettings(settingsRow, ctx.profile);
  const current: OnboardingGuideState = settings.onboardingGuide ?? {
    dismissed: false,
    reopened: false,
    completedSteps: [],
  };
  const nowIso = new Date().toISOString();

  if (parsed.data.action === "dismiss") {
    settings.onboardingGuide = {
      ...current,
      dismissed: true,
      reopened: false,
      dismissedAt: nowIso,
      updatedAt: nowIso,
    };
  } else if (parsed.data.action === "reopen") {
    settings.onboardingGuide = {
      ...current,
      dismissed: false,
      reopened: true,
      updatedAt: nowIso,
    };
  } else if (parsed.data.action === "complete_step" && parsed.data.stepId) {
    const nextSteps = Array.from(
      new Set([...current.completedSteps, parsed.data.stepId])
    );
    settings.onboardingGuide = {
      ...current,
      completedSteps: nextSteps,
      updatedAt: nowIso,
    };
  }

  settings.updatedAt = nowIso;
  await ctx.repo.upsertUserSettings(serializeSettingsForD1(settings));
  evictLegacyMemoryUser(ctx.userId);
  revalidatePath("/painel");
  revalidatePath("/configuracoes");

  return {
    ok: true,
    onboardingGuide: structuredClone(settings.onboardingGuide!),
  };
}

const updateHapticsSchema = z.object({
  hapticsEnabled: z.boolean(),
});

/**
 * Persiste preferência de feedback tátil leve no celular (`hapticsEnabled`) em `user_settings`.
 */
export async function updateHapticsPreferenceAction(
  rawInput: unknown
): Promise<
  { ok: true; hapticsEnabled: boolean } | { ok: false; error: string }
> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return { ok: false, error: DEMO_READONLY_ERROR };
  }
  const parsed = updateHapticsSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: "Preferência de vibração inválida." };
  }

  const settingsRow = await ctx.repo.getUserSettings();
  const settings = mapSettingsRowToUserSettings(settingsRow, ctx.profile);
  settings.hapticsEnabled = parsed.data.hapticsEnabled;
  settings.updatedAt = new Date().toISOString();

  await ctx.repo.upsertUserSettings(serializeSettingsForD1(settings));
  evictLegacyMemoryUser(ctx.userId);
  revalidatePath("/configuracoes");

  return { ok: true, hapticsEnabled: settings.hapticsEnabled };
}
