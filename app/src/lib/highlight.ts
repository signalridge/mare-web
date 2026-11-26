import type { HighlighterCore, LanguageRegistration, ThemedToken } from "shiki/core";

let highlighterPromise: Promise<HighlighterCore> | null = null;

const THEME = "github-dark-default";

const LANG_LOADERS: Record<string, () => Promise<{ default: LanguageRegistration[] }>> = {
  typescript: () => import("@shikijs/langs/typescript"),
  javascript: () => import("@shikijs/langs/javascript"),
  tsx: () => import("@shikijs/langs/tsx"),
  jsx: () => import("@shikijs/langs/jsx"),
  rust: () => import("@shikijs/langs/rust"),
  lua: () => import("@shikijs/langs/lua"),
  python: () => import("@shikijs/langs/python"),
  bash: () => import("@shikijs/langs/bash"),
  json: () => import("@shikijs/langs/json"),
  toml: () => import("@shikijs/langs/toml"),
  yaml: () => import("@shikijs/langs/yaml"),
  markdown: () => import("@shikijs/langs/markdown"),
  html: () => import("@shikijs/langs/html"),
  css: () => import("@shikijs/langs/css"),
  sql: () => import("@shikijs/langs/sql"),
  diff: () => import("@shikijs/langs/diff"),
  go: () => import("@shikijs/langs/go"),
  c: () => import("@shikijs/langs/c"),
  cpp: () => import("@shikijs/langs/cpp"),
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
      const [{ createHighlighterCore }, { createJavaScriptRegexEngine }, theme] = await Promise.all([
        import("shiki/core"),
        import("shiki/engine/javascript"),
        import("@shikijs/themes/github-dark-default"),
      ]);
      return createHighlighterCore({
        themes: [theme.default],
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
export async function highlightCodeTokens(
  code: string,
  lang?: string,
): Promise<ThemedToken[][]> {
  const normalized = normalizeLang(lang);
  const loader = LANG_LOADERS[normalized];
  if (!loader) {
    return code.split("\n").map((line) => [{ content: line, offset: 0 }]);
  }
  try {
    const hl = await getHighlighter();
    if (!hl.getLoadedLanguages().includes(normalized)) {
      const mod = await loader();
      await hl.loadLanguage(...mod.default);
    }
    return hl.codeToTokens(code, { lang: normalized, theme: THEME }).tokens;
  } catch {
    return code.split("\n").map((line) => [{ content: line, offset: 0 }]);
  }
}
