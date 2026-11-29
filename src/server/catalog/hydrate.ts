import {
  isUnambiguousCoverMatch,
  type CoverProviderSource,
} from "@/features/catalog/cover-search-rules";
import {
  searchBookCovers,
  type CoverSearchMediaFormat,
} from "@/server/catalog/cover-search";

export interface HydratedBookCoverResult {
  coverUrl: string | null;
  pages: number | null;
  source: CoverProviderSource | null;
}

/**
 * Resolve capa oficial em alta resolução e número real de páginas usando a
 * cadeia server-side unificada (`searchBookCovers`):
 * - Com ISBN: BrasilAPI (`cover_url` + `page_count`) -> Google Books -> Open Library (?default=false) -> Hardcover -> [Apple se flag ligada]
 * - Sem ISBN: Google Books -> Open Library -> Hardcover -> [Apple se flag ligada]
 * - Regra de segurança contra capas erradas: SOMENTE aplica automaticamente uma candidata
 *   que passe em `isUnambiguousCoverMatch` com `autoApplicable === true`. Nunca escolhe um
 *   "menos pior": se não houver alta confiança, devolve `coverUrl: null` (fallback tipográfico).
 */
export async function hydrateBookCoverMetadata(params: {
  title: string;
  author?: string;
  isbn?: string | null;
  format?: CoverSearchMediaFormat;
  signal?: AbortSignal;
}): Promise<HydratedBookCoverResult> {
  try {
    const res = await searchBookCovers({
      title: params.title,
      author: params.author,
      isbn: params.isbn ?? undefined,
      format: params.format,
      signal: params.signal,
    });
    const best = isUnambiguousCoverMatch(
      {
        title: params.title,
        author: params.author,
        isbn: params.isbn,
      },
      res.candidates
    );
    const trusted = best && best.autoApplicable === true ? best : null;
    return {
      coverUrl: trusted?.coverUrl ?? null,
      pages: trusted?.pageCount ?? res.pageCount ?? null,
      source: trusted?.source ?? null,
    };
  } catch {
    return {
      coverUrl: null,
      pages: null,
      source: null,
    };
  }
}
