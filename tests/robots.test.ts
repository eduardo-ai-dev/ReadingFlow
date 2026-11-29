import { describe, expect, it } from "vitest";
import robots from "@/app/robots";

describe("src/app/robots.ts — bloqueio total de indexação para ambiente privado", () => {
  it("retorna Disallow: / para userAgent '*' e não expõe sitemap", () => {
    const result = robots();

    expect(result.rules).toEqual({
      userAgent: "*",
      disallow: "/",
    });
    expect(result.sitemap).toBeUndefined();
  });
});
