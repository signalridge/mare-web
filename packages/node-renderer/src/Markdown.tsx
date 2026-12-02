import {
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  onCleanup,
  Show,
  Switch,
  untrack,
  type Accessor,
  type JSX,
} from "solid-js";
import { marked, type Token, type Tokens } from "marked";
import type { ThemedToken } from "shiki/core";
import {
  copyCodeToClipboard,
  highlightCodeTokens,
  useThemeAppearance,
  type PresentedMarkdownBlock,
  type ThemeAppearance,
  type WireNode,
} from "./core";

const STREAMING_RENDER_INTERVAL_MS = 80;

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
    onCleanup(() => {
      cancelled = true;
    });
    void highlightCodeTokens(code, lang, appearance).then((res) => {
      if (!cancelled) setTokens(res);
    });
  });

  return (
    <div class="code-block" data-component="code-block">
      <div class="code-block-header">
        <span>{props.lang || "text"}</span>
        <button
          type="button"
          class="btn btn-ghost btn-sm"
          onClick={() => copyCodeToClipboard(() => props.code, setCopied)}
        >
          {copied() ? "Copied" : "Copy"}
        </button>
      </div>
      <span class="sr-only" role="status" aria-live="polite">
        {copied() ? "Code copied to clipboard" : ""}
      </span>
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

interface LineSpanMap {
  sliceStart: number;
  sliceEnd: number;
  rootStart: number;
}

interface SourceSlice {
  text: string;
  charToByte: Int32Array;
  lines: LineSpanMap[];
}

function buildCharToByteTable(text: string): Int32Array {
  const map = new Int32Array(text.length + 1);
  let bytes = 0;
  let i = 0;
  while (i < text.length) {
    map[i] = bytes;
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
      i += 1;
    } else if (code < 0x800) {
      bytes += 2;
      i += 1;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        map[i + 1] = bytes;
        i += 2;
        continue;
      }
      bytes += 3;
      i += 1;
    } else {
      bytes += 3;
      i += 1;
    }
  }
  map[text.length] = bytes;
  return map;
}

function createRootSlice(text: string): SourceSlice {
  const charToByte = buildCharToByteTable(text);
  const lines: LineSpanMap[] = [];
  let start = 0;
  for (let i = 0; i <= text.length; i += 1) {
    if (i === text.length || text.charCodeAt(i) === 10) {
      const end = i < text.length ? i + 1 : i;
      lines.push({ sliceStart: start, sliceEnd: end, rootStart: start });
      start = end;
    }
  }
  return { text, charToByte, lines };
}

function sliceCharToRootByte(slice: SourceSlice, charIndex: number): number {
  const clamped = Math.max(0, Math.min(slice.text.length, charIndex));
  const lines = slice.lines;
  if (lines.length === 0) return 0;
  let lo = 0;
  let hi = lines.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lines[mid]!.sliceStart <= clamped) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  const line = lines[lo]!;
  const rootChar = Math.min(
    slice.charToByte.length - 1,
    Math.max(0, line.rootStart + (clamped - line.sliceStart)),
  );
  return slice.charToByte[rootChar] ?? 0;
}

function sliceCharToRootChar(slice: SourceSlice, charIndex: number): number {
  const clamped = Math.max(0, Math.min(slice.text.length, charIndex));
  const lines = slice.lines;
  if (lines.length === 0) return 0;
  let lo = 0;
  let hi = lines.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lines[mid]!.sliceStart <= clamped) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  const line = lines[lo]!;
  return line.rootStart + (clamped - line.sliceStart);
}

