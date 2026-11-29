import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

describe("next.config.ts — cabeçalhos globais de segurança (HSTS e X-Robots-Tag)", () => {
  it("aplica Strict-Transport-Security e X-Robots-Tag globalmente em /:path*", async () => {
    const headerRules = await nextConfig.headers?.();
    expect(headerRules).toBeDefined();

    const globalRule = headerRules?.find((r) => r.source === "/:path*");
    expect(globalRule).toBeDefined();

    const byKey = new Map(
      (globalRule?.headers ?? []).map((h) => [h.key, h.value])
    );
    expect(byKey.get("Strict-Transport-Security")).toBe(
      "max-age=31536000; includeSubDomains"
    );
    expect(byKey.get("X-Robots-Tag")).toBe("noindex, nofollow");
    expect(byKey.get("X-Content-Type-Options")).toBe("nosniff");
    expect(byKey.get("X-Frame-Options")).toBe("DENY");
  });
});
