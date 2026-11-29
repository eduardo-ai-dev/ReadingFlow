import { redirect } from "next/navigation";
import { requireAuthenticatedRequestContext } from "@/server/db/request-context";

export const dynamic = "force-dynamic";

export default async function OnboardingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const ctx = await requireAuthenticatedRequestContext();
  if (ctx.isDemo) {
    redirect("/painel");
  }
  return <>{children}</>;
}
