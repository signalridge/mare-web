import type { JSX } from "solid-js";
import type { ThemeSnapshot, WireStyle, WireStyleTable } from "./types";

/** Short slot aliases matching `crates/mare-shared/src/style/theme.rs` `ALIASES`. */
export const STYLE_ALIASES: Record<string, string> = {
  text: "MareText",
  accent: "MareAccent",
  muted: "MareMuted",
  dim: "MareDim",
  subtle: "MareSubtle",
  border: "MareBorder",
  error: "MareError",
  warning: "MareWarning",
  success: "MareSuccess",
  info: "MareInfo",
  user_bg: "MareUserMessage",
  code_bg: "MareCodeBlock",
  inline_code: "MareInlineCode",
  link: "MareLink",
  heading: "MareHeading",
  quote: "MareQuote",
  diff_add_bg: "MareDiffAdd",
  diff_del_bg: "MareDiffDelete",
  diff_add_fg: "MareDiffAddText",
  diff_del_fg: "MareDiffDeleteText",
  diff_add_word: "MareDiffAddWord",
  diff_del_word: "MareDiffDeleteWord",
  selection_bg: "MareSelection",
};

const ANSI_16 = [
  "#181825",
  "#f38ba8",
  "#a6e3a1",
  "#f9e2af",
  "#89b4fa",
  "#cba6f7",
  "#94e2d5",
  "#bac2de",
  "#585b70",
  "#f38ba8",
  "#a6e3a1",
  "#f9e2af",
  "#89b4fa",
  "#cba6f7",
  "#94e2d5",
  "#cdd6f4",
];

export function resolveHighlightName(name?: string): string | undefined {
  if (!name) return undefined;
  return STYLE_ALIASES[name] ?? name;
}

export function sanitizeHlClassName(name: string): string {
  const safe = name.replace(/[^a-zA-Z0-9_-]/g, "_");
  return `hl-${safe}`;
}

export function resolveColorValue(raw: string | number | undefined): string | undefined {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const idx = Math.max(0, Math.min(255, Math.floor(raw)));
    if (idx < 16) return ANSI_16[idx];
    return undefined;
  }
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const trimmed = raw.trim();
  if (/^#[0-9a-fA-F]{3,8}$/.test(trimmed)) return trimmed;
  const mapped = STYLE_ALIASES[trimmed] ?? trimmed;
  if (mapped.startsWith("Mare")) {
    return `var(--mare-${mapped.replace(/[^a-zA-Z0-9_-]/g, "_")}-fg)`;
  }
  return undefined;
}

export function isSafeHttpUrl(url: string | undefined | null): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return null;
}

export interface ResolvedSpanStyle {
  className?: string;
  style?: JSX.CSSProperties;
  link?: string;
}

/**
 * Resolve `mare.ui.Span` / `Line` style values identically to `mare-binding/src/ui_node.rs:25-61`:
 * string -> named style (`Mare*` or short alias);
 * table -> base `hl` named style layered with fg/bg/bold/dim/italic/underline/strike/reverse/link.
 */
export function resolveWireStyle(
  spec: WireStyle,
  _theme?: ThemeSnapshot | null,
): ResolvedSpanStyle {
  if (!spec) return {};
  if (typeof spec === "string") {
    const hl = resolveHighlightName(spec);
    return hl ? { className: sanitizeHlClassName(hl) } : {};
  }

  const tbl: WireStyleTable = spec;
  const hl = resolveHighlightName(tbl.hl);
  const className = hl ? sanitizeHlClassName(hl) : undefined;
  const css: JSX.CSSProperties = {};

  const fg = resolveColorValue(tbl.fg);
  const bg = resolveColorValue(tbl.bg);
  if (tbl.reverse) {
    css.color = bg ?? "var(--mare-bg, var(--bg, #111318))";
    css["background-color"] = fg ?? "var(--mare-fg, var(--text, #e6edf3))";
  } else {
    if (fg) css.color = fg;
    if (bg) css["background-color"] = bg;
  }

  if (tbl.bold) css["font-weight"] = "700";
  if (tbl.dim) css.opacity = "0.72";
  if (tbl.italic) css["font-style"] = "italic";

  const decorations: string[] = [];
  if (tbl.underline) decorations.push("underline");
  if (tbl.strike) decorations.push("line-through");
  if (decorations.length > 0) {
    css["text-decoration"] = decorations.join(" ");
  }

  const link = isSafeHttpUrl(tbl.link) ?? undefined;
  return {
    className,
    style: Object.keys(css).length > 0 ? css : undefined,
    link,
  };
}
