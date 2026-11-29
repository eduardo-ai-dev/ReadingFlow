/**
 * readingflow · Modo de Autenticação (Cloudflare Access vs. Contingência Local)
 *
 * - `AUTH_LOCAL_ENABLED="false"` (padrão em produção e `wrangler.jsonc`):
 *   Cloudflare Access é o único login ativo. As rotas `/api/auth/{login,signup,password-reset,magic-link,change-password}`
 *   e respectivas Server Actions são bloqueadas com 404 (zero D1, zero PBKDF2).
 * - `AUTH_LOCAL_ENABLED="true"` (contingência): reativa o fluxo local; ATENÇÃO: reabrir
 *   esta flag em produção reabre os bloqueadores P0 A-03, A-04 e A-05 do relatório de prontidão.
 */

export const LOCAL_AUTH_DISABLED_ERROR =
  "Autenticação local por e-mail/senha está desativada. O acesso é exclusivo via Cloudflare Access.";

export function isLocalAuthEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  const raw = env.AUTH_LOCAL_ENABLED?.trim().toLowerCase();
  if (raw === "false" || raw === "0") return false;
  if (raw === "true" || raw === "1") return true;
  if (env.NODE_ENV === "test" || Boolean(env.VITEST)) return true;
  return false;
}
