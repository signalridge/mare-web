import { BidiLabel, BidiText, stripBidiControls } from "@mare-web/node-renderer";
import { FileCode2, FileDiff, FilePlus2, FileText, Terminal } from "lucide-solid";
import { For, Show, type JSX } from "solid-js";
import { countDiffLines, formatWorkspaceRelativePath, getDiffLineTexts } from "../../lib/utils";
import type { ToolCallView } from "../../state/timeline";
import { DiffView, type DiffViewProps } from "../DiffView";
import { CodeBlock, isSafeHref, Markdown } from "../Markdown";
import { MermaidDiagram } from "../MermaidDiagram";

export function parseToolPayload(tool: ToolCallView): unknown {
  if (tool.details && typeof tool.details === "object") {
    return tool.details;
  }
  const raw = (tool.resultText ?? tool.output ?? "").trim();
  if (!raw || (raw[0] !== "{" && raw[0] !== "[")) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

export function parseToolDetailsRecord(tool: ToolCallView): Record<string, unknown> | null {
  return asRecord(parseToolPayload(tool));
}

function stripAnsi(input: string): string {
  // Remove CSI and OSC ANSI sequences so PTY logs render crisply in monospace panels.
  return input
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "");
}

function inferLangFromPath(path: string | undefined): string {
  if (!path) return "text";
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    ts: "typescript",
    mts: "typescript",
    tsx: "tsx",
    js: "javascript",
    mjs: "javascript",
    jsx: "jsx",
    lua: "lua",
    rs: "rust",
    py: "python",
    go: "go",
    json: "json",
    yaml: "yaml",
    yml: "yaml",
    toml: "toml",
    sql: "sql",
    css: "css",
    html: "html",
    md: "markdown",
    sh: "bash",
    bash: "bash",
    zsh: "bash",
    c: "c",
    h: "c",
    cpp: "cpp",
    hpp: "cpp",
    mmd: "mermaid",
    mermaid: "mermaid",
    diff: "diff",
    patch: "diff",
  };
  return map[ext] ?? "text";
}

function rawOutputText(tool: ToolCallView): string {
  return tool.resultText ?? tool.output ?? "";
}

function getTodoViewModel(tool: ToolCallView) {
  const details = asRecord(parseToolPayload(tool));
  const rawTodos =
    (Array.isArray(tool.arguments?.todos) ? tool.arguments?.todos : null) ??
    (Array.isArray(details?.todos) ? details?.todos : null);
  if (!rawTodos) return null;
  const items = rawTodos
    .map((x) => asRecord(x))
    .filter((x): x is Record<string, unknown> => Boolean(x))
    .map((item) => {
      const status = String(item.status ?? "pending");
      const label =
        status === "in_progress" && typeof item.activeForm === "string" && item.activeForm
          ? item.activeForm
          : String(item.content ?? item.title ?? item.text ?? "");
      return { status, label };
    });
  const explanation =
    typeof tool.arguments?.explanation === "string"
      ? tool.arguments.explanation
      : typeof details?.explanation === "string"
        ? details.explanation
        : undefined;
  return { items, explanation };
}

export function TodoToolView(props: { tool: ToolCallView }): JSX.Element | null {
  const vm = getTodoViewModel(props.tool);
  if (!vm) return null;

  const { items, explanation } = vm;
  const doneCount = items.filter((i) => i.status === "completed").length;
  const pct = items.length > 0 ? Math.round((doneCount / items.length) * 100) : 0;

  return (
    <div class="rich-tool-panel" data-rich-tool="todo">
      <div class="rich-tool-header">
        <span class="font-medium text-foreground tabular-nums">
          Tasks · {doneCount}/{items.length} completed ({pct}%)
        </span>
        <div class="todo-progress-track" aria-hidden="true">
          <div class="todo-progress-fill" style={{ transform: `scaleX(${pct / 100})` }} />
        </div>
      </div>
      <Show when={explanation}>
        <p class="text-[13px] text-muted-foreground m-0"><BidiText text={explanation!} /></p>
      </Show>
      <Show
        when={items.length > 0}
        fallback={<div class="text-[13px] text-dim-foreground">Checklist cleared.</div>}
      >
        <ul class="rich-list m-0 p-0 list-none">
          <For each={items}>
            {(item) => {
              const glyph = item.status === "completed" ? "✓" : item.status === "in_progress" ? "◔" : "○";
              const toneClass =
                item.status === "completed"
                  ? "text-success"
                  : item.status === "in_progress"
                    ? "text-warning"
                    : "text-dim-foreground";
              return (
                <li class="rich-list-row">
                  <span class={`font-mono font-semibold w-4 shrink-0 ${toneClass}`} aria-hidden="true">{glyph}</span>
                  <span
                    class={
                      item.status === "completed"
                        ? "line-through text-muted-foreground flex-1 min-w-0 break-words"
                        : "text-foreground flex-1 min-w-0 break-words"
                    }
                    style={{ "overflow-wrap": "anywhere" }}
                  >
                    <BidiText text={item.label} />
                  </span>
                  <span class="tool-meta-inline shrink-0">{item.status.replace("_", " ")}</span>
                </li>
              );
            }}
          </For>
        </ul>
      </Show>
    </div>
  );
}

