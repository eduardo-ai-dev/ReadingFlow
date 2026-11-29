import { redirect } from "next/navigation";
import { getCurrentProfile } from "@/features/auth/queries";
import { isLocalAuthEnabled } from "@/lib/auth-mode";
import { DEMO_USER_ID } from "@/server/store/memory-repository";
import { AccessOnlyAuthNotice } from "@/components/AccessOnlyAuthNotice";
import SignUpClient from "./SignUpClient";

export const dynamic = "force-dynamic";

export default async function SignUpPage() {
  const profile = await getCurrentProfile();
  if (profile && profile.id !== DEMO_USER_ID) {
    redirect("/painel");
  }
  if (!isLocalAuthEnabled()) {
    return <AccessOnlyAuthNotice />;
  }
  return <SignUpClient />;
}
