import { expect, test } from "@playwright/test";

const ACCESS_JWT = process.env.PLAYWRIGHT_CF_ACCESS_JWT || "";
const BASE_URL = process.env.PLAYWRIGHT_BASE_URL || "http://127.0.0.1:8787";

test.describe("Cloudflare Workers Preview + Access RS256 Smoke (A-22)", () => {
  test("bloqueia rota privada sem JWT do Cloudflare Access e garante 404 em rotas internas", async ({
    request,
  }) => {
    const healthRes = await request.get(`${BASE_URL}/api/health`);
    expect([200, 401, 403]).toContain(healthRes.status());

    // Sem cookie/header CF_Authorization em /painel deve ser barrado (401/403)
    const unauthPainel = await request.get(`${BASE_URL}/painel`, {
      maxRedirects: 0,
    });
    expect([401, 403]).toContain(unauthPainel.status());

    // Mesmo com JWT válido, /dev/themes e /api/internal/loadtest retornam 404
    if (ACCESS_JWT) {
      const headers = { "cf-access-jwt-assertion": ACCESS_JWT };
      const devThemes = await request.get(`${BASE_URL}/dev/themes`, {
        headers,
      });
      expect(devThemes.status()).toBe(404);

      const loadtestRoute = await request.get(
        `${BASE_URL}/api/internal/loadtest`,
        { headers }
      );
      expect(loadtestRoute.status()).toBe(404);
    }
  });

  test("permite navegar em /, /painel, /estante-3d, /leitura/foco e /faq com JWT RS256 válido", async ({
    context,
    page,
  }) => {
    test.skip(
      !ACCESS_JWT,
      "Requer PLAYWRIGHT_CF_ACCESS_JWT (executado via scripts/run-preview-e2e.mjs)."
    );

    await context.addCookies([
      {
        name: "CF_Authorization",
        value: ACCESS_JWT,
        url: BASE_URL,
      },
    ]);

    await page.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
    await expect(page.locator("h1").first()).toBeVisible();

    await page.goto(`${BASE_URL}/painel`, { waitUntil: "networkidle" });
    await expect(page.locator("main h1").first()).toBeVisible();

    await page.goto(`${BASE_URL}/estante-3d`, { waitUntil: "networkidle" });
    await expect(page.locator("main h1").first()).toBeVisible();

    await page.goto(`${BASE_URL}/leitura/foco`, { waitUntil: "networkidle" });
    await expect(page.locator("h1").first()).toBeVisible();

    await page.goto(`${BASE_URL}/faq`, { waitUntil: "networkidle" });
    await expect(page.locator("h1").first()).toBeVisible();
  });
});
