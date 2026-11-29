export type AmbientSoundId =
  | "chuva-suave"
  | "tempestade"
  | "lareira"
  | "biblioteca"
  | "cafeteria"
  | "floresta"
  | "ondas-mar"
  | "vento"
  | "noite-grilos"
  | "ruido-branco"
  | "ruido-rosa"
  | "ruido-marrom";

export type AmbientSoundKind = "file" | "noise";

export type AmbientSoundIconKey =
  | "cloud-rain"
  | "cloud-lightning"
  | "flame"
  | "library"
  | "coffee"
  | "trees"
  | "waves"
  | "wind"
  | "moon"
  | "radio"
  | "waves-pink"
  | "waves-brown";

export interface AmbientSoundCredit {
  author: string;
  license:
    | "Public domain"
    | "CC0 1.0"
    | "CC BY 4.0"
    | "CC BY-SA 4.0"
    | "CC BY-SA 3.0"
    | "Domínio público (síntese local)";
  licenseUrl?: string;
  sourceTitle: string;
  sourceUrl?: string;
  requiresAttribution: boolean;
  /** Nota exigida por CC BY / CC BY-SA quando o trecho foi recortado/normalizado para loop. */
  modificationsNote?: string;
}

export interface AmbientSoundSpec {
  id: AmbientSoundId;
  label: string;
  shortLabel: string;
  description: string;
  kind: AmbientSoundKind;
  icon: AmbientSoundIconKey;
  /** Caminho público em `public/audio/ambient/` para sons de arquivo. */
  src?: string;
  defaultVolume: number;
  credit: AmbientSoundCredit;
}

export interface AmbientPreset {
  id: string;
  label: string;
  description: string;
  layers: ReadonlyArray<{ id: AmbientSoundId; volume: number }>;
}

export interface AmbientPreferences {
  /** Camadas selecionadas pelo usuário (máximo 3). Restauradas como "prontas", nunca com autoplay. */
  selectedIds: AmbientSoundId[];
  /** Volume individual (0..1) por som. */
  volumes: Partial<Record<AmbientSoundId, number>>;
  /** Volume mestre (0..1). */
  masterVolume: number;
  /** Continuar tocando ao sair do Canto de Foco (desligado por padrão). */
  continueAcrossPages: boolean;
}

export const MAX_ACTIVE_AMBIENT_LAYERS = 3;
export const AMBIENT_FADE_MS = 800;
export const AMBIENT_STORAGE_KEY = "rf_focus_ambient_v1";
export const SLEEP_TIMER_OPTIONS_MINUTES = [0, 15, 30, 60] as const;
export type SleepTimerMinutes = (typeof SLEEP_TIMER_OPTIONS_MINUTES)[number];

