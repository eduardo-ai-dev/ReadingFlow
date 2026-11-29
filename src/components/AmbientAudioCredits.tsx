import Link from "next/link";
import { ExternalLink, Music2 } from "lucide-react";
import {
  AMBIENT_SOUNDS,
  type AmbientSoundSpec,
} from "@/features/reading/ambient-catalog";

const RECORDED_SOUNDS: readonly AmbientSoundSpec[] = AMBIENT_SOUNDS.filter(
  (sound) => sound.kind === "file"
);
const ATTRIBUTION_SOUNDS: readonly AmbientSoundSpec[] = RECORDED_SOUNDS.filter(
  (sound) => sound.credit.requiresAttribution
);
const SYNTHESIZED_SOUNDS: readonly AmbientSoundSpec[] = AMBIENT_SOUNDS.filter(
  (sound) => sound.kind === "noise"
);

export function AmbientAudioCredits({
  variant = "full",
}: {
  variant?: "compact" | "full";
}) {
  if (variant === "compact") {
    return (
      <details
        data-ambient-credits="compact"
        className="rounded-xl border border-[var(--rf-border-subtle)] bg-[var(--rf-surface-canvas)] px-3 py-2 font-sans text-[11px] text-[var(--rf-text-secondary)]"
      >
        <summary className="flex min-h-[32px] cursor-pointer list-none items-center justify-between gap-2 font-semibold text-[var(--rf-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--rf-focus-ring-color)]">
          <span className="inline-flex items-center gap-1.5">
            <Music2
              className="h-3.5 w-3.5 text-[var(--rf-text-tertiary)]"
              aria-hidden="true"
            />
            Créditos e licenças dos áudios
          </span>
          <span className="text-[10px] font-medium text-[var(--rf-text-tertiary)]">
            CC BY / CC BY-SA
          </span>
        </summary>

        <div className="mt-2 space-y-2 border-t border-[var(--rf-divider)] pt-2">
          <p className="leading-relaxed text-[var(--rf-text-secondary)]">
            Faixas gravadas sob licença Creative Commons com atribuição
            obrigatória (recortadas em loop contínuo de 34–38 s):
          </p>

          <ul className="space-y-2">
            {ATTRIBUTION_SOUNDS.map((sound) => (
              <li
                key={sound.id}
                className="rounded-lg border border-[var(--rf-border-subtle)] bg-[var(--rf-surface-elevated)] px-2.5 py-2 leading-snug"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-1">
                  <strong className="font-semibold text-[var(--rf-text-heading)]">
                    {sound.label}
                  </strong>
                  {sound.credit.licenseUrl ? (
                    <a
                      href={sound.credit.licenseUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-0.5 font-semibold text-[var(--rf-text-accent)] underline underline-offset-2 hover:text-[var(--rf-accent-primary-hover)]"
                    >
                      {sound.credit.license}
                      <ExternalLink
                        className="h-2.5 w-2.5"
                        aria-hidden="true"
                      />
                    </a>
                  ) : (
                    <span className="font-semibold text-[var(--rf-text-primary)]">
                      {sound.credit.license}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-[10.5px] text-[var(--rf-text-secondary)]">
                  Autor: {sound.credit.author} · Origem:{" "}
                  {sound.credit.sourceUrl ? (
                    <a
                      href={sound.credit.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[var(--rf-text-accent)] underline underline-offset-2 hover:text-[var(--rf-accent-primary-hover)]"
                    >
                      {sound.credit.sourceTitle}
                    </a>
                  ) : (
                    sound.credit.sourceTitle
                  )}
                </p>
                {sound.credit.modificationsNote ? (
                  <p className="mt-0.5 text-[10px] text-[var(--rf-text-tertiary)]">
                    {sound.credit.modificationsNote}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>

          <p className="text-[10.5px] leading-relaxed text-[var(--rf-text-tertiary)]">
            As demais gravações estão em domínio público ou CC0 e os ruídos
            branco, rosa e marrom são sintetizados localmente.{" "}
            <Link
              href="/ajuda#creditos-audio"
              className="font-semibold text-[var(--rf-text-accent)] underline underline-offset-2 hover:text-[var(--rf-accent-primary-hover)]"
            >
              Ver lista completa de créditos e licenças
            </Link>
            .
          </p>
        </div>
      </details>
    );
  }

  return (
    <div data-ambient-credits="full" className="space-y-4">
      <p className="text-sm leading-relaxed text-[var(--rf-text-secondary)]">
        Os 9 sons ambiente gravados do Canto de Foco possuem licença verificada
        (Public Domain, CC0, CC BY 4.0, CC BY-SA 4.0 e CC BY-SA 3.0) e foram
        recortados em loops contínuos (34–38 s, mono AAC/M4A ~96 kbps com
        crossfade de 2,5 s). As adaptações sob licenças ShareAlike (CC BY-SA)
        são redistribuídas sob a mesma licença de origem.
      </p>

      <div className="overflow-x-auto rounded-[10px] border border-[var(--rf-border-subtle)] bg-[var(--rf-surface-canvas)]">
        <table className="w-full min-w-[540px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-[var(--rf-border-subtle)] bg-[var(--rf-surface-elevated)] text-[var(--rf-text-heading)]">
              <th className="px-3 py-2.5 font-semibold">Som</th>
              <th className="px-3 py-2.5 font-semibold">Autor</th>
              <th className="px-3 py-2.5 font-semibold">Licença</th>
              <th className="px-3 py-2.5 font-semibold">Origem</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--rf-divider)] text-[var(--rf-text-secondary)]">
            {RECORDED_SOUNDS.map((sound) => (
              <tr key={sound.id} className="align-top">
                <td className="px-3 py-2.5 font-semibold text-[var(--rf-text-heading)]">
                  {sound.label}
                  {sound.credit.modificationsNote ? (
                    <p className="mt-0.5 text-[11px] font-normal text-[var(--rf-text-tertiary)]">
                      {sound.credit.modificationsNote}
                    </p>
                  ) : null}
                </td>
                <td className="px-3 py-2.5">{sound.credit.author}</td>
                <td className="px-3 py-2.5 whitespace-nowrap">
                  {sound.credit.licenseUrl ? (
                    <a
                      href={sound.credit.licenseUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-semibold text-[var(--rf-text-accent)] underline underline-offset-2 hover:text-[var(--rf-accent-primary-hover)]"
                    >
                      {sound.credit.license}
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  ) : (
                    <span>{sound.credit.license}</span>
                  )}
                </td>
                <td className="px-3 py-2.5">
                  {sound.credit.sourceUrl ? (
                    <a
                      href={sound.credit.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[var(--rf-text-accent)] underline underline-offset-2 hover:text-[var(--rf-accent-primary-hover)]"
                    >
                      <span>{sound.credit.sourceTitle}</span>
                      <ExternalLink
                        className="h-3 w-3 shrink-0"
                        aria-hidden="true"
                      />
                    </a>
                  ) : (
                    <span>{sound.credit.sourceTitle}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="text-xs leading-relaxed text-[var(--rf-text-tertiary)]">
        <strong>Ruídos gerados localmente (sem arquivo externo):</strong>{" "}
        {SYNTHESIZED_SOUNDS.map((s) => s.label).join(", ")} são sintetizados sob
        demanda no navegador via Web Audio API (incluindo o filtro de Paul
        Kellet para o ruído rosa).
      </p>
    </div>
  );
}
