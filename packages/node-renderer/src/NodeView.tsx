import { For, Show, type JSX } from "solid-js";
import {
  normalizeAppearance,
  useThemeAppearance,
  type ThemeAppearance,
  type ThemeSnapshot,
  type WireBlockNode,
  type WireClipNode,
  type WireCodeNode,
  type WireDiffNode,
  type WireElapsedNode,
  type WireFramesNode,
  type WireGapNode,
  type WireImageNode,
  type WireIndentNode,
  type WireLineNode,
  type WireLinesNode,
  type WireListNode,
  type WireMarkdownNode,
  type WireNode,
  type WireParagraphNode,
  type WirePresentedMarkdownNode,
  type WireRowNode,
  type WireSpanNode,
  type WireSpinnerNode,
  type WireSplitNode,
  type WireUnknownNode,
} from "./core";
import { BidiLabel, BidiText } from "./BidiText";
import { DiffView } from "./DiffView";
import {
  NodeRendererLabelsProvider,
  useNodeRendererLabels,
  type NodeRendererLabels,
} from "./labels";
import { CodeBlock, Markdown } from "./Markdown";
import {
  BlockView,
  ClipView,
  CodeNodeView,
  DiffNodeView,
  ElapsedView,
  FramesView,
  GapView,
  ImageNodeView,
  IndentView,
  LineView,
  LinesView,
  ListView,
  MarkdownNodeView,
  ParagraphView,
  PresentedMarkdownNodeView,
  RowView,
  SpanView,
  SpinnerView,
  SplitView,
  type RichRenderers,
} from "./kinds";

/** Optional override for fenced/code blocks (e.g. Mermaid); return `undefined` for the default. */
export type CodeBlockRenderer = (code: string, lang: string | undefined, defer: boolean) => JSX.Element | undefined;

export interface NodeViewProps {
  node: WireNode;
  theme?: ThemeSnapshot | null;
  appearance?: ThemeAppearance;
  widthCols?: number;
  class?: string;
  renderCodeBlock?: CodeBlockRenderer;
  labels?: Partial<NodeRendererLabels>;
}

interface InnerNodeProps extends Omit<NodeViewProps, "node" | "class" | "renderCodeBlock"> {
  renderers: RichRenderers;
}

const RICH_RENDERERS: RichRenderers = {
  renderMarkdown: (opts) => (
    <Markdown
      text={opts.text}
      appearance={opts.appearance}
      presentedBlocks={opts.presentedBlocks}
      renderNode={opts.renderNode}
    />
  ),
  renderCodeBlock: (opts) => (
    <CodeBlock code={opts.code} lang={opts.lang} appearance={opts.appearance} />
  ),
  renderDiff: (opts) => (
    <DiffView
      unified={opts.unified}
      oldText={opts.oldText}
      newText={opts.newText}
      path={opts.path}
    />
  ),
};

function createRichRenderers(renderCodeBlock?: CodeBlockRenderer): RichRenderers {
  if (!renderCodeBlock) return RICH_RENDERERS;
  return {
    ...RICH_RENDERERS,
    renderMarkdown: (opts) => (
      <Markdown
        text={opts.text}
        appearance={opts.appearance}
        presentedBlocks={opts.presentedBlocks}
        renderNode={opts.renderNode}
        renderCodeBlock={renderCodeBlock}
      />
    ),
    renderCodeBlock: (opts) =>
      renderCodeBlock(opts.code, opts.lang, false) ?? RICH_RENDERERS.renderCodeBlock(opts),
  };
}

function renderInnerNode(node: WireNode, props: InnerNodeProps): JSX.Element {
  if (node === null || node === undefined) {
    return null;
  }
  if (typeof node === "string" || typeof node === "number") {
    return (
      <div class="mare-node-text-line" data-node-type="string">
        <BidiText text={String(node)} />
      </div>
    );
  }
  if (typeof node !== "object") {
    return (
      <div class="mare-node-unknown">
        <BidiText text={String(node)} />
      </div>
    );
  }

  const recurse = (child: WireNode) => renderInnerNode(child, props);
  if (Array.isArray(node)) {
    return <LinesView node={{ type: "lines", items: node }} renderNode={recurse} />;
  }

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
      return (
        <MarkdownNodeView
          node={node as WireMarkdownNode}
          appearance={props.appearance}
          renderers={props.renderers}
        />
      );
    case "presented_markdown":
      return (
        <PresentedMarkdownNodeView
          node={node as WirePresentedMarkdownNode}
          appearance={props.appearance}
          renderNode={recurse}
          renderers={props.renderers}
        />
      );
    case "code":
      return (
        <CodeNodeView
          node={node as WireCodeNode}
          appearance={props.appearance}
          renderers={props.renderers}
        />
      );
    case "diff":
      return <DiffNodeView node={node as WireDiffNode} renderers={props.renderers} />;
    case "indent":
      return <IndentView node={node as WireIndentNode} theme={props.theme} renderNode={recurse} />;
    case "gap":
      return <GapView node={node as WireGapNode} />;
    case "image":
      return <ImageNodeView node={node as WireImageNode} renderNode={recurse} />;
    case "spinner":
      return <SpinnerView node={node as WireSpinnerNode} theme={props.theme} renderNode={recurse} />;
    case "elapsed":
      return <ElapsedView node={node as WireElapsedNode} theme={props.theme} />;
    case "frames":
      return <FramesView node={node as WireFramesNode} renderNode={recurse} />;
    case "row":
      return <RowView node={node as WireRowNode} renderNode={recurse} />;
    case "clip":
      return <ClipView node={node as WireClipNode} renderNode={recurse} />;
    case "block":
      return <BlockView node={node as WireBlockNode} theme={props.theme} renderNode={recurse} />;
    case "list":
      return <ListView node={node as WireListNode} theme={props.theme} renderNode={recurse} />;
    case "split":
      return <SplitView node={node as WireSplitNode} widthCols={props.widthCols} renderNode={recurse} />;
    case "checklist": {
      const labels = useNodeRendererLabels();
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
                  <span class="mare-checklist-glyph" aria-hidden="true">{glyph}</span>
                  <span class="sr-only">
                    {done
                      ? labels().checklistDone
                      : active
                        ? labels().checklistActive
                        : labels().checklistPending}
                  </span>
                  <span class="mare-checklist-text">
                    <BidiText text={String(item.text ?? item.label ?? item.content ?? "")} />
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
      const labels = useNodeRendererLabels();
      const rawType = String(type ?? "unknown");
      const tmpl = () => labels().unsupportedNode;
      const parts = () => tmpl().split("{type}");
      return (
        <div class="mare-node-unknown" data-node-type="unknown">
          {parts().length > 1 ? (
            <>
              {parts()[0]}
              <BidiLabel text={rawType} />
              {parts().slice(1).join("{type}")}
            </>
          ) : (
            tmpl()
          )}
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
  const renderRoot = () => (
    <Show when={props.node !== null && props.node !== undefined}>
      <div
        class={props.class ? `mare-node-root ${props.class}` : "mare-node-root"}
        data-component="node-view"
      >
        {renderInnerNode(props.node, {
          theme: props.theme,
          appearance: resolvedAppearance(),
          widthCols: props.widthCols,
          renderers: createRichRenderers(props.renderCodeBlock),
        })}
      </div>
    </Show>
  );
  return props.labels ? (
    <NodeRendererLabelsProvider labels={() => props.labels}>
      {renderRoot()}
    </NodeRendererLabelsProvider>
  ) : (
    renderRoot()
  );
}
