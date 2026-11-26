import { Collapsible } from "@kobalte/core/collapsible";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import type { ToolCallView } from "../state/timeline";
import { DiffView } from "./DiffView";
import { resolveToolPresenter } from "./tool-registry";

const OUTPUT_PREVIEW_CHARS = 16_000;

export function ToolCard(props: {
  tool: ToolCallView;
  expandSignal?: { seq: number; expanded: boolean };
}) {
  const presenter = createMemo(() => resolveToolPresenter(props.tool.name));
  const diffProps = createMemo(() => presenter().extractDiff?.(props.tool) ?? null);
  const [open, setOpen] = createSignal(
    props.tool.status === "error" || props.tool.status === "denied",
  );
  const [showFullOutput, setShowFullOutput] = createSignal(false);

  createEffect(() => {
    const sig = props.expandSignal;
    if (sig && sig.seq > 0) {
      setOpen(sig.expanded);
    }
  });

  const rawBodyText = createMemo(() => props.tool.resultText ?? props.tool.output ?? "");
  const isTruncatedOutput = createMemo(
    () => !showFullOutput() && rawBodyText().length > OUTPUT_PREVIEW_CHARS,
  );
  const bodyText = createMemo(() =>
    isTruncatedOutput() ? rawBodyText().slice(0, OUTPUT_PREVIEW_CHARS) : rawBodyText(),
  );
  const extraDetails = createMemo(() => {
    const d = props.tool.details;
    if (!d || typeof d !== "object") return "";
    const diff = diffProps();
    const entries = Object.entries(d).filter(
      ([k]) => !(diff && (k === "diff" || k === "old" || k === "new")),
    );
    if (entries.length === 0) return "";
    return JSON.stringify(Object.fromEntries(entries), null, 2);
  });
  const hasArguments = createMemo(
    () => Boolean(props.tool.arguments && Object.keys(props.tool.arguments).length > 0),
  );
  const hasAnyBody = createMemo(
    () =>
      hasArguments() ||
      Boolean(diffProps()) ||
      Boolean(bodyText()) ||
      Boolean(extraDetails()) ||
      Boolean(props.tool.images && props.tool.images.length > 0),
  );

  return (
    <Collapsible open={open()} onOpenChange={setOpen} class="collapsible-card" data-component="tool-card">
      <Collapsible.Trigger class="collapsible-trigger" aria-expanded={open()}>
        <span class="collapsible-trigger-left">
          <span class={`status-dot dot-${props.tool.status}`} />
          <span class="collapsible-title">{presenter().summarize(props.tool)}</span>
        </span>
        <span style={{ color: "var(--text-dim)", "font-size": "11.5px" }}>
          {props.tool.status} {open() ? "▾" : "▸"}
        </span>
      </Collapsible.Trigger>
      <Collapsible.Content class="collapsible-body">
        <Show when={hasArguments()}>
          <div class="tool-section-label">Arguments</div>
          <pre class="tool-pre">
            {typeof props.tool.arguments?.command === "string"
              ? props.tool.arguments.command
              : JSON.stringify(props.tool.arguments, null, 2)}
          </pre>
        </Show>

        <Show when={diffProps()}>
          {(dp) => (
            <div style={{ "margin-bottom": bodyText() ? "10px" : "0" }}>
              <div class="tool-section-label">Diff</div>
              <DiffView {...dp()} />
            </div>
          )}
        </Show>

        <Show when={bodyText()}>
          <div class="tool-section-label">{props.tool.isError ? "Error" : "Output"}</div>
          <pre class="tool-pre" style={props.tool.isError ? { color: "var(--danger)" } : undefined}>
            {bodyText()}
          </pre>
          <Show when={isTruncatedOutput()}>
            <button
              type="button"
              class="btn btn-sm"
              style={{ "margin-bottom": "8px" }}
              onClick={() => setShowFullOutput(true)}
            >
              Show full output ({rawBodyText().length} chars)
            </button>
          </Show>
        </Show>

        <Show when={extraDetails()}>
          <div class="tool-section-label">Details</div>
          <pre class="tool-pre">{extraDetails()}</pre>
        </Show>

        <Show when={props.tool.images && props.tool.images.length > 0}>
          <div class="tool-section-label">Images</div>
          <For each={props.tool.images}>
            {(img) => (
              <Show when={img.data}>
                <img
                  src={`data:${img.mime};base64,${img.data}`}
                  alt={img.path ?? "tool image"}
                  style={{ "max-width": "100%", "border-radius": "6px" }}
                />
              </Show>
            )}
          </For>
        </Show>

        <Show when={!hasAnyBody()}>
          <div style={{ color: "var(--text-dim)", "font-size": "12px" }}>No arguments or output</div>
        </Show>
      </Collapsible.Content>
    </Collapsible>
  );
}
