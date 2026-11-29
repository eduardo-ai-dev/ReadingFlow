"use client";

import { useEffect, useState } from "react";

export const HERO_LAST_INDEX_STORAGE_KEY = "readingflow_last_hero_index";

/**
 * Sorteia um índice válido em `0..count-1` garantindo que, quando houver
 * mais de 1 imagem, o índice sorteado seja sempre diferente de `lastIndex`.
 */
export function pickRandomHeroIndex(
  count: number,
  lastIndex: number | null,
  randomFn: () => number = Math.random
): number | null {
  if (count <= 0) return null;
  if (count === 1) return 0;

  const hasValidLast =
    lastIndex !== null &&
    Number.isInteger(lastIndex) &&
    lastIndex >= 0 &&
    lastIndex < count;

  if (!hasValidLast) {
    return Math.min(count - 1, Math.floor(randomFn() * count));
  }

  const offset = Math.min(count - 2, Math.floor(randomFn() * (count - 1)));
  return offset >= lastIndex ? offset + 1 : offset;
}

function readLastHeroIndex(): number | null {
  try {
    const raw = window.sessionStorage.getItem(HERO_LAST_INDEX_STORAGE_KEY);
    if (raw === null) return null;
    const parsed = Number.parseInt(raw, 10);
    return Number.isInteger(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeLastHeroIndex(index: number): void {
  try {
    window.sessionStorage.setItem(HERO_LAST_INDEX_STORAGE_KEY, String(index));
  } catch {
    // Ignora silenciosamente se sessionStorage estiver indisponível
  }
}

export interface UseHeroRotatorResult {
  /** Índice inicial determinístico no SSR (`0`) e rotacionado no cliente após hidratação. */
  activeIndex: number | null;
  /** Verdadeiro quando `prefers-reduced-motion: reduce` está ativo. */
  prefersReducedMotion: boolean;
}

/**
 * Seleciona um cenário inicial determinístico já no SSR (`0`, garantindo descoberta imediata do LCP
 * sem mismatch de hidratação) e alterna sem repetir a última imagem salva em `sessionStorage`
 * nos recarregamentos subsequentes no cliente.
 */
export function useHeroRotator(count: number): UseHeroRotatorResult {
  const [activeIndex, setActiveIndex] = useState<number | null>(() =>
    count > 0 ? 0 : null
  );
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);

  // Detecta `prefers-reduced-motion` dinamicamente
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mql = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setPrefersReducedMotion(mql.matches);
    update();
    mql.addEventListener("change", update);
    return () => mql.removeEventListener("change", update);
  }, []);

  // Após hidratação: na 1ª visita mantém o hero determinístico 0 (evita baixar 2 imagens);
  // nos recarregamentos (F5), sorteia um índice diferente do último salvo em sessionStorage.
  useEffect(() => {
    if (typeof window === "undefined" || count <= 0) return;

    const frameId = window.requestAnimationFrame(() => {
      const lastIndex = readLastHeroIndex();
      if (lastIndex === null) {
        writeLastHeroIndex(0);
        setActiveIndex(0);
        return;
      }
      const nextIndex = pickRandomHeroIndex(count, lastIndex);
      if (nextIndex !== null) {
        writeLastHeroIndex(nextIndex);
        setActiveIndex(nextIndex);
      }
    });

    return () => window.cancelAnimationFrame(frameId);
  }, [count]);

  return {
    activeIndex,
    prefersReducedMotion,
  };
}
