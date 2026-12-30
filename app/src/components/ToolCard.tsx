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
import { BidiLabel, BidiText, SplitHighlightPath, stripBidiControls } from "@mare-web/node-renderer";
import { createEffect, createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import { Dynamic } from "solid-js/web";
import { t } from "../i18n";
import { formatStatusLabel } from "../i18n/format";
import type { ToolCallView } from "../state/timeline";
import { DiffView } from "./DiffView";
import {
  formatToolArgumentsText,
  formatToolExtraDetails,
  getToolPath,
  hasRichToolBody,
  resolveToolPresenter,
  TOOL_OUTPUT_PREVIEW_CHARS,
} from "./tool-registry";
import { Button } from "./ui/button";
import { AppCollapsible, AppCollapsibleContent, AppCollapsibleTrigger } from "./ui/collapsible";

function ToolTypeIcon(props: { name: string }) {
  const kind = createMemo(() => {
    const n = props.name;
    if (n === "read" || n === "write" || n === "edit" || n === "apply_patch") return "file";
    if (n === "bash" || n === "powershell" || n.startsWith("terminal_") || n.startsWith("job_")) {
      return "terminal";
    }
    if (n.startsWith("subagent")) return "subagent";
    if (n.startsWith("web_")) return "web";
    if (n === "todo_write") return "todo";
    if (n === "mermaid") return "mermaid";
    if (n.startsWith("codemode")) return "codemode";
    if (n.startsWith("worktree_")) return "worktree";
    if (n.startsWith("schedule_")) return "schedule";
    if (n === "grep" || n === "glob" || n.startsWith("session_")) return "search";
    return "default";
  });

  return (
    <Switch fallback={<Wrench size={13} class="text-dim-foreground shrink-0" aria-hidden="true" />}>
      <Match when={kind() === "file"}>
        <FileCode2 size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />
      </Match>
      <Match when={kind() === "terminal"}>
        <Terminal size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />
      </Match>
      <Match when={kind() === "subagent"}>
        <Bot size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />
      </Match>
      <Match when={kind() === "web"}>
        <Globe size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />
      </Match>
      <Match when={kind() === "todo"}>
        <ListTodo size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />
      </Match>
      <Match when={kind() === "mermaid"}>
        <Workflow size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />
      </Match>
      <Match when={kind() === "codemode"}>
        <Code2 size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />
      </Match>
      <Match when={kind() === "worktree"}>
        <GitBranch size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />
      </Match>
      <Match when={kind() === "schedule"}>
        <Clock size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />
      </Match>
      <Match when={kind() === "search"}>
        <Search size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />
      </Match>
    </Switch>
  );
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
    () => open() && !showFullOutput() && rawBodyText().length > TOOL_OUTPUT_PREVIEW_CHARS,
  );
  const bodyText = createMemo(() =>
    !open()
      ? ""
      : isTruncatedOutput()
        ? rawBodyText().slice(0, TOOL_OUTPUT_PREVIEW_CHARS)
        : rawBodyText(),
  );
  const extraDetails = createMemo(() =>
    open() ? formatToolExtraDetails(props.tool, diffProps()) : "",
  );
  const argumentsText = createMemo(() =>
    open() ? formatToolArgumentsText(props.tool) : "",
  );
  const hasArguments = createMemo(() => Boolean(argumentsText()));
  const hasAnyBody = createMemo(
    () =>
      open() &&
      (hasArguments() ||
        Boolean(diffProps()) ||
        Boolean(bodyText()) ||
        Boolean(extraDetails()) ||
        Boolean(props.tool.images && props.tool.images.length > 0)),
  );
  const bodyComponent = createMemo(() => presenter().bodyComponent);
  const bodyDiff = createMemo(() => {
    if (!open()) return null;
    const fn = presenter().extractBodyDiff;
    return fn ? fn(props.tool) : diffProps();
  });
  const hasRichBody = createMemo(
    () => open() && hasRichToolBody(props.tool, diffProps(), props.workspaceCwd),
  );
  const showRichBody = createMemo(
    () => Boolean(bodyComponent()) && hasRichBody() && !showRaw(),
  );
  const summaryText = createMemo(() => presenter().summarize(props.tool, props.workspaceCwd));
  const summaryPathParts = createMemo<{ prefix: string; dir: string; file: string } | null>(() => {
    const isFileTool =
      props.tool.name === "read" ||
      props.tool.name === "write" ||
      props.tool.name === "edit" ||
      props.tool.name === "ls" ||
      Boolean(getToolPath(props.tool));
    if (!isFileTool) return null;
    const summary = summaryText();
    const openIdx = summary.indexOf("(");
    const hasParen = openIdx >= 0 && summary.endsWith(")");
    const prefix = hasParen ? summary.slice(0, openIdx + 1) : "";
    const inner = hasParen ? summary.slice(openIdx + 1, -1) : summary;
    const suffix = hasParen ? ")" : "";
    const lastSep = Math.max(inner.lastIndexOf("/"), inner.lastIndexOf("\\"));
    if (lastSep < 0) return null;
    return {
      prefix,
      dir: inner.slice(0, lastSep + 1),
      file: inner.slice(lastSep + 1) + suffix,
    };
  });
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
          <span
            class={summaryPathParts() ? "collapsible-title change-path" : "collapsible-title"}
            title={rawPathTooltip()}
          >
            <Show
              when={summaryPathParts()}
              fallback={<BidiLabel text={summaryText()} />}
            >
              {(parts) => (
                <SplitHighlightPath
                  prefix={parts().prefix}
                  dir={parts().dir}
                  file={parts().file}
                  prefixClass="change-path-prefix"
                  dirClass="change-path-dir"
                  fileClass="change-path-file"
                />
              )}
            </Show>
          </span>
        </span>
        <span class="inline-flex items-center gap-1.5 text-[13px] text-dim-foreground tabular-nums shrink-0">
          <span>
            {formatStatusLabel(
              props.tool.resultStatus === "persist-failed" || props.tool.resultStatus === "persist_failed"
                ? "persist-failed"
                : props.tool.status,
            )}
          </span>
          <ChevronRight size={14} class="collapsible-chevron" aria-hidden="true" />
        </span>
      </AppCollapsibleTrigger>
      <AppCollapsibleContent class="collapsible-body">
        <Show when={open()}>
          <Show when={hasRichBody()}>
            <div class="flex justify-end">
              <Button
                size="sm"
                variant="ghost"
                aria-pressed={showRaw()}
                onClick={() => setShowRaw((v) => !v)}
              >
                <Braces size={12} aria-hidden="true" />
                <span>{showRaw() ? t("tool.richView") : t("tool.rawPayload")}</span>
              </Button>
            </div>
          </Show>

          <Show
            when={showRichBody()}
            fallback={
              <>
                <Show when={hasArguments()}>
                  <div class="tool-section">
                    <div class="tool-section-label">{t("tool.arguments")}</div>
                    <pre class="tool-pre">
                      <BidiLabel text={argumentsText()} />
                    </pre>
                  </div>
                </Show>

                <Show when={diffProps()}>
                  {(dp) => (
                    <div class="tool-section">
                      <div class="tool-section-label">{t("tool.diff")}</div>
                      <DiffView {...dp()} />
                    </div>
                  )}
                </Show>

                <Show when={bodyText()}>
                  <div class="tool-section">
                    <div class="tool-section-label">
                      {props.tool.isError ? t("tool.error") : t("tool.output")}
                    </div>
                    <pre class="tool-pre" classList={{ "text-destructive": props.tool.isError }}>
                      <BidiText text={bodyText()} />
                    </pre>
                    <Show when={isTruncatedOutput()}>
                      <Button size="sm" class="mt-2" onClick={() => setShowFullOutput(true)}>
                        {t("tool.showFullOutput", { count: rawBodyText().length })}
                      </Button>
                    </Show>
                  </div>
                </Show>

                <Show when={extraDetails()}>
                  <div class="tool-section">
                    <div class="tool-section-label">{t("tool.details")}</div>
                    <pre class="tool-pre"><BidiText text={extraDetails()} /></pre>
                  </div>
                </Show>

                <Show when={props.tool.images && props.tool.images.length > 0}>
                  <div class="tool-section">
                    <div class="tool-section-label">{t("tool.images")}</div>
                    <For each={props.tool.images}>
                      {(img) => (
                        <Show when={img.data}>
                          <img
                            src={`data:${img.mime};base64,${img.data}`}
                            alt={img.path ? stripBidiControls(img.path) : t("tool.imageAlt")}
                            class="max-w-full rounded-sm"
                          />
                        </Show>
                      )}
                    </For>
                  </div>
                </Show>

                <Show when={!hasAnyBody()}>
                  <div class="text-dim-foreground text-[13px]">{t("tool.noArgsOrOutput")}</div>
                </Show>
              </>
            }
          >
            <Dynamic
              component={bodyComponent()}
              tool={props.tool}
              diff={bodyDiff()}
              workspaceCwd={props.workspaceCwd}
            />
          </Show>
        </Show>
      </AppCollapsibleContent>
    </AppCollapsible>
  );
}
