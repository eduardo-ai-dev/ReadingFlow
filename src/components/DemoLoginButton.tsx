"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { BookOpen, Loader2 } from "lucide-react";
import { signInDemoAction } from "@/features/auth/actions";

export function DemoLoginButton({
  label = "Explorar Biblioteca Demonstrativa",
  loadingLabel = "Abrindo acervo demo...",
  variant = "secondary",
  redirectTo = "/painel",
  showIcon = true,
  disabled = false,
  onBeforeStart,
  onError,
  className = "",
}: {
  label?: string;
  loadingLabel?: string;
  variant?: "primary" | "secondary" | "room";
  redirectTo?: string;
  showIcon?: boolean;
  disabled?: boolean;
  onBeforeStart?: () => void;
  onError?: (message: string) => void;
  className?: string;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const isBusy = isPending || isSubmitting;

  const baseStyles =
    variant === "primary"
      ? "border border-[var(--rf-border-accent-soft)] bg-[var(--rf-accent-secondary)] text-[var(--rf-accent-on-secondary)] shadow-[var(--rf-shadow-md)] hover:bg-[var(--rf-accent-secondary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--rf-focus-ring-color)] focus-visible:ring-offset-2"
      : variant === "room"
        ? "border border-[var(--rf-border-default)] bg-[var(--rf-surface-contrast-elevated)] text-[var(--rf-text-on-contrast)] hover:bg-[var(--rf-surface-contrast-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--rf-focus-ring-color)]"
        : "border border-[var(--rf-border-default)] bg-[var(--rf-surface-canvas)] text-[var(--rf-text-primary)] hover:border-[var(--rf-border-accent)] hover:bg-[var(--rf-surface-subtle)] hover:text-[var(--rf-text-heading)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--rf-focus-ring-color)] focus-visible:ring-offset-2";

  return (
    <>
      <button
        type="button"
        formNoValidate
        disabled={isBusy || disabled}
        aria-busy={isBusy}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (isBusy || disabled) return;
          setIsSubmitting(true);
          setInlineError(null);
          onBeforeStart?.();
          startTransition(async () => {
            try {
              const res = await signInDemoAction();
              if (!res.ok) {
                const msg =
                  res.error ||
                  "Não foi possível abrir a biblioteca demonstrativa agora.";
                if (onError) {
                  onError(msg);
                } else {
                  setInlineError(msg);
                }
                return;
              }
              const target = redirectTo || res.redirectTo || "/painel";
              router.push(target);
              router.refresh();
            } catch {
              const msg =
                "Não foi possível abrir a biblioteca demonstrativa agora. Tente novamente em instantes.";
              if (onError) {
                onError(msg);
              } else {
                setInlineError(msg);
              }
            } finally {
              setIsSubmitting(false);
            }
          });
        }}
        className={`inline-flex h-11 min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-[8px] px-5 font-sans text-sm font-semibold tracking-[0.01em] transition-all duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:-translate-y-[1px] hover:shadow-[var(--rf-shadow-md)] active:translate-y-0 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-65 ${baseStyles} ${className}`}
      >
        {isBusy ? (
          <>
            <Loader2
              className="h-4 w-4 shrink-0 animate-spin text-[var(--rf-text-accent-secondary)]"
              aria-hidden="true"
            />
            <span>{loadingLabel}</span>
          </>
        ) : (
          <>
            {showIcon ? (
              <BookOpen
                className={`h-4 w-4 shrink-0 ${
                  variant === "primary"
                    ? "text-[var(--rf-accent-primary-hover)]"
                    : "text-[var(--rf-text-accent-secondary)]"
                }`}
                aria-hidden="true"
              />
            ) : null}
            <span>{label}</span>
          </>
        )}
      </button>
      {inlineError ? (
        <p
          role="alert"
          className="mt-2 text-center font-sans text-xs font-medium text-[var(--rf-status-error)]"
        >
          {inlineError}
        </p>
      ) : null}
    </>
  );
}
