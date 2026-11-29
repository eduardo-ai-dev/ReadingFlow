#!/usr/bin/env node
/**
 * Telemetria real do Cloudflare Worker e D1 (`scripts/cf-worker-metrics.mjs`):
 * - Consulta a Cloudflare GraphQL Analytics API (`workersInvocationsAdaptive` e `d1AnalyticsAdaptive`)
 * - Exige `CLOUDFLARE_API_TOKEN` e `CLOUDFLARE_ACCOUNT_ID` via ambiente (nunca hardcoded)
 * - Imprime tabela com requisições, CPU p50/p95/p99 (ms) vs orçamento Free (10 ms),
 *   erros por outcome (`exceededCpu` -> 1102, `exception` -> 1101, `clientDisconnected`) e D1 rowsRead/rowsWritten
 * - Modo `--check`: retorna exit code != 0 se `cpuTimeP95 > 8 ms` ou houver erros `1101`/`1102`.
 */

const GRAPHQL_ENDPOINT = "https://api.cloudflare.com/client/v4/graphql";
const DEFAULT_SCRIPT_NAME = "readingflow";
const DEFAULT_D1_ID = "a0bd375a-0eb3-4e37-9d95-28866689411e";
const CPU_P95_GATE_MS = 8.0;

function parseArgs(argv) {
  const args = {
    hours: 24,
    script: DEFAULT_SCRIPT_NAME,
    dbId: DEFAULT_D1_ID,
    check: false,
    selfTest: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--hours" && argv[i + 1]) {
      args.hours = Math.max(1, Math.min(168, Number(argv[++i]) || 24));
    } else if (token === "--days" && argv[i + 1]) {
      args.hours = Math.max(1, Math.min(7, Number(argv[++i]) || 1)) * 24;
    } else if (token === "--script" && argv[i + 1]) {
      args.script = argv[++i];
    } else if (token === "--db-id" && argv[i + 1]) {
      args.dbId = argv[++i];
    } else if (token === "--check") {
      args.check = true;
    } else if (token === "--self-test") {
      args.selfTest = true;
    }
  }
  return args;
}

export function buildAnalyticsQuery() {
  return `
    query ReadingFlowWorkerAndD1Metrics(
      $accountTag: string!,
      $scriptName: string!,
      $dbId: string!,
      $since: Time!,
      $until: Time!
    ) {
      viewer {
        accounts(filter: { accountTag: $accountTag }) {
          workersInvocationsAdaptive(
            limit: 100
            filter: {
              scriptName: $scriptName
              datetime_geq: $since
              datetime_leq: $until
            }
          ) {
            dimensions {
              status
            }
            sum {
              requests
              errors
            }
            quantiles {
              cpuTimeP50
              cpuTimeP95
              cpuTimeP99
            }
          }
          d1AnalyticsAdaptiveGroups(
            limit: 20
            filter: {
              databaseId: $dbId
              datetime_geq: $since
              datetime_leq: $until
            }
          ) {
            sum {
              readQueries
              writeQueries
              rowsRead
              rowsWritten
            }
          }
        }
      }
    }
  `.trim();
}

export function summarizeMetrics(accountData) {
  const workerGroups = accountData?.workersInvocationsAdaptive || [];
  const d1Groups = accountData?.d1AnalyticsAdaptiveGroups || [];

  let totalRequests = 0;
  let totalErrors = 0;
  let error1101 = 0;
  let error1102 = 0;
  let clientDisconnected = 0;
  let maxP50Us = 0;
  let maxP95Us = 0;
  let maxP99Us = 0;

  for (const g of workerGroups) {
    const reqs = Number(g?.sum?.requests || 0);
    const errs = Number(g?.sum?.errors || 0);
    const status = String(g?.dimensions?.status || "unknown");
    totalRequests += reqs;
    totalErrors += errs;
    if (status === "exceededCpu") error1102 += reqs || errs;
    else if (status === "exception") error1101 += reqs || errs;
    else if (status === "clientDisconnected") clientDisconnected += reqs;

    maxP50Us = Math.max(maxP50Us, Number(g?.quantiles?.cpuTimeP50 || 0));
    maxP95Us = Math.max(maxP95Us, Number(g?.quantiles?.cpuTimeP95 || 0));
    maxP99Us = Math.max(maxP99Us, Number(g?.quantiles?.cpuTimeP99 || 0));
  }

  let d1ReadQueries = 0;
  let d1WriteQueries = 0;
  let d1RowsRead = 0;
  let d1RowsWritten = 0;
  for (const d of d1Groups) {
    d1ReadQueries += Number(d?.sum?.readQueries || 0);
    d1WriteQueries += Number(d?.sum?.writeQueries || 0);
    d1RowsRead += Number(d?.sum?.rowsRead || 0);
    d1RowsWritten += Number(d?.sum?.rowsWritten || 0);
  }

  return {
    totalRequests,
    totalErrors,
    error1101,
    error1102,
    clientDisconnected,
    cpuP50Ms: Number((maxP50Us / 1000).toFixed(3)),
    cpuP95Ms: Number((maxP95Us / 1000).toFixed(3)),
    cpuP99Ms: Number((maxP99Us / 1000).toFixed(3)),
    d1ReadQueries,
    d1WriteQueries,
    d1RowsRead,
    d1RowsWritten,
  };
}

