import { For, Show, type JSX } from "solid-js";
import type { ThemeAppearance } from "./highlight";
import { normalizeAppearance, useThemeAppearance } from "./theme";
import { BlockView, ClipView, FramesView, ListView, RowView, SpinnerView, SplitView } from "./kinds/LayoutNodes";
import { CodeNodeView, DiffNodeView, ImageNodeView, MarkdownNodeView, PresentedMarkdownNodeView } from "./kinds/RichNodes";
import { GapView, IndentView, LineView, LinesView, ParagraphView, SpanView } from "./kinds/TextNodes";
import type {
  ThemeSnapshot,
  WireBlockNode,
  WireClipNode,
  WireCodeNode,
  WireDiffNode,
  WireFramesNode,
  WireGapNode,
  WireImageNode,
  WireIndentNode,
  WireLineNode,
  WireLinesNode,
  WireListNode,
  WireMarkdownNode,
  WireNode,
  WireParagraphNode,
  WirePresentedMarkdownNode,
  WireRowNode,
  WireSpanNode,
  WireSpinnerNode,
  WireSplitNode,
  WireUnknownNode,
} from "./types";

export interface NodeViewProps {
  node: WireNode;
  theme?: ThemeSnapshot | null;
  appearance?: ThemeAppearance;
  widthCols?: number;
  class?: string;
}

function renderInnerNode(
  node: WireNode,
  props: Omit<NodeViewProps, "node" | "class">,
): JSX.Element {
  if (node === null || node === undefined) {
    return null;
  }
  if (typeof node === "string") {
    return (
      <div class="mare-node-text-line" data-node-type="string">
        {node}
      </div>
    );
  }
  if (typeof node !== "object") {
    return <div class="mare-node-unknown">{String(node)}</div>;
  }

  const recurse = (child: WireNode) => renderInnerNode(child, props);
  const type = (node as { type?: string }).type;

  switch (type) {
    case "span":
      return <SpanView input={node as WireSpanNode} theme={props.theme} />;
    case "line":
      return <LineView node={node as WireLineNode} theme={props.theme} />;
    case "paragraph":
      return <ParagraphView node={node as WireParagraphNode} theme={props.theme} />;
    case "lines":
      return <LinesView node={node as WireLinesNode} renderNode={recurse} />;
    case "markdown":
      return <MarkdownNodeView node={node as WireMarkdownNode} appearance={props.appearance} />;
    case "presented_markdown":
      return (
        <PresentedMarkdownNodeView
          node={node as WirePresentedMarkdownNode}
          appearance={props.appearance}
          renderNode={recurse}
        />
      );
    case "code":
      return <CodeNodeView node={node as WireCodeNode} appearance={props.appearance} />;
    case "diff":
      return <DiffNodeView node={node as WireDiffNode} />;
    case "indent":
      return <IndentView node={node as WireIndentNode} theme={props.theme} renderNode={recurse} />;
    case "gap":
      return <GapView node={node as WireGapNode} />;
    case "image":
      return <ImageNodeView node={node as WireImageNode} renderNode={recurse} />;
    case "spinner":
      return <SpinnerView node={node as WireSpinnerNode} theme={props.theme} renderNode={recurse} />;
    case "frames":
      return <FramesView node={node as WireFramesNode} renderNode={recurse} />;
    case "row":
      return <RowView node={node as WireRowNode} renderNode={recurse} />;
    case "clip":
      return <ClipView node={node as WireClipNode} renderNode={recurse} />;
    case "block":
      return <BlockView node={node as WireBlockNode} theme={props.theme} renderNode={recurse} />;
    case "list":
      return <ListView node={node as WireListNode} renderNode={recurse} />;
    case "split":
      return <SplitView node={node as WireSplitNode} widthCols={props.widthCols} renderNode={recurse} />;
    case "checklist": {
      const items = Array.isArray((node as { items?: unknown[] }).items)
        ? ((node as { items: Array<Record<string, unknown>> }).items)
        : [];
      return (
        <div class="mare-node-checklist" data-node-type="checklist">
          <For each={items}>
            {(item) => {
              const done = Boolean(item.done ?? item.checked);
              const active = !done && Boolean(item.active);
              const glyph = done ? "✓" : active ? "◔" : "○";
              const tone = done ? "done" : active ? "active" : "pending";
              return (
                <div class={`mare-checklist-row ${tone}`}>
                  <span class="mare-checklist-glyph">{glyph}</span>
                  <span class="mare-checklist-text">
                    {String(item.text ?? item.label ?? item.content ?? "")}
                  </span>
                </div>
              );
            }}
          </For>
        </div>
      );
    }
    default: {
      const unk = node as WireUnknownNode;
      if (unk.child !== undefined) {
        return recurse(unk.child);
      }
      if (Array.isArray(unk.items)) {
        return (
          <div class="mare-node-lines" data-node-type="unknown">
            <For each={unk.items}>{(item) => recurse(item)}</For>
          </div>
        );
      }
      return (
        <div class="mare-node-unknown" data-node-type="unknown">
          [unsupported node: {String(type ?? "unknown")}]
        </div>
      );
    }
  }
}

/**
 * Renders any wire-encoded `mare.Node` inside a monospace container matching terminal column sizing.
 */
export function NodeView(props: NodeViewProps) {
  const ctxAppearance = useThemeAppearance();
  const resolvedAppearance = () =>
    props.appearance ??
    (props.theme?.appearance ? normalizeAppearance(props.theme.appearance) : ctxAppearance());
  return (
    <Show when={props.node !== null && props.node !== undefined}>
      <div
        class={props.class ? `mare-node-root ${props.class}` : "mare-node-root"}
        data-component="node-view"
      >
        {renderInnerNode(props.node, {
          theme: props.theme,
          appearance: resolvedAppearance(),
          widthCols: props.widthCols,
        })}
      </div>
    </Show>
  );
}
