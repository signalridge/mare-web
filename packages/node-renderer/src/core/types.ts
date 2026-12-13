export interface WireStyleTable {
  hl?: string;
  fg?: string | number;
  bg?: string | number;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  reverse?: boolean;
  link?: string;
}

export type WireStyle = string | WireStyleTable | null | undefined;

export interface WireSpanNode {
  type?: "span";
  text?: string;
  style?: WireStyle;
}

export type WireSpanInput = string | number | WireSpanNode;

export interface WireLineNode {
  type: "line";
  spans?: WireSpanInput[];
  style?: WireStyle;
  wrap?: boolean;
  indent?: WireSpanInput | WireSpanInput[];
  fill?: WireStyle;
}

export interface WireParagraphNode {
  type: "paragraph";
  spans?: WireSpanInput[];
  style?: WireStyle;
  indent?: WireSpanInput | WireSpanInput[];
}

export interface WireLinesNode {
  type: "lines";
  items?: WireNode[];
}

export interface WireMarkdownNode {
  type: "markdown";
  text?: string;
}

export interface PresentedMarkdownBlock {
  start: number;
  end?: number;
  node: WireNode;
}

export interface WirePresentedMarkdownNode {
  type: "presented_markdown";
  text?: string;
  blocks?: PresentedMarkdownBlock[] | Record<string, WireNode>;
}

export interface WireCodeNode {
  type: "code";
  code?: string;
  lang?: string;
}

export interface WireDiffNode {
  type: "diff";
  old?: string;
  new?: string;
  unified?: string;
  path?: string;
  lines?: number;
}

export interface WireIndentNode {
  type: "indent";
  first?: WireSpanInput | WireSpanInput[];
  rest?: WireSpanInput | WireSpanInput[];
  child?: WireNode;
}

export interface WireGapNode {
  type: "gap";
  n?: number;
}

export interface WireSpinnerNode {
  type: "spinner";
  label?: WireNode | WireSpanInput[];
}

export interface WireElapsedNode {
  type: "elapsed";
  ms?: number;
  running?: boolean;
  style?: WireStyle;
}

export interface WireFramesNode {
  type: "frames";
  frames?: WireNode[];
  ms?: number;
  still?: WireNode;
}

export interface WireRowNode {
  type: "row";
  items?: WireNode[];
}

export interface WireClipNode {
  type: "clip";
  child?: WireNode;
  max?: number;
  tail?: boolean;
  omitted?: number;
}

export interface WireBlockNode {
  type: "block";
  child?: WireNode;
  title?: string | WireSpanInput[];
  footer?: string | WireSpanInput | WireSpanInput[];
  border_style?: string;
  border?: string;
}

export interface WireListNode {
  type: "list";
  items?: Array<WireNode | WireSpanInput[]>;
  selected?: number | null;
  focused?: boolean;
  height?: number;
}

export interface WireSplitNode {
  type: "split";
  left?: WireNode;
  right?: WireNode;
  ratio?: number;
  stack_below?: number;
}

export interface WireImageResource {
  namespace?: string;
  key?: string;
  width?: number;
  height?: number;
}

export interface WireImageNode {
  type: "image";
  data?: string;
  resource?: WireImageResource;
  fallback?: WireNode;
  max_rows?: number;
  max_cols?: number;
  image_id?: number;
}

export interface WireUnknownNode {
  type: string;
  child?: WireNode;
  items?: WireNode[];
  [key: string]: unknown;
}

export type WireNodeObject =
  | WireSpanNode
  | WireLineNode
  | WireParagraphNode
  | WireLinesNode
  | WireMarkdownNode
  | WirePresentedMarkdownNode
  | WireCodeNode
  | WireDiffNode
  | WireIndentNode
  | WireGapNode
  | WireSpinnerNode
  | WireElapsedNode
  | WireFramesNode
  | WireRowNode
  | WireClipNode
  | WireBlockNode
  | WireListNode
  | WireSplitNode
  | WireImageNode
  | WireUnknownNode;

export type WireNode = string | number | null | undefined | WireNodeObject | WireNode[];

export interface ThemeStyleEntry {
  fg?: string;
  bg?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  reverse?: boolean;
}

export interface ThemeSnapshot {
  active?: string;
  appearance?: "dark" | "light" | string;
  dark?: string;
  light?: string;
  preference?: string;
  revision: number;
  styles: Record<string, ThemeStyleEntry>;
  syntax?: string;
  icons?: Record<string, unknown>;
  component?: WireNode;
}

/** Returns true when a WireNode carries no visible text, items, or chrome. */
export function isEmptyNode(node: unknown): boolean {
  if (node === null || node === undefined || node === "") return true;
  if (typeof node === "string" || typeof node === "number") return false;
  if (Array.isArray(node)) return node.every((item) => isEmptyNode(item));
  if (typeof node !== "object") return false;
  const n = node as WireNodeObject;
  switch (n.type) {
    case "span":
      return !n.text;
    case "line":
    case "paragraph":
      return (!Array.isArray(n.spans) || n.spans.every((s) => isEmptyNode(s))) && isEmptyNode(n.indent);
    case "lines":
    case "row":
    case "list":
      return !Array.isArray(n.items) || n.items.every((item) => isEmptyNode(item));
    case "markdown":
    case "presented_markdown":
      return !n.text;
    case "code":
      return !n.code;
    case "checklist":
      return !Array.isArray(n.items) || n.items.length === 0;
    case "clip":
      return isEmptyNode(n.child) && !n.omitted;
    case "indent":
      return isEmptyNode(n.child) && isEmptyNode(n.first) && isEmptyNode(n.rest);
    case "block":
      return isEmptyNode(n.child) && isEmptyNode(n.title as unknown) && isEmptyNode(n.footer as unknown);
    case "gap":
      return typeof n.n === "number" ? n.n <= 0 : true;
    case "elapsed":
      return false;
    default:
      if (!("type" in n) && "text" in n) {
        return !(n as { text?: unknown }).text;
      }
      return false;
  }
}