export const AMBIENT_SOUNDS: readonly AmbientSoundSpec[] = [
  {
    id: "chuva-suave",
    label: "Chuva suave",
    shortLabel: "Chuva",
    description: "Gotas leves e constantes na janela.",
    kind: "file",
    icon: "cloud-rain",
    src: "/audio/ambient/chuva-suave.m4a",
    defaultVolume: 0.7,
    credit: {
      author: "cori",
      license: "Public domain",
      sourceTitle: "File:Rain against the window.ogg",
      sourceUrl:
        "https://commons.wikimedia.org/wiki/File:Rain_against_the_window.ogg",
      requiresAttribution: false,
    },
  },
  {
    id: "tempestade",
    label: "Tempestade",
    shortLabel: "Tempestade",
    description: "Chuva encorpada com trovões distantes.",
    kind: "file",
    icon: "cloud-lightning",
    src: "/audio/ambient/tempestade.m4a",
    defaultVolume: 0.65,
    credit: {
      author: "ezwa",
      license: "Public domain",
      sourceTitle: "File:Rain and thunder (1).ogg",
      sourceUrl:
        "https://commons.wikimedia.org/wiki/File:Rain_and_thunder_(1).ogg",
      requiresAttribution: false,
    },
  },
  {
    id: "lareira",
    label: "Lareira",
    shortLabel: "Lareira",
    description: "Brasas crepitando em ritmo calmo.",
    kind: "file",
    icon: "flame",
    src: "/audio/ambient/lareira.m4a",
    defaultVolume: 0.7,
    credit: {
      author: "Work With Sounds / La Fonderie",
      license: "CC BY 4.0",
      licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
      sourceTitle: "File:WWS Fireoftheforge.ogg",
      sourceUrl:
        "https://commons.wikimedia.org/wiki/File:WWS_Fireoftheforge.ogg",
      requiresAttribution: true,
      modificationsNote:
        "Trecho recortado e convertido para loop contínuo (34 s, mono AAC/M4A ~96 kbps com crossfade de 2,5 s).",
    },
  },
  {
    id: "biblioteca",
    label: "Biblioteca silenciosa",
    shortLabel: "Biblioteca",
    description: "Ambiência sutil de sala de leitura.",
    kind: "file",
    icon: "library",
    src: "/audio/ambient/biblioteca.m4a",
    defaultVolume: 0.65,
    credit: {
      author: "rcrossley",
      license: "Public domain",
      sourceTitle: "File:Ambient classroom mono.ogg",
      sourceUrl:
        "https://commons.wikimedia.org/wiki/File:Ambient_classroom_mono.ogg",
      requiresAttribution: false,
    },
  },
  {
    id: "cafeteria",
    label: "Cafeteria",
    shortLabel: "Cafeteria",
    description: "Murmúrio distante e clima acolhedor de café.",
    kind: "file",
    icon: "coffee",
    src: "/audio/ambient/cafeteria.m4a",
    defaultVolume: 0.6,
    credit: {
      author: "stephan",
      license: "Public domain",
      sourceTitle: "File:Restaurant ambience.ogg",
      sourceUrl:
        "https://commons.wikimedia.org/wiki/File:Restaurant_ambience.ogg",
      requiresAttribution: false,
    },
  },
  {
    id: "floresta",
    label: "Floresta com pássaros",
    shortLabel: "Floresta",
    description: "Brisa entre árvores e canto suave de pássaros.",
    kind: "file",
    icon: "trees",
    src: "/audio/ambient/floresta.m4a",
    defaultVolume: 0.6,
    credit: {
      author: "Robert EA Harvey",
      license: "CC BY-SA 4.0",
      licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
      sourceTitle: "File:Bourne Woods Birdsong 2020-04-27 0751.mp3",
      sourceUrl:
        "https://commons.wikimedia.org/wiki/File:Bourne_Woods_Birdsong_2020-04-27_0751.mp3",
      requiresAttribution: true,
      modificationsNote:
        "Trecho recortado e convertido para loop contínuo (38 s, mono AAC/M4A ~96 kbps com crossfade de 2,5 s), redistribuído sob a mesma licença CC BY-SA 4.0.",
    },
  },
  {
    id: "ondas-mar",
    label: "Ondas do mar",
    shortLabel: "Mar",
    description: "Vai e vem cadenciado de ondas na areia.",
    kind: "file",
    icon: "waves",
    src: "/audio/ambient/ondas-mar.m4a",
    defaultVolume: 0.65,
    credit: {
      author: "Jarrod stanley",
      license: "CC0 1.0",
      licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/deed.en",
      sourceTitle: "File:Ocean Waves on a Tropical Beach.ogg",
      sourceUrl:
        "https://commons.wikimedia.org/wiki/File:Ocean_Waves_on_a_Tropical_Beach.ogg",
      requiresAttribution: false,
    },
  },
  {
    id: "vento",
    label: "Vento",
    shortLabel: "Vento",
    description: "Vento constante soprando ao longe.",
    kind: "file",
    icon: "wind",
    src: "/audio/ambient/vento.m4a",
    defaultVolume: 0.5,
    credit: {
      author: "Tvabutzku1234",
      license: "CC0 1.0",
      licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/deed.en",
      sourceTitle: "File:Howling wind.ogg",
      sourceUrl: "https://commons.wikimedia.org/wiki/File:Howling_wind.ogg",
      requiresAttribution: false,
    },
  },
  {
    id: "noite-grilos",
    label: "Noite com grilos",
    shortLabel: "Grilos",
    description: "Noite tranquila de campo com grilos suaves.",
    kind: "file",
    icon: "moon",
    src: "/audio/ambient/noite-grilos.m4a",
    defaultVolume: 0.55,
    credit: {
      author: "Hassocks5489 (English Wikipedia)",
      license: "CC BY-SA 3.0",
      licenseUrl: "https://creativecommons.org/licenses/by-sa/3.0/",
      sourceTitle: "File:Cricket.ogg",
      sourceUrl: "https://commons.wikimedia.org/wiki/File:Cricket.ogg",
      requiresAttribution: true,
      modificationsNote:
        "Trecho recortado e convertido para loop contínuo (36 s, mono AAC/M4A ~96 kbps com crossfade de 2,5 s), redistribuído sob a mesma licença CC BY-SA 3.0.",
    },
  },
  {
    id: "ruido-branco",
    label: "Ruído branco",
    shortLabel: "Branco",
    description: "Espectro uniforme gerado localmente (mascaramento neutro).",
    kind: "noise",
    icon: "radio",
    defaultVolume: 0.3,
    credit: {
      author: "ReadingFlow (Web Audio API)",
      license: "Domínio público (síntese local)",
      sourceTitle: "Síntese local via AudioBuffer",
      requiresAttribution: false,
    },
  },
  {
    id: "ruido-rosa",
    label: "Ruído rosa",
    shortLabel: "Rosa",
    description: "Equilibrado e suave aos ouvidos, ideal para concentração.",
    kind: "noise",
    icon: "waves-pink",
    defaultVolume: 0.4,
    credit: {
      author: "ReadingFlow (filtro Paul Kellet via Web Audio API)",
      license: "Domínio público (síntese local)",
      sourceTitle: "Síntese local via AudioBuffer",
      requiresAttribution: false,
    },
  },
  {
    id: "ruido-marrom",
    label: "Ruído marrom",
    shortLabel: "Marrom",
    description: "Grave, quente e profundo para abafar distrações.",
    kind: "noise",
    icon: "waves-brown",
    defaultVolume: 0.45,
    credit: {
      author: "ReadingFlow (Web Audio API)",
      license: "Domínio público (síntese local)",
      sourceTitle: "Síntese local via AudioBuffer",
      requiresAttribution: false,
    },
  },
] as const;

