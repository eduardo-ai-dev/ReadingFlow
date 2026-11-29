import "server-only";
import {
  getRequestUserSettings,
  requireAuthenticatedRequestContext,
} from "@/server/db/request-context";
import type { UserSettings } from "@/lib/domain";

/**
 * Lê as preferências consolidadas da conta autenticada (`user_settings`).
 * Sempre vinculado ao `user_id` da sessão atual, sem vazar entre usuários.
 */
export async function getUserSettings(): Promise<UserSettings> {
  await requireAuthenticatedRequestContext();
  const settings = await getRequestUserSettings();
  if (!settings) {
    throw new Error("Preferências da conta não disponíveis.");
  }
  return structuredClone(settings);
}
