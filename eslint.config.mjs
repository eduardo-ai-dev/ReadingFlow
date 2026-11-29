import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import { readingFlowThemePlugin } from "./scripts/eslint-no-hardcoded-colors.mjs";

const eslintConfig = [
  ...nextVitals,
  ...nextTs,
  {
    // Guarda global contra regressão (A-15): bloqueia cores literais em toda a UI (`src/app/**` e `src/components/**`).
    // Exceções estritamente fora do escopo de temas: capas/lombadas físicas, ilustrações 3D/SVG de sala,
    // overlays sobre fotografia escura da landing, metadata PWA e fallback raiz sem CSS.
    files: ["src/app/**/*.{ts,tsx}", "src/components/**/*.{ts,tsx}"],
    ignores: [
      "src/components/BookCover.tsx",
      "src/components/Book3D.tsx",
      "src/components/ShelfRoomObjects.tsx",
      "src/components/ShelfDecorObject.tsx",
      "src/components/SpotlightOverlay.tsx",
      "src/components/HeroRotator.tsx",
      "src/components/LandingHeroClient.tsx",
      "src/components/InteractiveLibraryHero.tsx",
      "src/components/BookShowcaseModal.tsx",
      "src/app/manifest.ts",
      "src/app/global-error.tsx",
    ],
    plugins: {
      readingflow: readingFlowThemePlugin,
    },
    rules: {
      "readingflow/no-hardcoded-colors": "error",
    },
  },
  {
    // Isolamento de dados: impede acesso direto ao binding D1 fora da camada de repositório (`src/server/db/`).
    files: [
      "src/app/**/*.{ts,tsx}",
      "src/features/**/*.{ts,tsx}",
      "src/components/**/*.{ts,tsx}",
    ],
    ignores: ["src/app/api/internal/loadtest/route.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@/server/db/connection",
              message:
                "Acesse o Cloudflare D1 exclusivamente pela camada de repositório escopado em src/server/db/.",
            },
          ],
        },
      ],
    },
  },
  {
    ignores: [
      ".next/**",
      ".open-next/**",
      ".wrangler/**",
      "out/**",
      "build/**",
      "coverage/**",
      "playwright-report/**",
      "test-results/**",
      ".agents/**",
      ".docs/**",
      "next-env.d.ts",
    ],
  },
];

export default eslintConfig;
