export interface PanelThemeStyleEntry {
  fg?: string;
  bg?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  reverse?: boolean;
}

export interface PanelThemeSnapshotInput {
  active?: string;
  appearance?: "dark" | "light" | string;
  dark?: string;
  light?: string;
  preference?: string;
  revision: number;
  styles: Record<string, PanelThemeStyleEntry>;
  syntax?: string;
  icons?: Record<string, unknown>;
  component?: unknown;
}

export interface SanitizedThemeSnapshot {
  active?: string;
  appearance: "dark" | "light";
  dark?: string;
  light?: string;
  preference?: string;
  revision: number;
  styles: Record<string, PanelThemeStyleEntry>;
  syntax?: string;
  icons: Record<string, string>;
}

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const SAFE_STYLE_KEY_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const FORBIDDEN_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isSafeThemeKey(key: string): boolean {
  return SAFE_STYLE_KEY_RE.test(key) && !FORBIDDEN_OBJECT_KEYS.has(key);
}

function setOwnDataProperty<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function sanitizeHexColor(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return HEX_COLOR_RE.test(trimmed) ? trimmed : undefined;
}

/**
 * Project a `ThemeSnapshot` into the iframe-safe token subset:
 * active/appearance/revision, validated `#hex` colors + boolean style flags, and plain-text icons.
 * Drops raw CSS, HTML, prototype-polluting keys, and `component` WireNodes.
 */
export function sanitizeThemeSnapshot(
  raw: PanelThemeSnapshotInput | SanitizedThemeSnapshot | null | undefined,
): SanitizedThemeSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw.revision !== "number" || !Number.isFinite(raw.revision)) return null;

  const styles: Record<string, PanelThemeStyleEntry> = {};
  if (raw.styles && typeof raw.styles === "object") {
    for (const [key, entry] of Object.entries(raw.styles)) {
      if (!isSafeThemeKey(key) || !entry || typeof entry !== "object") continue;
      const clean: PanelThemeStyleEntry = {};
      const fg = sanitizeHexColor(entry.fg);
      const bg = sanitizeHexColor(entry.bg);
      if (fg) clean.fg = fg;
      if (bg) clean.bg = bg;
      if (entry.bold === true) clean.bold = true;
      if (entry.dim === true) clean.dim = true;
      if (entry.italic === true) clean.italic = true;
      if (entry.underline === true) clean.underline = true;
      if (entry.strike === true) clean.strike = true;
      if (entry.reverse === true) clean.reverse = true;
      if (Object.keys(clean).length > 0) {
        setOwnDataProperty(styles, key, Object.freeze(clean));
      }
    }
  }

  const icons: Record<string, string> = {};
  if (raw.icons && typeof raw.icons === "object") {
    for (const [key, val] of Object.entries(raw.icons)) {
      if (isSafeThemeKey(key) && typeof val === "string") {
        setOwnDataProperty(icons, key, val);
      }
    }
  }

  return Object.freeze({
    ...(typeof raw.active === "string" ? { active: raw.active } : {}),
    appearance: raw.appearance === "light" ? "light" : "dark",
    ...(typeof raw.dark === "string" ? { dark: raw.dark } : {}),
    ...(typeof raw.light === "string" ? { light: raw.light } : {}),
    ...(typeof raw.preference === "string" ? { preference: raw.preference } : {}),
    revision: raw.revision,
    styles: Object.freeze(styles),
    ...(typeof raw.syntax === "string" ? { syntax: raw.syntax } : {}),
    icons: Object.freeze(icons),
  });
}
