import { createEffect, createMemo, createRoot, createSignal } from "solid-js";
import { en, type Messages, type TranslationKey } from "./en";

export type { Messages, TranslationKey };

export const SUPPORTED_LOCALES = ["en", "zh-CN", "ja"] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

/** localStorage key for the browser-local interface language override. */
export const LOCALE_STORAGE_KEY = "mare:locale-override";

export const LOCALE_LABELS: Record<SupportedLocale, string> = {
  en: "English",
  "zh-CN": "简体中文",
  ja: "日本語",
};

const CATALOG_LOADERS: Record<Exclude<SupportedLocale, "en">, () => Promise<Messages>> = {
  "zh-CN": async () => (await import("./zh-CN")).zhCN,
  ja: async () => (await import("./ja")).ja,
};

const loadedCatalogs = new Map<SupportedLocale, Messages>([["en", en]]);
const inflightLoads = new Map<SupportedLocale, Promise<void>>();

function isSupportedLocale(value: string | null | undefined): value is SupportedLocale {
  return value === "en" || value === "zh-CN" || value === "ja";
}

/**
 * Match a BCP 47 / POSIX locale tag against supported web locales:
 * exact tag first, then primary subtag (`ja-JP` -> `ja`, `zh-Hans` -> `zh-CN`).
 * Returns null for empty, `C`/`POSIX`, or unsupported tags (e.g. `ko`).
 */
export function matchSupportedLocale(tag: string | null | undefined): SupportedLocale | null {
  if (typeof tag !== "string") return null;
  const cleaned = tag.trim().split(".")[0]!.split("@")[0]!.replace(/_/g, "-").toLowerCase();
  if (!cleaned || cleaned === "c" || cleaned === "posix") return null;
  if (cleaned === "en") return "en";
  if (cleaned === "zh-cn") return "zh-CN";
  if (cleaned === "ja") return "ja";
  const primary = cleaned.split("-")[0]!;
  if (primary === "en") return "en";
  if (primary === "zh") return "zh-CN";
  if (primary === "ja") return "ja";
  return null;
}

export function resolveNavigatorLocale(langs?: readonly string[]): SupportedLocale {
  const candidates =
    langs ??
    (typeof navigator !== "undefined"
      ? navigator.languages && navigator.languages.length > 0
        ? navigator.languages
        : navigator.language
          ? [navigator.language]
          : []
      : []);
  for (const tag of candidates) {
    const matched = matchSupportedLocale(tag);
    if (matched) return matched;
  }
  return "en";
}

function readStoredLocaleOverride(): SupportedLocale | null {
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(LOCALE_STORAGE_KEY);
      if (isSupportedLocale(raw)) return raw;
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return null;
}

