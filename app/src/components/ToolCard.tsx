import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import type { ToolCallView } from "../state/timeline";
import { DiffView } from "./DiffView";
import { resolveToolPresenter } from "./tool-registry";
import { Button } from "./ui/button";
import { AppCollapsible, AppCollapsibleContent, AppCollapsibleTrigger } from "./ui/collapsible";

const OUTPUT_PREVIEW_CHARS = 16_000;

export function ToolCard(props: {
  tool: ToolCallView;
  expandSignal?: { seq: number; expanded: boolean };
  defaultExpanded?: boolean;
}) {
  const presenter = createMemo(() => resolveToolPresenter(props.tool.name));
  const diffProps = createMemo(() => presenter().extractDiff?.(props.tool) ?? null);
  const [open, setOpen] = createSignal(
    Boolean(props.defaultExpanded) || props.tool.status === "error" || props.tool.status === "denied",
  );
  const [showFullOutput, setShowFullOutput] = createSignal(false);
  const [showRaw, setShowRaw] = createSignal(false);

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
  const customBody = createMemo(() =>
    !showRaw() && presenter().renderBody ? presenter().renderBody!(props.tool) ?? null : null,
  );

  return (
    <AppCollapsible
      open={open()}
      onOpenChange={setOpen}
      useViewTransition={true}
      dataComponent="tool-card"
    >
      <AppCollapsibleTrigger class="collapsible-trigger" aria-expanded={open()}>
        <span class="collapsible-trigger-left">
          <span class={`status-dot dot-${props.tool.status}`} />
          <span class="collapsible-title">{presenter().summarize(props.tool)}</span>
        </span>
        <span class="text-[13px] text-dim-foreground tabular-nums">
          {props.tool.status} {open() ? "▾" : "▸"}
        </span>
      </AppCollapsibleTrigger>
      <AppCollapsibleContent class="collapsible-body">
        <Show when={presenter().renderBody}>
          <div class="flex justify-end">
            <Button size="sm" variant="ghost" onClick={() => setShowRaw((v) => !v)}>
              {showRaw() ? "Rich view" : "Raw payload"}
            </Button>
          </div>
        </Show>

        <Show
          when={customBody()}
          fallback={
            <>
              <Show when={hasArguments()}>
                <div class="tool-section">
                  <div class="tool-section-label">Arguments</div>
                  <pre class="tool-pre">
                    {typeof props.tool.arguments?.command === "string"
                      ? props.tool.arguments.command
                      : JSON.stringify(props.tool.arguments, null, 2)}
                  </pre>
                </div>
              </Show>

              <Show when={diffProps()}>
                {(dp) => (
                  <div class="tool-section">
                    <div class="tool-section-label">Diff</div>
                    <DiffView {...dp()} />
                  </div>
                )}
              </Show>

              <Show when={bodyText()}>
                <div class="tool-section">
                  <div class="tool-section-label">{props.tool.isError ? "Error" : "Output"}</div>
                  <pre class="tool-pre" classList={{ "text-destructive": props.tool.isError }}>
                    {bodyText()}
                  </pre>
                  <Show when={isTruncatedOutput()}>
                    <Button size="sm" class="mt-2" onClick={() => setShowFullOutput(true)}>
                      Show full output ({rawBodyText().length} chars)
                    </Button>
                  </Show>
                </div>
              </Show>

              <Show when={extraDetails()}>
                <div class="tool-section">
                  <div class="tool-section-label">Details</div>
                  <pre class="tool-pre">{extraDetails()}</pre>
                </div>
              </Show>

              <Show when={props.tool.images && props.tool.images.length > 0}>
                <div class="tool-section">
                  <div class="tool-section-label">Images</div>
                  <For each={props.tool.images}>
                    {(img) => (
                      <Show when={img.data}>
                        <img
                          src={`data:${img.mime};base64,${img.data}`}
                          alt={img.path ?? "tool image"}
                          class="max-w-full rounded-sm"
                        />
                      </Show>
                    )}
                  </For>
                </div>
              </Show>

              <Show when={!hasAnyBody()}>
                <div class="text-dim-foreground text-[13px]">No arguments or output</div>
              </Show>
            </>
          }
        >
          {(rendered) => rendered()}
        </Show>
      </AppCollapsibleContent>
    </AppCollapsible>
  );
}
