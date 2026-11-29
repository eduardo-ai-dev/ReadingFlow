import { describe, expect, it } from "vitest";
import {
  buildAuthHrefWithNext,
  resolveSafeRedirectTarget,
} from "@/features/auth/rules";

describe("Redirecionamento pós-login (?next=) — preservação de origem e proteção contra Open Redirect", () => {
  it("preserva caminhos internos relativos válidos com query strings e âncoras", () => {
    expect(resolveSafeRedirectTarget("/")).toBe("/");
    expect(resolveSafeRedirectTarget("/estante-3d")).toBe("/estante-3d");
    expect(resolveSafeRedirectTarget("/estantes?tipo=digital&q=clarice")).toBe(
      "/estantes?tipo=digital&q=clarice"
    );
    expect(
      resolveSafeRedirectTarget("/livros/work-123?tab=notas#avaliacao")
    ).toBe("/livros/work-123?tab=notas#avaliacao");
  });

  it("rejeita URLs externas, protocol-relative, barra invertida, protocolos e credenciais embutidas", () => {
    expect(resolveSafeRedirectTarget("https://evil.example/phish")).toBe(
      "/painel"
    );
    expect(resolveSafeRedirectTarget("http://evil.example/phish")).toBe(
      "/painel"
    );
    expect(resolveSafeRedirectTarget("//evil.example/phish")).toBe("/painel");
    expect(resolveSafeRedirectTarget("///evil.example/phish")).toBe("/painel");
    expect(resolveSafeRedirectTarget("/\\evil.example")).toBe("/painel");
    expect(resolveSafeRedirectTarget("/estantes\\evil")).toBe("/painel");
    expect(resolveSafeRedirectTarget("/%5cevil.example")).toBe("/painel");
    expect(resolveSafeRedirectTarget("javascript:alert(1)")).toBe("/painel");
    expect(resolveSafeRedirectTarget("/javascript:alert(1)")).toBe("/painel");
    expect(resolveSafeRedirectTarget("data:text/html,<script>1</script>")).toBe(
      "/painel"
    );
    expect(resolveSafeRedirectTarget("/https://evil.example")).toBe("/painel");
    expect(resolveSafeRedirectTarget("estantes")).toBe("/painel");
  });

  it("rejeita caracteres de controle, quebras de linha e loops de autenticação", () => {
    expect(resolveSafeRedirectTarget("/estantes\r\nSet-Cookie: a=1")).toBe(
      "/painel"
    );
    expect(resolveSafeRedirectTarget("\n/estantes")).toBe("/painel");
    expect(resolveSafeRedirectTarget("/estantes\t/foo")).toBe("/painel");
    expect(resolveSafeRedirectTarget("/estantes\u0000")).toBe("/painel");
    expect(resolveSafeRedirectTarget("/estantes\u001f")).toBe("/painel");
    expect(resolveSafeRedirectTarget("/estantes\u007f")).toBe("/painel");
    expect(resolveSafeRedirectTarget("/estantes%0d%0aLocation:evil")).toBe(
      "/painel"
    );
    expect(resolveSafeRedirectTarget("/entrar?next=/painel")).toBe("/painel");
    expect(resolveSafeRedirectTarget("/criar-conta")).toBe("/painel");
    expect(resolveSafeRedirectTarget("/recuperar-senha")).toBe("/painel");
    expect(resolveSafeRedirectTarget(null)).toBe("/painel");
    expect(resolveSafeRedirectTarget(undefined)).toBe("/painel");
    expect(resolveSafeRedirectTarget("")).toBe("/painel");
  });

  it("propaga ?next= em buildAuthHrefWithNext apenas para destinos internos seguros", () => {
    expect(buildAuthHrefWithNext("/entrar", "/estantes?tipo=fisico")).toBe(
      "/entrar?next=%2Festantes%3Ftipo%3Dfisico"
    );
    expect(buildAuthHrefWithNext("/criar-conta", "/estante-3d")).toBe(
      "/criar-conta?next=%2Festante-3d"
    );
    expect(buildAuthHrefWithNext("/entrar", "https://evil.example/phish")).toBe(
      "/entrar"
    );
    expect(buildAuthHrefWithNext("/entrar", "//evil.example")).toBe("/entrar");
    expect(buildAuthHrefWithNext("/entrar", "/entrar")).toBe("/entrar");
    expect(buildAuthHrefWithNext("/entrar", null)).toBe("/entrar");
  });
});
