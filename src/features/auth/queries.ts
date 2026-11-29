import "server-only";
import {
  getAuthenticatedRequestContext,
  getRequestUserProfile,
} from "@/server/db/request-context";
import { getD1UndoBannerInfo } from "@/server/db/undo-manager";
import { getAuthenticatedWorkspace } from "@/server/store/memory-repository";
import type { UserProfile } from "@/lib/domain";

export async function getCurrentProfile(): Promise<UserProfile | null> {
  return getRequestUserProfile();
}

export async function getUndoBannerInfo(): Promise<{
  id: string;
  label: string;
} | null> {
  const ctx = await getAuthenticatedRequestContext();
  if (!ctx || ctx.isDemo) return null;
  const d1Banner = await getD1UndoBannerInfo(ctx.userId);
  if (d1Banner) return d1Banner;

  const ws = await getAuthenticatedWorkspace();
  if (!ws?.lastUndoAction) return null;
  // Exibe o toast de desfazer por 6 segundos após a ação recente
  if (Date.now() - ws.lastUndoAction.createdAtMs > 6 * 1000) {
    return null;
  }
  return {
    id: ws.lastUndoAction.id,
    label: ws.lastUndoAction.label,
  };
}
