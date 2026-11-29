"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  ImagePlus,
  Link2,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import { BookCover } from "@/components/BookCover";
import { useIsDemoSession } from "@/components/DemoSessionContext";
import {
  dataUrlToBlob,
  normalizeCoverBlobForUpload,
  processCoverFile,
} from "@/features/catalog/cover-upload";
import {
  isUnambiguousCoverMatch,
  recordDevCoverDiagnostic,
  type CoverProviderSource,
  type CoverSearchCandidate,
  type CoverSearchDiagnostic,
} from "@/features/catalog/cover-search-rules";
import { isCoverDebugEnabled } from "@/features/catalog/cover-url";
import type { CoverSearchResponse } from "@/server/catalog/cover-search";

export interface CoverEditionPickerSelection {
  coverUrl: string | null;
  coverSource: CoverProviderSource | null;
  candidate?: CoverSearchCandidate;
  pageCount?: number;
}

export type CoverSelectionPayload = CoverEditionPickerSelection;

export interface CoverEditionPickerProps {
  title: string;
  author?: string;
  isbn?: string;
  seed?: string;
  selectedCoverUrl?: string | null;
  selectedCoverSource?: CoverProviderSource | null;
  /** Quando true, indica que a capa foi escolhida manualmente e está travada contra jobs automáticos. */
  isCoverLocked?: boolean;
  /** Ação explícita "Restaurar automática" para destravar a capa. */
  onRestoreAutomatic?: () => void;
  spineColor?: string | null;
  spineAccent?: string | null;
  /** Candidatas pré-carregadas (ex.: vindas da varredura do BackfillCoversModal). */
  initialCandidates?: readonly CoverSearchCandidate[];
  /** Diagnóstico pré-carregado da varredura inicial. */
  initialDiagnostic?: CoverSearchDiagnostic | null;
  /** Indica se a busca inicial encontrou indisponibilidade temporária (429/403/timeout). */
  initialApiUnavailable?: boolean;
  /** Aviso pré-carregado da varredura inicial. */
  initialNotice?: string | null;
  /** Quando true, dispara a busca assim que o título tiver >= 2 caracteres. */
  autoSearch?: boolean;
  /** Rótulo do botão de confirmação principal (padrão: "Usar esta capa"). */
  confirmLabel?: string;
  /** Em fluxos de edição ("Trocar capa"), mostra estado de salvamento externo. */
  isSaving?: boolean;
  /** Sobrescreve detecção de modo demonstração somente leitura (padrão: contexto do AppShell). */
  isDemo?: boolean;
  onApply: (selection: CoverEditionPickerSelection) => void;
}

const SOURCE_LABELS: Record<CoverProviderSource, string> = {
  brasilapi: "BrasilAPI",
  google: "Google Books",
  openlibrary: "Open Library",
  hardcover: "Hardcover",
  apple: "Apple Books",
  upload: "Upload manual",
  url: "Link da imagem",
};