export function PlanToolView(props: { tool: ToolCallView }): JSX.Element | null {
  const details = asRecord(parseToolPayload(props.tool));
  const planText =
    typeof props.tool.arguments?.plan === "string"
      ? props.tool.arguments.plan
      : typeof details?.plan === "string"
        ? details.plan
        : undefined;
  const output = rawOutputText(props.tool);
  if (!planText && !output) return null;

  return (
    <div class="rich-tool-panel" data-rich-tool="plan">
      <div class="rich-tool-header">
        <span class="font-medium text-foreground">Implementation plan</span>
        <span class={`tool-meta-inline ${props.tool.isError ? "text-destructive" : "text-success"}`}>
          {props.tool.isError ? "Needs revision" : props.tool.status}
        </span>
      </div>
      <Show when={planText}>
        <div class="rich-markdown-box">
          <Markdown text={planText!} />
        </div>
      </Show>
      <Show when={output && output !== planText}>
        <pre class="tool-pre"><BidiText text={output} /></pre>
      </Show>
    </div>
  );
}

export function GoalToolView(props: { tool: ToolCallView }): JSX.Element | null {
  const payload = asRecord(parseToolPayload(props.tool));
  const goal = asRecord(payload?.goal) ?? (typeof payload?.objective === "string" ? payload : null);
  const objective =
    (typeof goal?.objective === "string" ? goal.objective : undefined) ??
    (typeof props.tool.arguments?.objective === "string" ? props.tool.arguments.objective : undefined);
  if (!objective && !payload) return null;

  const status = typeof goal?.status === "string" ? goal.status : String(props.tool.arguments?.status ?? "active");
  const usedTokens = typeof goal?.tokens_used === "number" ? goal.tokens_used : undefined;
  const budgetTokens =
    typeof goal?.token_budget === "number"
      ? goal.token_budget
      : typeof props.tool.arguments?.token_budget === "number"
        ? props.tool.arguments.token_budget
        : undefined;
  const rounds = typeof goal?.rounds === "number" ? goal.rounds : undefined;
  const maxRounds = typeof goal?.max_rounds === "number" ? goal.max_rounds : undefined;
  const timeSec = typeof goal?.time_used_seconds === "number" ? goal.time_used_seconds : undefined;
  const blocker = asRecord(goal?.blocker);

  return (
    <div class="rich-tool-panel" data-rich-tool="goal">
      <div class="rich-tool-header">
        <span class="font-medium text-foreground"><BidiLabel text={objective || "Active goal"} /></span>
        <span class="tool-meta-inline"><BidiLabel text={status} /></span>
      </div>
      <div class="flex flex-wrap gap-3 text-[13px] text-muted-foreground tabular-nums">
        <Show when={usedTokens !== undefined || budgetTokens !== undefined}>
          <span>
            Tokens: {usedTokens ?? 0}
            {budgetTokens !== undefined ? ` / ${budgetTokens}` : ""}
          </span>
        </Show>
        <Show when={rounds !== undefined || maxRounds !== undefined}>
          <span>
            Rounds: {rounds ?? 0}
            {maxRounds !== undefined ? ` / ${maxRounds}` : ""}
          </span>
        </Show>
        <Show when={timeSec !== undefined}>
          <span>Elapsed: {timeSec!.toFixed(1)}s</span>
        </Show>
      </div>
      <Show when={blocker && typeof blocker.message === "string"}>
        <div class="text-[13px] text-warning">Blocker: <BidiText text={String(blocker!.message)} /></div>
      </Show>
    </div>
  );
}

export function AskUserQuestionView(props: { tool: ToolCallView }): JSX.Element | null {
  const qs = Array.isArray(props.tool.arguments?.questions) ? props.tool.arguments.questions : [];
  const payload = asRecord(parseToolPayload(props.tool));
  const answers = asRecord(payload?.answers) ?? asRecord(payload);
  if (qs.length === 0 && !rawOutputText(props.tool)) return null;

  return (
    <div class="rich-tool-panel" data-rich-tool="ask-user-question">
      <For each={qs.map((q) => asRecord(q)).filter((q): q is Record<string, unknown> => Boolean(q))}>
        {(q, idx) => {
          const key = typeof q.id === "string" ? q.id : String(idx());
          const rawAns = answers?.[key];
          const formatted =
            rawAns === undefined || rawAns === null
              ? undefined
              : typeof rawAns === "string"
                ? rawAns
                : JSON.stringify(rawAns);
          return (
            <div class="rich-qa-row">
              <div class="flex items-center justify-between gap-2">
                <span class="font-medium text-foreground"><BidiText text={String(q.question ?? "")} /></span>
                <Show when={typeof q.header === "string"}>
                  <span class="tool-meta-inline"><BidiLabel text={String(q.header)} /></span>
                </Show>
              </div>
              <Show when={formatted}>
                <div class="text-[13px] text-foreground font-medium">Answer: <BidiText text={formatted!} /></div>
              </Show>
            </div>
          );
        }}
      </For>
      <Show when={rawOutputText(props.tool) && !answers}>
        <pre class="tool-pre"><BidiText text={rawOutputText(props.tool)} /></pre>
      </Show>
    </div>
  );
}

