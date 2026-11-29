import "server-only";
import { requireAuthenticatedRequestContext } from "@/server/db/request-context";
import type { ImportJob } from "@/lib/domain";

export async function getImportJobsHistory(): Promise<ImportJob[]> {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    return [];
  }
  return ctx.repo.getImportJobs();
}