function printSummary(summary, args) {
  console.log(
    `\n=== Cloudflare Metrics (${args.script} · janela ${args.hours}h) ===`
  );
  console.table([
    {
      Requests: summary.totalRequests,
      Errors: summary.totalErrors,
      "Err_1101 (exception)": summary.error1101,
      "Err_1102 (exceededCpu)": summary.error1102,
      ClientDisconnected: summary.clientDisconnected,
      "CPU p50 (ms)": summary.cpuP50Ms,
      "CPU p95 (ms)": summary.cpuP95Ms,
      "CPU p99 (ms)": summary.cpuP99Ms,
      "Teto Free (ms)": 10,
    },
  ]);
  console.table([
    {
      "D1 Read Queries": summary.d1ReadQueries,
      "D1 Write Queries": summary.d1WriteQueries,
      "D1 Rows Read": summary.d1RowsRead,
      "D1 Rows Written": summary.d1RowsWritten,
    },
  ]);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.selfTest) {
    const query = buildAnalyticsQuery();
    if (
      !query.includes("workersInvocationsAdaptive") ||
      !query.includes("d1AnalyticsAdaptiveGroups")
    ) {
      throw new Error("Query GraphQL inválida no self-test.");
    }
    const sample = summarizeMetrics({
      workersInvocationsAdaptive: [
        {
          dimensions: { status: "success" },
          sum: { requests: 1200, errors: 0 },
          quantiles: { cpuTimeP50: 1800, cpuTimeP95: 4200, cpuTimeP99: 6500 },
        },
      ],
      d1AnalyticsAdaptiveGroups: [
        {
          sum: {
            readQueries: 3100,
            writeQueries: 140,
            rowsRead: 18500,
            rowsWritten: 420,
          },
        },
      ],
    });
    printSummary(sample, args);
    console.log("[OK] cf-worker-metrics self-test aprovado.");
    return;
  }

  const token = process.env.CLOUDFLARE_API_TOKEN?.trim();
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  if (!token || !accountId) {
    console.error(
      "[cf-worker-metrics] Defina CLOUDFLARE_API_TOKEN e CLOUDFLARE_ACCOUNT_ID no ambiente."
    );
    process.exit(1);
  }

  const until = new Date();
  const since = new Date(until.getTime() - args.hours * 3600 * 1000);
  const res = await fetch(GRAPHQL_ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      query: buildAnalyticsQuery(),
      variables: {
        accountTag: accountId,
        scriptName: args.script,
        dbId: args.dbId,
        since: since.toISOString(),
        until: until.toISOString(),
      },
    }),
  });

  if (!res.ok) {
    throw new Error(`Cloudflare GraphQL HTTP ${res.status}`);
  }
  const body = await res.json();
  if (Array.isArray(body.errors) && body.errors.length > 0) {
    throw new Error(
      `Cloudflare GraphQL errors: ${JSON.stringify(body.errors)}`
    );
  }

  const accountData = body?.data?.viewer?.accounts?.[0];
  const summary = summarizeMetrics(accountData);
  printSummary(summary, args);

  if (args.check) {
    const violations = [];
    if (summary.cpuP95Ms > CPU_P95_GATE_MS) {
      violations.push(
        `CPU p95 (${summary.cpuP95Ms} ms) > limite de alerta (${CPU_P95_GATE_MS} ms)`
      );
    }
    if (summary.error1101 > 0 || summary.error1102 > 0) {
      violations.push(
        `Erros críticos detectados (1101=${summary.error1101}, 1102=${summary.error1102})`
      );
    }
    if (violations.length > 0) {
      console.error(`[FALHA] ${violations.join(" | ")}`);
      process.exit(1);
    }
    console.log("[OK] Métricas dentro do orçamento do plano Free.");
  }
}

main().catch((err) => {
  console.error(
    `[cf-worker-metrics] Erro: ${err instanceof Error ? err.message : String(err)}`
  );
  process.exit(1);
});
