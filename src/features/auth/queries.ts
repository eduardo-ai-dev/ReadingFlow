import "server-only";
import {
  getAuthenticatedRequestContext,
  getRequestUserProfile,
} from "@/server/db/request-context";
import { getD1UndoBannerInfo } from "@/server/db/undo-manager";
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
  return getD1UndoBannerInfo(ctx.userId);
}