export function MermaidToolView(props: { tool: ToolCallView }): JSX.Element | null {
  const source = typeof props.tool.arguments?.source === "string" ? props.tool.arguments.source : "";
  const hasImgs = Boolean(props.tool.images && props.tool.images.length > 0);
  if (!source && !hasImgs) return null;

  return (
    <div class="rich-tool-panel" data-rich-tool="mermaid">
      <Show when={hasImgs}>
        <For each={props.tool.images}>
          {(img) => (
            <Show when={img.data}>
              <img
                src={`data:${img.mime};base64,${img.data}`}
                alt={img.path ? stripBidiControls(img.path) : "Mermaid artifact"}
                class="max-w-full rounded-sm border border-border"
              />
            </Show>
          )}
        </For>
      </Show>
      <Show when={source}>
        <MermaidDiagram source={source} streaming={props.tool.status === "running"} />
      </Show>
    </div>
  );
}

function getTerminalViewModel(tool: ToolCallView) {
  const payload = asRecord(parseToolPayload(tool));
  const list = Array.isArray(payload?.sessions)
    ? payload.sessions
    : Array.isArray(payload?.jobs)
      ? payload.jobs
      : null;

  if (list) {
    const rows = list.map((x) => asRecord(x)).filter((x): x is Record<string, unknown> => Boolean(x));
    return { kind: "list" as const, rows };
  }

  const cmd =
    typeof tool.arguments?.command === "string"
      ? tool.arguments.command
      : typeof tool.arguments?.text === "string"
        ? tool.arguments.text
        : undefined;
  const outputRaw = typeof payload?.output === "string" ? payload.output : rawOutputText(tool);
  const cleaned = stripAnsi(outputRaw);
  const exitCode =
    typeof payload?.code === "number"
      ? payload.code
      : typeof payload?.command_exit_code === "number"
        ? payload.command_exit_code
        : undefined;
  const sid =
    typeof payload?.session_id === "string"
      ? payload.session_id
      : typeof tool.arguments?.session_id === "string"
        ? tool.arguments.session_id
        : undefined;
  const waitReason = typeof payload?.wait_reason === "string" ? payload.wait_reason : undefined;
  return { kind: "single" as const, cmd, cleaned, exitCode, sid, waitReason };
}

