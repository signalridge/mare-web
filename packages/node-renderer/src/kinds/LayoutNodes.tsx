import { createEffect, createMemo, createSignal, For, onCleanup, Show, type JSX } from "solid-js";
import {
  resolveHighlightName,
  resolveWireStyle,
  sanitizeHlClassName,
  type ThemeSnapshot,
  type WireBlockNode,
  type WireClipNode,
  type WireElapsedNode,
  type WireFramesNode,
  type WireListNode,
  type WireNode,
  type WireRowNode,
  type WireSpanInput,
  type WireSpinnerNode,
  type WireSplitNode,
} from "../core";
import { BidiLabel, BidiText } from "../BidiText";
import { formatNodeLabel, useNodeRendererLabels } from "../labels";
import { LineView, SpanList } from "./TextNodes";

function prefersReducedMotion(): boolean {
  if (typeof document !== "undefined" && document.documentElement.dataset.reduceMotion === "true") {
    return true;
  }
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Format an elapsed duration in milliseconds identically to `mare_shared::time::format_duration_ms`. */
export function formatDurationMs(ms: number): string {
  const safeMs = Number.isFinite(ms) && ms > 0 ? Math.floor(ms) : 0;
  const totalSeconds = Math.floor(safeMs / 1000);
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  if (totalSeconds < 3600) {
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}m${String(seconds).padStart(2, "0")}s`;
  }
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  return `${hours}h${String(minutes).padStart(2, "0")}m`;
}

export function ElapsedView(props: { node: WireElapsedNode; theme?: ThemeSnapshot | null }) {
  const baseMs = () => {
    const raw = Number(props.node.ms ?? 0);
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
  };
  const running = () => props.node.running !== false;
  const [elapsedMs, setElapsedMs] = createSignal(baseMs());

  createEffect(() => {
    const base = baseMs();
    const isRunning = running();
    setElapsedMs(base);
    if (!isRunning) return;
    const startedAt = Date.now();
    let lastSec = Math.floor(base / 1000);
    const timer = setInterval(() => {
      const next = base + Math.max(0, Date.now() - startedAt);
      const nextSec = Math.floor(next / 1000);
      if (nextSec !== lastSec) {
        lastSec = nextSec;
        setElapsedMs(next);
      }
    }, 250);
    onCleanup(() => clearInterval(timer));
  });

  const resolvedStyle = () => resolveWireStyle(props.node.style ?? "MareDim", props.theme);
  const className = () => {
    const cls = resolvedStyle().className;
    return cls ? `mare-node-elapsed ${cls}` : "mare-node-elapsed";
  };

  return (
    <span class={className()} style={resolvedStyle().style} data-node-type="elapsed">
      {formatDurationMs(elapsedMs())}
    </span>
  );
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

function estimateNodeLines(node: WireNode, depth = 0): number {
  if (depth > 8 || node === null || node === undefined || node === "") return 0;
  if (typeof node === "string" || typeof node === "number") {
    return String(node).split("\n").length;
  }
  if (Array.isArray(node)) {
    return node.reduce<number>((sum, item) => sum + estimateNodeLines(item, depth + 1), 0);
  }
  if (typeof node !== "object") return 1;
  const typed = node as { type?: string };
  switch (typed.type) {
    case "lines": {
      const items = (node as { items?: WireNode[] }).items;
      return Array.isArray(items)
        ? items.reduce<number>((sum, item) => sum + Math.max(1, estimateNodeLines(item, depth + 1)), 0)
        : 0;
    }
    case "markdown":
    case "presented_markdown": {
      const text = String((node as { text?: string }).text ?? "");
      if (!text) return 0;
      return text.split("\n").length;
    }
    case "code": {
      const code = String((node as { code?: string }).code ?? "");
      return (code ? code.split("\n").length : 0) + 1;
    }
    case "diff": {
      const d = node as { unified?: string; old?: string; new?: string };
      if (d.unified) return d.unified.split("\n").length;
      const oldLen = (d.old ?? "").split("\n").length;
      const newLen = (d.new ?? "").split("\n").length;
      return Math.max(oldLen, newLen);
    }
    case "block":
    case "indent":
    case "clip":
      return estimateNodeLines((node as { child?: WireNode }).child, depth + 1);
    case "gap":
      return Math.max(0, Number((node as { n?: number }).n ?? 1) || 0);
    case "line":
    case "paragraph":
      return 1;
    default:
      return 1;
  }
}

export function ClipView(props: { node: WireClipNode; renderNode: (n: WireNode) => JSX.Element }) {
  const labels = useNodeRendererLabels();
  const [expanded, setExpanded] = createSignal(false);
  const [boxClipped, setBoxClipped] = createSignal(false);
  let boxRef: HTMLDivElement | undefined;

  const maxLines = () => Math.max(1, Math.floor(Number(props.node.max ?? 5) || 5));
  const omittedCount = () => Math.max(0, Math.floor(Number(props.node.omitted ?? 0) || 0));

  const clippedInfo = createMemo(() => {
    const child = props.node.child;
    let items: WireNode[] | null = null;
    if (Array.isArray(child)) {
      items = child;
    } else if (
      child &&
      typeof child === "object" &&
      (child as { type?: string }).type === "lines" &&
      Array.isArray((child as { items?: WireNode[] }).items)
    ) {
      items = (child as { items: WireNode[] }).items;
    }
    if (items !== null) {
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

  const measureBoxOverflow = () => {
    if (clippedInfo().arrayBacked) {
      setBoxClipped(false);
      return;
    }
    const el = boxRef;
    if (!el) return;
    const hasDomMetrics = el.clientHeight > 0 || el.scrollHeight > 0;
    if (!expanded()) {
      const overflowing = hasDomMetrics
        ? el.scrollHeight > el.clientHeight + 1
        : estimateNodeLines(props.node.child) > maxLines();
      setBoxClipped(overflowing);
      if (props.node.tail && hasDomMetrics && overflowing) {
        el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
      }
    }
  };

  createEffect(() => {
    void clippedInfo().arrayBacked;
    void props.node.child;
    void maxLines();
    void expanded();
    measureBoxOverflow();
    queueMicrotask(measureBoxOverflow);
    const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame(measureBoxOverflow) : 0;

    const el = boxRef;
    let ro: ResizeObserver | undefined;
    let mo: MutationObserver | undefined;
    if (el) {
      if (typeof ResizeObserver === "function") {
        ro = new ResizeObserver(measureBoxOverflow);
        ro.observe(el);
      }
      if (typeof MutationObserver === "function") {
        mo = new MutationObserver(measureBoxOverflow);
        mo.observe(el, { childList: true, subtree: true, characterData: true });
      }
    }
    onCleanup(() => {
      if (raf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
      ro?.disconnect();
      mo?.disconnect();
    });
  });

  const canToggle = () => {
    if (expanded()) return true;
    return clippedInfo().arrayBacked ? clippedInfo().hiddenCount > 0 : boxClipped();
  };

  return (
    <div class="mare-node-clip" data-node-type="clip">
      <Show
        when={clippedInfo().arrayBacked}
        fallback={
          <div
            ref={(el) => {
              boxRef = el;
            }}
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
      <Show when={canToggle()}>
        <button
          type="button"
          class="mare-node-clip-toggle"
          aria-expanded={expanded()}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded()
            ? labels().showFewerLines
            : clippedInfo().arrayBacked
              ? formatNodeLabel(
                  clippedInfo().hiddenCount === 1
                    ? labels().moreLinesOne
                    : labels().moreLinesOther,
                  { count: clippedInfo().hiddenCount },
                )
              : labels().showMore}
        </button>
      </Show>
      <Show when={omittedCount() > 0}>
        <div class="mare-node-clip-omitted">
          {formatNodeLabel(
            omittedCount() === 1 ? labels().omittedLinesOne : labels().omittedLinesOther,
            { count: omittedCount() },
          )}
        </div>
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
  const borderColor = () => `var(--mare-${borderHl().replace(/[^a-zA-Z0-9_-]/g, "_")}-fg, var(--border))`;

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
            <span class="hl-MareTitle"><BidiLabel text={props.node.title as string} /></span>
          </Show>
        </div>
      </Show>
      <div class="mare-node-block-body">{props.renderNode(props.node.child)}</div>
      <Show when={props.node.footer}>
        <div class="mare-node-block-footer">
          <Show
            when={typeof props.node.footer === "string"}
            fallback={<SpanList spans={props.node.footer as WireSpanInput | WireSpanInput[]} theme={props.theme} />}
          >
            <BidiText text={props.node.footer as string} />
          </Show>
        </div>
      </Show>
    </div>
  );
}

export function ListView(props: {
  node: WireListNode;
  theme?: ThemeSnapshot | null;
  renderNode: (n: WireNode) => JSX.Element;
}) {
  const heightRows = () => Math.max(1, Number(props.node.height ?? 10) || 10);
  const selected1 = () => props.node.selected ?? null;

  const renderListItem = (item: WireNode | WireSpanInput[]): JSX.Element => {
    if (Array.isArray(item)) {
      return <LineView node={{ type: "line", spans: item as WireSpanInput[] }} theme={props.theme} />;
    }
    if (item && typeof item === "object" && !("type" in item) && "text" in item) {
      return <LineView node={{ type: "line", spans: [item as WireSpanInput] }} theme={props.theme} />;
    }
    return props.renderNode(item);
  };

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
              {renderListItem(item)}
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
