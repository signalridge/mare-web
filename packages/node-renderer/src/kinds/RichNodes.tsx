import { Show, type JSX } from "solid-js";
import { formatNodeLabel, useNodeRendererLabels } from "../labels";
import type {
  PresentedMarkdownBlock,
  ThemeAppearance,
  WireCodeNode,
  WireDiffNode,
  WireImageNode,
  WireMarkdownNode,
  WireNode,
  WirePresentedMarkdownNode,
} from "../core";

export interface RichRenderers {
  renderMarkdown: (opts: {
    text: string;
    appearance?: ThemeAppearance;
    presentedBlocks?: PresentedMarkdownBlock[] | Record<string, WireNode>;
    renderNode?: (node: WireNode) => JSX.Element;
  }) => JSX.Element;
  renderCodeBlock: (opts: {
    code: string;
    lang?: string;
    appearance?: ThemeAppearance;
  }) => JSX.Element;
  renderDiff: (opts: {
    unified?: string;
    oldText?: string;
    newText?: string;
    path?: string;
  }) => JSX.Element;
}

export function MarkdownNodeView(props: {
  node: WireMarkdownNode;
  appearance?: ThemeAppearance;
  renderers: RichRenderers;
}) {
  return (
    <div class="mare-node-markdown" data-node-type="markdown">
      {props.renderers.renderMarkdown({
        text: props.node.text ?? "",
        appearance: props.appearance,
      })}
    </div>
  );
}

export function PresentedMarkdownNodeView(props: {
  node: WirePresentedMarkdownNode;
  appearance?: ThemeAppearance;
  renderNode: (n: WireNode) => JSX.Element;
  renderers: RichRenderers;
}) {
  return (
    <div class="mare-node-presented-markdown" data-node-type="presented_markdown">
      {props.renderers.renderMarkdown({
        text: props.node.text ?? "",
        appearance: props.appearance,
        presentedBlocks: props.node.blocks,
        renderNode: props.renderNode,
      })}
    </div>
  );
}

export function CodeNodeView(props: {
  node: WireCodeNode;
  appearance?: ThemeAppearance;
  renderers: RichRenderers;
}) {
  return (
    <div class="mare-node-code" data-node-type="code">
      {props.renderers.renderCodeBlock({
        code: props.node.code ?? "",
        lang: props.node.lang,
        appearance: props.appearance,
      })}
    </div>
  );
}

export function DiffNodeView(props: { node: WireDiffNode; renderers: RichRenderers }) {
  return (
    <div class="mare-node-diff" data-node-type="diff">
      {props.renderers.renderDiff({
        unified: props.node.unified,
        oldText: props.node.old,
        newText: props.node.new,
        path: props.node.path,
      })}
    </div>
  );
}

export function ImageNodeView(props: {
  node: WireImageNode;
  renderNode: (n: WireNode) => JSX.Element;
}) {
  const labels = useNodeRendererLabels();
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
                {props.node.resource?.key
                  ? formatNodeLabel(labels().imageFallbackKeyed, { key: props.node.resource.key })
                  : labels().imageFallback}
              </span>
            }
          >
            {props.renderNode(props.node.fallback)}
          </Show>
        }
      >
        <img
          src={`data:image/png;base64,${props.node.data}`}
          alt={
            props.node.image_id
              ? formatNodeLabel(labels().imageAltId, { id: props.node.image_id })
              : labels().imageAlt
          }
          style={{ "max-width": maxWidth(), "max-height": maxHeight() }}
        />
      </Show>
    </div>
  );
}
