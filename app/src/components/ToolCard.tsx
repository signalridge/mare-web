import { Collapsible } from "@kobalte/core/collapsible";
import { createMemo, createSignal, For, Show } from "solid-js";
import type { ToolCallView } from "../state/timeline";
import { DiffView } from "./DiffView";
import { resolveToolPresenter } from "./tool-registry";

const OUTPUT_PREVIEW_CHARS = 16_000;

export function ToolCard(props: { tool: ToolCallView }) {
  const presenter = createMemo(() => resolveToolPresenter(props.tool.name));
  const diffProps = createMemo(() => presenter().extractDiff?.(props.tool) ?? null);
  const [open, setOpen] = createSignal(
    props.tool.status === "error" || props.tool.status === "denied",
  );
  const [showFullOutput, setShowFullOutput] = createSignal(false);

  const rawBodyText = createMemo(() => props.tool.resultText ?? props.tool.output ?? "");
  const isTruncatedOutput = createMemo(
    () => !showFullOutput() && rawBodyText().length > OUTPUT_PREVIEW_CHARS,
  );
  const bodyText = createMemo(() =>
    isTruncatedOutput() ? rawBodyText().slice(0, OUTPUT_PREVIEW_CHARS) : rawBodyText(),
  );

  return (
    <Collapsible open={open()} onOpenChange={setOpen} class="collapsible-card" data-component="tool-card">
      <Collapsible.Trigger class="collapsible-trigger">
        <span class="collapsible-trigger-left">
          <span class={`status-dot dot-${props.tool.status}`} />
          <span class="collapsible-title">{presenter().summarize(props.tool)}</span>
        </span>
        <span style={{ color: "var(--text-dim)", "font-size": "11.5px" }}>
          {props.tool.status} {open() ? "▾" : "▸"}
        </span>
      </Collapsible.Trigger>
      <Collapsible.Content class="collapsible-body">
        <Show when={props.tool.arguments && Object.keys(props.tool.arguments).length > 0}>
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
      </Collapsible.Content>
    </Collapsible>
  );
}