function stripContainerPrefix(
  parent: SourceSlice,
  startChar: number,
  endChar: number,
  mode: "blockquote" | "list_item",
): SourceSlice {
  const sub = parent.text.slice(startChar, endChar);
  const rawLines = sub.split("\n");
  const outLines: string[] = [];
  const lineMaps: LineSpanMap[] = [];

  let localCursor = 0;
  let sliceCursor = 0;
  let listIndentWidth = 0;

  for (let i = 0; i < rawLines.length; i += 1) {
    const lineBody = rawLines[i]!;
    const hasNewline = i < rawLines.length - 1;
    const rawLineWithNl = hasNewline ? `${lineBody}\n` : lineBody;
    let stripLen = 0;

    if (mode === "blockquote") {
      const m = /^ {0,3}> ?/.exec(lineBody);
      stripLen = m ? m[0].length : 0;
    } else if (i === 0) {
      const m = /^ {0,3}(?:[*+-]|\d{1,9}[.)])(?:[ \t]+|$)/.exec(lineBody);
      stripLen = m ? m[0].length : 0;
      listIndentWidth = Math.max(stripLen, 2);
    } else {
      let spaces = 0;
      while (spaces < listIndentWidth && spaces < lineBody.length && lineBody.charCodeAt(spaces) === 32) {
        spaces += 1;
      }
      stripLen = spaces;
    }

    const strippedLine = rawLineWithNl.slice(stripLen);
    const parentLineStartChar = startChar + localCursor + stripLen;
    const rootStart = sliceCharToRootChar(parent, parentLineStartChar);

    lineMaps.push({
      sliceStart: sliceCursor,
      sliceEnd: sliceCursor + strippedLine.length,
      rootStart,
    });
    outLines.push(strippedLine);
    localCursor += rawLineWithNl.length;
    sliceCursor += strippedLine.length;
  }

  return {
    text: outLines.join(""),
    charToByte: parent.charToByte,
    lines: lineMaps,
  };
}

function subSlice(parent: SourceSlice, startChar: number, endChar: number): SourceSlice {
  const text = parent.text.slice(startChar, endChar);
  const lines: LineSpanMap[] = [];
  let cursor = 0;
  const rawLines = text.split("\n");
  for (let i = 0; i < rawLines.length; i += 1) {
    const line = i < rawLines.length - 1 ? `${rawLines[i]}\n` : rawLines[i]!;
    lines.push({
      sliceStart: cursor,
      sliceEnd: cursor + line.length,
      rootStart: sliceCharToRootChar(parent, startChar + cursor),
    });
    cursor += line.length;
  }
  return {
    text,
    charToByte: parent.charToByte,
    lines,
  };
}

interface PositionedToken {
  tok: Token;
  startByte: number;
  endByte: number;
  childSlice?: SourceSlice;
}

function indexTokenSlices(tokens: Token[], slice: SourceSlice): PositionedToken[] {
  let cursor = 0;
  return tokens.map((tok) => {
    const raw = tok.raw ?? "";
    let startChar = raw ? slice.text.indexOf(raw, cursor) : cursor;
    let endChar = startChar >= 0 ? startChar + raw.length : cursor;

    if (startChar < 0) {
      const firstLine = raw.split("\n")[0]?.trimStart() ?? "";
      const fallbackIdx = firstLine ? slice.text.indexOf(firstLine, cursor) : -1;
      startChar = fallbackIdx >= 0 ? fallbackIdx : cursor;
      endChar = Math.min(slice.text.length, startChar + raw.length);
    }
    cursor = Math.max(cursor, endChar);

    const startByte = sliceCharToRootByte(slice, startChar);
    const endByte = sliceCharToRootByte(slice, endChar);
    let childSlice: SourceSlice | undefined;
    if (tok.type === "blockquote") {
      childSlice = stripContainerPrefix(slice, startChar, endChar, "blockquote");
    } else if (tok.type === "list") {
      childSlice = subSlice(slice, startChar, endChar);
    }

    return { tok, startByte, endByte, childSlice };
  });
}

