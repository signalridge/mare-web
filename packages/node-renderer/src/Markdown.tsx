import { createEffect, createMemo, createSignal, For, Match, onCleanup, Show, Switch, type JSX } from "solid-js";
import { marked, type Token, type Tokens } from "marked";
import type { ThemedToken } from "shiki/core";
import { highlightCodeTokens, type ThemeAppearance } from "./highlight";
import { useThemeAppearance } from "./theme";
import type { PresentedMarkdownBlock, WireNode } from "./types";

const STREAMING_RENDER_INTERVAL_MS = 80;
const textEncoder = new TextEncoder();

function utf8Len(s: string): number {
  return textEncoder.encode(s).length;
}

export function isSafeHref(href: string | undefined | null): string | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (/^(https?:|mailto:|#)/i.test(trimmed)) return trimmed;
  return null;
}

export function CodeBlock(props: {
  code: string;
  lang?: string;
  deferHighlight?: boolean;
  appearance?: ThemeAppearance;
}) {
  const themeAppearance = useThemeAppearance();
  const [tokens, setTokens] = createSignal<ThemedToken[][]>(
    props.code.split("\n").map((line) => [{ content: line, offset: 0 }]),
  );
  const [copied, setCopied] = createSignal(false);

  createEffect(() => {
    const code = props.code;
    const lang = props.lang;
    const appearance = props.appearance ?? themeAppearance();
    const defer = Boolean(props.deferHighlight);
    if (defer) {
      setTokens(code.split("\n").map((line) => [{ content: line, offset: 0 }]));
      return;
    }
    let cancelled = false;
    void highlightCodeTokens(code, lang, appearance).then((res) => {
      if (!cancelled) setTokens(res);
    });
    return () => {
      cancelled = true;
    };
  });

  const copyCode = async () => {
    try {
      await navigator.clipboard?.writeText(props.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard may be unavailable in non-HTTPS or test environments.
    }
  };

  return (
    <div class="code-block" data-component="code-block">
      <div class="code-block-header">
        <span>{props.lang || "text"}</span>
        <button type="button" class="btn btn-ghost btn-sm" onClick={copyCode}>
          {copied() ? "Copied" : "Copy"}
        </button>
      </div>
      <pre>
        <code>
          <For each={tokens()}>
            {(line, idx) => (
              <>
                <For each={line}>
                  {(tok) => <span style={tok.color ? { color: tok.color } : undefined}>{tok.content}</span>}
                </For>
                <Show when={idx() < tokens().length - 1}>{"\n"}</Show>
              </>
            )}
          </For>
        </code>
      </pre>
    </div>
  );
}

function InlineTokens(props: { tokens?: Token[] }): JSX.Element {
  return (
    <For each={props.tokens ?? []}>
      {(tok) => (
        <Switch fallback={<>{tok.raw}</>}>
          <Match when={tok.type === "text"}>
            <Show
              when={"tokens" in tok && Array.isArray((tok as Tokens.Text).tokens)}
              fallback={<>{(tok as Tokens.Text).text}</>}
            >
              <InlineTokens tokens={(tok as Tokens.Text).tokens} />
            </Show>
          </Match>
          <Match when={tok.type === "strong"}>
            <strong>
              <InlineTokens tokens={(tok as Tokens.Strong).tokens} />
            </strong>
          </Match>
          <Match when={tok.type === "em"}>
            <em>
              <InlineTokens tokens={(tok as Tokens.Em).tokens} />
            </em>
          </Match>
          <Match when={tok.type === "del"}>
            <del>
              <InlineTokens tokens={(tok as Tokens.Del).tokens} />
            </del>
          </Match>
          <Match when={tok.type === "codespan"}>
            <code class="md-inline-code">{(tok as Tokens.Codespan).text}</code>
          </Match>
          <Match when={tok.type === "br"}>
            <br />
          </Match>
          <Match when={tok.type === "link"}>
            <Show
              when={isSafeHref((tok as Tokens.Link).href)}
              fallback={<InlineTokens tokens={(tok as Tokens.Link).tokens} />}
            >
              {(href) => (
                <a href={href()} target="_blank" rel="noopener noreferrer">
                  <InlineTokens tokens={(tok as Tokens.Link).tokens} />
                </a>
              )}
            </Show>
          </Match>
        </Switch>
      )}
    </For>
  );
}

interface PositionedToken {
  tok: Token;
  startByte: number;
  endByte: number;
}

function indexTokenBytes(tokens: Token[]): PositionedToken[] {
  let cursor = 0;
  return tokens.map((tok) => {
    const startByte = cursor;
    cursor += utf8Len(tok.raw ?? "");
    return { tok, startByte, endByte: cursor };
  });
}

function normalizePresentedBlocks(
  blocks?: PresentedMarkdownBlock[] | Record<string, WireNode>,
): PresentedMarkdownBlock[] {
  if (!blocks) return [];
  if (Array.isArray(blocks)) return blocks;
  return Object.entries(blocks)
    .map(([k, node]) => ({ start: Number(k), node }))
    .filter((b) => Number.isFinite(b.start))
    .sort((a, b) => a.start - b.start);
}

function BlockTokens(props: {
  tokens: Token[];
  streaming?: boolean;
  appearance?: ThemeAppearance;
  presentedBlocks?: PresentedMarkdownBlock[];
  renderNode?: (node: WireNode) => JSX.Element;
  renderCodeBlock?: (code: string, lang: string | undefined, defer: boolean) => JSX.Element | undefined;
}): JSX.Element {
  const positioned = createMemo(() => indexTokenBytes(props.tokens));

  const findPresented = (entry: PositionedToken): WireNode | undefined => {
    if (!props.presentedBlocks || props.presentedBlocks.length === 0 || !props.renderNode) return undefined;
    const hit = props.presentedBlocks.find(
      (b) => b.start >= entry.startByte && b.start < entry.endByte,
    );
    return hit?.node;
  };

  return (
    <For each={positioned()}>
      {(entry, idx) => {
        const tok = entry.tok;
        const presented = () => (tok.type === "code" ? findPresented(entry) : undefined);
        return (
          <Switch fallback={<p>{tok.raw}</p>}>
            <Match when={tok.type === "space"}>{null}</Match>
            <Match when={tok.type === "hr"}>
              <hr />
            </Match>
            <Match when={tok.type === "heading"}>
              <Switch fallback={<h4><InlineTokens tokens={(tok as Tokens.Heading).tokens} /></h4>}>
                <Match when={(tok as Tokens.Heading).depth === 1}>
                  <h1><InlineTokens tokens={(tok as Tokens.Heading).tokens} /></h1>
                </Match>
                <Match when={(tok as Tokens.Heading).depth === 2}>
                  <h2><InlineTokens tokens={(tok as Tokens.Heading).tokens} /></h2>
                </Match>
                <Match when={(tok as Tokens.Heading).depth === 3}>
                  <h3><InlineTokens tokens={(tok as Tokens.Heading).tokens} /></h3>
                </Match>
              </Switch>
            </Match>
            <Match when={tok.type === "paragraph"}>
              <p>
                <InlineTokens tokens={(tok as Tokens.Paragraph).tokens} />
              </p>
            </Match>
            <Match when={tok.type === "text"}>
              <Show
                when={Array.isArray((tok as { tokens?: Token[] }).tokens) && (tok as { tokens?: Token[] }).tokens!.length > 0}
                fallback={<>{tok.raw}</>}
              >
                <InlineTokens tokens={(tok as { tokens: Token[] }).tokens} />
              </Show>
            </Match>
            <Match when={tok.type === "code"}>
              <Show
                when={presented() !== undefined && props.renderNode}
                fallback={(() => {
                  const code = (tok as Tokens.Code).text;
                  const lang = (tok as Tokens.Code).lang;
                  const defer = Boolean(props.streaming && idx() === positioned().length - 1);
                  return (
                    props.renderCodeBlock?.(code, lang, defer) ?? (
                      <CodeBlock
                        code={code}
                        lang={lang}
                        appearance={props.appearance}
                        deferHighlight={defer}
                      />
                    )
                  );
                })()}
              >
                <div class="presented-block" data-component="presented-block">
                  {props.renderNode!(presented()!)}
                </div>
              </Show>
            </Match>
            <Match when={tok.type === "blockquote"}>
              <blockquote>
                <BlockTokens tokens={(tok as Tokens.Blockquote).tokens} appearance={props.appearance} />
              </blockquote>
            </Match>
            <Match when={tok.type === "list"}>
              <Show
                when={(tok as Tokens.List).ordered}
                fallback={
                  <ul>
                    <For each={(tok as Tokens.List).items}>
                      {(item) => (
                        <li>
                          <BlockTokens tokens={item.tokens} appearance={props.appearance} />
                        </li>
                      )}
                    </For>
                  </ul>
                }
              >
                <ol start={(tok as Tokens.List).start || 1}>
                  <For each={(tok as Tokens.List).items}>
                    {(item) => (
                      <li>
                        <BlockTokens tokens={item.tokens} appearance={props.appearance} />
                      </li>
                    )}
                  </For>
                </ol>
              </Show>
            </Match>
            <Match when={tok.type === "table"}>
              <table>
                <thead>
                  <tr>
                    <For each={(tok as Tokens.Table).header}>
                      {(cell) => (
                        <th>
                          <InlineTokens tokens={cell.tokens} />
                        </th>
                      )}
                    </For>
                  </tr>
                </thead>
                <tbody>
                  <For each={(tok as Tokens.Table).rows}>
                    {(row) => (
                      <tr>
                        <For each={row}>
                          {(cell) => (
                            <td>
                              <InlineTokens tokens={cell.tokens} />
                            </td>
                          )}
                        </For>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </Match>
          </Switch>
        );
      }}
    </For>
  );
}

/**
 * Renders Markdown safely via `marked.lexer` tokens (no raw HTML injection).
 * Throttles lexing during active streaming and optionally replaces fenced code
 * blocks matching byte offsets with `presented_markdown` child Nodes.
 */
export function Markdown(props: {
  text: string;
  streaming?: boolean;
  appearance?: ThemeAppearance;
  presentedBlocks?: PresentedMarkdownBlock[] | Record<string, WireNode>;
  renderNode?: (node: WireNode) => JSX.Element;
  renderCodeBlock?: (code: string, lang: string | undefined, defer: boolean) => JSX.Element | undefined;
}) {
  const [settledText, setSettledText] = createSignal(props.text || "");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastRenderedAt = 0;

  createEffect(() => {
    const raw = props.text || "";
    const streaming = Boolean(props.streaming);
    if (!streaming) {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      setSettledText(raw);
      lastRenderedAt = Date.now();
      return;
    }
    const elapsed = Date.now() - lastRenderedAt;
    if (elapsed >= STREAMING_RENDER_INTERVAL_MS) {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      setSettledText(raw);
      lastRenderedAt = Date.now();
      return;
    }
    if (!timer) {
      timer = setTimeout(() => {
        timer = undefined;
        setSettledText(props.text || "");
        lastRenderedAt = Date.now();
      }, STREAMING_RENDER_INTERVAL_MS - elapsed);
    }
  });

  onCleanup(() => {
    if (timer) clearTimeout(timer);
  });

  const tokens = createMemo(() => marked.lexer(settledText()));
  const blocks = createMemo(() => normalizePresentedBlocks(props.presentedBlocks));

  return (
    <div class="md-root" data-component="markdown">
      <BlockTokens
        tokens={tokens()}
        streaming={props.streaming}
        appearance={props.appearance}
        presentedBlocks={blocks()}
        renderNode={props.renderNode}
        renderCodeBlock={props.renderCodeBlock}
      />
    </div>
  );
}