function writeStoredLocaleOverride(next: SupportedLocale | null): void {
  try {
    if (typeof localStorage !== "undefined") {
      if (next === null) localStorage.removeItem(LOCALE_STORAGE_KEY);
      else localStorage.setItem(LOCALE_STORAGE_KEY, next);
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
}

function syncHtmlLang(code: SupportedLocale): void {
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = code;
  }
}

const i18nStore = createRoot(() => {
  const [override, setOverride] = createSignal<SupportedLocale | null>(readStoredLocaleOverride());
  const [hostLocaleRaw, setHostLocaleRaw] = createSignal<string | null>(null);
  const [navigatorRev, setNavigatorRev] = createSignal(0);
  const [catalogRev, setCatalogRev] = createSignal(0);

  let seenHostLocale: string | null = null;

  const resolvedHostLocale = createMemo<SupportedLocale | null>(() =>
    matchSupportedLocale(hostLocaleRaw()),
  );

  const resolvedNavigator = createMemo<SupportedLocale>(() => {
    void navigatorRev();
    return resolveNavigatorLocale();
  });

  const activeLocale = createMemo<SupportedLocale>(() => {
    const local = override();
    if (local) return local;
    const host = resolvedHostLocale();
    if (host) return host;
    return resolvedNavigator();
  });

  const ensureLoaded = (code: SupportedLocale): Promise<void> => {
    if (loadedCatalogs.has(code)) return Promise.resolve();
    const existing = inflightLoads.get(code);
    if (existing) return existing;
    const loader = CATALOG_LOADERS[code as Exclude<SupportedLocale, "en">];
    const p = loader()
      .then((dict) => {
        loadedCatalogs.set(code, dict);
        setCatalogRev((n) => n + 1);
      })
      .finally(() => {
        inflightLoads.delete(code);
      });
    inflightLoads.set(code, p);
    return p;
  };

  createEffect(() => {
    const code = activeLocale();
    syncHtmlLang(code);
    void ensureLoaded(code);
  });

  const setLocalOverride = (next: SupportedLocale | null): void => {
    writeStoredLocaleOverride(next);
    setOverride(next);
  };

  const recordHost = (raw: string | null | undefined): void => {
    const next = typeof raw === "string" && raw.trim() ? raw.trim() : null;
    if (!next) return;
    if (seenHostLocale !== null && seenHostLocale !== next) {
      writeStoredLocaleOverride(null);
      setOverride(null);
    }
    seenHostLocale = next;
    setHostLocaleRaw(next);
  };

  const clearHost = (): void => {
    setHostLocaleRaw(null);
  };

  const reset = (): void => {
    seenHostLocale = null;
    setHostLocaleRaw(null);
    setOverride(readStoredLocaleOverride());
    setNavigatorRev((n) => n + 1);
  };

  const refreshFromEnvironment = (): void => {
    setNavigatorRev((n) => n + 1);
  };

  return {
    override,
    hostLocaleRaw,
    resolvedHostLocale,
    resolvedNavigator,
    activeLocale,
    catalogRev,
    ensureLoaded,
    setLocalOverride,
    recordHost,
    clearHost,
    reset,
    refreshFromEnvironment,
  };
});

/** Active resolved web locale (`"en" | "zh-CN" | "ja"`). Reactive Solid accessor. */
export const locale = i18nStore.activeLocale;

/** Current browser-local override (`null` means follow host, then navigator). */
export const localeOverride = i18nStore.override;

/** Raw locale tag last reported by the host (e.g. `"ja"`, `"ko"`, or `null`). */
export const hostLocale = i18nStore.hostLocaleRaw;

/** Supported locale resolved from the host tag, or `null` if unset/unsupported. */
export const supportedHostLocale = i18nStore.resolvedHostLocale;

/** Supported locale resolved from `navigator.languages`. */
export const navigatorLocale = i18nStore.resolvedNavigator;

/** Set or clear (`null`) the browser-local override and persist it in `localStorage`. */
export const setLocaleOverride = i18nStore.setLocalOverride;

/**
 * Record a host locale value (`locale.get` or retained/live `locale/changed`).
 * Compares by value: the first value seen preserves any local override; a later
 * different value clears the override and removes `LOCALE_STORAGE_KEY`.
 */
export const recordHostLocale = i18nStore.recordHost;

/** Clear the recorded host locale without resetting the seen-value tracker. */
export const clearHostLocale = i18nStore.clearHost;

/** Ensure the catalog chunk for `code` has finished loading. */
export const loadLocaleCatalog = i18nStore.ensureLoaded;

/** Re-read `navigator.languages` (e.g. after browser `languagechange`). */
export const refreshNavigatorLocale = i18nStore.refreshFromEnvironment;

/** Reset in-memory locale state from current `localStorage` and `navigator` (for tests). */
export const resetI18nState = i18nStore.reset;

/** Display label for a locale code (native name for supported locales, raw code otherwise). */
export function localeLabel(code: string): string {
  return isSupportedLocale(code) ? LOCALE_LABELS[code] : code;
}

export type TranslationParams = Record<string, string | number | boolean>;

/**
 * Translate a typed catalog key in the active locale with `{name}` interpolation.
 * Falls back to English while a non-English catalog chunk is still loading.
 */
export function t(key: TranslationKey, params?: TranslationParams): string {
  i18nStore.catalogRev();
  const code = i18nStore.activeLocale();
  const dict = loadedCatalogs.get(code) ?? en;
  const template = dict[key] ?? en[key];
  if (!params) return template;
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match,
  );
}

/** Format a number using the active locale's conventions. */
export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  const code = i18nStore.activeLocale();
  try {
    return new Intl.NumberFormat(code, options).format(value);
  } catch {
    return String(value);
  }
}

/** Return the compact English/localized count string using separate singular/plural keys. */
export function tCount(
  count: number,
  oneKey: TranslationKey,
  otherKey: TranslationKey,
  params?: TranslationParams,
): string {
  return t(count === 1 ? oneKey : otherKey, { count, ...params });
}