function indexListItems(items: Tokens.ListItem[], slice: SourceSlice | undefined): SourceSlice[] {
  if (!slice) return [];
  let cursor = 0;
  return items.map((item) => {
    const raw = item.raw ?? "";
    let startChar = raw ? slice.text.indexOf(raw, cursor) : cursor;
    let endChar = startChar >= 0 ? startChar + raw.length : cursor;
    if (startChar < 0) {
      const firstLine = raw.split("\n")[0]?.trimStart() ?? "";
      const fallbackIdx = firstLine ? slice.text.indexOf(firstLine, cursor) : -1;
      startChar = fallbackIdx >= 0 ? fallbackIdx : cursor;
      endChar = Math.min(slice.text.length, startChar + raw.length);
    }
    cursor = Math.max(cursor, endChar);
    return stripContainerPrefix(slice, startChar, endChar, "list_item");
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

function tokenArraysEqual(a?: Token[], b?: Token[]): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!tokensEqual(a[i]!, b[i]!)) return false;
  }
  return true;
}

function tableCellsEqual(a: Tokens.TableCell[], b: Tokens.TableCell[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const ca = a[i]!;
    const cb = b[i]!;
    if (ca.text !== cb.text || ca.header !== cb.header || ca.align !== cb.align) return false;
    if (!tokenArraysEqual(ca.tokens, cb.tokens)) return false;
  }
  return true;
}

function listItemsEqual(a: Tokens.ListItem, b: Tokens.ListItem): boolean {
  if (a === b) return true;
  if (
    a.raw !== b.raw ||
    a.text !== b.text ||
    a.task !== b.task ||
    a.checked !== b.checked ||
    a.loose !== b.loose
  ) {
    return false;
  }
  return tokenArraysEqual(a.tokens, b.tokens);
}

/**
 * Deeply compare two `marked` tokens so semantically unchanged completed blocks keep their
 * DOM and focus, while late updates (such as `[guide][ref]` resolving via a trailing `[ref]:`)
 * trigger targeted updates even when `raw` matches.
 */
function tokensEqual(a: Token, b: Token): boolean {
  if (a === b) return true;
  if (a.type !== b.type || a.raw !== b.raw) return false;
  const oa = a as unknown as Record<string, unknown>;
  const ob = b as unknown as Record<string, unknown>;
  if (oa.text !== ob.text || oa.lang !== ob.lang || oa.depth !== ob.depth) return false;
  if (oa.href !== ob.href || oa.title !== ob.title || oa.codeBlockStyle !== ob.codeBlockStyle) return false;
  if (oa.ordered !== ob.ordered || oa.start !== ob.start || oa.loose !== ob.loose) return false;
  if (oa.task !== ob.task || oa.checked !== ob.checked) return false;

  if (!tokenArraysEqual(oa.tokens as Token[] | undefined, ob.tokens as Token[] | undefined)) {
    return false;
  }

  if (a.type === "list") {
    const la = (a as Tokens.List).items;
    const lb = (b as Tokens.List).items;
    if (la.length !== lb.length) return false;
    for (let i = 0; i < la.length; i += 1) {
      if (!listItemsEqual(la[i]!, lb[i]!)) return false;
    }
  } else if (a.type === "table") {
    const ta = a as Tokens.Table;
    const tb = b as Tokens.Table;
    if (!tableCellsEqual(ta.header, tb.header)) return false;
    if (ta.rows.length !== tb.rows.length) return false;
    for (let r = 0; r < ta.rows.length; r += 1) {
      if (!tableCellsEqual(ta.rows[r]!, tb.rows[r]!)) return false;
    }
  }
  return true;
}

function slicesEqual(a: SourceSlice | undefined, b: SourceSlice | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.text !== b.text || a.lines.length !== b.lines.length) return false;
  const la = a.lines[0];
  const lb = b.lines[0];
  if (la && lb && la.rootStart !== lb.rootStart) return false;
  return true;
}

interface BlockSlot {
  tok: Accessor<Token>;
  setTok: (v: Token) => void;
  startByte: Accessor<number>;
  setStartByte: (v: number) => void;
  endByte: Accessor<number>;
  setEndByte: (v: number) => void;
  childSlice: Accessor<SourceSlice | undefined>;
  setChildSlice: (v: SourceSlice | undefined) => void;
  isTrailing: Accessor<boolean>;
  setIsTrailing: (v: boolean) => void;
}