export const AMBIENT_SOUND_BY_ID: Readonly<
  Record<AmbientSoundId, AmbientSoundSpec>
> = Object.fromEntries(AMBIENT_SOUNDS.map((s) => [s.id, s])) as Record<
  AmbientSoundId,
  AmbientSoundSpec
>;

export const AMBIENT_SOUND_IDS = new Set<string>(
  AMBIENT_SOUNDS.map((s) => s.id)
);

export const AMBIENT_PRESETS: readonly AmbientPreset[] = [
  {
    id: "chuva-na-janela",
    label: "Chuva na janela",
    description: "Chuva suave com brisa distante.",
    layers: [
      { id: "chuva-suave", volume: 0.72 },
      { id: "vento", volume: 0.28 },
    ],
  },
  {
    id: "lareira-e-chuva",
    label: "Lareira e chuva",
    description: "Fogo crepitando enquanto chove lá fora.",
    layers: [
      { id: "lareira", volume: 0.72 },
      { id: "chuva-suave", volume: 0.46 },
    ],
  },
  {
    id: "biblioteca-a-noite",
    label: "Biblioteca à noite",
    description: "Sala silenciosa, grilos ao longe e ruído marrom bem baixo.",
    layers: [
      { id: "biblioteca", volume: 0.65 },
      { id: "noite-grilos", volume: 0.34 },
      { id: "ruido-marrom", volume: 0.2 },
    ],
  },
  {
    id: "cafeteria",
    label: "Cafeteria",
    description: "Ambiente de café com chuva leve ao fundo.",
    layers: [
      { id: "cafeteria", volume: 0.7 },
      { id: "chuva-suave", volume: 0.24 },
    ],
  },
] as const;

export const DEFAULT_AMBIENT_PREFERENCES: AmbientPreferences = {
  selectedIds: [],
  volumes: {},
  masterVolume: 0.75,
  continueAcrossPages: false,
};

export function isAmbientSoundId(value: unknown): value is AmbientSoundId {
  return typeof value === "string" && AMBIENT_SOUND_IDS.has(value);
}

export function clampVolume(value: number, fallback = 0.65): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, Number(value.toFixed(2))));
}

