import {
  Markdown as BaseMarkdown,
  CodeBlock,
  isSafeHref,
  type PresentedMarkdownBlock,
  type ThemeAppearance,
  type WireNode,
} from "@mare-web/node-renderer";
import type { JSX } from "solid-js";
import { MermaidDiagram } from "./MermaidDiagram";

export { CodeBlock, isSafeHref };

/** Render Mermaid fences as diagrams; other languages fall through to the default code block. */
export function renderMermaidCodeBlock(code: string, lang: string | undefined, defer: boolean): JSX.Element | undefined {
  const lower = (lang ?? "").trim().toLowerCase();
  if (lower === "mermaid" || lower === "mmd") {
    return <MermaidDiagram source={code} streaming={defer} />;
  }
  return undefined;
}

export function Markdown(props: {
  text: string;
  streaming?: boolean;
  appearance?: ThemeAppearance;
  presentedBlocks?: PresentedMarkdownBlock[] | Record<string, WireNode>;
  renderNode?: (node: WireNode) => JSX.Element;
}) {
  return (
    <BaseMarkdown {...props} renderCodeBlock={renderMermaidCodeBlock} />
  );
}