function createBlockSlot(init: PositionedToken, trailing: boolean): BlockSlot {
  const [tok, setTok] = createSignal(init.tok, { equals: false });
  const [startByte, setStartByte] = createSignal(init.startByte);
  const [endByte, setEndByte] = createSignal(init.endByte);
  const [childSlice, setChildSlice] = createSignal<SourceSlice | undefined>(init.childSlice, {
    equals: false,
  });
  const [isTrailing, setIsTrailing] = createSignal(trailing);
  return {
    tok,
    setTok,
    startByte,
    setStartByte,
    endByte,
    setEndByte,
    childSlice,
    setChildSlice,
    isTrailing,
    setIsTrailing,
  };
}

interface ListItemSlot {
  item: Accessor<Tokens.ListItem>;
  setItem: (v: Tokens.ListItem) => void;
  slice: Accessor<SourceSlice | undefined>;
  setSlice: (v: SourceSlice | undefined) => void;
  isTrailing: Accessor<boolean>;
  setIsTrailing: (v: boolean) => void;
}

function createListItemSlot(
  init: Tokens.ListItem,
  slice: SourceSlice | undefined,
  trailing: boolean,
): ListItemSlot {
  const [item, setItem] = createSignal(init, { equals: false });
  const [itemSlice, setSlice] = createSignal<SourceSlice | undefined>(slice, { equals: false });
  const [isTrailing, setIsTrailing] = createSignal(trailing);
  return { item, setItem, slice: itemSlice, setSlice, isTrailing, setIsTrailing };
}

function MarkdownCodeSlot(props: {
  tok: Tokens.Code;
  startByte: number;
  endByte: number;
  defer: boolean;
  appearance?: ThemeAppearance;
  presentedBlocks?: PresentedMarkdownBlock[];
  renderNode?: (node: WireNode) => JSX.Element;
  renderCodeBlock?: (code: string, lang: string | undefined, defer: boolean) => JSX.Element | undefined;
}): JSX.Element {
  const presented = createMemo(() => {
    const blocks = props.presentedBlocks;
    if (!blocks || blocks.length === 0 || !props.renderNode) return undefined;
    const hit = blocks.find((b) => b.start >= props.startByte && b.start < props.endByte);
    return hit?.node;
  });

  const code = () => props.tok.text;
  const lang = () => props.tok.lang;
  const customRendered = createMemo(() => {
    if (!props.renderCodeBlock) return undefined;
    return props.renderCodeBlock(code(), lang(), props.defer);
  });

  return (
    <Show
      when={presented() !== undefined && props.renderNode}
      fallback={
        <Show
          when={customRendered()}
          fallback={
            <CodeBlock
              code={code()}
              lang={lang()}
              appearance={props.appearance}
              deferHighlight={props.defer}
            />
          }
        >
          {(custom) => custom()}
        </Show>
      }
    >
      <div class="presented-block" data-component="presented-block">
        {props.renderNode!(presented()!)}
      </div>
    </Show>
  );
}

function ListItems(props: {
  items: Tokens.ListItem[];
  listSlice?: SourceSlice;
  streaming?: boolean;
  appearance?: ThemeAppearance;
  presentedBlocks?: PresentedMarkdownBlock[];
  renderNode?: (node: WireNode) => JSX.Element;
  renderCodeBlock?: (code: string, lang: string | undefined, defer: boolean) => JSX.Element | undefined;
}): JSX.Element {
  const [slots, setSlots] = createSignal<ListItemSlot[]>([]);
  let pool: ListItemSlot[] = [];

  createComputed(() => {
    const items = props.items;
    const slices = indexListItems(items, props.listSlice);
    const streaming = Boolean(props.streaming);
    untrack(() => {
      const nextPool: ListItemSlot[] = new Array(items.length);
      for (let i = 0; i < items.length; i += 1) {
        const it = items[i]!;
        const sl = slices[i];
        const trailing = streaming && i === items.length - 1;
        const existing = pool[i];
        if (existing) {
          if (!listItemsEqual(existing.item(), it)) {
            existing.setItem(it);
          }
          if (!slicesEqual(existing.slice(), sl)) {
            existing.setSlice(sl);
          }
          if (existing.isTrailing() !== trailing) {
            existing.setIsTrailing(trailing);
          }
          nextPool[i] = existing;
        } else {
          nextPool[i] = createListItemSlot(it, sl, trailing);
        }
      }
      const changed = nextPool.length !== pool.length;
      pool = nextPool;
      if (changed || slots().length !== pool.length) {
        setSlots(pool);
      }
    });
  });

  return (
    <For each={slots()}>
      {(slot) => (
        <li>
          <BlockTokens
            tokens={slot.item().tokens}
            slice={slot.slice()}
            streaming={slot.isTrailing()}
            appearance={props.appearance}
            presentedBlocks={props.presentedBlocks}
            renderNode={props.renderNode}
            renderCodeBlock={props.renderCodeBlock}
          />
        </li>
      )}
    </For>
  );
}

