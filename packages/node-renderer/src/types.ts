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
  type: "span";
  text?: string;
  style?: WireStyle;
}

export type WireSpanInput = string | WireSpanNode;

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
}

export interface WireBlockNode {
  type: "block";
  child?: WireNode;
  title?: string | WireSpanInput[];
  footer?: string;
  border_style?: string;
  border?: string;
}

export interface WireListNode {
  type: "list";
  items?: WireNode[];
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
  | WireFramesNode
  | WireRowNode
  | WireClipNode
  | WireBlockNode
  | WireListNode
  | WireSplitNode
  | WireImageNode
  | WireUnknownNode;

export type WireNode = string | null | undefined | WireNodeObject;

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
