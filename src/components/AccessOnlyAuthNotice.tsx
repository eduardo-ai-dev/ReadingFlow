import Link from "next/link";
import { ExLibrisEmblem } from "@/components/ExLibrisEmblem";

export function AccessOnlyAuthNotice() {
  return (
    <div className="rf-stagger-1 rounded-[14px] border border-[var(--rf-border-default)] bg-[var(--rf-surface-card)] p-6 text-[var(--rf-text-primary)] shadow-[var(--rf-shadow-md)] sm:p-8">
      <header>
        <ExLibrisEmblem />
        <h1 className="font-serif text-2xl font-semibold text-balance text-[var(--rf-text-heading)]">
          Acesso exclusivo para convidados
        </h1>
        <p className="mt-2 font-sans text-sm leading-relaxed text-[var(--rf-text-secondary)]">
          O login com senha e o cadastro público estão desativados. A entrada na
          biblioteca é feita exclusivamente pelo Cloudflare Access com código
          único enviado ao seu e-mail autorizado.
        </p>
      </header>

      <div className="mt-6 flex flex-col gap-3">
        <Link
          href="/painel"
          className="inline-flex h-11 w-full items-center justify-center rounded-[8px] bg-[var(--rf-accent-primary)] px-4 font-sans text-sm font-semibold text-[var(--rf-accent-on-primary)] transition-colors hover:bg-[var(--rf-accent-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--rf-focus-ring-color)] focus-visible:ring-offset-2"
        >
          Abrir minha biblioteca
        </Link>
        <p className="text-center font-sans text-xs text-[var(--rf-text-tertiary)]">
          Se você ainda não tem convite, peça ao administrador para liberar seu
          e-mail.
        </p>
      </div>
    </div>
  );
}
