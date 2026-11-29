import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentProfile, getUndoBannerInfo } from "@/features/auth/queries";
import { DEMO_USER_ID } from "@/server/store/memory-repository";
import { isCloudflareAccessEnforced } from "@/server/security/cloudflare-access";
import { AppShell } from "@/components/AppShell";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default async function AuthenticatedAppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const profile = await getCurrentProfile();
  if (!profile) {
    if (isCloudflareAccessEnforced(process.env)) {
      return (
        <main className="grid min-h-dvh place-items-center bg-[var(--rf-surface-canvas)] p-6 text-[var(--rf-text-primary)]">
          <div className="w-full max-w-md rounded-[12px] border border-[var(--rf-border-subtle)] bg-[var(--rf-surface-card)] p-6 shadow-sm">
            <h1 className="font-serif text-xl font-semibold text-[var(--rf-text-heading)]">
              Acesso restrito
            </h1>
            <p className="mt-2 font-sans text-sm text-[var(--rf-text-secondary)]">
              Esta biblioteca é privada para convidados autorizados pelo
              Cloudflare Access. Se o seu e-mail acabou de ser liberado, tente
              recarregar a página ou fazer login novamente.
            </p>
          </div>
        </main>
      );
    }
    redirect("/entrar");
  }
  const isDemo = profile.id === DEMO_USER_ID;
  if (!isDemo && !profile.onboardingCompleted) {
    redirect("/onboarding");
  }

  const undoInfo = isDemo ? null : await getUndoBannerInfo();

  return (
    <AppShell profile={profile} undoInfo={undoInfo} isDemo={isDemo}>
      {children}
    </AppShell>
  );
}