function BlockTokens(props: {
  tokens: Token[];
  slice?: SourceSlice;
  streaming?: boolean;
  appearance?: ThemeAppearance;
  presentedBlocks?: PresentedMarkdownBlock[];
  renderNode?: (node: WireNode) => JSX.Element;
  renderCodeBlock?: (code: string, lang: string | undefined, defer: boolean) => JSX.Element | undefined;
}): JSX.Element {
  const [slots, setSlots] = createSignal<BlockSlot[]>([]);
  let pool: BlockSlot[] = [];

  createComputed(() => {
    const fallbackSlice =
      props.slice ?? createRootSlice(props.tokens.map((t) => t.raw ?? "").join(""));
    const indexed = indexTokenSlices(props.tokens, fallbackSlice);
    const streaming = Boolean(props.streaming);

    untrack(() => {
      const nextPool: BlockSlot[] = new Array(indexed.length);
      for (let i = 0; i < indexed.length; i += 1) {
        const entry = indexed[i]!;
        const trailing = streaming && i === indexed.length - 1;
        const existing = pool[i];
        if (existing) {
          if (!tokensEqual(existing.tok(), entry.tok)) {
            existing.setTok(entry.tok);
          }
          if (existing.startByte() !== entry.startByte) {
            existing.setStartByte(entry.startByte);
          }
          if (existing.endByte() !== entry.endByte) {
            existing.setEndByte(entry.endByte);
          }
          if (!slicesEqual(existing.childSlice(), entry.childSlice)) {
            existing.setChildSlice(entry.childSlice);
          }
          if (existing.isTrailing() !== trailing) {
            existing.setIsTrailing(trailing);
          }
          nextPool[i] = existing;
        } else {
          nextPool[i] = createBlockSlot(entry, trailing);
        }
      }
      const changed = nextPool.length !== pool.length;
      pool = nextPool;
      if (changed || slots().length !== pool.length) {
        setSlots(pool);
      }
    });
  });

  return (
    <For each={slots()}>
      {(slot) => (
        <Switch fallback={<p>{slot.tok().raw}</p>}>
          <Match when={slot.tok().type === "space" || slot.tok().type === "def"}>{null}</Match>
          <Match when={slot.tok().type === "hr"}>
            <hr />
          </Match>
          <Match when={slot.tok().type === "heading"}>
            <Switch
              fallback={
                <h4>
                  <InlineTokens tokens={(slot.tok() as Tokens.Heading).tokens} />
                </h4>
              }
            >
              <Match when={(slot.tok() as Tokens.Heading).depth === 1}>
                <h1>
                  <InlineTokens tokens={(slot.tok() as Tokens.Heading).tokens} />
                </h1>
              </Match>
              <Match when={(slot.tok() as Tokens.Heading).depth === 2}>
                <h2>
                  <InlineTokens tokens={(slot.tok() as Tokens.Heading).tokens} />
                </h2>
              </Match>
              <Match when={(slot.tok() as Tokens.Heading).depth === 3}>
                <h3>
                  <InlineTokens tokens={(slot.tok() as Tokens.Heading).tokens} />
                </h3>
              </Match>
            </Switch>
          </Match>
          <Match when={slot.tok().type === "paragraph"}>
            <p>
              <InlineTokens tokens={(slot.tok() as Tokens.Paragraph).tokens} />
            </p>
          </Match>
          <Match when={slot.tok().type === "text"}>
            <Show
              when={
                Array.isArray((slot.tok() as { tokens?: Token[] }).tokens) &&
                (slot.tok() as { tokens?: Token[] }).tokens!.length > 0
              }
              fallback={<>{slot.tok().raw}</>}
            >
              <InlineTokens tokens={(slot.tok() as { tokens: Token[] }).tokens} />
            </Show>
          </Match>
          <Match when={slot.tok().type === "code"}>
            <MarkdownCodeSlot
              tok={slot.tok() as Tokens.Code}
              startByte={slot.startByte()}
              endByte={slot.endByte()}
              defer={slot.isTrailing()}
              appearance={props.appearance}
              presentedBlocks={props.presentedBlocks}
              renderNode={props.renderNode}
              renderCodeBlock={props.renderCodeBlock}
            />
          </Match>
          <Match when={slot.tok().type === "blockquote"}>
            <blockquote>
              <BlockTokens
                tokens={(slot.tok() as Tokens.Blockquote).tokens}
                slice={slot.childSlice()}
                streaming={slot.isTrailing()}
                appearance={props.appearance}
                presentedBlocks={props.presentedBlocks}
                renderNode={props.renderNode}
                renderCodeBlock={props.renderCodeBlock}
              />
            </blockquote>
          </Match>
          <Match when={slot.tok().type === "list"}>
            <Show
              when={(slot.tok() as Tokens.List).ordered}
              fallback={
                <ul>
                  <ListItems
                    items={(slot.tok() as Tokens.List).items}
                    listSlice={slot.childSlice()}
                    streaming={slot.isTrailing()}
                    appearance={props.appearance}
                    presentedBlocks={props.presentedBlocks}
                    renderNode={props.renderNode}
                    renderCodeBlock={props.renderCodeBlock}
                  />
                </ul>
              }
            >
              <ol start={(slot.tok() as Tokens.List).start || 1}>
                <ListItems
                  items={(slot.tok() as Tokens.List).items}
                  listSlice={slot.childSlice()}
                  streaming={slot.isTrailing()}
                  appearance={props.appearance}
                  presentedBlocks={props.presentedBlocks}
                  renderNode={props.renderNode}
                  renderCodeBlock={props.renderCodeBlock}
                />
              </ol>
            </Show>
          </Match>
          <Match when={slot.tok().type === "table"}>
            <table>
              <thead>
                <tr>
                  <For each={(slot.tok() as Tokens.Table).header}>
                    {(cell) => (
                      <th>
                        <InlineTokens tokens={cell.tokens} />
                      </th>
                    )}
                  </For>
                </tr>
              </thead>
              <tbody>
                <For each={(slot.tok() as Tokens.Table).rows}>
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
      )}
    </For>
  );
}

/**
 * Renders Markdown safely via `marked.lexer` tokens (no raw HTML injection).
 * Throttles lexing during active streaming, retains DOM/focus for semantically unchanged blocks,
 * and replaces fenced code blocks matching UTF-8 byte offsets with `presented_markdown` child Nodes.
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

  const lexed = createMemo(() => {
    const text = settledText();
    return {
      tokens: marked.lexer(text),
      slice: createRootSlice(text),
    };
  });
  const blocks = createMemo(() => normalizePresentedBlocks(props.presentedBlocks));

  return (
    <div class="md-root" data-component="markdown">
      <BlockTokens
        tokens={lexed().tokens}
        slice={lexed().slice}
        streaming={props.streaming}
        appearance={props.appearance}
        presentedBlocks={blocks()}
        renderNode={props.renderNode}
        renderCodeBlock={props.renderCodeBlock}
      />
    </div>
  );
}
