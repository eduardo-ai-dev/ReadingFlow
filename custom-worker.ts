/**
 * readingflow · Entrypoint customizado do Cloudflare Worker (OpenNext + Cloudflare Access)
 *
 * Mantém o bundle abaixo de 3 MiB gzip ao evitar `src/proxy.ts` (Next.js Node middleware)
 * e aplica validação criptográfica RS256 do Cloudflare Access + bloqueio de rotas internas
 * em todas as requisições do Worker (fail-closed em produção).
 */

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore `.open-next/worker.js` é gerado por `opennextjs-cloudflare build` antes do bundle do Wrangler.
import openNextWorker, {
  BucketCachePurge,
  DOQueueHandler,
  DOShardedTagCache,
} from "./.open-next/worker.js";
import { handleWorkerRequestWithAccessGuard } from "./src/server/security/cloudflare-access-guard";
import { createWorkerAccessD1Handler } from "./src/server/security/cloudflare-access-d1";

export { BucketCachePurge, DOQueueHandler, DOShardedTagCache };

const onAuthenticatedEmail = createWorkerAccessD1Handler();

const worker = {
  async fetch(
    request: Request,
    env: Record<string, unknown>,
    ctx: unknown
  ): Promise<Response> {
    return handleWorkerRequestWithAccessGuard(
      request,
      (req) => openNextWorker.fetch(req, env, ctx),
      { workerEnv: env, onAuthenticatedEmail }
    );
  },
};

export default worker;
