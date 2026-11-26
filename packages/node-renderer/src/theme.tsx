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

/**
 * Generate CSS variables (`--mare-<Name>-fg/bg`) and `.hl-<Name>` classes from a
 * `mare` `ThemeSnapshot` (`theme.get` / `theme/changed`).
 */
export function buildThemeStylesheet(theme: ThemeSnapshot): string {
  const vars: string[] = [];
  const rules: string[] = [];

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
      decls.push(`color: ${bg ?? "var(--mare-bg, var(--bg-app, #0c0e13))"};`);
      decls.push(`background-color: ${fg ?? "var(--mare-fg, var(--text, #e6e9f0))"};`);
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
      rules.push(`.${sanitizeHlClassName(name)} { ${decls.join(" ")} }`);
    }
  }

  return `:root {\n${vars.join("\n")}\n}\n${rules.join("\n")}\n`;
}

/**
 * Apply a `ThemeSnapshot` dynamically to the document `<style id="mare-theme-styles">` tag,
 * updating all rendered `.hl-*` nodes and `--mare-*` CSS custom properties in place.
 */
export function applyThemeToDocument(
  theme: ThemeSnapshot | null | undefined,
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined,
): void {
  if (!doc || !theme) return;
  const appearance = normalizeAppearance(theme.appearance);
  doc.documentElement.dataset.mareAppearance = appearance;
  doc.documentElement.style.colorScheme = appearance;

  let tag = doc.getElementById(STYLE_TAG_ID) as HTMLStyleElement | null;
  if (!tag) {
    tag = doc.createElement("style");
    tag.id = STYLE_TAG_ID;
    doc.head?.appendChild(tag);
  }
  const key = `${theme.revision}:${appearance}:${theme.active ?? ""}`;
  if (tag.dataset.themeKey === key && tag.textContent) return;
  tag.dataset.themeKey = key;
  tag.textContent = buildThemeStylesheet(theme);
}

const defaultAppearance: Accessor<ThemeAppearance> = () => "dark";
const ThemeAppearanceContext = createContext<Accessor<ThemeAppearance>>(defaultAppearance);

export function MareThemeProvider(props: {
  theme: ThemeSnapshot | null | undefined;
  children: JSX.Element;
}) {
  const appearance = createMemo(() => normalizeAppearance(props.theme?.appearance));
  createEffect(() => {
    if (props.theme) {
      applyThemeToDocument(props.theme);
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
