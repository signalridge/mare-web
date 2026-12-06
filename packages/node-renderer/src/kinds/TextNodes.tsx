import { For, Show, type JSX } from "solid-js";
import { BidiText } from "../BidiText";
import { resolveHighlightName, resolveWireStyle, sanitizeHlClassName, type ThemeSnapshot, type WireGapNode, type WireIndentNode, type WireLineNode, type WireLinesNode, type WireNode, type WireParagraphNode, type WireSpanInput } from "../core";

export function SpanView(props: { input: WireSpanInput; theme?: ThemeSnapshot | null }) {
  const isPrimitive = () => typeof props.input === "string" || typeof props.input === "number";
  const spanObj = () => (isPrimitive() || !props.input || typeof props.input !== "object" ? null : props.input);
  const resolved = () => resolveWireStyle(spanObj()?.style, props.theme);
  const text = () => spanObj()?.text ?? "";
  return (
    <Show
      when={spanObj()}
      fallback={
        <span>
          <BidiText text={isPrimitive() ? String(props.input) : ""} />
        </span>
      }
    >
      <Show
        when={resolved().link}
        fallback={
          <span class={resolved().className} style={resolved().style}>
            <BidiText text={text()} />
          </span>
        }
      >
        {(href) => (
          <a
            href={href()}
            target="_blank"
            rel="noopener noreferrer"
            class={resolved().className ? `${resolved().className} mare-node-link` : "mare-node-link"}
            style={resolved().style}
          >
            <BidiText text={text()} />
          </a>
        )}
      </Show>
    </Show>
  );
}

export function SpanList(props: {
  spans?: WireSpanInput | WireSpanInput[];
  theme?: ThemeSnapshot | null;
}) {
  const list = (): WireSpanInput[] => {
    if (props.spans === null || props.spans === undefined || props.spans === "") return [];
    return Array.isArray(props.spans) ? props.spans : [props.spans];
  };
  return (
    <For each={list()}>
      {(sp) => <SpanView input={sp} theme={props.theme} />}
    </For>
  );
}

export function LineView(props: { node: WireLineNode; theme?: ThemeSnapshot | null }) {
  const lineStyle = () => resolveWireStyle(props.node.style, props.theme);
  const fillName = () =>
    typeof props.node.fill === "string" ? resolveHighlightName(props.node.fill) : undefined;
  const fillStyle = () => resolveWireStyle(props.node.fill, props.theme);

  const classes = () => {
    const cls = ["mare-node-line"];
    if (props.node.wrap) cls.push("wrap");
    if (props.node.fill) cls.push("filled");
    if (lineStyle().className) cls.push(lineStyle().className!);
    if (fillName()) cls.push(sanitizeHlClassName(fillName()!));
    if (fillStyle().className && !fillName()) cls.push(fillStyle().className!);
    return cls.join(" ");
  };

  const mergedCss = (): JSX.CSSProperties | undefined => {
    const css: JSX.CSSProperties = {
      ...(fillStyle().style ?? {}),
      ...(lineStyle().style ?? {}),
    };
    if (fillName() && !css["background-color"]) {
      css["background-color"] = `var(--mare-${fillName()!.replace(/[^a-zA-Z0-9_-]/g, "_")}-bg)`;
    }
    return Object.keys(css).length > 0 ? css : undefined;
  };

  return (
    <div class={classes()} style={mergedCss()} data-node-type="line">
      <Show when={props.node.indent}>
        <span class="mare-node-line-indent">
          <SpanList spans={props.node.indent} theme={props.theme} />
        </span>
      </Show>
      <SpanList spans={props.node.spans} theme={props.theme} />
    </div>
  );
}

export function ParagraphView(props: { node: WireParagraphNode; theme?: ThemeSnapshot | null }) {
  const pStyle = () => resolveWireStyle(props.node.style, props.theme);
  const cls = () =>
    pStyle().className ? `mare-node-paragraph ${pStyle().className}` : "mare-node-paragraph";
  return (
    <div class={cls()} style={pStyle().style} data-node-type="paragraph">
      <Show when={props.node.indent}>
        <span class="mare-node-para-indent">
          <SpanList spans={props.node.indent} theme={props.theme} />
        </span>
      </Show>
      <SpanList spans={props.node.spans} theme={props.theme} />
    </div>
  );
}

export function LinesView(props: { node: WireLinesNode; renderNode: (n: WireNode) => JSX.Element }) {
  return (
    <div class="mare-node-lines" data-node-type="lines">
      <For each={props.node.items ?? []}>{(item) => props.renderNode(item)}</For>
    </div>
  );
}

export function GapView(props: { node: WireGapNode }) {
  const lines = () => Math.max(0, Number(props.node.n ?? 1) || 0);
  return <div class="mare-node-gap" style={{ height: `${lines() * 1.4}em` }} data-node-type="gap" />;
}

export function IndentView(props: {
  node: WireIndentNode;
  theme?: ThemeSnapshot | null;
  renderNode: (n: WireNode) => JSX.Element;
}) {
  const restSpans = () => props.node.rest ?? props.node.first;
  const child = () => props.node.child;
  const lineItems = (): WireNode[] | null => {
    const c = child();
    if (Array.isArray(c)) return c;
    if (
      c &&
      typeof c === "object" &&
      (c as { type?: string }).type === "lines" &&
      Array.isArray((c as WireLinesNode).items)
    ) {
      return (c as WireLinesNode).items ?? [];
    }
    return null;
  };

  return (
    <Show
      when={lineItems()}
      fallback={
        <div class="mare-node-indent" data-node-type="indent">
          <span class="mare-node-indent-prefix">
            <SpanList spans={props.node.first} theme={props.theme} />
          </span>
          <div class="mare-node-indent-body">{props.renderNode(child())}</div>
        </div>
      }
    >
      {(items) => (
        <div class="mare-node-indent-lines" data-node-type="indent">
          <For each={items()}>
            {(item, idx) => (
              <div class="mare-node-indent-row">
                <span class="mare-node-indent-prefix">
                  <SpanList spans={idx() === 0 ? props.node.first : restSpans()} theme={props.theme} />
                </span>
                <div class="mare-node-indent-body">{props.renderNode(item)}</div>
              </div>
            )}
          </For>
        </div>
      )}
    </Show>
  );
}
