import { createContext, createMemo, useContext, type Accessor, type JSX } from "solid-js";

export interface NodeRendererLabels {
  copy: string;
  copied: string;
  codeCopiedAnnouncement: string;
  codeBlockAria: string;
  markReviewed: string;
  diffLinesAria: string;
  showAllLines: string;
  showFewerLines: string;
  moreLinesOne: string;
  moreLinesOther: string;
  showMore: string;
  omittedLinesOne: string;
  omittedLinesOther: string;
  checklistDone: string;
  checklistActive: string;
  checklistPending: string;
  unsupportedNode: string;
  imageFallback: string;
  imageFallbackKeyed: string;
  imageAlt: string;
  imageAltId: string;
}

export const DEFAULT_NODE_RENDERER_LABELS: Readonly<NodeRendererLabels> = Object.freeze({
  copy: "Copy",
  copied: "Copied",
  codeCopiedAnnouncement: "Code copied to clipboard",
  codeBlockAria: "{lang} block",
  markReviewed: "Mark reviewed",
  diffLinesAria: "Diff lines for {path}",
  showAllLines: "Show all {total} lines ({more} more)",
  showFewerLines: "Show fewer lines",
  moreLinesOne: "… {count} more line",
  moreLinesOther: "… {count} more lines",
  showMore: "… Show more",
  omittedLinesOne: "… {count} output line omitted",
  omittedLinesOther: "… {count} output lines omitted",
  checklistDone: "Completed: ",
  checklistActive: "In progress: ",
  checklistPending: "Pending: ",
  unsupportedNode: "[unsupported node: {type}]",
  imageFallback: "[image]",
  imageFallbackKeyed: "[image: {key}]",
  imageAlt: "mare image",
  imageAltId: "image {id}",
});

export function formatNodeLabel(
  template: string,
  params?: Record<string, string | number>,
): string {
  if (!params) return template;
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match,
  );
}

const defaultLabelsAccessor: Accessor<NodeRendererLabels> = () => DEFAULT_NODE_RENDERER_LABELS;
const NodeRendererLabelsContext = createContext<Accessor<NodeRendererLabels>>(defaultLabelsAccessor);

export function NodeRendererLabelsProvider(props: {
  labels?: Partial<NodeRendererLabels> | Accessor<Partial<NodeRendererLabels> | undefined>;
  children: JSX.Element;
}) {
  const parent = useContext(NodeRendererLabelsContext);
  const merged = createMemo<NodeRendererLabels>(() => {
    const input = props.labels;
    const raw: Partial<NodeRendererLabels> | undefined =
      typeof input === "function" ? input() : input;
    if (!raw) return parent();
    return { ...parent(), ...raw };
  });
  return (
    <NodeRendererLabelsContext.Provider value={merged}>
      {props.children}
    </NodeRendererLabelsContext.Provider>
  );
}

export function useNodeRendererLabels(
  overrides?: Accessor<Partial<NodeRendererLabels> | undefined>,
): Accessor<NodeRendererLabels> {
  const ctx = useContext(NodeRendererLabelsContext);
  if (!overrides) return ctx;
  return createMemo<NodeRendererLabels>(() => {
    const ov = overrides();
    if (!ov) return ctx();
    return { ...ctx(), ...ov };
  });
}
