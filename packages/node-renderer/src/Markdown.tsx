import {
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  getOwner,
  onCleanup,
  Show,
  untrack,
  type Accessor,
  type JSX,
  type Owner,
} from "solid-js";
import { insert } from "solid-js/web";
import { marked, type Token, type Tokens } from "marked";
import type { ThemedToken } from "shiki/core";
import { appendBidiBalancedText, useSearchHighlight } from "./BidiText";
import {
  NodeRendererLabelsProvider,
  formatNodeLabel,
  useNodeRendererLabels,
  type NodeRendererLabels,
} from "./labels";
import {
  copyCodeToClipboard,
  highlightCodeTokens,
  useThemeAppearance,
  type PresentedMarkdownBlock,
  type ThemeAppearance,
  type WireNode,
} from "./core";

const STREAMING_RENDER_INTERVAL_MS = 80;
const BIDI_EXPLICIT_TEST_RE = /[\u202A-\u202E\u2066-\u2069]/;

export function isSafeHref(href: string | undefined | null): string | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (/^(https?:|mailto:|#)/i.test(trimmed)) return trimmed;
  return null;
}

function appendTokenSlice(parent: Node, slice: string, color?: string): void {
  if (!slice) return;
  if (color) {
    const span = document.createElement("span");
    span.style.color = color;
    appendBidiBalancedText(span, slice);
    parent.appendChild(span);
  } else {
    appendBidiBalancedText(parent, slice);
  }
}

function appendHighlightedCodeLine(
  frag: DocumentFragment,
  line: readonly ThemedToken[],
  rawQuery: string,
): void {
  const fullLine = line.map((t) => t.content).join("");
  const hasBidi = BIDI_EXPLICIT_TEST_RE.test(fullLine);
  const lineContainer: Node = hasBidi ? document.createElement("span") : frag;
  if (hasBidi) {
    frag.appendChild(lineContainer);
  }

  const q = rawQuery.trim();
  const matchRanges: Array<[number, number]> = [];
  if (q && fullLine) {
    const lowerLine = fullLine.toLowerCase();
    const lowerQ = q.toLowerCase();
    let pos = 0;
    while (pos < fullLine.length) {
      const idx = lowerLine.indexOf(lowerQ, pos);
      if (idx < 0) break;
      matchRanges.push([idx, idx + q.length]);
      pos = idx + q.length;
    }
  }

  if (matchRanges.length === 0) {
    for (let j = 0; j < line.length; j += 1) {
      const tok = line[j]!;
      appendTokenSlice(lineContainer, tok.content, tok.color);
    }
    return;
  }

  let rangeIdx = 0;
  let activeMark: HTMLElement | null = null;
  let offset = 0;
  for (let j = 0; j < line.length; j += 1) {
    const tok = line[j]!;
    const tokLen = tok.content.length;
    if (tokLen === 0) continue;
    let localPos = 0;
    while (localPos < tokLen) {
      const absPos = offset + localPos;
      const curRange = rangeIdx < matchRanges.length ? matchRanges[rangeIdx]! : null;
      if (curRange && absPos >= curRange[0] && absPos < curRange[1]) {
        if (!activeMark) {
          activeMark = document.createElement("mark");
          activeMark.className = "search-highlight";
          lineContainer.appendChild(activeMark);
        }
        const takeEnd = Math.min(tokLen, curRange[1] - offset);
        appendTokenSlice(activeMark, tok.content.slice(localPos, takeEnd), tok.color);
        localPos = takeEnd;
        if (offset + localPos >= curRange[1]) {
          activeMark = null;
          rangeIdx += 1;
        }
      } else {
        activeMark = null;
        const takeEnd = curRange ? Math.min(tokLen, curRange[0] - offset) : tokLen;
        appendTokenSlice(lineContainer, tok.content.slice(localPos, takeEnd), tok.color);
        localPos = takeEnd;
      }
    }
    offset += tokLen;
  }
}

export function CodeBlock(props: {
  code: string;
  lang?: string;
  deferHighlight?: boolean;
  appearance?: ThemeAppearance;
  highlightQuery?: string;
  labels?: Partial<NodeRendererLabels>;
}) {
  const themeAppearance = useThemeAppearance();
  const ctxHighlight = useSearchHighlight();
  const labels = useNodeRendererLabels(() => props.labels);
  const highlightQuery = () => props.highlightQuery ?? ctxHighlight();
  const [tokens, setTokens] = createSignal<ThemedToken[][]>(
    props.code.split("\n").map((line) => [{ content: line, offset: 0 }]),
  );
  const [copied, setCopied] = createSignal(false);
  const copiedAnnouncement = createMemo(() => {
    const isCopied = copied();
    return untrack(() => (isCopied ? labels().codeCopiedAnnouncement : ""));
  });
  const [scrollable, setScrollable] = createSignal(false);
  let preRef: HTMLPreElement | undefined;
  let codeRef: HTMLElement | undefined;

  const updateScrollable = () => {
    if (!preRef) return;
    setScrollable(
      preRef.scrollWidth > preRef.clientWidth + 1 ||
        preRef.scrollHeight > preRef.clientHeight + 1,
    );
  };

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

  createEffect(() => {
    if (!preRef || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(updateScrollable);
    ro.observe(preRef);
    onCleanup(() => ro.disconnect());
  });

  createEffect(() => {
    const lines = tokens();
    const hl = highlightQuery();
    if (!codeRef) return;
    const frag = document.createDocumentFragment();
    for (let i = 0; i < lines.length; i += 1) {
      appendHighlightedCodeLine(frag, lines[i]!, hl);
      if (i < lines.length - 1) {
        frag.appendChild(document.createTextNode("\n"));
      }
    }
    codeRef.replaceChildren(frag);
    queueMicrotask(updateScrollable);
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
          {copied() ? labels().copied : labels().copy}
        </button>
      </div>
      <span class="sr-only" role="status" aria-live="polite">
        {copiedAnnouncement()}
      </span>
      <pre
        ref={preRef}
        tabIndex={scrollable() ? 0 : undefined}
        aria-label={
          scrollable()
            ? formatNodeLabel(labels().codeBlockAria, { lang: props.lang || "code" })
            : undefined
        }
      >
        <code ref={codeRef} />
      </pre>
    </div>
  );
}

function appendInlineTokens(parent: Node, tokens?: Token[], highlightQuery?: string): void {
  if (!tokens || tokens.length === 0) return;
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    switch (tok.type) {
      case "text": {
        const textTok = tok as Tokens.Text;
        if ("tokens" in textTok && Array.isArray(textTok.tokens)) {
          appendInlineTokens(parent, textTok.tokens, highlightQuery);
        } else {
          appendBidiBalancedText(parent, textTok.text ?? "", highlightQuery);
        }
        break;
      }
      case "strong": {
        const el = document.createElement("strong");
        appendInlineTokens(el, (tok as Tokens.Strong).tokens, highlightQuery);
        parent.appendChild(el);
        break;
      }
      case "em": {
        const el = document.createElement("em");
        appendInlineTokens(el, (tok as Tokens.Em).tokens, highlightQuery);
        parent.appendChild(el);
        break;
      }
      case "del": {
        const el = document.createElement("del");
        appendInlineTokens(el, (tok as Tokens.Del).tokens, highlightQuery);
        parent.appendChild(el);
        break;
      }
      case "codespan": {
        const el = document.createElement("code");
        el.className = "md-inline-code";
        appendBidiBalancedText(el, (tok as Tokens.Codespan).text ?? "", highlightQuery);
        parent.appendChild(el);
        break;
      }
      case "br": {
        parent.appendChild(document.createElement("br"));
        break;
      }
      case "link": {
        const linkTok = tok as Tokens.Link;
        const safeHref = isSafeHref(linkTok.href);
        if (safeHref) {
          const a = document.createElement("a");
          a.href = safeHref;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          appendInlineTokens(a, linkTok.tokens, highlightQuery);
          parent.appendChild(a);
        } else {
          appendInlineTokens(parent, linkTok.tokens, highlightQuery);
        }
        break;
      }
      default: {
        appendBidiBalancedText(parent, tok.raw ?? "", highlightQuery);
        break;
      }
    }
  }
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

function indexTokenSlices(tokens: Token[], slice?: SourceSlice): PositionedToken[] {
  if (!slice) {
    const out: PositionedToken[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i]!;
      if (tok.type === "space" || tok.type === "def") continue;
      out.push({ tok, startByte: 0, endByte: 0 });
    }
    return out;
  }

  let cursor = 0;
  const out: PositionedToken[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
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

    if (tok.type === "space" || tok.type === "def") continue;

    const startByte = sliceCharToRootByte(slice, startChar);
    const endByte = sliceCharToRootByte(slice, endChar);
    let childSlice: SourceSlice | undefined;
    if (tok.type === "blockquote") {
      childSlice = stripContainerPrefix(slice, startChar, endChar, "blockquote");
    } else if (tok.type === "list") {
      childSlice = subSlice(slice, startChar, endChar);
    }
    out.push({ tok, startByte, endByte, childSlice });
  }
  return out;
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

interface HashPair {
  h1: number;
  h2: number;
}

function mixHashStr(h: HashPair, s: unknown): void {
  if (typeof s !== "string") {
    mixHashNum(h, s === undefined ? 0 : s === null ? 1 : 2);
    return;
  }
  let a = h.h1;
  let b = h.h2;
  a = Math.imul(a ^ s.length, 0x01000193);
  b = Math.imul(b ^ (s.length + 131), 0x85ebca6b);
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(((b << 5) | (b >>> 27)) ^ c, 0x9e3779b1);
  }
  h.h1 = a;
  h.h2 = b;
}

function mixHashNum(h: HashPair, n: number): void {
  h.h1 = Math.imul(h.h1 ^ (n | 0), 0x01000193);
  h.h2 = Math.imul(h.h2 ^ ((n * 2654435761) | 0), 0x85ebca6b);
}

function mixHashBool(h: HashPair, v: unknown): void {
  mixHashNum(h, v === true ? 3 : v === false ? 4 : 5);
}

function mixHashTokenArray(h: HashPair, arr?: Token[]): void {
  if (!arr) {
    mixHashNum(h, -1);
    return;
  }
  mixHashNum(h, arr.length);
  for (let i = 0; i < arr.length; i += 1) {
    mixHashToken(h, arr[i]!);
  }
}

function mixHashTableCells(h: HashPair, cells: Tokens.TableCell[]): void {
  mixHashNum(h, cells.length);
  for (let i = 0; i < cells.length; i += 1) {
    const c = cells[i]!;
    mixHashStr(h, c.text);
    mixHashBool(h, c.header);
    mixHashStr(h, c.align ?? undefined);
    mixHashTokenArray(h, c.tokens);
  }
}

function mixHashListItem(h: HashPair, item: Tokens.ListItem): void {
  mixHashStr(h, item.raw);
  mixHashStr(h, item.text);
  mixHashBool(h, item.task);
  mixHashBool(h, item.checked);
  mixHashBool(h, item.loose);
  mixHashTokenArray(h, item.tokens);
}

function mixHashToken(h: HashPair, tok: Token): void {
  const o = tok as unknown as Record<string, unknown>;
  mixHashStr(h, tok.type);
  mixHashStr(h, tok.raw);
  mixHashStr(h, o.text);
  mixHashStr(h, o.lang);
  mixHashNum(h, typeof o.depth === "number" ? o.depth : -1);
  mixHashStr(h, o.href);
  mixHashStr(h, o.title);
  mixHashStr(h, o.codeBlockStyle);
  mixHashBool(h, o.ordered);
  mixHashNum(h, typeof o.start === "number" ? o.start : -1);
  mixHashBool(h, o.loose);
  mixHashBool(h, o.task);
  mixHashBool(h, o.checked);
  mixHashTokenArray(h, o.tokens as Token[] | undefined);

  if (tok.type === "list") {
    const items = (tok as Tokens.List).items;
    mixHashNum(h, items.length);
    for (let i = 0; i < items.length; i += 1) {
      mixHashListItem(h, items[i]!);
    }
  } else if (tok.type === "table") {
    const t = tok as Tokens.Table;
    mixHashTableCells(h, t.header);
    mixHashNum(h, t.rows.length);
    for (let i = 0; i < t.rows.length; i += 1) {
      mixHashTableCells(h, t.rows[i]!);
    }
  }
}

function computeTokenHash(tok: Token): string {
  const h: HashPair = { h1: 0x811c9dc5 | 0, h2: 0x9e3779b9 | 0 };
  mixHashToken(h, tok);
  return `${(h.h1 >>> 0).toString(36)}:${(h.h2 >>> 0).toString(36)}:${(tok.raw ?? "").length}`;
}

function computeListItemHash(item: Tokens.ListItem): string {
  const h: HashPair = { h1: 0x811c9dc5 | 0, h2: 0x9e3779b9 | 0 };
  mixHashListItem(h, item);
  return `${(h.h1 >>> 0).toString(36)}:${(h.h2 >>> 0).toString(36)}:${(item.raw ?? "").length}`;
}

function MarkdownCodeSlot(props: {
  code: Accessor<string>;
  lang: Accessor<string | undefined>;
  defer: Accessor<boolean>;
  appearance: Accessor<ThemeAppearance | undefined>;
  presentedNode: Accessor<WireNode | undefined>;
  renderNode?: (node: WireNode) => JSX.Element;
  renderCodeBlock?: (code: string, lang: string | undefined, defer: boolean) => JSX.Element | undefined;
}): JSX.Element {
  const customRendered = createMemo(() => {
    if (!props.renderCodeBlock) return undefined;
    return props.renderCodeBlock(props.code(), props.lang(), props.defer());
  });

  return (
    <Show
      when={props.renderNode ? props.presentedNode() : undefined}
      keyed
      fallback={
        <Show
          when={customRendered()}
          keyed
          fallback={
            <CodeBlock
              code={props.code()}
              lang={props.lang()}
              appearance={props.appearance()}
              deferHighlight={props.defer()}
            />
          }
        >
          {(custom) => custom}
        </Show>
      }
    >
      {(node) => (
        <div class="presented-block" data-component="presented-block">
          {props.renderNode!(node)}
        </div>
      )}
    </Show>
  );
}

interface CodeMountState {
  setCode: (v: string) => void;
  setLang: (v: string | undefined) => void;
  setDefer: (v: boolean) => void;
  setAppearance: (v: ThemeAppearance | undefined) => void;
  setPresented: (v: WireNode | undefined) => void;
  dispose: () => void;
}

interface ListItemRecord {
  hash: string;
  lastTrailing: boolean;
  appearance: ThemeAppearance | undefined;
  hadPresented: boolean;
  li: HTMLLIElement;
  children: BlockRecord[];
}

interface BlockRecord {
  kind: string;
  hash: string;
  lastTrailing?: boolean;
  appearance?: ThemeAppearance | undefined;
  hadPresented?: boolean;
  nodes: Node[];
  ordered?: boolean;
  start?: number;
  container?: HTMLElement;
  children?: BlockRecord[];
  items?: ListItemRecord[];
  codeMount?: CodeMountState;
}

function canReuseContainer(
  prevHash: string,
  prevTrailing: boolean | undefined,
  prevAppearance: ThemeAppearance | undefined,
  prevHadPresented: boolean | undefined,
  nextHash: string,
  nextTrailing: boolean,
  env: ReconcileEnv,
): boolean {
  return (
    prevHash === nextHash &&
    !nextTrailing &&
    !prevTrailing &&
    prevAppearance === env.appearance &&
    !prevHadPresented &&
    env.presentedBlocks.length === 0
  );
}

interface ReconcileEnv {
  owner: Owner | null;
  appearance: ThemeAppearance | undefined;
  highlightQuery: string;
  presentedBlocks: PresentedMarkdownBlock[];
  renderNode?: (node: WireNode) => JSX.Element;
  renderCodeBlock?: (code: string, lang: string | undefined, defer: boolean) => JSX.Element | undefined;
}

function disposeBlockRecord(rec: BlockRecord): void {
  if (rec.codeMount) {
    rec.codeMount.dispose();
  }
  if (rec.children) {
    for (let i = 0; i < rec.children.length; i += 1) {
      disposeBlockRecord(rec.children[i]!);
    }
  }
  if (rec.items) {
    for (let i = 0; i < rec.items.length; i += 1) {
      const item = rec.items[i]!;
      for (let j = 0; j < item.children.length; j += 1) {
        disposeBlockRecord(item.children[j]!);
      }
    }
  }
}

function findPresentedNode(
  blocks: PresentedMarkdownBlock[],
  startByte: number,
  endByte: number,
  hasRenderNode: boolean,
): WireNode | undefined {
  if (!hasRenderNode || blocks.length === 0) return undefined;
  for (let i = 0; i < blocks.length; i += 1) {
    const b = blocks[i]!;
    if (b.start >= startByte && b.start < endByte) {
      return b.node;
    }
  }
  return undefined;
}

function mountCodeRecord(
  tok: Tokens.Code,
  startByte: number,
  endByte: number,
  defer: boolean,
  hash: string,
  env: ReconcileEnv,
): BlockRecord {
  const host = document.createElement("div");
  host.className = "md-code-slot";
  const initialPresented = findPresentedNode(
    env.presentedBlocks,
    startByte,
    endByte,
    Boolean(env.renderNode),
  );

  let codeMount!: CodeMountState;
  createRoot((dispose) => {
    const [code, setCode] = createSignal(tok.text);
    const [lang, setLang] = createSignal<string | undefined>(tok.lang);
    const [isDefer, setDefer] = createSignal(defer);
    const [appearance, setAppearance] = createSignal<ThemeAppearance | undefined>(env.appearance);
    const [presented, setPresented] = createSignal<WireNode | undefined>(initialPresented);

    insert(host, () => (
      <MarkdownCodeSlot
        code={code}
        lang={lang}
        defer={isDefer}
        appearance={appearance}
        presentedNode={presented}
        renderNode={env.renderNode}
        renderCodeBlock={env.renderCodeBlock}
      />
    ));

    codeMount = {
      setCode,
      setLang,
      setDefer,
      setAppearance,
      setPresented,
      dispose,
    };
  }, env.owner ?? undefined);

  return {
    kind: "code",
    hash,
    nodes: [host],
    codeMount,
  };
}

function buildStaticBlockRecord(
  entry: PositionedToken,
  trailing: boolean,
  hash: string,
  env: ReconcileEnv,
): BlockRecord {
  const tok = entry.tok;
  switch (tok.type) {
    case "hr": {
      return { kind: "hr", hash, nodes: [document.createElement("hr")] };
    }
    case "heading": {
      const hTok = tok as Tokens.Heading;
      const tag = hTok.depth === 1 ? "h1" : hTok.depth === 2 ? "h2" : hTok.depth === 3 ? "h3" : "h4";
      const el = document.createElement(tag);
      appendInlineTokens(el, hTok.tokens, env.highlightQuery);
      return { kind: "heading", hash, nodes: [el] };
    }
    case "paragraph": {
      const el = document.createElement("p");
      appendInlineTokens(el, (tok as Tokens.Paragraph).tokens, env.highlightQuery);
      return { kind: "paragraph", hash, nodes: [el] };
    }
    case "text": {
      const subTokens = (tok as { tokens?: Token[] }).tokens;
      if (Array.isArray(subTokens) && subTokens.length > 0) {
        const frag = document.createDocumentFragment();
        appendInlineTokens(frag, subTokens, env.highlightQuery);
        const nodes = Array.from(frag.childNodes);
        if (nodes.length === 0) nodes.push(document.createTextNode(""));
        return { kind: "text", hash, nodes };
      }
      const frag = document.createDocumentFragment();
      appendBidiBalancedText(frag, tok.raw ?? "", env.highlightQuery);
      const nodes = Array.from(frag.childNodes);
      if (nodes.length === 0) nodes.push(document.createTextNode(""));
      return { kind: "text", hash, nodes };
    }
    case "code": {
      return mountCodeRecord(
        tok as Tokens.Code,
        entry.startByte,
        entry.endByte,
        trailing,
        hash,
        env,
      );
    }
    case "blockquote": {
      const bq = document.createElement("blockquote");
      const children = reconcileBlockEntries(
        bq,
        [],
        (tok as Tokens.Blockquote).tokens,
        entry.childSlice,
        trailing,
        env,
      );
      return {
        kind: "blockquote",
        hash,
        lastTrailing: trailing,
        appearance: env.appearance,
        hadPresented: env.presentedBlocks.length > 0,
        nodes: [bq],
        container: bq,
        children,
      };
    }
    case "list": {
      const listTok = tok as Tokens.List;
      const ordered = Boolean(listTok.ordered);
      const start = listTok.start || 1;
      const listEl = ordered ? document.createElement("ol") : document.createElement("ul");
      if (ordered && listEl instanceof HTMLOListElement && start !== 1) {
        listEl.start = start;
      }
      const items = reconcileListItems(
        listEl,
        [],
        listTok.items,
        entry.childSlice,
        trailing,
        env,
      );
      return {
        kind: "list",
        hash,
        lastTrailing: trailing,
        appearance: env.appearance,
        hadPresented: env.presentedBlocks.length > 0,
        nodes: [listEl],
        ordered,
        start,
        container: listEl,
        items,
      };
    }
    case "table": {
      const tTok = tok as Tokens.Table;
      const table = document.createElement("table");
      const thead = document.createElement("thead");
      const headRow = document.createElement("tr");
      for (let i = 0; i < tTok.header.length; i += 1) {
        const th = document.createElement("th");
        appendInlineTokens(th, tTok.header[i]!.tokens, env.highlightQuery);
        headRow.appendChild(th);
      }
      thead.appendChild(headRow);
      table.appendChild(thead);

      const tbody = document.createElement("tbody");
      for (let r = 0; r < tTok.rows.length; r += 1) {
        const row = tTok.rows[r]!;
        const tr = document.createElement("tr");
        for (let c = 0; c < row.length; c += 1) {
          const td = document.createElement("td");
          appendInlineTokens(td, row[c]!.tokens, env.highlightQuery);
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      return { kind: "table", hash, nodes: [table] };
    }
    default: {
      const p = document.createElement("p");
      appendBidiBalancedText(p, tok.raw ?? "", env.highlightQuery);
      return { kind: "unknown", hash, nodes: [p] };
    }
  }
}

function removeNodes(nodes: Node[]): void {
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i]!;
    if (n.parentNode) n.parentNode.removeChild(n);
  }
}

function insertNodesBefore(parent: Element, nodes: Node[], before: Node | null): void {
  for (let i = 0; i < nodes.length; i += 1) {
    parent.insertBefore(nodes[i]!, before);
  }
}

function reconcileListItems(
  listEl: HTMLElement,
  prevItems: ListItemRecord[],
  nextItems: Tokens.ListItem[],
  listSlice: SourceSlice | undefined,
  streaming: boolean,
  env: ReconcileEnv,
): ListItemRecord[] {
  const itemSlices = listSlice ? indexListItems(nextItems, listSlice) : [];
  const nextRecords: ListItemRecord[] = new Array(nextItems.length);

  for (let i = 0; i < nextItems.length; i += 1) {
    const item = nextItems[i]!;
    const itemSlice = itemSlices[i];
    const isTrailing = streaming && i === nextItems.length - 1;
    const hash = `${computeListItemHash(item)}\0${env.highlightQuery}`;
    const prev = prevItems[i];

    if (
      prev &&
      canReuseContainer(
        prev.hash,
        prev.lastTrailing,
        prev.appearance,
        prev.hadPresented,
        hash,
        isTrailing,
        env,
      )
    ) {
      nextRecords[i] = prev;
      continue;
    }

    if (prev) {
      const children = reconcileBlockEntries(
        prev.li,
        prev.children,
        item.tokens,
        itemSlice,
        isTrailing,
        env,
      );
      nextRecords[i] = {
        hash,
        lastTrailing: isTrailing,
        appearance: env.appearance,
        hadPresented: env.presentedBlocks.length > 0,
        li: prev.li,
        children,
      };
    } else {
      const li = document.createElement("li");
      const children = reconcileBlockEntries(li, [], item.tokens, itemSlice, isTrailing, env);
      listEl.appendChild(li);
      nextRecords[i] = {
        hash,
        lastTrailing: isTrailing,
        appearance: env.appearance,
        hadPresented: env.presentedBlocks.length > 0,
        li,
        children,
      };
    }
  }

  for (let j = nextItems.length; j < prevItems.length; j += 1) {
    const old = prevItems[j]!;
    for (let k = 0; k < old.children.length; k += 1) {
      disposeBlockRecord(old.children[k]!);
    }
    old.li.remove();
  }

  return nextRecords;
}

function reconcileBlockEntries(
  parent: Element,
  prevEntries: BlockRecord[],
  tokens: Token[],
  slice: SourceSlice | undefined,
  streaming: boolean,
  env: ReconcileEnv,
): BlockRecord[] {
  const indexed = indexTokenSlices(tokens, slice);
  const nextEntries: BlockRecord[] = new Array(indexed.length);

  for (let i = 0; i < indexed.length; i += 1) {
    const entry = indexed[i]!;
    const tok = entry.tok;
    const trailing = streaming && i === indexed.length - 1;
    const hash = `${computeTokenHash(tok)}\0${env.highlightQuery}`;
    const prev = prevEntries[i];

    if (prev && prev.kind === "code" && tok.type === "code" && prev.codeMount) {
      const cTok = tok as Tokens.Code;
      prev.codeMount.setCode(cTok.text);
      prev.codeMount.setLang(cTok.lang);
      prev.codeMount.setDefer(trailing);
      prev.codeMount.setAppearance(env.appearance);
      prev.codeMount.setPresented(
        findPresentedNode(env.presentedBlocks, entry.startByte, entry.endByte, Boolean(env.renderNode)),
      );
      prev.hash = hash;
      nextEntries[i] = prev;
      continue;
    }

    if (prev && prev.kind === "blockquote" && tok.type === "blockquote" && prev.container) {
      if (
        canReuseContainer(
          prev.hash,
          prev.lastTrailing,
          prev.appearance,
          prev.hadPresented,
          hash,
          trailing,
          env,
        )
      ) {
        nextEntries[i] = prev;
        continue;
      }
      const children = reconcileBlockEntries(
        prev.container,
        prev.children ?? [],
        (tok as Tokens.Blockquote).tokens,
        entry.childSlice,
        trailing,
        env,
      );
      prev.hash = hash;
      prev.lastTrailing = trailing;
      prev.appearance = env.appearance;
      prev.hadPresented = env.presentedBlocks.length > 0;
      prev.children = children;
      nextEntries[i] = prev;
      continue;
    }

    if (
      prev &&
      prev.kind === "list" &&
      tok.type === "list" &&
      prev.container &&
      Boolean(prev.ordered) === Boolean((tok as Tokens.List).ordered) &&
      (prev.start ?? 1) === ((tok as Tokens.List).start || 1)
    ) {
      if (
        canReuseContainer(
          prev.hash,
          prev.lastTrailing,
          prev.appearance,
          prev.hadPresented,
          hash,
          trailing,
          env,
        )
      ) {
        nextEntries[i] = prev;
        continue;
      }
      const items = reconcileListItems(
        prev.container,
        prev.items ?? [],
        (tok as Tokens.List).items,
        entry.childSlice,
        trailing,
        env,
      );
      prev.hash = hash;
      prev.lastTrailing = trailing;
      prev.appearance = env.appearance;
      prev.hadPresented = env.presentedBlocks.length > 0;
      prev.items = items;
      nextEntries[i] = prev;
      continue;
    }

    if (prev && prev.hash === hash) {
      nextEntries[i] = prev;
      continue;
    }

    const nextRec = buildStaticBlockRecord(entry, trailing, hash, env);
    if (prev) {
      const after = prev.nodes[prev.nodes.length - 1]?.nextSibling ?? null;
      disposeBlockRecord(prev);
      removeNodes(prev.nodes);
      insertNodesBefore(parent, nextRec.nodes, after);
    } else {
      insertNodesBefore(parent, nextRec.nodes, null);
    }
    nextEntries[i] = nextRec;
  }

  for (let j = indexed.length; j < prevEntries.length; j += 1) {
    const old = prevEntries[j]!;
    disposeBlockRecord(old);
    removeNodes(old.nodes);
  }

  return nextEntries;
}

function stripIncompleteStreamingTableSeparator(text: string): string {
  const nlIdx = text.lastIndexOf("\n");
  if (nlIdx < 0) return text;
  const lastLine = text.slice(nlIdx + 1);
  if (!/^\s*\|[\s|:-]*$/.test(lastLine)) return text;
  const beforeLast = text.slice(0, nlIdx);
  const prevNlIdx = beforeLast.lastIndexOf("\n");
  const prevLine = prevNlIdx >= 0 ? beforeLast.slice(prevNlIdx + 1) : beforeLast;
  if (!/^\s*\|/.test(prevLine)) return text;
  const probe = marked.lexer(`${prevLine}\n${lastLine}`);
  if (probe[0]?.type === "table") return text;
  return beforeLast;
}

/**
 * Renders Markdown safely via `marked.lexer` tokens (no raw HTML injection).
 * Throttles lexing during active streaming, retains DOM/focus for semantically unchanged blocks,
 * avoids per-token reactive signal graphs for low heap usage, and replaces fenced code blocks
 * matching UTF-8 byte offsets with `presented_markdown` child Nodes.
 */
export function Markdown(props: {
  text: string;
  streaming?: boolean;
  appearance?: ThemeAppearance;
  highlightQuery?: string;
  presentedBlocks?: PresentedMarkdownBlock[] | Record<string, WireNode>;
  renderNode?: (node: WireNode) => JSX.Element;
  renderCodeBlock?: (code: string, lang: string | undefined, defer: boolean) => JSX.Element | undefined;
  labels?: Partial<NodeRendererLabels>;
}) {
  return props.labels ? (
    <NodeRendererLabelsProvider labels={() => props.labels}>
      <MarkdownInner {...props} />
    </NodeRendererLabelsProvider>
  ) : (
    <MarkdownInner {...props} />
  );
}

function MarkdownInner(props: {
  text: string;
  streaming?: boolean;
  appearance?: ThemeAppearance;
  highlightQuery?: string;
  presentedBlocks?: PresentedMarkdownBlock[] | Record<string, WireNode>;
  renderNode?: (node: WireNode) => JSX.Element;
  renderCodeBlock?: (code: string, lang: string | undefined, defer: boolean) => JSX.Element | undefined;
}) {
  const [settledText, setSettledText] = createSignal(props.text || "");
  const ctxHighlight = useSearchHighlight();
  const highlightQuery = () => (props.highlightQuery ?? ctxHighlight()).trim();
  const owner = getOwner();
  let rootRef: HTMLDivElement | undefined;
  let records: BlockRecord[] = [];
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

  const blocks = createMemo(() => normalizePresentedBlocks(props.presentedBlocks));

  createEffect(() => {
    if (!rootRef) return;
    const rawText = settledText();
    const streaming = Boolean(props.streaming);
    const text = streaming ? stripIncompleteStreamingTableSeparator(rawText) : rawText;
    const appearance = props.appearance;
    const hl = highlightQuery();
    const presentedBlocks = blocks();
    const tokens = marked.lexer(text);
    const slice = presentedBlocks.length > 0 ? createRootSlice(text) : undefined;
    records = reconcileBlockEntries(rootRef, records, tokens, slice, streaming, {
      owner,
      appearance,
      highlightQuery: hl,
      presentedBlocks,
      renderNode: props.renderNode,
      renderCodeBlock: props.renderCodeBlock,
    });
  });

  onCleanup(() => {
    if (timer) clearTimeout(timer);
    for (let i = 0; i < records.length; i += 1) {
      disposeBlockRecord(records[i]!);
    }
    records = [];
  });

  return <div ref={rootRef} class="md-root" data-component="markdown" />;
}
