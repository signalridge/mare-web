import type { HighlighterCore, LanguageRegistration, ThemedToken } from "shiki/core";

let highlighterPromise: Promise<HighlighterCore> | null = null;
const MAX_HIGHLIGHT_CACHE = 400;
const MAX_CACHED_CODE_CHARS = 32_768;
/** Beyond these, synchronous Shiki tokenization would stall the main thread; render plain lines. */
export const MAX_HIGHLIGHT_CODE_CHARS = 100_000;
export const MAX_HIGHLIGHT_CODE_LINES = 5_000;
const highlightCache = new Map<string, ThemedToken[][]>();

function cacheHighlight(key: string, tokens: ThemedToken[][]): void {
  if (highlightCache.has(key)) highlightCache.delete(key);
  highlightCache.set(key, tokens);
  if (highlightCache.size > MAX_HIGHLIGHT_CACHE) {
    const oldest = highlightCache.keys().next().value;
    if (oldest !== undefined) highlightCache.delete(oldest);
  }
}

export type ThemeAppearance = "dark" | "light";

const THEME_BY_APPEARANCE: Record<ThemeAppearance, string> = {
  dark: "github-dark-default",
  light: "github-light-default",
};

const LANG_LOADERS: Record<string, () => Promise<{ default: LanguageRegistration[] }>> = {
  typescript: () => import("shiki/dist/langs/typescript.mjs"),
  javascript: () => import("shiki/dist/langs/javascript.mjs"),
  tsx: () => import("shiki/dist/langs/tsx.mjs"),
  jsx: () => import("shiki/dist/langs/jsx.mjs"),
  rust: () => import("shiki/dist/langs/rust.mjs"),
  lua: () => import("shiki/dist/langs/lua.mjs"),
  python: () => import("shiki/dist/langs/python.mjs"),
  bash: () => import("shiki/dist/langs/bash.mjs"),
  json: () => import("shiki/dist/langs/json.mjs"),
  toml: () => import("shiki/dist/langs/toml.mjs"),
  yaml: () => import("shiki/dist/langs/yaml.mjs"),
  markdown: () => import("shiki/dist/langs/markdown.mjs"),
  html: () => import("shiki/dist/langs/html.mjs"),
  css: () => import("shiki/dist/langs/css.mjs"),
  sql: () => import("shiki/dist/langs/sql.mjs"),
  diff: () => import("shiki/dist/langs/diff.mjs"),
  go: () => import("shiki/dist/langs/go.mjs"),
  c: () => import("shiki/dist/langs/c.mjs"),
  cpp: () => import("shiki/dist/langs/cpp.mjs"),
};

const LANG_ALIASES: Record<string, string> = {
  ts: "typescript",
  js: "javascript",
  sh: "bash",
  zsh: "bash",
  shell: "bash",
  rs: "rust",
  py: "python",
  md: "markdown",
  yml: "yaml",
};

function normalizeLang(lang?: string): string {
  const clean = (lang ?? "").trim().toLowerCase();
  return LANG_ALIASES[clean] ?? clean;
}

async function getHighlighter(): Promise<HighlighterCore> {
  if (!highlighterPromise) {
    highlighterPromise = (async () => {
      const [{ createHighlighterCore }, { createJavaScriptRegexEngine }, darkTheme, lightTheme] =
        await Promise.all([
          import("shiki/core"),
          import("shiki/engine/javascript"),
          import("shiki/dist/themes/github-dark-default.mjs"),
          import("shiki/dist/themes/github-light-default.mjs"),
        ]);
      return createHighlighterCore({
        themes: [darkTheme.default, lightTheme.default],
        langs: [],
        engine: createJavaScriptRegexEngine({ forgiving: true }),
      });
    })();
  }
  return highlighterPromise;
}

/**
 * Tokenize source code with Shiki Core + JS regex engine (no WASM, lazy per-language chunks),
 * falling back safely to plain monospace lines when a grammar is unavailable.
 */
function plainTokens(code: string): ThemedToken[][] {
  return code.split("\n").map((line) => [{ content: line, offset: 0 }]);
}

function exceedsLineLimit(code: string): boolean {
  let lines = 1;
  for (let i = code.indexOf("\n"); i !== -1; i = code.indexOf("\n", i + 1)) {
    if (++lines > MAX_HIGHLIGHT_CODE_LINES) return true;
  }
  return false;
}

export async function highlightCodeTokens(
  code: string,
  lang?: string,
  appearance: ThemeAppearance = "dark",
): Promise<ThemedToken[][]> {
  const normalized = normalizeLang(lang);
  const loader = LANG_LOADERS[normalized];
  if (!loader || code.length > MAX_HIGHLIGHT_CODE_CHARS || exceedsLineLimit(code)) {
    return plainTokens(code);
  }
  const cacheable = code.length <= MAX_CACHED_CODE_CHARS;
  const cacheKey = cacheable ? `${appearance}:${normalized}:${code}` : "";
  if (cacheable) {
    const cached = highlightCache.get(cacheKey);
    if (cached) {
      highlightCache.delete(cacheKey);
      highlightCache.set(cacheKey, cached);
      return cached;
    }
  }
  try {
    const hl = await getHighlighter();
    if (!hl.getLoadedLanguages().includes(normalized)) {
      const mod = await loader();
      await hl.loadLanguage(...mod.default);
    }
    const theme = THEME_BY_APPEARANCE[appearance] ?? THEME_BY_APPEARANCE.dark;
    const tokens = hl.codeToTokens(code, { lang: normalized, theme }).tokens;
    if (cacheable) cacheHighlight(cacheKey, tokens);
    return tokens;
  } catch {
    return plainTokens(code);
  }
}
