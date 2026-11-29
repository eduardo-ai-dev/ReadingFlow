"use client";

import Link from "next/link";
import { Suspense, useState, useTransition } from "react";
import { useSearchParams } from "next/navigation";
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Mail,
} from "lucide-react";
import {
  requestPasswordResetAction,
  resetPasswordAction,
} from "@/features/auth/actions";
import {
  buildAuthHrefWithNext,
  evaluatePasswordStrength,
} from "@/features/auth/rules";
import { ExLibrisEmblem } from "@/components/ExLibrisEmblem";
import { PasswordStrengthIndicator } from "@/components/PasswordStrengthIndicator";

function RecoverPasswordPageContent() {
  const searchParams = useSearchParams();
  const signInHref = buildAuthHrefWithNext("/entrar", searchParams.get("next"));
  const [step, setStep] = useState<"request" | "confirm" | "done">("request");
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [requestNotice, setRequestNotice] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  return (
    <div className="rf-stagger-1 rounded-[14px] border border-[var(--rf-border-subtle)] bg-[var(--rf-surface-elevated)] p-6 text-[var(--rf-text-heading)] shadow-[var(--rf-shadow-lg)] sm:p-8">
      <ExLibrisEmblem />

      <h1 className="font-serif text-2xl font-semibold text-[var(--rf-text-heading)]">
        Recuperar senha
      </h1>
      <p className="mt-1 text-sm text-[var(--rf-text-primary)]">
        {step === "request"
          ? "Informe seu e-mail cadastrado para receber um código único de verificação."
          : step === "confirm"
            ? "Informe o código de verificação recebido e defina uma nova senha segura."
            : "Sua senha foi atualizada com segurança."}
      </p>

      {step === "done" ? (
        <div
          role="status"
          className="mt-5 flex items-start gap-2.5 rounded-[10px] border border-[var(--rf-status-success)] bg-[var(--rf-status-success-bg)] p-4 font-sans text-sm text-[var(--rf-text-heading)]"
        >
          <CheckCircle2
            className="mt-0.5 h-4 w-4 shrink-0 text-[var(--rf-status-success)]"
            aria-hidden="true"
          />
          <span>
            Senha redefinida com sucesso. Todas as sessões anteriores foram
            encerradas — faça login novamente com sua nova senha.
          </span>
        </div>
      ) : step === "request" ? (
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            setEmailError(null);
            setFormError(null);

            const cleanEmail = email.trim();
            if (
              !cleanEmail ||
              !cleanEmail.includes("@") ||
              !cleanEmail.includes(".")
            ) {
              setEmailError("Informe um endereço de e-mail válido.");
              return;
            }

            startTransition(async () => {
              try {
                const res = await requestPasswordResetAction({
                  email: cleanEmail,
                });
                if (!res.ok) {
                  setFormError(res.error);
                  return;
                }
                setRequestNotice(res.message);
                setStep("confirm");
              } catch {
                setFormError(
                  "Não foi possível solicitar a recuperação agora. Tente novamente."
                );
              }
            });
          }}
          className="mt-5 space-y-2.5"
        >
          <div>
            <label
              htmlFor="recover-email"
              className="block font-sans text-sm font-medium text-[var(--rf-text-heading)]"
            >
              E-mail cadastrado
            </label>
            <div className="rf-input-group group relative mt-1.5">
              <Mail
                className="rf-input-icon pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--rf-text-primary)] transition-colors duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-focus-within:text-[var(--rf-text-accent-secondary)]"
                aria-hidden="true"
              />
              <input
                id="recover-email"
                type="email"
                autoComplete="email"
                enterKeyHint="send"
                required
                disabled={isPending}
                aria-invalid={Boolean(emailError)}
                aria-describedby={
                  emailError ? "recover-email-error" : undefined
                }
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (emailError) setEmailError(null);
                  if (formError) setFormError(null);
                }}
                placeholder="voce@exemplo.com"
                className={`h-11 w-full rounded-[8px] border bg-[var(--rf-surface-canvas)] pl-10 pr-3.5 font-sans text-sm text-[var(--rf-text-heading)] placeholder:text-[var(--rf-text-tertiary)] transition-all duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] focus:bg-[var(--rf-surface-elevated)] focus:outline-none focus:ring-4 ${
                  emailError
                    ? "border-[var(--rf-status-error)] focus:border-[var(--rf-status-error)] focus:ring-[var(--rf-status-error)]"
                    : "border-[var(--rf-border-default)] focus:border-[var(--rf-border-accent)] focus:ring-[var(--rf-focus-ring-color)]"
                }`}
              />
            </div>
            <div className="mt-1 min-h-[18px]" aria-live="polite">
              {emailError ? (
                <p
                  id="recover-email-error"
                  role="alert"
                  className="flex items-center gap-1 font-sans text-xs font-medium text-[var(--rf-status-error)]"
                >
                  <AlertCircle
                    className="h-3.5 w-3.5 shrink-0"
                    aria-hidden="true"
                  />
                  <span>{emailError}</span>
                </p>
              ) : null}
            </div>
          </div>

          <div className="min-h-[18px]" aria-live="polite">
            {formError ? (
              <p
                role="alert"
                className="flex items-center gap-1.5 font-sans text-xs font-medium text-[var(--rf-status-error)]"
              >
                <AlertCircle
                  className="h-3.5 w-3.5 shrink-0"
                  aria-hidden="true"
                />
                <span>{formError}</span>
              </p>
            ) : null}
          </div>

          <button
            type="submit"
            disabled={isPending}
            className="inline-flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-[8px] border border-[var(--rf-border-accent-soft)] bg-[var(--rf-accent-secondary)] px-4 font-sans text-sm font-semibold tracking-[0.01em] text-[var(--rf-accent-on-secondary)] shadow-[var(--rf-shadow-md)] transition-all duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:-translate-y-[1px] hover:bg-[var(--rf-accent-secondary-hover)] hover:shadow-[var(--rf-shadow-md)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rf-focus-ring-color)] active:translate-y-0 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-65"
          >
            {isPending ? (
              <>
                <Loader2
                  className="h-4 w-4 shrink-0 animate-spin text-[var(--rf-accent-primary)]"
                  aria-hidden="true"
                />
                <span>Enviando código...</span>
              </>
            ) : (
              <span>Enviar código de verificação</span>
            )}
          </button>
        </form>
      ) : (
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            setTokenError(null);
            setPasswordError(null);
            setFormError(null);

            const cleanToken = token.trim();
            const passwordStrength = evaluatePasswordStrength(password);
            let hasFieldError = false;

            if (cleanToken.length < 16) {
              setTokenError(
                "Informe o código de verificação enviado ao seu e-mail."
              );
              hasFieldError = true;
            }
            if (!passwordStrength.isValid) {
              setPasswordError(
                "A nova senha deve ter no mínimo 12 caracteres (até 72 bytes UTF-8) e não pode ser comum."
              );
              hasFieldError = true;
            }
            if (hasFieldError) return;

            startTransition(async () => {
              try {
                const res = await resetPasswordAction({
                  email: email.trim(),
                  token: cleanToken,
                  password,
                });
                if (!res.ok) {
                  setFormError(res.error);
                  return;
                }
                setStep("done");
              } catch {
                setFormError(
                  "Não foi possível concluir a redefinição agora. Tente novamente."
                );
              }
            });
          }}
          className="mt-5 space-y-2.5"
        >
          {requestNotice ? (
            <div
              role="status"
              className="mb-3 flex items-start gap-2 rounded-[10px] border border-[var(--rf-status-success)] bg-[var(--rf-status-success-bg)] p-3 font-sans text-xs text-[var(--rf-text-heading)]"
            >
              <CheckCircle2
                className="mt-0.5 h-4 w-4 shrink-0 text-[var(--rf-status-success)]"
                aria-hidden="true"
              />
              <span>{requestNotice}</span>
            </div>
          ) : null}

          <div>
            <label
              htmlFor="recover-token"
              className="block font-sans text-sm font-medium text-[var(--rf-text-heading)]"
            >
              Código de verificação
            </label>
            <div className="rf-input-group group relative mt-1.5">
              <KeyRound
                className="rf-input-icon pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--rf-text-primary)] transition-colors duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-focus-within:text-[var(--rf-text-accent-secondary)]"
                aria-hidden="true"
              />
              <input
                id="recover-token"
                type="text"
                autoComplete="one-time-code"
                required
                disabled={isPending}
                aria-invalid={Boolean(tokenError)}
                aria-describedby={
                  tokenError ? "recover-token-error" : undefined
                }
                value={token}
                onChange={(e) => {
                  setToken(e.target.value);
                  if (tokenError) setTokenError(null);
                  if (formError) setFormError(null);
                }}
                placeholder="Cole o código recebido por e-mail"
                className={`h-11 w-full rounded-[8px] border bg-[var(--rf-surface-canvas)] pl-10 pr-3.5 font-mono text-xs text-[var(--rf-text-heading)] placeholder:font-sans placeholder:text-sm placeholder:text-[var(--rf-text-tertiary)] transition-all duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] focus:bg-[var(--rf-surface-elevated)] focus:outline-none focus:ring-4 ${
                  tokenError
                    ? "border-[var(--rf-status-error)] focus:border-[var(--rf-status-error)] focus:ring-[var(--rf-status-error)]"
                    : "border-[var(--rf-border-default)] focus:border-[var(--rf-border-accent)] focus:ring-[var(--rf-focus-ring-color)]"
                }`}
              />
            </div>
            <div className="mt-1 min-h-[18px]" aria-live="polite">
              {tokenError ? (
                <p
                  id="recover-token-error"
                  role="alert"
                  className="flex items-center gap-1 font-sans text-xs font-medium text-[var(--rf-status-error)]"
                >
                  <AlertCircle
                    className="h-3.5 w-3.5 shrink-0"
                    aria-hidden="true"
                  />
                  <span>{tokenError}</span>
                </p>
              ) : null}
            </div>
          </div>

          <div>
            <label
              htmlFor="recover-password"
              className="block font-sans text-sm font-medium text-[var(--rf-text-heading)]"
            >
              Nova senha
            </label>
            <div className="rf-input-group group relative mt-1.5">
              <input
                id="recover-password"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                required
                minLength={8}
                disabled={isPending}
                aria-invalid={Boolean(passwordError)}
                aria-describedby={
                  passwordError ? "recover-password-error" : undefined
                }
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (passwordError) setPasswordError(null);
                  if (formError) setFormError(null);
                }}
                placeholder="••••••••"
                className={`h-11 w-full rounded-[8px] border bg-[var(--rf-surface-canvas)] pl-3.5 pr-10 font-sans text-sm text-[var(--rf-text-heading)] placeholder:text-[var(--rf-text-tertiary)] transition-all duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] focus:bg-[var(--rf-surface-elevated)] focus:outline-none focus:ring-4 ${
                  passwordError
                    ? "border-[var(--rf-status-error)] focus:border-[var(--rf-status-error)] focus:ring-[var(--rf-status-error)]"
                    : "border-[var(--rf-border-default)] focus:border-[var(--rf-border-accent)] focus:ring-[var(--rf-focus-ring-color)]"
                }`}
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={
                  showPassword
                    ? "Ocultar caracteres digitados"
                    : "Mostrar caracteres digitados"
                }
                aria-pressed={showPassword}
                className="rf-icon-btn absolute right-1.5 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 cursor-pointer items-center justify-center rounded-[6px] text-[var(--rf-text-primary)] transition-colors duration-200 group-focus-within:text-[var(--rf-text-accent-secondary)] hover:bg-[var(--rf-surface-subtle)] hover:text-[var(--rf-text-heading)] focus-visible:outline-2 focus-visible:outline-[var(--rf-focus-ring-color)]"
              >
                {showPassword ? (
                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Eye className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            </div>

            <PasswordStrengthIndicator password={password} />

            <div className="mt-1 min-h-[18px]" aria-live="polite">
              {passwordError ? (
                <p
                  id="recover-password-error"
                  role="alert"
                  className="flex items-center gap-1 font-sans text-xs font-medium text-[var(--rf-status-error)]"
                >
                  <AlertCircle
                    className="h-3.5 w-3.5 shrink-0"
                    aria-hidden="true"
                  />
                  <span>{passwordError}</span>
                </p>
              ) : null}
            </div>
          </div>

          <div className="min-h-[18px]" aria-live="polite">
            {formError ? (
              <p
                role="alert"
                className="flex items-center gap-1.5 font-sans text-xs font-medium text-[var(--rf-status-error)]"
              >
                <AlertCircle
                  className="h-3.5 w-3.5 shrink-0"
                  aria-hidden="true"
                />
                <span>{formError}</span>
              </p>
            ) : null}
          </div>

          <button
            type="submit"
            disabled={isPending}
            className="inline-flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-[8px] border border-[var(--rf-border-accent-soft)] bg-[var(--rf-accent-secondary)] px-4 font-sans text-sm font-semibold tracking-[0.01em] text-[var(--rf-accent-on-secondary)] shadow-[var(--rf-shadow-md)] transition-all duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:-translate-y-[1px] hover:bg-[var(--rf-accent-secondary-hover)] hover:shadow-[var(--rf-shadow-md)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rf-focus-ring-color)] active:translate-y-0 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-65"
          >
            {isPending ? (
              <>
                <Loader2
                  className="h-4 w-4 shrink-0 animate-spin text-[var(--rf-accent-primary)]"
                  aria-hidden="true"
                />
                <span>Redefinindo senha...</span>
              </>
            ) : (
              <span>Confirmar nova senha</span>
            )}
          </button>

          <button
            type="button"
            disabled={isPending}
            onClick={() => {
              setStep("request");
              setToken("");
              setTokenError(null);
              setFormError(null);
            }}
            className="w-full cursor-pointer pt-1 text-center font-sans text-xs font-semibold text-[var(--rf-text-accent-secondary)] hover:underline"
          >
            Solicitar novo código para outro e-mail
          </button>
        </form>
      )}

      <p className="mt-6 border-t border-[var(--rf-border-subtle)] pt-4 text-center font-sans text-xs text-[var(--rf-text-primary)]">
        <Link
          href={signInHref}
          className="font-semibold text-[var(--rf-text-accent-secondary)] underline underline-offset-2 transition-colors hover:text-[var(--rf-text-heading)]"
        >
          ← Voltar para o login
        </Link>
      </p>
    </div>
  );
}

export default function RecoverPasswordPage() {
  return (
    <Suspense fallback={null}>
      <RecoverPasswordPageContent />
    </Suspense>
  );
}