export function CoverEditionPicker({
  title,
  author,
  isbn,
  seed,
  selectedCoverUrl,
  selectedCoverSource,
  isCoverLocked = false,
  onRestoreAutomatic,
  spineColor,
  spineAccent,
  initialCandidates,
  initialDiagnostic,
  initialApiUnavailable,
  initialNotice,
  autoSearch = true,
  confirmLabel = "Usar esta capa",
  isSaving = false,
  isDemo,
  onApply,
}: CoverEditionPickerProps) {
  const isDemoContext = useIsDemoSession();
  const isDemoReadOnly = isDemo ?? isDemoContext;
  const fileInputId = useId();
  const titleInputId = useId();
  const authorInputId = useId();
  const isbnInputId = useId();
  const pasteUrlInputId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const effectiveSeed = seed || isbn || title || "readingflow-cover";

  // Campos editáveis de busca no modal (título, autor, ISBN), sincronizados com props enquanto não editados manualmente
  const [editedFields, setEditedFields] = useState<{
    baseKey: string;
    title?: string;
    author?: string;
    isbn?: string;
  }>({ baseKey: `${title}::${author ?? ""}::${isbn ?? ""}` });

  const currentBaseKey = `${title}::${author ?? ""}::${isbn ?? ""}`;
  const activeEdits =
    editedFields.baseKey === currentBaseKey
      ? editedFields
      : { baseKey: currentBaseKey };

  const searchTitle = activeEdits.title ?? title;
  const searchAuthor = activeEdits.author ?? author ?? "";
  const searchIsbn = activeEdits.isbn ?? isbn ?? "";

  const setSearchTitle = (next: string) =>
    setEditedFields((prev) => ({
      ...(prev.baseKey === currentBaseKey ? prev : { baseKey: currentBaseKey }),
      baseKey: currentBaseKey,
      title: next,
    }));
  const setSearchAuthor = (next: string) =>
    setEditedFields((prev) => ({
      ...(prev.baseKey === currentBaseKey ? prev : { baseKey: currentBaseKey }),
      baseKey: currentBaseKey,
      author: next,
    }));
  const setSearchIsbn = (next: string) =>
    setEditedFields((prev) => ({
      ...(prev.baseKey === currentBaseKey ? prev : { baseKey: currentBaseKey }),
      baseKey: currentBaseKey,
      isbn: next,
    }));

  const [candidates, setCandidates] = useState<CoverSearchCandidate[]>(() =>
    (initialCandidates ?? []).slice(0, 8)
  );
  const [resolvedPageCount, setResolvedPageCount] = useState<
    number | undefined
  >(undefined);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(initialNotice ?? null);
  const [apiUnavailable, setApiUnavailable] = useState(
    Boolean(initialApiUnavailable)
  );
  const [retryCount, setRetryCount] = useState(0);
  const [serverErrorLockedKey, setServerErrorLockedKey] = useState<
    string | null
  >(null);
  const inFlightKeyRef = useRef<string | null>(null);
  const activeSearchAbortRef = useRef<AbortController | null>(null);
  const searchRequestIdRef = useRef(0);
  const activeBaseKeyRef = useRef(currentBaseKey);
  const [diagnostic, setDiagnostic] = useState<CoverSearchDiagnostic | null>(
    initialDiagnostic ?? null
  );
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [hasSearchedOnce, setHasSearchedOnce] = useState(
    Boolean(initialCandidates !== undefined)
  );

  // Opção "Colar link da imagem"
  const [showPasteLink, setShowPasteLink] = useState(false);
  const [pastedImageUrl, setPastedImageUrl] = useState("");
  const [isImportingUrl, setIsImportingUrl] = useState(false);
  const [pasteUrlError, setPasteUrlError] = useState<string | null>(null);

  // Ao trocar de livro/edição, cancela buscas em voo e descarta estado anterior (anti-race condition)
  useEffect(() => {
    if (activeBaseKeyRef.current === currentBaseKey) return;
    activeBaseKeyRef.current = currentBaseKey;
    activeSearchAbortRef.current?.abort();
    activeSearchAbortRef.current = null;
    inFlightKeyRef.current = null;
    searchRequestIdRef.current += 1;
    setCandidates((initialCandidates ?? []).slice(0, 8));
    setSelectedId(null);
    setNotice(initialNotice ?? null);
    setApiUnavailable(Boolean(initialApiUnavailable));
    setDiagnostic(initialDiagnostic ?? null);
    setHasSearchedOnce(Boolean(initialCandidates !== undefined));
    setUploadError(null);
    setPasteUrlError(null);
    setIsLoading(false);
  }, [
    currentBaseKey,
    initialApiUnavailable,
    initialCandidates,
    initialDiagnostic,
    initialNotice,
  ]);

  useEffect(() => {
    return () => {
      activeSearchAbortRef.current?.abort();
      activeSearchAbortRef.current = null;
    };
  }, []);

  const runSearch = useCallback(
    async (opts?: {
      overrideTitle?: string;
      overrideAuthor?: string;
      overrideIsbn?: string;
      bypassCache?: boolean;
      attemptNumber?: number;
      signal?: AbortSignal;
    }) => {
      const cleanTitle = (opts?.overrideTitle ?? searchTitle).trim();
      const cleanAuthor = (opts?.overrideAuthor ?? searchAuthor).trim();
      const cleanIsbn = (opts?.overrideIsbn ?? searchIsbn).trim();

      if (cleanTitle.length < 2 && !cleanIsbn) {
        setCandidates([]);
        setSelectedId(null);
        setNotice("Informe pelo menos o título ou o ISBN para buscar edições.");
        return;
      }

      const queryKey = `${cleanTitle.toLowerCase()}|${cleanAuthor.toLowerCase()}|${cleanIsbn}`;
      // Impede retentativas repetidas/automáticas quando o servidor retornou 401, 403 ou 5xx para a mesma consulta
      if (serverErrorLockedKey === queryKey) {
        setApiUnavailable(true);
        return;
      }
      if (inFlightKeyRef.current === queryKey) {
        return;
      }

      // Cancela qualquer busca anterior em voo e reserva um requestId sequencial exclusivo
      activeSearchAbortRef.current?.abort();
      const requestController = new AbortController();
      activeSearchAbortRef.current = requestController;
      const requestId = searchRequestIdRef.current + 1;
      searchRequestIdRef.current = requestId;
      const capturedBaseKey = activeBaseKeyRef.current;

      const onExternalAbort = () => requestController.abort();
      if (opts?.signal) {
        if (opts.signal.aborted) {
          requestController.abort();
        } else {
          opts.signal.addEventListener("abort", onExternalAbort, {
            once: true,
          });
        }
      }

      const isStale = () =>
        requestId !== searchRequestIdRef.current ||
        requestController.signal.aborted ||
        activeBaseKeyRef.current !== capturedBaseKey;

      inFlightKeyRef.current = queryKey;

      setIsLoading(true);
      setNotice(null);
      setApiUnavailable(false);
      setUploadError(null);

      // Backoff leve quando o usuário clica em "Tentar de novo" após erro de API
      const attemptNum = opts?.attemptNumber ?? 0;
      if (attemptNum > 0) {
        const delayMs = Math.min(1200, 250 * Math.pow(1.6, attemptNum - 1));
        await new Promise((r) => setTimeout(r, delayMs));
        if (isStale()) return;
      }

      const params = new URLSearchParams();
      if (cleanTitle) params.set("title", cleanTitle);
      if (cleanAuthor) params.set("author", cleanAuthor);
      if (cleanIsbn) params.set("isbn", cleanIsbn);
      if (
        opts?.bypassCache &&
        !isDemoReadOnly &&
        serverErrorLockedKey !== queryKey
      ) {
        params.set("nocache", "1");
      }

      try {
        const res = await fetch(`/api/covers/search?${params.toString()}`, {
          signal: requestController.signal,
        });

        if (isStale()) return;

        // Trava retentativas automáticas/em loop quando `/api/covers/search` retornar 401, 403 ou 5xx
        if (res.status === 401 || res.status === 403 || res.status >= 500) {
          setServerErrorLockedKey(queryKey);
          setCandidates([]);
          setApiUnavailable(true);
          setNotice(
            res.status === 401
              ? "Sessão expirada. Entre novamente para buscar capas."
              : res.status === 403
                ? "Busca de capas indisponível nesta sessão. Crie sua conta para personalizar e salvar capas."
                : "Serviço de capas temporariamente indisponível. Envie a imagem manualmente ou tente novamente mais tarde."
          );
          setHasSearchedOnce(true);
          return;
        }

        if (serverErrorLockedKey === queryKey) {
          setServerErrorLockedKey(null);
        }

        let payload: CoverSearchResponse | null = null;
        try {
          payload = (await res.json()) as CoverSearchResponse;
        } catch {
          payload = null;
        }
        if (isStale()) return;

        if (!res.ok && !payload) {
          setCandidates([]);
          setApiUnavailable(true);
          setNotice(
            res.status === 401
              ? "Sessão expirada. Entre novamente para buscar capas."
              : "Serviço indisponível, tentar de novo."
          );
          setHasSearchedOnce(true);
          return;
        }

        const safePayload =
          payload ?? ({ candidates: [] } as unknown as CoverSearchResponse);
        const nextCandidates = (safePayload.candidates ?? []).slice(0, 8);
        setCandidates(nextCandidates);
        setResolvedPageCount(safePayload.pageCount);
        setNotice(
          safePayload.notice ??
            (!res.ok ? "Serviço indisponível, tentar de novo." : null)
        );
        setApiUnavailable(
          Boolean(
            safePayload.apiUnavailable ||
            !res.ok ||
            (safePayload.degraded && nextCandidates.length === 0)
          )
        );
        setDiagnostic(safePayload.diagnostic ?? null);
        setHasSearchedOnce(true);

        if (safePayload.diagnostic?.badgePtBr) {
          recordDevCoverDiagnostic(
            {
              editionId: effectiveSeed,
              title: cleanTitle || title,
              isbn: cleanIsbn || isbn,
            },
            safePayload.diagnostic.badgePtBr
          );
        }

        // Se não há capa salva (e não está com capa travada) e o resultado trouxe match inequívoco auto-aplicável,
        // persiste automaticamente via onApply em contas reais. Na demonstração somente leitura,
        // apenas pré-seleciona o card sem disparar gravação no banco.
        const unambiguous =
          !selectedCoverUrl && !isCoverLocked
            ? isUnambiguousCoverMatch(
                {
                  title: cleanTitle || title,
                  author: cleanAuthor || author,
                  isbn: cleanIsbn || isbn,
                },
                nextCandidates
              )
            : null;

        if (unambiguous && unambiguous.autoApplicable === true) {
          setSelectedId(unambiguous.id);
          if (!isDemoReadOnly && !isCoverLocked && !isStale()) {
            onApply({
              coverUrl: unambiguous.coverUrl,
              coverSource: unambiguous.source,
              candidate: unambiguous,
              pageCount:
                unambiguous.pageCount ?? safePayload.pageCount ?? undefined,
            });
          }
        } else {
          // "Usar esta capa" só habilita com uma candidata selecionada:
          // só mantém seleção se a candidata já selecionada continuar na lista
          setSelectedId((prev) =>
            prev && nextCandidates.some((c) => c.id === prev) ? prev : null
          );
        }
      } catch (err) {
        if (
          isStale() ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return;
        }
        setCandidates([]);
        setApiUnavailable(true);
        setNotice("Serviço indisponível, tentar de novo.");
        setHasSearchedOnce(true);
      } finally {
        opts?.signal?.removeEventListener("abort", onExternalAbort);
        if (inFlightKeyRef.current === queryKey) {
          inFlightKeyRef.current = null;
        }
        if (activeSearchAbortRef.current === requestController) {
          activeSearchAbortRef.current = null;
        }
        if (requestId === searchRequestIdRef.current) {
          setIsLoading(false);
        }
      }
    },
    [
      searchTitle,
      searchAuthor,
      searchIsbn,
      isDemoReadOnly,
      serverErrorLockedKey,
      effectiveSeed,
      title,
      author,
      isbn,
      selectedCoverUrl,
      isCoverLocked,
      onApply,
    ]
  );

  // Busca inicial automática quando título/autor/ISBN do livro mudam
  useEffect(() => {
    if (!autoSearch) return;
    const cleanTitle = title.trim();
    const cleanIsbn = isbn?.trim() ?? "";
    if (cleanTitle.length < 2 && !cleanIsbn) {
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      void runSearch({
        overrideTitle: cleanTitle,
        overrideAuthor: author ?? "",
        overrideIsbn: cleanIsbn,
        signal: controller.signal,
      });
    }, 180);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // Dispara apenas na mudança das props originais do livro
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, author, isbn, autoSearch]);

  const selectedCandidate = candidates.find((c) => c.id === selectedId) ?? null;

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    setUploadError(null);
    setIsUploading(true);
    try {
      const result = await processCoverFile(file);
      if (!result.ok) {
        setUploadError(result.error);
        return;
      }
      onApply({
        coverUrl: result.dataUrl,
        coverSource: "upload",
      });
    } catch {
      setUploadError(
        "Não foi possível processar esta imagem. Verifique se o arquivo é um JPEG, PNG ou WebP válido."
      );
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleImportFromUrl = async () => {
    const cleanUrl = pastedImageUrl.trim();
    if (!cleanUrl) {
      setPasteUrlError("Cole o endereço HTTPS da imagem da capa.");
      return;
    }

    setPasteUrlError(null);
    setIsImportingUrl(true);
    try {
      const res = await fetch("/api/covers/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: cleanUrl,
          editionId: seed,
        }),
      });
      const payload = (await res.json()) as
        | {
            ok: true;
            dataUrl: string;
            mimeType: string;
            width: number;
            height: number;
            byteLength: number;
            needsClientNormalization?: boolean;
          }
        | { ok: false; error?: string };

      if (!res.ok || !payload.ok) {
        setPasteUrlError(
          (!payload.ok && payload.error) ||
            "Não foi possível baixar ou validar a imagem deste link."
        );
        return;
      }

      let finalDataUrl = payload.dataUrl;
      if (payload.needsClientNormalization) {
        const rawBlob = dataUrlToBlob(payload.dataUrl);
        if (!rawBlob) {
          setPasteUrlError(
            "Não foi possível preparar a imagem baixada para otimização no navegador."
          );
          return;
        }
        const normalized = await normalizeCoverBlobForUpload(rawBlob, {
          allowGifSource: true,
        });
        if (!normalized.ok) {
          setPasteUrlError(normalized.error);
          return;
        }
        finalDataUrl = normalized.dataUrl;
      }

      setPastedImageUrl("");
      setShowPasteLink(false);
      onApply({
        coverUrl: finalDataUrl,
        coverSource: "url",
      });
    } catch {
      setPasteUrlError(
        "Falha de conexão ao tentar baixar a imagem. Verifique o link e tente novamente."
      );
    } finally {
      setIsImportingUrl(false);
    }
  };

  const devBadgeText = diagnostic?.badgePtBr || diagnostic?.reasonPtBr || null;
  const isBusy = isLoading || isUploading || isImportingUrl || isSaving;

  return (
    <div className="space-y-4 rounded-[12px] border border-[var(--rf-border-default)] bg-[var(--rf-surface-card-solid)] p-4 shadow-xs">
      {/* Cabeçalho + Pré-visualização atual */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
        <div className="flex flex-col items-center gap-1.5 sm:items-start">
          <BookCover
            title={searchTitle || title || "Título do livro"}
            author={searchAuthor || author}
            coverUrl={selectedCandidate?.coverUrl ?? selectedCoverUrl ?? null}
            spineColor={spineColor}
            spineAccent={spineAccent}
            seed={seed || title}
            diagnosticReason={devBadgeText}
            size="md"
          />
          {selectedCoverUrl ? (
            <div className="flex flex-col items-center gap-1 sm:items-start">
              <span className="inline-flex items-center gap-1 rounded-full border border-[var(--rf-border-accent)] bg-[var(--rf-surface-canvas)] px-2 py-0.5 text-[10px] font-semibold text-[var(--rf-status-warning)]">
                <Check
                  className="h-3 w-3 text-[var(--rf-status-success)]"
                  aria-hidden="true"
                />
                {selectedCoverSource
                  ? SOURCE_LABELS[selectedCoverSource]
                  : "Capa ativa"}
                {isCoverLocked ? " · Fixada" : ""}
              </span>
              {isCoverLocked && onRestoreAutomatic ? (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={onRestoreAutomatic}
                  className="inline-flex min-h-[44px] cursor-pointer items-center gap-1 text-[11px] font-semibold text-[var(--rf-text-accent-secondary)] underline-offset-2 hover:underline disabled:opacity-50 lg:min-h-0"
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  Restaurar automática
                </button>
              ) : null}
            </div>
          ) : (
            <span className="text-[11px] font-medium text-[var(--rf-text-secondary)]">
              Fallback editorial ativo
            </span>
          )}
        </div>

        <div className="min-w-0 flex-1 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-[11px] font-bold tracking-[0.14em] text-[var(--rf-text-accent-secondary)] uppercase">
                Seletor de edição · Capas oficiais
              </p>
              <h3 className="font-serif text-base font-semibold text-[var(--rf-text-heading)]">
                Escolha a capa correta da sua edição
              </h3>
            </div>

            {isCoverDebugEnabled() && devBadgeText ? (
              <span
                data-testid="cover-picker-dev-badge"
                className="rounded border border-[var(--rf-border-accent)] bg-[var(--rf-surface-contrast)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--rf-accent-primary-hover)]"
              >
                dev: {devBadgeText}
              </span>
            ) : null}
          </div>

          {/* Campos editáveis de busca no modal (título, autor, ISBN) + "Buscar edições" */}
          <div
            role="search"
            aria-label="Editar termos de busca de capa"
            className="grid gap-2.5 rounded-[10px] border border-[var(--rf-border-default)] bg-[var(--rf-surface-canvas)] p-3 sm:grid-cols-12"
          >
            <div className="sm:col-span-5">
              <label
                htmlFor={titleInputId}
                className="block text-[11px] font-semibold tracking-wider text-[var(--rf-text-primary)] uppercase"
              >
                Título
              </label>
              <input
                id={titleInputId}
                type="text"
                value={searchTitle}
                onChange={(e) => setSearchTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void runSearch({ bypassCache: true });
                  }
                }}
                placeholder="Ex.: As 48 Leis do Poder"
                className="mt-1 min-h-[44px] w-full rounded-[6px] border border-[var(--rf-border-default)] bg-[var(--rf-surface-card-solid)] px-2.5 text-[13px] text-[var(--rf-text-heading)] focus:border-[var(--rf-border-secondary)] focus:outline-none lg:min-h-[36px]"
              />
            </div>

            <div className="sm:col-span-4">
              <label
                htmlFor={authorInputId}
                className="block text-[11px] font-semibold tracking-wider text-[var(--rf-text-primary)] uppercase"
              >
                Autor
              </label>
              <input
                id={authorInputId}
                type="text"
                value={searchAuthor}
                onChange={(e) => setSearchAuthor(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void runSearch({ bypassCache: true });
                  }
                }}
                placeholder="Ex.: Robert Greene"
                className="mt-1 min-h-[44px] w-full rounded-[6px] border border-[var(--rf-border-default)] bg-[var(--rf-surface-card-solid)] px-2.5 text-[13px] text-[var(--rf-text-heading)] focus:border-[var(--rf-border-secondary)] focus:outline-none lg:min-h-[36px]"
              />
            </div>

            <div className="sm:col-span-3">
              <label
                htmlFor={isbnInputId}
                className="block text-[11px] font-semibold tracking-wider text-[var(--rf-text-primary)] uppercase"
              >
                ISBN
              </label>
              <input
                id={isbnInputId}
                type="text"
                inputMode="numeric"
                value={searchIsbn}
                onChange={(e) => setSearchIsbn(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void runSearch({ bypassCache: true });
                  }
                }}
                placeholder="Opcional"
                className="mt-1 min-h-[44px] w-full rounded-[6px] border border-[var(--rf-border-default)] bg-[var(--rf-surface-card-solid)] px-2.5 text-[13px] text-[var(--rf-text-heading)] focus:border-[var(--rf-border-secondary)] focus:outline-none lg:min-h-[36px]"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 sm:col-span-12">
              <p className="text-[11px] text-[var(--rf-text-secondary)]">
                Edite o título (ou tente o título original), sobrenome do autor
                ou ISBN e clique em <strong>Buscar edições</strong>.
              </p>
              <button
                type="button"
                disabled={isLoading}
                onClick={() => void runSearch({ bypassCache: true })}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-[var(--rf-border-secondary)] bg-[var(--rf-accent-secondary)] px-3.5 text-xs font-semibold text-[var(--rf-accent-on-secondary)] transition-colors hover:bg-[var(--rf-accent-secondary-hover)] disabled:opacity-50 lg:min-h-[36px]"
              >
                {isLoading ? (
                  <Loader2
                    className="h-3.5 w-3.5 animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <Search className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                Buscar edições
              </button>
            </div>
          </div>

          {/* Alerta explícito quando 429/403/timeout (NUNCA tratado como "sem capa") */}
          {apiUnavailable ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[var(--rf-status-warning)] bg-[var(--rf-status-warning-bg)] px-3 py-2 text-xs font-medium text-[var(--rf-status-warning)]"
            >
              <div className="flex items-center gap-2">
                <AlertTriangle
                  className="h-4 w-4 shrink-0 text-[var(--rf-status-warning)]"
                  aria-hidden="true"
                />
                <span>{notice || "Serviço indisponível, tentar de novo."}</span>
              </div>
              <button
                type="button"
                disabled={
                  isLoading ||
                  serverErrorLockedKey ===
                    `${searchTitle.trim().toLowerCase()}|${searchAuthor.trim().toLowerCase()}|${searchIsbn.trim()}`
                }
                onClick={() => {
                  const nextRetry = retryCount + 1;
                  setRetryCount(nextRetry);
                  void runSearch({
                    bypassCache: true,
                    attemptNumber: nextRetry,
                  });
                }}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[6px] border border-[var(--rf-status-warning)] bg-[var(--rf-surface-card-solid)] px-2.5 py-1 text-[11px] font-semibold text-[var(--rf-status-warning)] hover:bg-[var(--rf-status-warning-bg)] disabled:cursor-not-allowed disabled:opacity-50 lg:min-h-[30px]"
              >
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                Tentar de novo
              </button>
            </div>
          ) : notice ? (
            <p
              role="status"
              className="rounded-[8px] border border-[var(--rf-border-accent)] bg-[var(--rf-surface-canvas)] px-3 py-2 text-xs font-medium text-[var(--rf-status-warning)]"
            >
              {notice}
            </p>
          ) : null}

          {/* Grade de até 8 candidatas (incluindo baixa pontuação com "Correspondência incerta") */}
          {isLoading ? (
            <div className="flex items-center gap-2 py-4 text-xs text-[var(--rf-text-secondary)]">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              Consultando BrasilAPI, Google Books, Open Library e Hardcover...
            </div>
          ) : candidates.length > 0 ? (
            <div
              role="radiogroup"
              aria-label="Edições encontradas com capa"
              className="grid grid-cols-2 gap-2.5 sm:grid-cols-4"
            >
              {candidates.slice(0, 8).map((cand) => {
                const isPicked = cand.id === selectedId;
                const isUncertain = Boolean(cand.uncertainMatch);
                return (
                  <button
                    key={cand.id}
                    type="button"
                    role="radio"
                    aria-checked={isPicked}
                    onClick={() =>
                      setSelectedId((prev) =>
                        prev === cand.id ? null : cand.id
                      )
                    }
                    className={`group relative flex flex-col items-center rounded-[10px] border p-2 text-left transition-all focus-visible:ring-2 focus-visible:ring-[var(--rf-focus-ring-color)] focus-visible:outline-none ${
                      isPicked
                        ? "border-[var(--rf-border-secondary)] bg-[var(--rf-surface-subtle)] ring-2 ring-[var(--rf-border-secondary)]"
                        : "border-[var(--rf-border-default)] bg-[var(--rf-surface-card-solid)] hover:border-[var(--rf-border-strong)]"
                    }`}
                  >
                    <BookCover
                      title={cand.title}
                      author={cand.authors[0] ?? searchAuthor}
                      coverUrl={cand.coverUrl}
                      spineColor={spineColor}
                      spineAccent={spineAccent}
                      seed={cand.id}
                      size="sm"
                    />
                    <div className="mt-2 w-full min-w-0">
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="truncate rounded bg-[var(--rf-surface-overlay)] px-1.5 py-0.5 text-[9px] font-bold tracking-wider text-[var(--rf-text-secondary)] uppercase">
                          {SOURCE_LABELS[cand.source]}
                        </span>
                        {isPicked ? (
                          <Check
                            className="h-3.5 w-3.5 shrink-0 text-[var(--rf-text-accent-secondary)]"
                            aria-hidden="true"
                          />
                        ) : null}
                      </div>

                      {isUncertain ? (
                        <span className="mt-1 inline-block rounded border border-[var(--rf-status-warning)] bg-[var(--rf-status-warning-bg)] px-1.5 py-0.5 text-[9px] font-semibold text-[var(--rf-status-warning)]">
                          Correspondência incerta
                        </span>
                      ) : null}

                      <p
                        title={cand.title}
                        className="mt-1 truncate text-[11px] font-semibold text-[var(--rf-text-heading)]"
                      >
                        {cand.title}
                      </p>
                      <p className="truncate text-[10px] text-[var(--rf-text-secondary)]">
                        {cand.authors[0] ??
                          ([cand.publisher, cand.publishedYear]
                            .filter(Boolean)
                            .join(" · ") ||
                            (cand.isbn ? `ISBN ${cand.isbn}` : "Edição"))}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          ) : hasSearchedOnce && !apiUnavailable ? (
            <p className="rounded-[8px] border border-dashed border-[var(--rf-border-default)] bg-[var(--rf-surface-canvas)] px-3 py-2.5 text-xs text-[var(--rf-text-secondary)]">
              Nenhuma capa oficial encontrada com estes termos. Ajuste o título
              ou autor acima e clique em <strong>Buscar edições</strong>, cole o
              link direto da imagem ou envie um arquivo do seu dispositivo.
            </p>
          ) : null}

          {/* Painel expansível: "Colar link da imagem" (SSRF-safe + sharp no servidor) */}
          {showPasteLink ? (
            <div className="space-y-2 rounded-[10px] border border-[var(--rf-border-accent)] bg-[var(--rf-surface-canvas)] p-3">
              <label
                htmlFor={pasteUrlInputId}
                className="block text-xs font-semibold text-[var(--rf-text-heading)]"
              >
                Colar link HTTPS direto da imagem da capa (JPEG, PNG ou WebP,
                máx. 5 MB)
              </label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  id={pasteUrlInputId}
                  type="url"
                  value={pastedImageUrl}
                  onChange={(e) => {
                    setPastedImageUrl(e.target.value);
                    setPasteUrlError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleImportFromUrl();
                    }
                  }}
                  placeholder="https://exemplo.com/capa-do-livro.jpg"
                  className="min-h-[44px] flex-1 rounded-[8px] border border-[var(--rf-border-default)] bg-[var(--rf-surface-card-solid)] px-3 text-xs text-[var(--rf-text-heading)] focus:border-[var(--rf-border-secondary)] focus:outline-none lg:min-h-[38px]"
                />
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={isImportingUrl || !pastedImageUrl.trim()}
                    onClick={() => void handleImportFromUrl()}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] bg-[var(--rf-accent-secondary)] px-3.5 text-xs font-semibold text-[var(--rf-accent-on-secondary)] transition-colors hover:bg-[var(--rf-accent-secondary-hover)] disabled:opacity-50 lg:min-h-[38px]"
                  >
                    {isImportingUrl ? (
                      <Loader2
                        className="h-3.5 w-3.5 animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    {isImportingUrl ? "Baixando..." : "Baixar e salvar capa"}
                  </button>
                  <button
                    type="button"
                    disabled={isImportingUrl}
                    onClick={() => {
                      setShowPasteLink(false);
                      setPasteUrlError(null);
                    }}
                    className="min-h-[44px] rounded-[8px] border border-[var(--rf-border-default)] bg-[var(--rf-surface-card-solid)] px-3 text-xs font-semibold text-[var(--rf-text-secondary)] hover:bg-[var(--rf-surface-subtle)] lg:min-h-[38px]"
                  >
                    Cancelar
                  </button>
                </div>
              </div>
              <p className="text-[11px] text-[var(--rf-text-secondary)]">
                O servidor baixa a imagem via HTTPS com verificação de segurança
                (SSRF), valida o arquivo e salva no seu acervo.
              </p>
              {pasteUrlError ? (
                <p
                  role="alert"
                  className="text-xs font-semibold text-[var(--rf-status-error)]"
                >
                  {pasteUrlError}
                </p>
              ) : null}
            </div>
          ) : null}

          {/* Barra de ações: "Usar esta capa" (só habilita com uma selecionada), "Colar link da imagem", "Enviar capa manual" */}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              disabled={!selectedCandidate || isBusy}
              onClick={() => {
                if (!selectedCandidate) return;
                onApply({
                  coverUrl: selectedCandidate.coverUrl,
                  coverSource: selectedCandidate.source,
                  candidate: selectedCandidate,
                  pageCount: selectedCandidate.pageCount ?? resolvedPageCount,
                });
              }}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] bg-[var(--rf-accent-secondary)] px-3.5 text-xs font-semibold text-[var(--rf-accent-on-secondary)] shadow-xs transition-colors hover:bg-[var(--rf-accent-secondary-hover)] disabled:cursor-not-allowed disabled:opacity-45 lg:min-h-[38px]"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              {isSaving ? "Salvando..." : confirmLabel}
            </button>

            <button
              type="button"
              disabled={isBusy}
              onClick={() => {
                setShowPasteLink((prev) => !prev);
                setPasteUrlError(null);
              }}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-[var(--rf-border-default)] bg-[var(--rf-surface-canvas)] px-3 text-xs font-semibold text-[var(--rf-text-primary)] transition-colors hover:border-[var(--rf-border-secondary)] hover:bg-[var(--rf-surface-subtle)] disabled:opacity-50 lg:min-h-[38px]"
            >
              <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
              Colar link da imagem
            </button>

            <input
              ref={fileInputRef}
              id={fileInputId}
              type="file"
              accept="image/*"
              disabled={isBusy}
              onChange={(e) => void handleFileChange(e.target.files?.[0])}
              className="sr-only"
            />
            <label
              htmlFor={fileInputId}
              className={`inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-[8px] border border-[var(--rf-border-default)] bg-[var(--rf-surface-canvas)] px-3 text-xs font-semibold text-[var(--rf-text-primary)] transition-colors hover:border-[var(--rf-border-secondary)] hover:bg-[var(--rf-surface-subtle)] lg:min-h-[38px] ${
                isBusy ? "pointer-events-none opacity-60" : ""
              }`}
            >
              <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
              {isUploading ? "Processando..." : "Enviar capa manual"}
            </label>

            {selectedCoverUrl ? (
              <button
                type="button"
                disabled={isBusy}
                onClick={() =>
                  onApply({
                    coverUrl: null,
                    coverSource: null,
                  })
                }
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-[var(--rf-border-default)] bg-transparent px-3 text-xs font-semibold text-[var(--rf-text-secondary)] transition-colors hover:border-[var(--rf-status-error)] hover:text-[var(--rf-status-error)] disabled:opacity-50 lg:min-h-[38px]"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Usar capa tipográfica
              </button>
            ) : null}
          </div>

          {uploadError ? (
            <p
              role="alert"
              className="text-xs font-semibold text-[var(--rf-status-error)]"
            >
              {uploadError}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
