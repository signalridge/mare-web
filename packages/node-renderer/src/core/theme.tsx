import { createContext, createEffect, createMemo, useContext, type Accessor, type JSX } from "solid-js";
import type { ThemeAppearance } from "./highlight";
import { sanitizeHlClassName } from "./style";
import type { ThemeSnapshot, ThemeStyleEntry } from "./types";

const STYLE_TAG_ID = "mare-theme-styles";

export function normalizeAppearance(raw: string | undefined): ThemeAppearance {
  return raw === "light" ? "light" : "dark";
}

function sanitizeKey(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function isSafeCssColor(c: string | undefined): string | undefined {
  if (!c) return undefined;
  const trimmed = c.trim();
  if (/^#[0-9a-fA-F]{3,8}$/.test(trimmed)) return trimmed;
  return undefined;
}

function parseHexRgb(hex: string): { r: number; g: number; b: number } | null {
  const h = hex.trim().replace(/^#/, "");
  if (h.length === 3 || h.length === 4) {
    const r = parseInt(h[0]! + h[0]!, 16);
    const g = parseInt(h[1]! + h[1]!, 16);
    const b = parseInt(h[2]! + h[2]!, 16);
    return Number.isNaN(r + g + b) ? null : { r, g, b };
  }
  if (h.length === 6 || h.length === 8) {
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    return Number.isNaN(r + g + b) ? null : { r, g, b };
  }
  return null;
}

function srgbChannelToLinear(c255: number): number {
  const c = c255 / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function hexLuminance(hex: string | undefined): number | null {
  if (!hex) return null;
  const rgb = parseHexRgb(hex);
  if (!rgb) return null;
  const r = srgbChannelToLinear(rgb.r);
  const g = srgbChannelToLinear(rgb.g);
  const b = srgbChannelToLinear(rgb.b);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function luminanceRatio(l1: number, l2: number): number {
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

/**
 * Nudge a `#hex` foreground color toward crisp light/dark text if its WCAG contrast ratio
 * against the worst-case surface luminance falls below `minRatio`.
 */
function ensureContrastHex(fgHex: string, surfaceLum: number, isLight: boolean, minRatio = 4.7): string {
  const rgb = parseHexRgb(fgHex);
  const fgLum = hexLuminance(fgHex);
  if (!rgb || fgLum === null) return fgHex;
  if (luminanceRatio(fgLum, surfaceLum) >= minRatio) return fgHex;
  const target = isLight ? { r: 17, g: 17, b: 19 } : { r: 242, g: 242, b: 245 };
  let lo = 0;
  let hi = 1;
  let best = fgHex;
  for (let i = 0; i < 16; i += 1) {
    const mid = (lo + hi) / 2;
    const candidate = rgbToHex(
      rgb.r + (target.r - rgb.r) * mid,
      rgb.g + (target.g - rgb.g) * mid,
      rgb.b + (target.b - rgb.b) * mid,
    );
    const candLum = hexLuminance(candidate) ?? fgLum;
    if (luminanceRatio(candLum, surfaceLum) >= minRatio) {
      best = candidate;
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return best;
}

/**
 * Convert a `#rgb` / `#rrggbb` color into CSS Color 4 `oklch(L C H)` using the
 * Björn Ottosson linear-sRGB -> OKLab matrix so mare themes map cleanly into
 * Tailwind CSS v4 `@theme` + `color-mix(in oklch, ...)`.
 */
export function hexToOklch(hex: string): string | undefined {
  const rgb = parseHexRgb(hex);
  if (!rgb) return undefined;
  const r = srgbChannelToLinear(rgb.r);
  const g = srgbChannelToLinear(rgb.g);
  const b = srgbChannelToLinear(rgb.b);

  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const bk = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;

  const C = Math.hypot(a, bk);
  let H = (Math.atan2(bk, a) * 180) / Math.PI;
  if (H < 0) H += 360;

  const lStr = Math.max(0, Math.min(1, L)).toFixed(4);
  const cStr = C.toFixed(4);
  const hStr = C < 0.0005 ? "0" : H.toFixed(2);
  return `oklch(${lStr} ${cStr} ${hStr})`;
}

/**
 * Determine actual visual appearance (`dark` | `light`) from a `ThemeSnapshot`.
 * `mare --web-listen` reports terminal `appearance` ("dark" in headless mode) even when
 * the user selects a light theme, so inspect resolved surface/text luminances as well.
 */
export function resolveThemeAppearance(theme: ThemeSnapshot | null | undefined): ThemeAppearance {
  if (!theme) return "dark";
  if (theme.appearance === "light") return "light";
  const codeBgLum = hexLuminance(isSafeCssColor(theme.styles?.MareCodeBlock?.bg));
  if (codeBgLum !== null) {
    if (codeBgLum > 0.45) return "light";
    if (codeBgLum < 0.25) return "dark";
  }
  const selBgLum = hexLuminance(
    isSafeCssColor(theme.styles?.MareUserMessage?.bg ?? theme.styles?.MareSelection?.bg),
  );
  if (selBgLum !== null && selBgLum > 0.45) return "light";
  const mutedLum = hexLuminance(isSafeCssColor(theme.styles?.MareMuted?.fg ?? theme.styles?.MareText?.fg));
  if (mutedLum !== null && mutedLum < 0.25) return "light";
  return normalizeAppearance(theme.appearance);
}

/**
 * Generate CSS variables (`--mare-<Name>-fg/bg`), derived `oklch` design tokens for
 * Tailwind v4 `@theme`, and `.hl-*` classes from a `mare` `ThemeSnapshot`.
 */
export function buildThemeStylesheet(theme: ThemeSnapshot): string {
  const vars: string[] = [];
  const rules: string[] = [];
  const appearance = resolveThemeAppearance(theme);
  const isLight = appearance === "light";

  const textFg = isSafeCssColor(theme.styles?.MareText?.fg);
  const codeBg = isSafeCssColor(theme.styles?.MareCodeBlock?.bg);
  if (textFg) vars.push(`  --mare-fg: ${textFg};`);
  if (codeBg) vars.push(`  --mare-bg: ${codeBg};`);

  for (const [name, entry] of Object.entries(theme.styles ?? {}) as Array<[string, ThemeStyleEntry]>) {
    if (!entry || typeof entry !== "object") continue;
    const key = sanitizeKey(name);
    const fg = isSafeCssColor(entry.fg);
    const bg = isSafeCssColor(entry.bg);
    if (fg) vars.push(`  --mare-${key}-fg: ${fg};`);
    if (bg) vars.push(`  --mare-${key}-bg: ${bg};`);

    const decls: string[] = [];
    if (entry.reverse) {
      decls.push(`color: ${bg ?? "var(--mare-bg, var(--bg-app))"};`);
      decls.push(`background-color: ${fg ?? "var(--mare-fg, var(--text))"};`);
    } else {
      if (fg) decls.push(`color: var(--mare-${key}-fg);`);
      if (bg) decls.push(`background-color: var(--mare-${key}-bg);`);
    }
    if (entry.bold) decls.push("font-weight: 700;");
    if (entry.dim) decls.push("opacity: 0.72;");
    if (entry.italic) decls.push("font-style: italic;");
    const decos: string[] = [];
    if (entry.underline) decos.push("underline");
    if (entry.strike) decos.push("line-through");
    if (decos.length > 0) decls.push(`text-decoration: ${decos.join(" ")};`);

    if (decls.length > 0) {
      rules.push(
        `:where(:root[data-mare-appearance="${appearance}"]) .${sanitizeHlClassName(name)} { ${decls.join(" ")} }`,
      );
    }
  }

  // Derive full oklch semantic palette for Tailwind v4 @theme from Mare* styles.
  const rawCodeBgHex = isSafeCssColor(theme.styles?.MareCodeBlock?.bg);
  const rawCodeBgLum = hexLuminance(rawCodeBgHex);
  const worstCaseSurfaceLum = isLight
    ? Math.min(0.68, rawCodeBgLum ?? 0.85)
    : Math.max(0.075, (rawCodeBgLum ?? 0.015) + 0.06);
  const styleOklch = (name: string, channel: "fg" | "bg", minContrast = 0): string | undefined => {
    const raw = isSafeCssColor(theme.styles?.[name]?.[channel]);
    if (!raw) return undefined;
    const adjusted = minContrast > 0 ? ensureContrastHex(raw, worstCaseSurfaceLum, isLight, minContrast) : raw;
    return hexToOklch(adjusted);
  };
  const accentOk =
    styleOklch("MareAccent", "fg", 4.8) ??
    styleOklch("MareTitle", "fg", 4.8) ??
    (isLight ? "oklch(0.45 0.16 212)" : "oklch(0.74 0.145 205)");
  const codeBgOk =
    styleOklch("MareCodeBlock", "bg") ??
    (isLight ? "oklch(0.958 0.006 250)" : "oklch(0.145 0.014 252)");
  const fgOk =
    styleOklch("MareText", "fg", 5.5) ??
    (isLight ? "oklch(0.21 0.018 252)" : "oklch(0.92 0.012 248)");
  const bgApp = isLight
    ? `color-mix(in oklch, ${codeBgOk} 28%, oklch(0.985 0.003 250))`
    : `color-mix(in oklch, ${codeBgOk} 82%, oklch(0.16 0.014 252))`;
  const bgSurface = isLight
    ? `oklch(0.998 0.002 250)`
    : `color-mix(in oklch, ${bgApp} 92%, white)`;
  const bgElevated = isLight
    ? `color-mix(in oklch, ${codeBgOk} 54%, white)`
    : `color-mix(in oklch, ${bgApp} 84%, white)`;
  const bgHover = isLight
    ? `color-mix(in oklch, ${codeBgOk} 76%, white)`
    : `color-mix(in oklch, ${bgApp} 76%, white)`;

  const mutedOk =
    styleOklch("MareMuted", "fg", 4.8) ??
    `color-mix(in oklch, ${fgOk} 90%, ${bgApp})`;
  const dimOk =
    styleOklch("MareDim", "fg", 4.8) ??
    `color-mix(in oklch, ${fgOk} 82%, ${bgApp})`;
  const borderSeedOk =
    styleOklch("MareBorder", "fg") ??
    `color-mix(in oklch, ${fgOk} 26%, ${bgApp})`;
  const selectionOk =
    styleOklch("MareUserMessage", "bg") ??
    styleOklch("MareSelection", "bg") ??
    `color-mix(in oklch, ${accentOk} ${isLight ? "14%" : "18%"}, ${codeBgOk})`;
  const onColorOk =
    styleOklch("MareModeReadOnly", "fg") ??
    (isLight ? "oklch(0.99 0.002 250)" : "oklch(0.15 0.02 220)");
  const successOk =
    styleOklch("MareSuccess", "fg", 4.8) ??
    (isLight ? "oklch(0.44 0.14 156)" : "oklch(0.78 0.135 156)");
  const warningOk =
    styleOklch("MareWarning", "fg", 4.8) ??
    (isLight ? "oklch(0.48 0.14 70)" : "oklch(0.83 0.13 78)");
  const dangerOk =
    styleOklch("MareError", "fg", 4.8) ??
    (isLight ? "oklch(0.48 0.19 18)" : "oklch(0.71 0.175 18)");
  const infoOk =
    styleOklch("MareInfo", "fg", 4.8) ??
    styleOklch("MareLink", "fg", 4.8) ??
    (isLight ? "oklch(0.45 0.14 232)" : "oklch(0.76 0.115 225)");
  const diffAddBgOk =
    styleOklch("MareDiffAdd", "bg") ?? `color-mix(in oklch, ${successOk} 15%, transparent)`;
  const diffAddFgOk = styleOklch("MareDiffAddText", "fg", 4.8) ?? successOk;
  const diffDelBgOk =
    styleOklch("MareDiffDelete", "bg") ?? `color-mix(in oklch, ${dangerOk} 15%, transparent)`;
  const diffDelFgOk = styleOklch("MareDiffDeleteText", "fg", 4.8) ?? dangerOk;

  const appTokens = [
    `  --bg-app: ${bgApp};`,
    `  --bg-surface: ${bgSurface};`,
    `  --bg-elevated: ${bgElevated};`,
    `  --bg-hover: ${bgHover};`,
    `  --bg-code: ${codeBgOk};`,
    `  --border: color-mix(in oklch, ${borderSeedOk} ${isLight ? "26%" : "30%"}, ${bgApp});`,
    `  --border-strong: color-mix(in oklch, ${borderSeedOk} ${isLight ? "46%" : "52%"}, ${bgApp});`,
    `  --text: ${fgOk};`,
    `  --text-muted: ${mutedOk};`,
    `  --text-dim: ${dimOk};`,
    `  --accent: ${accentOk};`,
    `  --accent-fg: ${onColorOk};`,
    `  --accent-bg: color-mix(in oklch, ${accentOk} 15%, transparent);`,
    `  --info: ${infoOk};`,
    `  --success: ${successOk};`,
    `  --success-bg: color-mix(in oklch, ${successOk} 14%, transparent);`,
    `  --warning: ${warningOk};`,
    `  --warning-bg: color-mix(in oklch, ${warningOk} 14%, transparent);`,
    `  --danger: ${dangerOk};`,
    `  --danger-bg: color-mix(in oklch, ${dangerOk} 14%, transparent);`,
    `  --diff-add-bg: ${diffAddBgOk};`,
    `  --diff-add-text: ${diffAddFgOk};`,
    `  --diff-del-bg: ${diffDelBgOk};`,
    `  --diff-del-text: ${diffDelFgOk};`,
    `  --user-bg: color-mix(in oklch, ${selectionOk} ${isLight ? "42%" : "55%"}, ${bgSurface});`,
  ];

  return `:where(:root[data-mare-appearance="${appearance}"]) {\n${vars.join("\n")}\n${appTokens.join("\n")}\n}\n${rules.join("\n")}\n`;
}

function suppressTransitionsForThemeSwitch(doc: Document, apply: () => void): void {
  const style = doc.createElement("style");
  style.append(doc.createTextNode("*,*::before,*::after{transition:none !important}"));
  doc.head?.appendChild(style);
  try {
    apply();
    void doc.body?.offsetHeight;
  } finally {
    const cleanup = () => style.remove();
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => requestAnimationFrame(cleanup));
    } else {
      setTimeout(cleanup, 0);
    }
  }
}

/**
 * Apply a `ThemeSnapshot` dynamically to the document `<style id="mare-theme-styles">` tag,
 * updating all rendered `.hl-*` nodes, `oklch` design tokens, and `--mare-*` properties in place.
 */
export function applyThemeToDocument(
  theme: ThemeSnapshot | null | undefined,
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined,
  appearanceOverride?: ThemeAppearance | null,
): void {
  if (!doc || !theme) return;
  const themeAppearance = resolveThemeAppearance(theme);
  const effectiveAppearance = appearanceOverride ?? themeAppearance;

  let tag = doc.getElementById(STYLE_TAG_ID) as HTMLStyleElement | null;
  const hadPreviousTheme = Boolean(tag?.dataset.themeKey);
  if (!tag) {
    tag = doc.createElement("style");
    tag.id = STYLE_TAG_ID;
    doc.head?.appendChild(tag);
  }
  const key = `${theme.revision}:${themeAppearance}:${theme.active ?? ""}`;
  if (tag.dataset.themeKey === key && tag.textContent) {
    if (doc.documentElement.dataset.mareAppearance !== effectiveAppearance) {
      suppressTransitionsForThemeSwitch(doc, () => {
        doc.documentElement.dataset.mareAppearance = effectiveAppearance;
        doc.documentElement.style.colorScheme = effectiveAppearance;
      });
    }
    return;
  }

  const commit = () => {
    doc.documentElement.dataset.mareAppearance = effectiveAppearance;
    doc.documentElement.style.colorScheme = effectiveAppearance;
    tag!.dataset.themeKey = key;
    tag!.textContent = buildThemeStylesheet(theme);
  };

  if (hadPreviousTheme) {
    suppressTransitionsForThemeSwitch(doc, commit);
  } else {
    commit();
  }
}

const defaultAppearance: Accessor<ThemeAppearance> = () => "dark";
const ThemeAppearanceContext = createContext<Accessor<ThemeAppearance>>(defaultAppearance);

export function MareThemeProvider(props: {
  theme: ThemeSnapshot | null | undefined;
  appearanceOverride?: ThemeAppearance | null;
  children: JSX.Element;
}) {
  const appearance = createMemo<ThemeAppearance>(
    () => props.appearanceOverride ?? resolveThemeAppearance(props.theme),
  );
  createEffect(() => {
    if (props.theme) {
      applyThemeToDocument(props.theme, undefined, props.appearanceOverride);
    } else if (props.appearanceOverride && typeof document !== "undefined") {
      document.documentElement.dataset.mareAppearance = props.appearanceOverride;
      document.documentElement.style.colorScheme = props.appearanceOverride;
    }
  });
  return (
    <ThemeAppearanceContext.Provider value={appearance}>
      {props.children}
    </ThemeAppearanceContext.Provider>
  );
}

export function useThemeAppearance(): Accessor<ThemeAppearance> {
  return useContext(ThemeAppearanceContext);
}
