import { createEffect, createMemo, createSignal, For, onCleanup, Show, type JSX } from "solid-js";
import { resolveHighlightName, sanitizeHlClassName } from "../style";
import type {
  ThemeSnapshot,
  WireBlockNode,
  WireClipNode,
  WireFramesNode,
  WireListNode,
  WireNode,
  WireRowNode,
  WireSpanInput,
  WireSpinnerNode,
  WireSplitNode,
} from "../types";
import { SpanList } from "./TextNodes";

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function SpinnerView(props: {
  node: WireSpinnerNode;
  theme?: ThemeSnapshot | null;
  renderNode: (n: WireNode) => JSX.Element;
}) {
  return (
    <span class="mare-node-spinner" data-node-type="spinner">
      <span class="mare-spinner-glyph hl-MareAccent" aria-hidden="true" />
      <Show when={props.node.label}>
        <Show
          when={Array.isArray(props.node.label)}
          fallback={props.renderNode(props.node.label as WireNode)}
        >
          <SpanList spans={props.node.label as WireSpanInput[]} theme={props.theme} />
        </Show>
      </Show>
    </span>
  );
}

export function FramesView(props: { node: WireFramesNode; renderNode: (n: WireNode) => JSX.Element }) {
  const frames = () => props.node.frames ?? [];
  const [index, setIndex] = createSignal(0);

  createEffect(() => {
    const list = frames();
    const intervalMs = Math.max(40, Number(props.node.ms ?? 100) || 100);
    if (list.length <= 1 || prefersReducedMotion()) {
      setIndex(0);
      return;
    }
    const timer = setInterval(() => {
      setIndex(Math.floor(Date.now() / intervalMs) % list.length);
    }, intervalMs);
    onCleanup(() => clearInterval(timer));
  });

  const currentFrame = createMemo(() => {
    const list = frames();
    if (prefersReducedMotion() || list.length === 0) {
      return props.node.still ?? list[0] ?? null;
    }
    return list[index() % list.length] ?? props.node.still ?? null;
  });

  return (
    <span class="mare-node-frames" data-node-type="frames">
      {props.renderNode(currentFrame())}
    </span>
  );
}

export function RowView(props: { node: WireRowNode; renderNode: (n: WireNode) => JSX.Element }) {
  return (
    <div class="mare-node-row" data-node-type="row">
      <For each={props.node.items ?? []}>
        {(item) => <div class="mare-node-row-cell">{props.renderNode(item)}</div>}
      </For>
    </div>
  );
}

export function ClipView(props: { node: WireClipNode; renderNode: (n: WireNode) => JSX.Element }) {
  const [expanded, setExpanded] = createSignal(false);
  const maxLines = () => Math.max(1, Number(props.node.max ?? 6) || 6);

  const clippedInfo = createMemo(() => {
    const child = props.node.child;
    if (
      child &&
      typeof child === "object" &&
      (child as { type?: string }).type === "lines" &&
      Array.isArray((child as { items?: WireNode[] }).items)
    ) {
      const items = (child as { items: WireNode[] }).items;
      const total = items.length;
      if (!expanded() && total > maxLines()) {
        const sliced = props.node.tail ? items.slice(total - maxLines()) : items.slice(0, maxLines());
        return {
          items: sliced,
          hiddenCount: total - maxLines(),
          arrayBacked: true,
        };
      }
      return { items, hiddenCount: 0, arrayBacked: true };
    }
    return { items: null, hiddenCount: 0, arrayBacked: false };
  });

  return (
    <div class="mare-node-clip" data-node-type="clip">
      <Show
        when={clippedInfo().arrayBacked}
        fallback={
          <div
            class={expanded() ? "mare-node-clip-box expanded" : "mare-node-clip-box"}
            style={!expanded() ? { "max-height": `${maxLines() * 1.45}em` } : undefined}
          >
            {props.renderNode(props.node.child)}
          </div>
        }
      >
        <div class="mare-node-lines">
          <For each={clippedInfo().items ?? []}>{(item) => props.renderNode(item)}</For>
        </div>
      </Show>
      <Show when={clippedInfo().hiddenCount > 0 || expanded()}>
        <button
          type="button"
          class="mare-node-clip-toggle"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded()
            ? "Show fewer lines"
            : `… ${clippedInfo().hiddenCount} more ${clippedInfo().hiddenCount === 1 ? "line" : "lines"}`}
        </button>
      </Show>
    </div>
  );
}

export function BlockView(props: {
  node: WireBlockNode;
  theme?: ThemeSnapshot | null;
  renderNode: (n: WireNode) => JSX.Element;
}) {
  const borderHl = () => resolveHighlightName(props.node.border_style ?? "MareBorder") ?? "MareBorder";
  const borderCls = () =>
    `mare-node-block border-${props.node.border ?? "single"} ${sanitizeHlClassName(borderHl())}`;
  const borderColor = () => `var(--mare-${borderHl().replace(/[^a-zA-Z0-9_-]/g, "_")}-fg, var(--border, #283142))`;

  return (
    <div
      class={borderCls()}
      style={{ "border-color": borderColor() }}
      data-node-type="block"
    >
      <Show when={props.node.title}>
        <div class="mare-node-block-title">
          <Show
            when={typeof props.node.title === "string"}
            fallback={<SpanList spans={props.node.title as WireSpanInput[]} theme={props.theme} />}
          >
            <span class="hl-MareTitle">{props.node.title as string}</span>
          </Show>
        </div>
      </Show>
      <div class="mare-node-block-body">{props.renderNode(props.node.child)}</div>
      <Show when={props.node.footer}>
        <div class="mare-node-block-footer">{props.node.footer}</div>
      </Show>
    </div>
  );
}

export function ListView(props: { node: WireListNode; renderNode: (n: WireNode) => JSX.Element }) {
  const heightRows = () => Math.max(1, Number(props.node.height ?? 10) || 10);
  const selected1 = () => props.node.selected ?? null;

  return (
    <div
      class={`mare-node-list ${props.node.focused ? "focused" : ""}`}
      style={{ "max-height": `${heightRows() * 1.5}em` }}
      data-node-type="list"
    >
      <For each={props.node.items ?? []}>
        {(item, idx) => {
          const isSelected = () => selected1() === idx() + 1;
          return (
            <div class={`mare-node-list-item ${isSelected() ? "selected" : ""}`}>
              {props.renderNode(item)}
            </div>
          );
        }}
      </For>
    </div>
  );
}

export function SplitView(props: {
  node: WireSplitNode;
  widthCols?: number;
  renderNode: (n: WireNode) => JSX.Element;
}) {
  const ratio = () => {
    const r = Number(props.node.ratio ?? 0.4);
    if (!Number.isFinite(r)) return 0.4;
    return Math.min(0.85, Math.max(0.15, r));
  };
  const stacked = () => {
    const threshold = Number(props.node.stack_below ?? 84) || 84;
    return props.widthCols !== undefined && props.widthCols < threshold;
  };

  return (
    <div
      class={`mare-node-split ${stacked() ? "stacked" : ""}`}
      style={
        stacked()
          ? undefined
          : { "grid-template-columns": `${Math.round(ratio() * 100)}% minmax(0, 1fr)` }
      }
      data-node-type="split"
    >
      <div class="mare-node-split-left">{props.renderNode(props.node.left)}</div>
      <div class="mare-node-split-right">{props.renderNode(props.node.right)}</div>
    </div>
  );
}
