import {
  Bot,
  Braces,
  ChevronRight,
  Clock,
  Code2,
  FileCode2,
  GitBranch,
  Globe,
  ListTodo,
  Search,
  Terminal,
  Workflow,
  Wrench,
} from "lucide-solid";
import { BidiLabel, BidiText, stripBidiControls } from "@mare-web/node-renderer";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import type { ToolCallView } from "../state/timeline";
import { DiffView } from "./DiffView";
import { getToolPath, resolveToolPresenter } from "./tool-registry";
import { Button } from "./ui/button";
import { AppCollapsible, AppCollapsibleContent, AppCollapsibleTrigger } from "./ui/collapsible";

const OUTPUT_PREVIEW_CHARS = 16_000;

function ToolTypeIcon(props: { name: string }) {
  const n = props.name;
  if (n === "read" || n === "write" || n === "edit" || n === "apply_patch") {
    return <FileCode2 size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />;
  }
  if (n === "bash" || n === "powershell" || n.startsWith("terminal_") || n.startsWith("job_")) {
    return <Terminal size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />;
  }
  if (n.startsWith("subagent")) return <Bot size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />;
  if (n.startsWith("web_")) return <Globe size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />;
  if (n === "todo_write") return <ListTodo size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />;
  if (n === "mermaid") return <Workflow size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />;
  if (n.startsWith("codemode")) return <Code2 size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />;
  if (n.startsWith("worktree_")) return <GitBranch size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />;
  if (n.startsWith("schedule_")) return <Clock size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />;
  if (n === "grep" || n === "glob" || n.startsWith("session_")) {
    return <Search size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />;
  }
  return <Wrench size={13} class="text-dim-foreground shrink-0" aria-hidden="true" />;
}

export function toolMatchesSearchQuery(
  tool: ToolCallView,
  rawQuery: string | undefined,
  workspaceCwd?: string,
): boolean {
  const q = rawQuery?.trim().toLowerCase() ?? "";
  if (!q) return false;
  const summary = resolveToolPresenter(tool.name).summarize(tool, workspaceCwd).toLowerCase();
  if (summary.includes(q) || tool.name.toLowerCase().includes(q)) return true;
  if (tool.argumentsText.toLowerCase().includes(q)) return true;
  if ((tool.resultText ?? tool.output ?? "").toLowerCase().includes(q)) return true;
  if (tool.arguments) {
    try {
      if (JSON.stringify(tool.arguments).toLowerCase().includes(q)) return true;
    } catch {
      // Ignore unserializable args
    }
  }
  if (tool.details) {
    try {
      if (JSON.stringify(tool.details).toLowerCase().includes(q)) return true;
    } catch {
      // Ignore unserializable details
    }
  }
  return false;
}

export function ToolCard(props: {
  tool: ToolCallView;
  workspaceCwd?: string;
  searchQuery?: string;
  expandSignal?: { seq: number; expanded: boolean };
  defaultExpanded?: boolean;
}) {
  const presenter = createMemo(() => resolveToolPresenter(props.tool.name));
  const [open, setOpen] = createSignal(
    Boolean(props.defaultExpanded) || props.tool.status === "error" || props.tool.status === "denied",
  );
  let autoExpandedBySearch = false;
  const diffProps = createMemo(() => (open() ? (presenter().extractDiff?.(props.tool) ?? null) : null));
  const [showFullOutput, setShowFullOutput] = createSignal(false);
  const [showRaw, setShowRaw] = createSignal(false);

  createEffect(() => {
    const sig = props.expandSignal;
    if (sig && sig.seq > 0) {
      autoExpandedBySearch = false;
      setOpen(sig.expanded);
    }
  });

  const searchMatched = createMemo(() => {
    const q = props.searchQuery?.trim();
    if (!q) return false;
    return toolMatchesSearchQuery(props.tool, q, props.workspaceCwd);
  });

  createEffect(() => {
    const matched = searchMatched();
    if (matched && !open()) {
      autoExpandedBySearch = true;
      setOpen(true);
    } else if (!matched && autoExpandedBySearch) {
      autoExpandedBySearch = false;
      setOpen(false);
    }
  });

  const handleOpenChange = (next: boolean) => {
    autoExpandedBySearch = false;
    setOpen(next);
  };

  const rawBodyText = createMemo(() => (open() ? (props.tool.resultText ?? props.tool.output ?? "") : ""));
  const isTruncatedOutput = createMemo(
    () => open() && !showFullOutput() && rawBodyText().length > OUTPUT_PREVIEW_CHARS,
  );
  const bodyText = createMemo(() =>
    !open()
      ? ""
      : isTruncatedOutput()
        ? rawBodyText().slice(0, OUTPUT_PREVIEW_CHARS)
        : rawBodyText(),
  );
  const extraDetails = createMemo(() => {
    if (!open()) return "";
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
    () => open() && Boolean(props.tool.arguments && Object.keys(props.tool.arguments).length > 0),
  );
  const hasAnyBody = createMemo(
    () =>
      open() &&
      (hasArguments() ||
        Boolean(diffProps()) ||
        Boolean(bodyText()) ||
        Boolean(extraDetails()) ||
        Boolean(props.tool.images && props.tool.images.length > 0)),
  );
  const customBody = createMemo(() =>
    open() && !showRaw() && presenter().renderBody
      ? presenter().renderBody!(props.tool, props.workspaceCwd) ?? null
      : null,
  );
  const summaryText = createMemo(() => presenter().summarize(props.tool, props.workspaceCwd));
  const rawPathTooltip = createMemo(() => {
    const p = getToolPath(props.tool);
    return p ? stripBidiControls(p) : undefined;
  });

  return (
    <AppCollapsible
      open={open()}
      onOpenChange={handleOpenChange}
      variant="tool"
      dataComponent="tool-card"
    >
      <AppCollapsibleTrigger class="collapsible-trigger" aria-expanded={open()}>
        <span class="collapsible-trigger-left">
          <span class={`status-dot dot-${props.tool.status}`} aria-hidden="true" />
          <ToolTypeIcon name={props.tool.name} />
          <span class="collapsible-title" title={rawPathTooltip()}>
            <BidiLabel text={summaryText()} />
          </span>
        </span>
        <span class="inline-flex items-center gap-1.5 text-[13px] text-dim-foreground tabular-nums shrink-0">
          <span>
            {props.tool.resultStatus === "persist-failed" || props.tool.resultStatus === "persist_failed"
              ? "persist failed"
              : props.tool.status}
          </span>
          <ChevronRight size={14} class="collapsible-chevron" aria-hidden="true" />
        </span>
      </AppCollapsibleTrigger>
      <AppCollapsibleContent class="collapsible-body">
        <Show when={open()}>
          <Show when={presenter().renderBody}>
            <div class="flex justify-end">
              <Button
                size="sm"
                variant="ghost"
                aria-pressed={showRaw()}
                onClick={() => setShowRaw((v) => !v)}
              >
                <Braces size={12} aria-hidden="true" />
                <span>{showRaw() ? "Rich view" : "Raw payload"}</span>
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
                      <BidiLabel
                        text={
                          typeof props.tool.arguments?.command === "string"
                            ? props.tool.arguments.command
                            : JSON.stringify(props.tool.arguments, null, 2)
                        }
                      />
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
                      <BidiText text={bodyText()} />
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
                    <pre class="tool-pre"><BidiText text={extraDetails()} /></pre>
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
                            alt={img.path ? stripBidiControls(img.path) : "tool image"}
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
        </Show>
      </AppCollapsibleContent>
    </AppCollapsible>
  );
}
