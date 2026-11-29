import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import {
  Playfair_Display,
  Hanken_Grotesk,
  JetBrains_Mono,
} from "next/font/google";
import "@/styles/globals.css";
import { getCurrentProfile } from "@/features/auth/queries";
import { CustomCursor } from "@/components/CustomCursor";
import { ThemeProvider } from "@/components/ThemeProvider";
import {
  DENSITY_COOKIE_NAME,
  FX_COOKIE_NAME,
  MOTION_COOKIE_NAME,
  THEME_COOKIE_NAME,
  normalizeDensityPreference,
  normalizeFxPreference,
  normalizeMotionPreference,
  normalizeThemePreference,
  resolveThemeId,
} from "@/lib/themes/themes.config";
import { buildThemeInitScript } from "@/lib/themes/theme-init-script";
import { normalizeAppUrl } from "@/lib/env";

const hanken = Hanken_Grotesk({
  subsets: ["latin"],
  variable: "--font-sans",
  weight: ["400", "500", "600", "700"],
  display: "swap",
});

const playfair = Playfair_Display({
  subsets: ["latin"],
  variable: "--font-serif",
  weight: ["400", "500", "600", "700"],
  style: ["normal", "italic"],
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
  weight: ["400", "500", "600", "700"],
  display: "swap",
});

export const viewport: Viewport = {
  themeColor: [
    /* theme-exempt: meta theme-color exige cor literal para a barra nativa do navegador */
    { media: "(prefers-color-scheme: light)", color: "#C8A46E" },
    /* theme-exempt: meta theme-color exige cor literal para a barra nativa do navegador */
    { media: "(prefers-color-scheme: dark)", color: "#141514" },
  ],
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

const canonicalAppUrl = normalizeAppUrl(process.env.NEXT_PUBLIC_APP_URL);

export const metadata: Metadata = {
  ...(canonicalAppUrl ? { metadataBase: new URL(canonicalAppUrl) } : {}),
  title: {
    default: "ReadingFlow — Biblioteca pessoal digital",
    template: "%s · ReadingFlow",
  },
  description:
    "Biblioteca pessoal digital elegante e privada para livros físicos, e-books e audiobooks. Catalogação rápida por ISBN, leitura independente da posse e portabilidade total.",
  keywords: [
    "biblioteca pessoal",
    "gerenciador de livros",
    "estante virtual 3D",
    "leituras",
    "audiobooks",
    "e-books",
    "portabilidade",
  ],
  authors: [{ name: "ReadingFlow" }],
  creator: "ReadingFlow",
  publisher: "ReadingFlow",
  robots: {
    index: false,
    follow: false,
    googleBot: {
      index: false,
      follow: false,
    },
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "ReadingFlow",
  },
  openGraph: {
    type: "website",
    locale: "pt_BR",
    ...(canonicalAppUrl ? { url: canonicalAppUrl } : {}),
    siteName: "ReadingFlow",
    title: "ReadingFlow — Biblioteca pessoal digital",
    description:
      "Biblioteca pessoal digital elegante e privada para livros físicos, e-books e audiobooks.",
  },
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [profile, cookieStore] = await Promise.all([
    getCurrentProfile(),
    cookies(),
  ]);

  // Prioridade: para usuário autenticado, o perfil salvo na conta prevalece (evita vazamento de cookie entre contas e garante sincronização entre dispositivos);
  // para visitantes, usa os cookies locais ou padrão.
  const isAuthenticated = Boolean(profile);
  const themePref = normalizeThemePreference(
    isAuthenticated
      ? (profile?.theme ?? cookieStore.get(THEME_COOKIE_NAME)?.value)
      : cookieStore.get(THEME_COOKIE_NAME)?.value
  );
  const densityPref = normalizeDensityPreference(
    isAuthenticated
      ? (profile?.density ?? cookieStore.get(DENSITY_COOKIE_NAME)?.value)
      : cookieStore.get(DENSITY_COOKIE_NAME)?.value
  );
  const motionPref = normalizeMotionPreference(
    isAuthenticated
      ? (profile?.motion ?? cookieStore.get(MOTION_COOKIE_NAME)?.value)
      : cookieStore.get(MOTION_COOKIE_NAME)?.value
  );
  const fxPref = normalizeFxPreference(
    isAuthenticated
      ? (profile?.fx ?? cookieStore.get(FX_COOKIE_NAME)?.value)
      : cookieStore.get(FX_COOKIE_NAME)?.value
  );
  const initialResolvedTheme = resolveThemeId(themePref, false);
  const initScript = buildThemeInitScript();

  return (
    <html
      lang="pt-BR"
      data-theme={initialResolvedTheme}
      data-theme-pref={themePref}
      data-density={densityPref}
      data-motion={motionPref}
      data-fx={fxPref}
      className={`${hanken.variable} ${playfair.variable} ${jetbrainsMono.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script
          id="rf-theme-init"
          dangerouslySetInnerHTML={{ __html: initScript }}
        />
      </head>
      <body
        className="rf-desk-surface antialiased selection:bg-[var(--rf-accent-primary-subtle)] selection:text-[var(--rf-text-primary)]"
        suppressHydrationWarning
      >
        <CustomCursor />
        <ThemeProvider
          initialTheme={themePref}
          initialDensity={densityPref}
          initialMotion={motionPref}
          initialFx={fxPref}
          isAuthenticated={isAuthenticated}
        >
          {children}
        </ThemeProvider>
      </body>
    </html>
  );
}
