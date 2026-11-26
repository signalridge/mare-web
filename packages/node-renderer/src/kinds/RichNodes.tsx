import { Show, type JSX } from "solid-js";
import { DiffView } from "../DiffView";
import type { ThemeAppearance } from "../highlight";
import { CodeBlock, Markdown } from "../Markdown";
import type {
  WireCodeNode,
  WireDiffNode,
  WireImageNode,
  WireMarkdownNode,
  WireNode,
  WirePresentedMarkdownNode,
} from "../types";

export function MarkdownNodeView(props: {
  node: WireMarkdownNode;
  appearance?: ThemeAppearance;
}) {
  return (
    <div class="mare-node-markdown" data-node-type="markdown">
      <Markdown text={props.node.text ?? ""} appearance={props.appearance} />
    </div>
  );
}

export function PresentedMarkdownNodeView(props: {
  node: WirePresentedMarkdownNode;
  appearance?: ThemeAppearance;
  renderNode: (n: WireNode) => JSX.Element;
}) {
  return (
    <div class="mare-node-presented-markdown" data-node-type="presented_markdown">
      <Markdown
        text={props.node.text ?? ""}
        appearance={props.appearance}
        presentedBlocks={props.node.blocks}
        renderNode={props.renderNode}
      />
    </div>
  );
}

export function CodeNodeView(props: {
  node: WireCodeNode;
  appearance?: ThemeAppearance;
}) {
  return (
    <div class="mare-node-code" data-node-type="code">
      <CodeBlock
        code={props.node.code ?? ""}
        lang={props.node.lang}
        appearance={props.appearance}
      />
    </div>
  );
}

export function DiffNodeView(props: { node: WireDiffNode }) {
  return (
    <div class="mare-node-diff" data-node-type="diff">
      <DiffView
        unified={props.node.unified}
        oldText={props.node.old}
        newText={props.node.new}
        path={props.node.path}
      />
    </div>
  );
}

export function ImageNodeView(props: {
  node: WireImageNode;
  renderNode: (n: WireNode) => JSX.Element;
}) {
  const maxWidth = () => (props.node.max_cols ? `${props.node.max_cols}ch` : "100%");
  const maxHeight = () => (props.node.max_rows ? `${props.node.max_rows * 1.4}em` : "320px");

  return (
    <div class="mare-node-image" data-node-type="image">
      <Show
        when={typeof props.node.data === "string" && props.node.data.length > 0}
        fallback={
          <Show
            when={props.node.fallback !== undefined && props.node.fallback !== null}
            fallback={
              <span class="mare-node-image-fallback">
                [image{props.node.resource?.key ? `: ${props.node.resource.key}` : ""}]
              </span>
            }
          >
            {props.renderNode(props.node.fallback)}
          </Show>
        }
      >
        <img
          src={`data:image/png;base64,${props.node.data}`}
          alt={props.node.image_id ? `image ${props.node.image_id}` : "mare image"}
          style={{ "max-width": maxWidth(), "max-height": maxHeight() }}
        />
      </Show>
    </div>
  );
}
