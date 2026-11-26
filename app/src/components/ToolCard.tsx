import { Collapsible } from "@kobalte/core/collapsible";
import { createMemo, createSignal, For, Show } from "solid-js";
import type { ToolCallView } from "../state/timeline";
import { DiffView } from "./DiffView";

function formatSummary(tool: ToolCallView): string {
  const args = tool.arguments ?? {};
  const path = typeof args.path === "string" ? args.path : undefined;
  const cmd = typeof args.command === "string" ? args.command.split("\n")[0] : undefined;
  const pattern = typeof args.pattern === "string" ? args.pattern : undefined;

  switch (tool.name) {
    case "read":
      return path ? `Read(${path})` : "Read";
    case "write":
      return path ? `Write(${path})` : "Write";
    case "edit":
      return path ? `Edit(${path})` : "Edit";
    case "bash":
      return cmd ? `Bash(${cmd})` : "Bash";
    case "apply_patch":
      return "ApplyPatch";
    case "grep":
      return pattern ? `Grep(${pattern})` : "Grep";
    case "glob":
      return pattern ? `Glob(${pattern})` : "Glob";
    case "ls":
      return path ? `List(${path})` : "List";
    default:
      return path ? `${tool.name}(${path})` : tool.name;
  }
}

export function ToolCard(props: { tool: ToolCallView }) {
  const hasDiff = createMemo(() => {
    const d = props.tool.details;
    const args = props.tool.arguments;
    return Boolean(
      (d && typeof d.diff === "string" && d.diff) ||
        (d && (typeof d.old === "string" || typeof d.new === "string")) ||
        (args && typeof args.input === "string" && props.tool.name === "apply_patch") ||
        (args && typeof args.old_string === "string" && typeof args.new_string === "string"),
    );
  });

  const [open, setOpen] = createSignal(props.tool.status === "error" || props.tool.status === "denied");

  const diffProps = createMemo(() => {
    const d = props.tool.details;
    const args = props.tool.arguments;
    const path =
      (d && typeof d.path === "string" ? d.path : undefined) ??
      (args && typeof args.path === "string" ? args.path : undefined);
    if (d && typeof d.diff === "string" && d.diff) {
      return { unified: d.diff, path };
    }
    if (d && (typeof d.old === "string" || typeof d.new === "string")) {
      return {
        oldText: typeof d.old === "string" ? d.old : "",
        newText: typeof d.new === "string" ? d.new : "",
        path,
      };
    }
    if (args && props.tool.name === "apply_patch" && typeof args.input === "string") {
      return { unified: args.input, path: "apply_patch" };
    }
    if (args && typeof args.old_string === "string" && typeof args.new_string === "string") {
      return { oldText: args.old_string, newText: args.new_string, path };
    }
    return null;
  });

  const bodyText = createMemo(() => props.tool.resultText ?? props.tool.output ?? "");

  return (
    <Collapsible open={open()} onOpenChange={setOpen} class="collapsible-card" data-component="tool-card">
      <Collapsible.Trigger class="collapsible-trigger">
        <span class="collapsible-trigger-left">
          <span class={`status-dot dot-${props.tool.status}`} />
          <span class="collapsible-title">{formatSummary(props.tool)}</span>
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

        <Show when={hasDiff() && diffProps()}>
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