export function TerminalToolView(props: { tool: ToolCallView }): JSX.Element | null {
  const vm = getTerminalViewModel(props.tool);

  if (vm.kind === "list") {
    const { rows } = vm;
    return (
      <div class="rich-tool-panel" data-rich-tool="terminal-list">
        <div class="rich-tool-header">
          <span class="font-medium text-foreground tabular-nums">
            {rows.length} active item{rows.length === 1 ? "" : "s"}
          </span>
        </div>
        <Show
          when={rows.length > 0}
          fallback={<div class="text-[13px] text-dim-foreground">No active terminals or jobs.</div>}
        >
          <ul class="rich-list m-0 p-0 list-none">
            <For each={rows}>
              {(r) => (
                <li class="rich-list-row">
                  <code class="font-mono text-[13px] text-foreground font-medium">
                    {String(r.name ?? r.session_id ?? r.job_id ?? "session")}
                  </code>
                  <span class="text-[13px] text-muted-foreground truncate flex-1">
                    <BidiLabel text={String(r.cwd ?? r.command ?? "")} />
                  </span>
                  <span class="tool-meta-inline">{String(r.status ?? r.state ?? "live")}</span>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </div>
    );
  }

  const { cmd, cleaned, exitCode, sid, waitReason } = vm;

  return (
    <div class="rich-terminal-frame" data-rich-tool="terminal">
      <div class="rich-terminal-bar">
        <div class="flex items-center gap-2 min-w-0">
          <Terminal size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />
          <span class="font-mono text-dim-foreground font-semibold" aria-hidden="true">$</span>
          <span class="font-mono text-[13px] truncate">
            <BidiLabel text={cmd || props.tool.name} />
          </span>
        </div>
        <div class="flex items-center gap-2 shrink-0 tabular-nums">
          <Show when={sid}>
            <span class="tool-meta-inline">{sid!.slice(0, 10)}</span>
          </Show>
          <Show when={waitReason}>
            <span class="tool-meta-inline">{waitReason}</span>
          </Show>
          <Show when={exitCode !== undefined}>
            <span class={`tool-meta-inline ${exitCode === 0 ? "text-success" : "text-destructive"}`}>
              exit {exitCode}
            </span>
          </Show>
        </div>
      </div>
      <Show when={cleaned}>
        <pre class="rich-terminal-out"><BidiText text={cleaned} /></pre>
      </Show>
    </div>
  );
}

export function CodemodeToolView(props: { tool: ToolCallView }): JSX.Element | null {
  const input = typeof props.tool.arguments?.input === "string" ? props.tool.arguments.input : "";
  const cellId =
    typeof props.tool.arguments?.cell_id === "string"
      ? props.tool.arguments.cell_id
      : undefined;
  const out = rawOutputText(props.tool);
  if (!input && !cellId && !out) return null;

  return (
    <div class="rich-tool-panel" data-rich-tool="codemode">
      <Show when={cellId}>
        <div class="rich-tool-header">
          <span class="font-mono text-[13px] text-muted-foreground">cell {cellId}</span>
          <span class="tool-meta-inline">{props.tool.status}</span>
        </div>
      </Show>
      <Show when={input}>
        <CodeBlock code={input} lang="lua" />
      </Show>
      <Show when={out}>
        <div class="tool-section">
          <div class="tool-section-label">Cell output</div>
          <pre class="tool-pre"><BidiText text={out} /></pre>
        </div>
      </Show>
    </div>
  );
}

export function SubagentToolView(props: { tool: ToolCallView }): JSX.Element | null {
  const payload = asRecord(parseToolPayload(props.tool));
  const agents = Array.isArray(payload?.agents) ? payload.agents : null;
  if (agents) {
    const list = agents.map((a) => asRecord(a)).filter((a): a is Record<string, unknown> => Boolean(a));
    return (
      <div class="rich-tool-panel" data-rich-tool="subagent-list">
        <For each={list}>
          {(a) => (
            <div class="rich-list-row">
              <code class="font-mono text-[13px] text-foreground font-medium">
                {String(a.name ?? a.type ?? a.subagent_id ?? "agent")}
              </code>
              <span class="text-[13px] text-muted-foreground flex-1 truncate">
                {String(a.model ?? "")}
              </span>
              <span class="tool-meta-inline">{String(a.status ?? "unknown")}</span>
            </div>
          )}
        </For>
      </div>
    );
  }

  const role =
    typeof props.tool.arguments?.type === "string"
      ? props.tool.arguments.type
      : typeof props.tool.arguments?.role === "string"
        ? props.tool.arguments.role
        : undefined;
  const prompt = typeof props.tool.arguments?.prompt === "string" ? props.tool.arguments.prompt : undefined;
  const text =
    (typeof payload?.text === "string" ? payload.text : undefined) ?? rawOutputText(props.tool);

  return (
    <div class="rich-tool-panel" data-rich-tool="subagent">
      <div class="rich-tool-header">
        <div class="flex items-center gap-2">
          <Show when={role}>
            <span class="tool-meta-inline text-foreground font-medium">{role}</span>
          </Show>
          <Show when={typeof payload?.subagent_id === "string"}>
            <span class="font-mono text-[13px] text-dim-foreground">
              {String(payload!.subagent_id).slice(0, 12)}
            </span>
          </Show>
        </div>
        <span class="tool-meta-inline">{String(payload?.status ?? props.tool.status)}</span>
      </div>
      <Show when={prompt}>
        <div class="text-[13px] text-muted-foreground">Prompt: <BidiText text={prompt!} /></div>
      </Show>
      <Show when={text}>
        <div class="rich-markdown-box">
          <Markdown text={text} />
        </div>
      </Show>
    </div>
  );
}

export function WebToolView(props: { tool: ToolCallView }): JSX.Element | null {
  const payload = asRecord(parseToolPayload(props.tool));
  const queries = Array.isArray(props.tool.arguments?.queries)
    ? props.tool.arguments.queries.filter((q): q is string => typeof q === "string")
    : [];
  const targetUrl =
    (typeof payload?.url === "string" ? payload.url : undefined) ??
    (typeof props.tool.arguments?.url === "string" ? props.tool.arguments.url : undefined);
  const results = Array.isArray(payload?.data)
    ? payload.data.map((r) => asRecord(r)).filter((r): r is Record<string, unknown> => Boolean(r))
    : [];

  return (
    <div class="rich-tool-panel" data-rich-tool="web">
      <Show when={queries.length > 0}>
        <div class="flex flex-wrap gap-2">
          <For each={queries}>{(q) => <span class="tool-meta-inline">“<BidiLabel text={q} />”</span>}</For>
        </div>
      </Show>
      <Show when={targetUrl}>
        <div class="flex items-center justify-between gap-2">
          <Show
            when={isSafeHref(targetUrl)}
            fallback={<span class="font-mono text-[13px] truncate"><BidiLabel text={targetUrl!} /></span>}
          >
            {(safe) => (
              <a href={safe()} target="_blank" rel="noopener noreferrer" class="font-mono text-[13px] truncate">
                <BidiLabel text={safe()} />
              </a>
            )}
          </Show>
          <Show when={typeof payload?.status === "number"}>
            <span class="tool-meta-inline tabular-nums">HTTP {String(payload!.status)}</span>
          </Show>
        </div>
      </Show>
      <Show when={results.length > 0}>
        <ul class="rich-list m-0 p-0 list-none">
          <For each={results}>
            {(item) => {
              const url = typeof item.url === "string" ? item.url : "";
              const safeUrl = isSafeHref(url);
              return (
                <li class="rich-qa-row">
                  <Show
                    when={safeUrl}
                    fallback={<strong><BidiLabel text={String(item.title ?? url)} /></strong>}
                  >
                    {(href) => (
                      <a href={href()} target="_blank" rel="noopener noreferrer" class="font-medium">
                        <BidiLabel text={String(item.title ?? href())} />
                      </a>
                    )}
                  </Show>
                  <Show when={typeof item.snippet === "string"}>
                    <p class="m-0 text-[13px] text-muted-foreground"><BidiText text={String(item.snippet)} /></p>
                  </Show>
                </li>
              );
            }}
          </For>
        </ul>
      </Show>
      <Show when={results.length === 0 && rawOutputText(props.tool)}>
        <pre class="tool-pre"><BidiText text={rawOutputText(props.tool)} /></pre>
      </Show>
    </div>
  );
}

export function SessionSearchToolView(props: { tool: ToolCallView }): JSX.Element | null {
  const payload = asRecord(parseToolPayload(props.tool));
  const hits = Array.isArray(payload?.hits)
    ? payload.hits
    : Array.isArray(payload?.results)
      ? payload.results
      : Array.isArray(payload?.events)
        ? payload.events
        : null;
  const query =
    typeof props.tool.arguments?.query === "string"
      ? props.tool.arguments.query
      : typeof props.tool.arguments?.title_query === "string"
        ? props.tool.arguments.title_query
        : undefined;

  return (
    <div class="rich-tool-panel" data-rich-tool="session-search">
      <div class="rich-tool-header">
        <span class="font-medium text-foreground">
          {query ? (
            <>
              Query: “<BidiLabel text={query} />”
            </>
          ) : (
            props.tool.name
          )}
        </span>
        <Show when={hits}>
          <span class="tool-meta-inline tabular-nums">
            {hits!.length} {hits!.length === 1 ? "match" : "matches"}
          </span>
        </Show>
      </div>
      <Show
        when={hits && hits.length > 0}
        fallback={<pre class="tool-pre"><BidiText text={rawOutputText(props.tool) || "No matches returned"} /></pre>}
      >
        <ul class="rich-list m-0 p-0 list-none">
          <For each={hits!.slice(0, 20).map((h) => asRecord(h)).filter((h): h is Record<string, unknown> => Boolean(h))}>
            {(h) => (
              <li class="rich-qa-row">
                <div class="flex items-center justify-between gap-2 text-[13px] tabular-nums">
                  <code class="font-mono text-foreground font-medium">
                    {String(h.session_id ?? "").slice(0, 10)}
                    {h.seq !== undefined ? ` #${String(h.seq)}` : ""}
                  </code>
                  <span class="text-dim-foreground">{String(h.role ?? h.kind ?? h.type ?? "")}</span>
                </div>
                <Show when={typeof (h.snippet ?? h.text ?? h.summary) === "string"}>
                  <div class="text-[13px] text-muted-foreground">
                    <BidiText text={String(h.snippet ?? h.text ?? h.summary)} />
                  </div>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
}

export function WorktreeToolView(props: { tool: ToolCallView }): JSX.Element | null {
  const payload = asRecord(parseToolPayload(props.tool));
  const worktrees = Array.isArray(payload?.worktrees) ? payload.worktrees : null;

  return (
    <div class="rich-tool-panel" data-rich-tool="worktree">
      <Show when={typeof props.tool.arguments?.action === "string"}>
        <div class="rich-tool-header">
          <span class="font-medium text-foreground">Action: {String(props.tool.arguments!.action)}</span>
          <Show when={typeof props.tool.arguments?.branch === "string"}>
            <span class="tool-meta-inline font-mono">{String(props.tool.arguments!.branch)}</span>
          </Show>
        </div>
      </Show>
      <Show
        when={worktrees && worktrees.length > 0}
        fallback={<pre class="tool-pre"><BidiText text={rawOutputText(props.tool)} /></pre>}
      >
        <ul class="rich-list m-0 p-0 list-none">
          <For each={worktrees!.map((w) => asRecord(w)).filter((w): w is Record<string, unknown> => Boolean(w))}>
            {(w) => (
              <li class="rich-list-row">
                <code class="font-mono text-[13px] text-foreground font-medium">
                  {String(w.branch ?? w.head ?? "detached")}
                </code>
                <span class="font-mono text-[13px] text-muted-foreground truncate flex-1">
                  <BidiLabel text={String(w.path ?? "")} />
                </span>
                <Show when={w.dirty}>
                  <span class="tool-meta-inline text-warning">dirty</span>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
}

export function PeersToolView(props: { tool: ToolCallView }): JSX.Element | null {
  const payload = asRecord(parseToolPayload(props.tool));
  const peers = Array.isArray(payload?.peers)
    ? payload.peers
    : Array.isArray(payload?.data)
      ? payload.data
      : null;

  return (
    <div class="rich-tool-panel" data-rich-tool="peers">
      <Show
        when={peers && peers.length > 0}
        fallback={<pre class="tool-pre"><BidiText text={rawOutputText(props.tool) || "No active peers"} /></pre>}
      >
        <ul class="rich-list m-0 p-0 list-none">
          <For each={peers!.map((p) => asRecord(p)).filter((p): p is Record<string, unknown> => Boolean(p))}>
            {(p) => (
              <li class="rich-list-row">
                <code class="font-mono text-[13px] text-foreground font-medium">
                  <BidiLabel text={String(p.name ?? p.session_id ?? "peer")} />
                </code>
                <span class="text-[13px] text-muted-foreground truncate flex-1">
                  <BidiLabel text={String(p.cwd ?? "")} />
                </span>
                <span class="tool-meta-inline">{String(p.status ?? p.state ?? "online")}</span>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
}

export function ScheduleToolView(props: { tool: ToolCallView }): JSX.Element | null {
  const payload = asRecord(parseToolPayload(props.tool));
  const tasks = Array.isArray(payload?.data)
    ? payload.data
    : Array.isArray(payload?.tasks)
      ? payload.tasks
      : null;
  const single =
    asRecord(payload?.task) ??
    (typeof payload?.title === "string" || typeof props.tool.arguments?.title === "string"
      ? { ...props.tool.arguments, ...payload }
      : null);

  return (
    <div class="rich-tool-panel" data-rich-tool="schedule">
      <Show when={single}>
        {(t) => (
          <div class="rich-qa-row">
            <div class="flex items-center justify-between gap-2">
              <span class="font-medium text-foreground"><BidiLabel text={String(t().title ?? "Scheduled job")} /></span>
              <Show when={typeof t().active === "boolean"}>
                <span class={`tool-meta-inline ${t().active ? "text-success" : "text-dim-foreground"}`}>
                  {t().active ? "active" : "paused"}
                </span>
              </Show>
            </div>
            <Show when={typeof (t().rrule ?? asRecord(t().timing)?.rrule) === "string"}>
              <code class="font-mono text-[13px] text-muted-foreground">
                {String(t().rrule ?? asRecord(t().timing)?.rrule)}
              </code>
            </Show>
          </div>
        )}
      </Show>
      <Show when={tasks && tasks.length > 0}>
        <ul class="rich-list m-0 p-0 list-none">
          <For each={tasks!.map((t) => asRecord(t)).filter((t): t is Record<string, unknown> => Boolean(t))}>
            {(t) => (
              <li class="rich-list-row">
                <span class="font-medium text-foreground truncate flex-1">
                  <BidiLabel text={String(t.title ?? t.id ?? "task")} />
                </span>
                <span class="tool-meta-inline">{t.active === false ? "paused" : "active"}</span>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={!single && (!tasks || tasks.length === 0) && rawOutputText(props.tool)}>
        <pre class="tool-pre"><BidiText text={rawOutputText(props.tool)} /></pre>
      </Show>
    </div>
  );
}

function compactDisplayPath(path: string | undefined, workspaceCwd?: string): string {
  if (!path) return "file";
  const rel = formatWorkspaceRelativePath(path, workspaceCwd);
  const parts = rel.split("/").filter(Boolean);
  if (parts.length <= 3) return rel;
  return `…/${parts.slice(-3).join("/")}`;
}

function getFileToolViewModel(
  tool: ToolCallView,
  diff?: DiffViewProps | null,
  workspaceCwd?: string,
) {
  const details = asRecord(parseToolPayload(tool));
  const path =
    (typeof details?.path === "string" ? details.path : undefined) ??
    (typeof tool.arguments?.path === "string" ? tool.arguments.path : undefined) ??
    diff?.path;
  const lang = inferLangFromPath(path);
  const contentArg =
    typeof tool.arguments?.content === "string" ? tool.arguments.content : undefined;
  const rawOut = rawOutputText(tool);

  const isWrite = tool.name === "write";
  const isEdit = tool.name === "edit" || tool.name === "apply_patch";
  const diffData = diff ?? null;

  if (tool.isError || tool.images?.length) return null;
  if (!isWrite && !isEdit && !rawOut && !contentArg && !diffData) return null;
  if (isWrite && contentArg === undefined && !diffData && !rawOut) return null;
  if (isEdit && !diffData && !rawOut) return null;

  return {
    path,
    displayPath: compactDisplayPath(path, workspaceCwd),
    lang,
    contentArg,
    rawOut,
    isWrite,
    isEdit,
    diffData,
  };
}

export function FileToolView(props: {
  tool: ToolCallView;
  diff?: DiffViewProps | null;
  workspaceCwd?: string;
}): JSX.Element | null {
  const vm = getFileToolViewModel(props.tool, props.diff, props.workspaceCwd);
  if (!vm) return null;
  const { path, displayPath, lang, contentArg, rawOut, isWrite, isEdit, diffData } = vm;

  const diffStats = diffData ? countDiffLines(diffData) : null;
  const writeLineCount =
    contentArg !== undefined
      ? contentArg.replace(/\n$/, "").split("\n").filter((l, i, arr) => l !== "" || i < arr.length - 1 || arr.length > 1).length
      : undefined;

  const Icon = isEdit ? FileDiff : isWrite ? FilePlus2 : lang !== "text" ? FileCode2 : FileText;

  return (
    <div class="file-card" data-rich-tool={props.tool.name === "read" ? "read" : "file"}>
      <div class="file-card-bar">
        <div class="flex items-center gap-2 min-w-0">
          <span class="file-path-chip" title={path ? stripBidiControls(path) : undefined}>
            <Icon size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />
            <BidiLabel class="truncate" text={displayPath} />
          </span>
          <Show when={lang !== "text"}>
            <span class="tool-meta-inline">{lang}</span>
          </Show>
        </div>
        <div class="flex items-center gap-2 shrink-0 tabular-nums">
          <Show when={isWrite && writeLineCount !== undefined && !diffStats}>
            <span class="file-stat-add">+{writeLineCount}</span>
          </Show>
          <Show when={diffStats}>
            {(st) => (
              <>
                <Show when={st().adds > 0}>
                  <span class="file-stat-add">+{st().adds}</span>
                </Show>
                <Show when={st().dels > 0}>
                  <span class="file-stat-del">-{st().dels}</span>
                </Show>
              </>
            )}
          </Show>
        </div>
      </div>

      <Show when={isWrite && contentArg !== undefined}>
        <CodeBlock code={contentArg!} lang={lang} />
      </Show>
      <Show when={!isWrite && !isEdit && rawOut}>
        <CodeBlock code={rawOut} lang={lang} />
      </Show>
      <Show when={diffData && !(isWrite && contentArg !== undefined)}>
        <DiffView {...diffData!} hideHeader />
      </Show>
      <Show when={rawOut && (isWrite || isEdit)}>
        <div class="px-3 py-1.5 text-[13px] text-muted-foreground border-t border-border">
          <BidiLabel text={rawOut} />
        </div>
      </Show>
    </div>
  );
}

export function SpillToolView(props: { tool: ToolCallView }): JSX.Element | null {
  const handle =
    typeof props.tool.arguments?.handle === "string" ? props.tool.arguments.handle : undefined;
  const out = rawOutputText(props.tool);
  if (!handle && !out) return null;
  return (
    <div class="rich-tool-panel" data-rich-tool="tool-spill">
      <div class="rich-tool-header">
        <code class="font-mono text-[13px] text-foreground font-medium"><BidiLabel text={handle || "spill"} /></code>
        <Show when={props.tool.arguments?.offset !== undefined}>
          <span class="tool-meta-inline tabular-nums">
            offset {String(props.tool.arguments!.offset)} · limit {String(props.tool.arguments!.limit ?? "")}
          </span>
        </Show>
      </div>
      <Show when={out}>
        <pre class="tool-pre"><BidiText text={out} /></pre>
      </Show>
    </div>
  );
}

/**
 * Return the text strings rendered with `<mark class="search-highlight">` support
 * when a tool's rich body is expanded, or `null` if the rich renderer yields `null`
 * (meaning `ToolCard` falls back to its default Arguments/Diff/Output/Details body).
 */
export function getRichToolHighlightTexts(
  tool: ToolCallView,
  diff: DiffViewProps | null,
  workspaceCwd?: string,
): string[] | null {
  const n = tool.name;
  if (n === "read" || n === "write" || n === "edit" || n === "apply_patch") {
    const vm = getFileToolViewModel(tool, diff, workspaceCwd);
    if (!vm) return null;
    const out: string[] = [vm.displayPath];
    if (vm.isWrite && vm.contentArg !== undefined) {
      out.push(vm.contentArg);
    } else if (!vm.isWrite && !vm.isEdit && vm.rawOut) {
      out.push(vm.rawOut);
    } else if (vm.diffData) {
      out.push(...getDiffLineTexts(vm.diffData));
    }
    if (vm.rawOut && (vm.isWrite || vm.isEdit)) {
      out.push(vm.rawOut);
    }
    return out;
  }

  if (n === "bash" || n === "powershell" || n.startsWith("terminal_") || n.startsWith("job_")) {
    const vm = getTerminalViewModel(tool);
    if (vm.kind === "list") {
      return vm.rows.map((r) => String(r.cwd ?? r.command ?? ""));
    }
    return [vm.cmd || tool.name, ...(vm.cleaned ? [vm.cleaned] : [])];
  }

  if (n === "todo_write") {
    const vm = getTodoViewModel(tool);
    if (!vm) return null;
    return [
      ...(vm.explanation ? [vm.explanation] : []),
      ...vm.items.map((item) => item.label),
    ];
  }

  if (n === "exit_plan_mode") {
    const details = asRecord(parseToolPayload(tool));
    const planText =
      typeof tool.arguments?.plan === "string"
        ? tool.arguments.plan
        : typeof details?.plan === "string"
          ? details.plan
          : undefined;
    const output = rawOutputText(tool);
    if (!planText && !output) return null;
    return [
      ...(planText ? [planText] : []),
      ...(output && output !== planText ? [output] : []),
    ];
  }

  if (n === "get_goal" || n === "create_goal" || n === "update_goal") {
    const payload = asRecord(parseToolPayload(tool));
    const goal = asRecord(payload?.goal) ?? (typeof payload?.objective === "string" ? payload : null);
    const objective =
      (typeof goal?.objective === "string" ? goal.objective : undefined) ??
      (typeof tool.arguments?.objective === "string" ? tool.arguments.objective : undefined);
    if (!objective && !payload) return null;
    const status = typeof goal?.status === "string" ? goal.status : String(tool.arguments?.status ?? "active");
    const blocker = asRecord(goal?.blocker);
    return [
      objective || "Active goal",
      status,
      ...(blocker && typeof blocker.message === "string" ? [blocker.message] : []),
    ];
  }

  if (n === "ask_user_question") {
    const qs = Array.isArray(tool.arguments?.questions) ? tool.arguments.questions : [];
    const payload = asRecord(parseToolPayload(tool));
    const answers = asRecord(payload?.answers) ?? asRecord(payload);
    const rawOut = rawOutputText(tool);
    if (qs.length === 0 && !rawOut) return null;
    const out: string[] = [];
    qs.map((q) => asRecord(q))
      .filter((q): q is Record<string, unknown> => Boolean(q))
      .forEach((q, idx) => {
        out.push(String(q.question ?? ""));
        if (typeof q.header === "string") out.push(q.header);
        const key = typeof q.id === "string" ? q.id : String(idx);
        const rawAns = answers?.[key];
        if (rawAns !== undefined && rawAns !== null) {
          out.push(
            Array.isArray(rawAns)
              ? rawAns.join(", ")
              : typeof rawAns === "string"
                ? rawAns
                : JSON.stringify(rawAns),
          );
        }
      });
    if (rawOut && !answers) out.push(rawOut);
    return out;
  }

  if (n === "mermaid") {
    const source = typeof tool.arguments?.source === "string" ? tool.arguments.source : "";
    const hasImgs = Boolean(tool.images && tool.images.length > 0);
    if (!source && !hasImgs) return null;
    return [];
  }

  if (n === "codemode" || n === "codemode_wait") {
    const input = typeof tool.arguments?.input === "string" ? tool.arguments.input : "";
    const cellId = typeof tool.arguments?.cell_id === "string" ? tool.arguments.cell_id : undefined;
    const out = rawOutputText(tool);
    if (!input && !cellId && !out) return null;
    return [...(input ? [input] : []), ...(out ? [out] : [])];
  }

  if (n.startsWith("subagent")) {
    const payload = asRecord(parseToolPayload(tool));
    if (Array.isArray(payload?.agents)) return [];
    const prompt = typeof tool.arguments?.prompt === "string" ? tool.arguments.prompt : undefined;
    const text = (typeof payload?.text === "string" ? payload.text : undefined) ?? rawOutputText(tool);
    return [...(prompt ? [prompt] : []), ...(text ? [text] : [])];
  }

  if (n === "web_search" || n === "web_fetch") {
    const payload = asRecord(parseToolPayload(tool));
    const queries = Array.isArray(tool.arguments?.queries)
      ? tool.arguments.queries.filter((q): q is string => typeof q === "string")
      : [];
    const targetUrl =
      (typeof payload?.url === "string" ? payload.url : undefined) ??
      (typeof tool.arguments?.url === "string" ? tool.arguments.url : undefined);
    const results = Array.isArray(payload?.data)
      ? payload.data.map((r) => asRecord(r)).filter((r): r is Record<string, unknown> => Boolean(r))
      : [];
    const out = [...queries, ...(targetUrl ? [targetUrl] : [])];
    for (const item of results) {
      const url = typeof item.url === "string" ? item.url : "";
      out.push(String(item.title ?? url));
      if (typeof item.snippet === "string") out.push(item.snippet);
    }
    const rawOut = rawOutputText(tool);
    if (results.length === 0 && rawOut) out.push(rawOut);
    return out;
  }

  if (n.startsWith("session_")) {
    const payload = asRecord(parseToolPayload(tool));
    const hits = Array.isArray(payload?.hits)
      ? payload.hits
      : Array.isArray(payload?.results)
        ? payload.results
        : Array.isArray(payload?.events)
          ? payload.events
          : null;
    const query =
      typeof tool.arguments?.query === "string"
        ? tool.arguments.query
        : typeof tool.arguments?.title_query === "string"
          ? tool.arguments.title_query
          : undefined;
    const out: string[] = query ? [query] : [];
    if (hits && hits.length > 0) {
      for (const h of hits.slice(0, 20).map((x) => asRecord(x)).filter((x): x is Record<string, unknown> => Boolean(x))) {
        const snippet = h.snippet ?? h.text ?? h.summary;
        if (typeof snippet === "string") out.push(snippet);
      }
    } else {
      out.push(rawOutputText(tool) || "No matches returned");
    }
    return out;
  }

  if (n.startsWith("worktree_")) {
    const payload = asRecord(parseToolPayload(tool));
    const worktrees = Array.isArray(payload?.worktrees) ? payload.worktrees : null;
    if (worktrees && worktrees.length > 0) {
      return worktrees
        .map((w) => asRecord(w))
        .filter((w): w is Record<string, unknown> => Boolean(w))
        .map((w) => String(w.path ?? ""));
    }
    const rawOut = rawOutputText(tool);
    return rawOut ? [rawOut] : [];
  }

  if (n.startsWith("peer_")) {
    const payload = asRecord(parseToolPayload(tool));
    const peers = Array.isArray(payload?.peers)
      ? payload.peers
      : Array.isArray(payload?.data)
        ? payload.data
        : null;
    if (peers && peers.length > 0) {
      const out: string[] = [];
      for (const p of peers.map((x) => asRecord(x)).filter((x): x is Record<string, unknown> => Boolean(x))) {
        out.push(String(p.name ?? p.session_id ?? "peer"));
        out.push(String(p.cwd ?? ""));
      }
      return out;
    }
    return [rawOutputText(tool) || "No active peers"];
  }

  if (n.startsWith("schedule_")) {
    const payload = asRecord(parseToolPayload(tool));
    const tasks = Array.isArray(payload?.data)
      ? payload.data
      : Array.isArray(payload?.tasks)
        ? payload.tasks
        : null;
    const single =
      asRecord(payload?.task) ??
      (typeof payload?.title === "string" || typeof tool.arguments?.title === "string"
        ? { ...tool.arguments, ...payload }
        : null);
    const out: string[] = [];
    if (single) out.push(String(single.title ?? "Scheduled job"));
    if (tasks && tasks.length > 0) {
      for (const t of tasks.map((x) => asRecord(x)).filter((x): x is Record<string, unknown> => Boolean(x))) {
        out.push(String(t.title ?? t.id ?? "task"));
      }
    }
    const rawOut = rawOutputText(tool);
    if (!single && (!tasks || tasks.length === 0) && rawOut) out.push(rawOut);
    return out;
  }

  if (n === "read_spill") {
    const handle = typeof tool.arguments?.handle === "string" ? tool.arguments.handle : undefined;
    const out = rawOutputText(tool);
    if (!handle && !out) return null;
    return [handle || "spill", ...(out ? [out] : [])];
  }

  return null;
}