export function normalizeAmbientPreferences(
  raw?: Partial<AmbientPreferences> | null
): AmbientPreferences {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_AMBIENT_PREFERENCES, selectedIds: [], volumes: {} };
  }

  const seen = new Set<AmbientSoundId>();
  const selectedIds: AmbientSoundId[] = [];
  if (Array.isArray(raw.selectedIds)) {
    for (const id of raw.selectedIds) {
      if (isAmbientSoundId(id) && !seen.has(id)) {
        seen.add(id);
        selectedIds.push(id);
        if (selectedIds.length >= MAX_ACTIVE_AMBIENT_LAYERS) break;
      }
    }
  }

  const volumes: Partial<Record<AmbientSoundId, number>> = {};
  if (raw.volumes && typeof raw.volumes === "object") {
    for (const [key, val] of Object.entries(raw.volumes)) {
      if (isAmbientSoundId(key) && typeof val === "number") {
        volumes[key] = clampVolume(val, AMBIENT_SOUND_BY_ID[key].defaultVolume);
      }
    }
  }

  return {
    selectedIds,
    volumes,
    masterVolume:
      typeof raw.masterVolume === "number"
        ? clampVolume(
            raw.masterVolume,
            DEFAULT_AMBIENT_PREFERENCES.masterVolume
          )
        : DEFAULT_AMBIENT_PREFERENCES.masterVolume,
    continueAcrossPages: Boolean(raw.continueAcrossPages),
  };
}

export function getEffectiveLayerVolume(
  prefs: AmbientPreferences,
  id: AmbientSoundId
): number {
  const saved = prefs.volumes[id];
  if (typeof saved === "number") return clampVolume(saved);
  return AMBIENT_SOUND_BY_ID[id].defaultVolume;
}

export function toggleAmbientLayer(
  prefs: AmbientPreferences,
  id: AmbientSoundId
):
  | { ok: true; next: AmbientPreferences; added: boolean }
  | { ok: false; reason: "max_layers"; maxLayers: number } {
  const exists = prefs.selectedIds.includes(id);
  if (exists) {
    return {
      ok: true,
      added: false,
      next: {
        ...prefs,
        selectedIds: prefs.selectedIds.filter((item) => item !== id),
      },
    };
  }

  if (prefs.selectedIds.length >= MAX_ACTIVE_AMBIENT_LAYERS) {
    return {
      ok: false,
      reason: "max_layers",
      maxLayers: MAX_ACTIVE_AMBIENT_LAYERS,
    };
  }

  const nextVolume = getEffectiveLayerVolume(prefs, id);
  return {
    ok: true,
    added: true,
    next: {
      ...prefs,
      selectedIds: [...prefs.selectedIds, id],
      volumes: {
        ...prefs.volumes,
        [id]: nextVolume,
      },
    },
  };
}

export function applyAmbientPreset(
  prefs: AmbientPreferences,
  presetId: string
): AmbientPreferences | null {
  const preset = AMBIENT_PRESETS.find((p) => p.id === presetId);
  if (!preset) return null;

  const layers = preset.layers.slice(0, MAX_ACTIVE_AMBIENT_LAYERS);
  const nextVolumes: Partial<Record<AmbientSoundId, number>> = {
    ...prefs.volumes,
  };
  for (const layer of layers) {
    nextVolumes[layer.id] = clampVolume(layer.volume);
  }

  return {
    ...prefs,
    selectedIds: layers.map((l) => l.id),
    volumes: nextVolumes,
  };
}

export function getAmbientStorageKey(userId?: string | null): string {
  const clean = userId?.trim();
  return clean ? `${AMBIENT_STORAGE_KEY}:${clean}` : AMBIENT_STORAGE_KEY;
}

export function readPersistedAmbientPreferences(
  userId?: string | null
): AmbientPreferences | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(getAmbientStorageKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AmbientPreferences>;
    return normalizeAmbientPreferences(parsed);
  } catch {
    return null;
  }
}

export function writePersistedAmbientPreferences(
  prefs: AmbientPreferences,
  userId?: string | null
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      getAmbientStorageKey(userId),
      JSON.stringify(normalizeAmbientPreferences(prefs))
    );
  } catch {
    // Quota ou modo privado: ignora silenciosamente
  }
}
