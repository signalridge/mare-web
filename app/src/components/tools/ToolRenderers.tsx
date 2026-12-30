import { BidiLabel, BidiText, stripBidiControls } from "@mare-web/node-renderer";
import { FileCode2, FileDiff, FilePlus2, FileText, Terminal } from "lucide-solid";
import { createMemo, For, Show, type JSX } from "solid-js";
import { t, tCount } from "../../i18n";
import { formatStatusLabel } from "../../i18n/format";
import { asRecord, countDiffLines, formatWorkspaceRelativePath, getDiffLineTexts } from "../../lib/utils";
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
  const vm = createMemo(() => {
    const base = getTodoViewModel(props.tool);
    if (!base) return null;
    const doneCount = base.items.filter((i) => i.status === "completed").length;
    const pct = base.items.length > 0 ? Math.round((doneCount / base.items.length) * 100) : 0;
    return { ...base, doneCount, pct };
  });

  return (
    <Show when={vm()}>
      {(m) => (
        <div class="rich-tool-panel" data-rich-tool="todo">
          <div class="rich-tool-header">
            <span class="font-medium text-foreground tabular-nums">
              {t("tool.todoHeader", {
                done: m().doneCount,
                total: m().items.length,
                pct: m().pct,
              })}
            </span>
            <div class="todo-progress-track" aria-hidden="true">
              <div class="todo-progress-fill" style={{ transform: `scaleX(${m().pct / 100})` }} />
            </div>
          </div>
          <Show when={m().explanation}>
            {(explanation) => <p class="text-[13px] text-muted-foreground m-0"><BidiText text={explanation()} /></p>}
          </Show>
          <Show
            when={m().items.length > 0}
            fallback={<div class="text-[13px] text-dim-foreground">{t("tool.todoCleared")}</div>}
          >
            <ul class="rich-list m-0 p-0 list-none">
              <For each={m().items}>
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
      )}
    </Show>
  );
}

export function PlanToolView(props: { tool: ToolCallView }): JSX.Element | null {
  const vm = createMemo(() => {
    const details = asRecord(parseToolPayload(props.tool));
    const planText =
      typeof props.tool.arguments?.plan === "string"
        ? props.tool.arguments.plan
        : typeof details?.plan === "string"
          ? details.plan
          : undefined;
    const output = rawOutputText(props.tool);
    if (!planText && !output) return null;
    return { planText, output };
  });

  return (
    <Show when={vm()}>
      {(m) => (
        <div class="rich-tool-panel" data-rich-tool="plan">
          <div class="rich-tool-header">
            <span class="font-medium text-foreground">{t("tool.planTitle")}</span>
            <span class={`tool-meta-inline ${props.tool.isError ? "text-destructive" : "text-success"}`}>
              {props.tool.isError ? t("tool.planNeedsRevision") : formatStatusLabel(props.tool.status)}
            </span>
          </div>
          <Show when={m().planText}>
            {(planText) => (
              <div class="rich-markdown-box">
                <Markdown text={planText()} />
              </div>
            )}
          </Show>
          <Show when={m().output && m().output !== m().planText}>
            <pre class="tool-pre"><BidiText text={m().output} /></pre>
          </Show>
        </div>
      )}
    </Show>
  );
}

export function GoalToolView(props: { tool: ToolCallView }): JSX.Element | null {
  const vm = createMemo(() => {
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
    const blockerMessage = blocker && typeof blocker.message === "string" ? blocker.message : undefined;
    return {
      objective,
      status,
      usedTokens,
      budgetTokens,
      rounds,
      maxRounds,
      timeSec,
      blockerMessage,
    };
  });

  return (
    <Show when={vm()}>
      {(m) => (
        <div class="rich-tool-panel" data-rich-tool="goal">
          <div class="rich-tool-header">
            <span class="font-medium text-foreground"><BidiLabel text={m().objective || t("tool.goalFallback")} /></span>
            <span class="tool-meta-inline"><BidiLabel text={formatStatusLabel(m().status)} /></span>
          </div>
          <div class="flex flex-wrap gap-3 text-[13px] text-muted-foreground tabular-nums">
            <Show when={m().usedTokens !== undefined || m().budgetTokens !== undefined}>
              <span>
                {t("tool.goalTokens")} {m().usedTokens ?? 0}
                {m().budgetTokens !== undefined ? ` / ${m().budgetTokens}` : ""}
              </span>
            </Show>
            <Show when={m().rounds !== undefined || m().maxRounds !== undefined}>
              <span>
                {t("tool.goalRounds")} {m().rounds ?? 0}
                {m().maxRounds !== undefined ? ` / ${m().maxRounds}` : ""}
              </span>
            </Show>
            <Show when={m().timeSec !== undefined}>
              <span>{t("tool.goalElapsed", { secs: m().timeSec!.toFixed(1) })}</span>
            </Show>
          </div>
          <Show when={m().blockerMessage}>
            {(msg) => <div class="text-[13px] text-warning">{t("tool.goalBlocker")} <BidiText text={msg()} /></div>}
          </Show>
        </div>
      )}
    </Show>
  );
}

function formatAskUserAnswerValue(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const items = value
      .filter((v) => v !== undefined && v !== null)
      .map((v) => (typeof v === "string" ? v : JSON.stringify(v)))
      .filter((v) => v.length > 0);
    return items.length > 0 ? items.join(", ") : undefined;
  }
  const rec = asRecord(value);
  if (rec && ("selected" in rec || "custom" in rec)) {
    const selected = Array.isArray(rec.selected)
      ? rec.selected.filter((v): v is string => typeof v === "string" && v.length > 0)
      : typeof rec.selected === "string" && rec.selected.length > 0
        ? [rec.selected]
        : [];
    const custom =
      typeof rec.custom === "string" && rec.custom.trim().length > 0
        ? rec.custom.trim()
        : undefined;
    const parts = [...selected, ...(custom ? [custom] : [])];
    return parts.length > 0 ? parts.join(", ") : t("tool.skipped");
  }
  return JSON.stringify(value);
}

function extractAskUserAnswers(payload: Record<string, unknown> | null): Record<string, string> {
  if (!payload) return {};
  const rawAnswers = payload.answers;
  const out: Record<string, string> = {};
  if (Array.isArray(rawAnswers)) {
    rawAnswers.forEach((entry, idx) => {
      const rec = asRecord(entry);
      if (!rec) return;
      const key = typeof rec.id === "string" && rec.id ? rec.id : String(idx);
      const formatted = formatAskUserAnswerValue(rec);
      if (formatted !== undefined) out[key] = formatted;
    });
    return out;
  }
  const source = asRecord(rawAnswers) ?? payload;
  for (const [key, val] of Object.entries(source)) {
    if (!asRecord(rawAnswers) && (key === "answers" || key === "note" || key === "error")) {
      continue;
    }
    const formatted = formatAskUserAnswerValue(val);
    if (formatted !== undefined) out[key] = formatted;
  }
  return out;
}

export function AskUserQuestionView(props: { tool: ToolCallView }): JSX.Element | null {
  const vm = createMemo(() => {
    const qs = Array.isArray(props.tool.arguments?.questions) ? props.tool.arguments.questions : [];
    const payload = asRecord(parseToolPayload(props.tool));
    const answers = extractAskUserAnswers(payload);
    const hasAnswers = Object.keys(answers).length > 0;
    const rawOut = rawOutputText(props.tool);
    if (qs.length === 0 && !rawOut) return null;
    const items = qs.map((q) => asRecord(q)).filter((q): q is Record<string, unknown> => Boolean(q));
    return { items, answers, hasAnswers, rawOut };
  });

  const items = createMemo(() => vm()?.items ?? []);
  const answerFor = (q: Record<string, unknown>, idx: number): string | undefined => {
    const cur = vm();
    if (!cur) return undefined;
    const key = typeof q.id === "string" ? q.id : String(idx);
    return cur.answers[key];
  };

  return (
    <Show when={vm()}>
      {(m) => (
        <div class="rich-tool-panel" data-rich-tool="ask-user-question">
          <For each={items()}>
            {(q, idx) => (
              <div class="rich-qa-row">
                <div class="flex items-center justify-between gap-2">
                  <span class="font-medium text-foreground"><BidiText text={String(q.question ?? "")} /></span>
                  <Show when={typeof q.header === "string"}>
                    <span class="tool-meta-inline"><BidiLabel text={String(q.header)} /></span>
                  </Show>
                </div>
                <Show when={answerFor(q, idx())}>
                  {(formatted) => (
                    <div class="text-[13px] text-foreground font-medium">
                      {t("tool.answerLabel")} <BidiText text={formatted()} />
                    </div>
                  )}
                </Show>
              </div>
            )}
          </For>
          <Show when={m().rawOut && !m().hasAnswers}>
            <pre class="tool-pre"><BidiText text={m().rawOut} /></pre>
          </Show>
        </div>
      )}
    </Show>
  );
}

export function MermaidToolView(props: { tool: ToolCallView }): JSX.Element | null {
  const vm = createMemo(() => {
    const source = typeof props.tool.arguments?.source === "string" ? props.tool.arguments.source : "";
    const images = props.tool.images ?? [];
    const hasImgs = images.length > 0;
    if (!source && !hasImgs) return null;
    return { source, images, hasImgs };
  });

  return (
    <Show when={vm()}>
      {(m) => (
        <div class="rich-tool-panel" data-rich-tool="mermaid">
          <Show when={m().hasImgs}>
            <For each={m().images}>
              {(img) => (
                <Show when={img.data}>
                  <img
                    src={`data:${img.mime};base64,${img.data}`}
                    alt={img.path ? stripBidiControls(img.path) : t("tool.mermaidAlt")}
                    class="max-w-full rounded-sm border border-border"
                  />
                </Show>
              )}
            </For>
          </Show>
          <Show when={m().source}>
            {(source) => <MermaidDiagram source={source()} streaming={props.tool.status === "running"} />}
          </Show>
        </div>
      )}
    </Show>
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
  const vm = createMemo(() => getTerminalViewModel(props.tool));

  return (
    <Show
      when={vm().kind === "list"}
      fallback={(() => {
        const single = createMemo(() => {
          const cur = vm();
          return cur.kind === "single" ? cur : null;
        });
        return (
          <Show when={single()}>
            {(s) => (
              <div class="rich-terminal-frame" data-rich-tool="terminal">
                <div class="rich-terminal-bar">
                  <div class="flex items-center gap-2 min-w-0">
                    <Terminal size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />
                    <span class="font-mono text-dim-foreground font-semibold" aria-hidden="true">$</span>
                    <span class="font-mono text-[13px] truncate">
                      <BidiLabel text={s().cmd || props.tool.name} />
                    </span>
                  </div>
                  <div class="flex items-center gap-2 shrink-0 tabular-nums">
                    <Show when={s().sid}>
                      {(sid) => <span class="tool-meta-inline">{sid().slice(0, 10)}</span>}
                    </Show>
                    <Show when={s().waitReason}>
                      {(waitReason) => <span class="tool-meta-inline">{waitReason()}</span>}
                    </Show>
                    <Show when={s().exitCode !== undefined}>
                      <span class={`tool-meta-inline ${s().exitCode === 0 ? "text-success" : "text-destructive"}`}>
                        {t("tool.exitCode", { code: s().exitCode! })}
                      </span>
                    </Show>
                  </div>
                </div>
                <Show when={s().cleaned}>
                  {(cleaned) => <pre class="rich-terminal-out"><BidiText text={cleaned()} /></pre>}
                </Show>
              </div>
            )}
          </Show>
        );
      })()}
    >
      {(() => {
        const rows = createMemo(() => {
          const cur = vm();
          return cur.kind === "list" ? cur.rows : [];
        });
        return (
          <div class="rich-tool-panel" data-rich-tool="terminal-list">
            <div class="rich-tool-header">
              <span class="font-medium text-foreground tabular-nums">
                {tCount(rows().length, "tool.activeItemsOne", "tool.activeItemsOther")}
              </span>
            </div>
            <Show
              when={rows().length > 0}
              fallback={<div class="text-[13px] text-dim-foreground">{t("tool.noActiveTerminals")}</div>}
            >
              <ul class="rich-list m-0 p-0 list-none">
                <For each={rows()}>
                  {(r) => (
                    <li class="rich-list-row">
                      <code class="font-mono text-[13px] text-foreground font-medium">
                        {String(r.name ?? r.session_id ?? r.job_id ?? "session")}
                      </code>
                      <span class="text-[13px] text-muted-foreground truncate flex-1">
                        <BidiLabel text={String(r.cwd ?? r.command ?? "")} />
                      </span>
                      <span class="tool-meta-inline">{formatStatusLabel(String(r.status ?? r.state ?? "live"))}</span>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </div>
        );
      })()}
    </Show>
  );
}

export function CodemodeToolView(props: { tool: ToolCallView }): JSX.Element | null {
  const vm = createMemo(() => {
    const input = typeof props.tool.arguments?.input === "string" ? props.tool.arguments.input : "";
    const cellId =
      typeof props.tool.arguments?.cell_id === "string"
        ? props.tool.arguments.cell_id
        : undefined;
    const out = rawOutputText(props.tool);
    if (!input && !cellId && !out) return null;
    return { input, cellId, out };
  });

  return (
    <Show when={vm()}>
      {(m) => (
        <div class="rich-tool-panel" data-rich-tool="codemode">
          <Show when={m().cellId}>
            {(cellId) => (
              <div class="rich-tool-header">
                <span class="font-mono text-[13px] text-muted-foreground">{t("tool.cellLabel", { id: cellId() })}</span>
                <span class="tool-meta-inline">{formatStatusLabel(props.tool.status)}</span>
              </div>
            )}
          </Show>
          <Show when={m().input}>
            {(input) => <CodeBlock code={input()} lang="lua" />}
          </Show>
          <Show when={m().out}>
            {(out) => (
              <div class="tool-section">
                <div class="tool-section-label">{t("tool.cellOutput")}</div>
                <pre class="tool-pre"><BidiText text={out()} /></pre>
              </div>
            )}
          </Show>
        </div>
      )}
    </Show>
  );
}

export function SubagentToolView(props: { tool: ToolCallView }): JSX.Element | null {
  const vm = createMemo(() => {
    const payload = asRecord(parseToolPayload(props.tool));
    const agents = Array.isArray(payload?.agents) ? payload.agents : null;
    if (agents) {
      const list = agents.map((a) => asRecord(a)).filter((a): a is Record<string, unknown> => Boolean(a));
      return { kind: "list" as const, list };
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
    const subagentId =
      typeof payload?.subagent_id === "string" ? payload.subagent_id.slice(0, 12) : undefined;
    const status = String(payload?.status ?? props.tool.status);
    return { kind: "single" as const, role, prompt, text, subagentId, status };
  });

  return (
    <Show
      when={vm().kind === "list"}
      fallback={(() => {
        const single = createMemo(() => {
          const cur = vm();
          return cur.kind === "single" ? cur : null;
        });
        return (
          <Show when={single()}>
            {(s) => (
              <div class="rich-tool-panel" data-rich-tool="subagent">
                <div class="rich-tool-header">
                  <div class="flex items-center gap-2">
                    <Show when={s().role}>
                      {(role) => <span class="tool-meta-inline text-foreground font-medium">{role()}</span>}
                    </Show>
                    <Show when={s().subagentId}>
                      {(subagentId) => <span class="font-mono text-[13px] text-dim-foreground">{subagentId()}</span>}
                    </Show>
                  </div>
                  <span class="tool-meta-inline">{formatStatusLabel(s().status)}</span>
                </div>
                <Show when={s().prompt}>
                  {(prompt) => <div class="text-[13px] text-muted-foreground">{t("tool.promptLabel")} <BidiText text={prompt()} /></div>}
                </Show>
                <Show when={s().text}>
                  {(text) => (
                    <div class="rich-markdown-box">
                      <Markdown text={text()} />
                    </div>
                  )}
                </Show>
              </div>
            )}
          </Show>
        );
      })()}
    >
      {(() => {
        const list = createMemo(() => {
          const cur = vm();
          return cur.kind === "list" ? cur.list : [];
        });
        return (
          <div class="rich-tool-panel" data-rich-tool="subagent-list">
            <For each={list()}>
              {(a) => (
                <div class="rich-list-row">
                  <code class="font-mono text-[13px] text-foreground font-medium">
                    {String(a.name ?? a.type ?? a.subagent_id ?? "agent")}
                  </code>
                  <span class="text-[13px] text-muted-foreground flex-1 truncate">
                    {String(a.model ?? "")}
                  </span>
                  <span class="tool-meta-inline">{formatStatusLabel(String(a.status ?? "unknown"))}</span>
                </div>
              )}
            </For>
          </div>
        );
      })()}
    </Show>
  );
}

export function WebToolView(props: { tool: ToolCallView }): JSX.Element | null {
  const vm = createMemo(() => {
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
    const httpStatus = typeof payload?.status === "number" ? payload.status : undefined;
    const rawOut = rawOutputText(props.tool);
    return { queries, targetUrl, results, httpStatus, rawOut };
  });

  return (
    <div class="rich-tool-panel" data-rich-tool="web">
      <Show when={vm().queries.length > 0}>
        <div class="flex flex-wrap gap-2">
          <For each={vm().queries}>{(q) => <span class="tool-meta-inline">“<BidiLabel text={q} />”</span>}</For>
        </div>
      </Show>
      <Show when={vm().targetUrl}>
        {(targetUrl) => (
          <div class="flex items-center justify-between gap-2">
            <Show
              when={isSafeHref(targetUrl())}
              fallback={<span class="font-mono text-[13px] truncate"><BidiLabel text={targetUrl()} /></span>}
            >
              {(safe) => (
                <a href={safe()} target="_blank" rel="noopener noreferrer" class="font-mono text-[13px] truncate">
                  <BidiLabel text={safe()} />
                </a>
              )}
            </Show>
            <Show when={vm().httpStatus !== undefined}>
              <span class="tool-meta-inline tabular-nums">HTTP {String(vm().httpStatus)}</span>
            </Show>
          </div>
        )}
      </Show>
      <Show when={vm().results.length > 0}>
        <ul class="rich-list m-0 p-0 list-none">
          <For each={vm().results}>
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
      <Show when={vm().results.length === 0 && vm().rawOut}>
        <pre class="tool-pre"><BidiText text={vm().rawOut} /></pre>
      </Show>
    </div>
  );
}

export function SessionSearchToolView(props: { tool: ToolCallView }): JSX.Element | null {
  const vm = createMemo(() => {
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
    const rows = hits
      ? hits.slice(0, 20).map((h) => asRecord(h)).filter((h): h is Record<string, unknown> => Boolean(h))
      : [];
    return { hits, query, rows, rawOut: rawOutputText(props.tool) };
  });

  return (
    <div class="rich-tool-panel" data-rich-tool="session-search">
      <div class="rich-tool-header">
        <span class="font-medium text-foreground">
          {vm().query ? (
            <>
              {t("tool.queryLabel")} “<BidiLabel text={vm().query!} />”
            </>
          ) : (
            props.tool.name
          )}
        </span>
        <Show when={vm().hits}>
          {(hits) => (
            <span class="tool-meta-inline tabular-nums">
              {tCount(hits().length, "tool.matchesOne", "tool.matchesOther")}
            </span>
          )}
        </Show>
      </div>
      <Show
        when={vm().hits && vm().hits!.length > 0}
        fallback={<pre class="tool-pre"><BidiText text={vm().rawOut || t("tool.noMatches")} /></pre>}
      >
        <ul class="rich-list m-0 p-0 list-none">
          <For each={vm().rows}>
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
  const vm = createMemo(() => {
    const payload = asRecord(parseToolPayload(props.tool));
    const rawWorktrees = Array.isArray(payload?.worktrees) ? payload.worktrees : null;
    const worktrees = rawWorktrees
      ? rawWorktrees.map((w) => asRecord(w)).filter((w): w is Record<string, unknown> => Boolean(w))
      : null;
    const action = typeof props.tool.arguments?.action === "string" ? props.tool.arguments.action : undefined;
    const branch = typeof props.tool.arguments?.branch === "string" ? props.tool.arguments.branch : undefined;
    return { worktrees, action, branch, rawOut: rawOutputText(props.tool) };
  });

  return (
    <div class="rich-tool-panel" data-rich-tool="worktree">
      <Show when={vm().action}>
        {(action) => (
          <div class="rich-tool-header">
            <span class="font-medium text-foreground">{t("tool.actionLabel", { action: action() })}</span>
            <Show when={vm().branch}>
              {(branch) => <span class="tool-meta-inline font-mono">{branch()}</span>}
            </Show>
          </div>
        )}
      </Show>
      <Show
        when={vm().worktrees && vm().worktrees!.length > 0}
        fallback={<pre class="tool-pre"><BidiText text={vm().rawOut} /></pre>}
      >
        <ul class="rich-list m-0 p-0 list-none">
          <For each={vm().worktrees ?? []}>
            {(w) => (
              <li class="rich-list-row">
                <code class="font-mono text-[13px] text-foreground font-medium">
                  {String(w.branch ?? w.head ?? "detached")}
                </code>
                <span class="font-mono text-[13px] text-muted-foreground truncate flex-1">
                  <BidiLabel text={String(w.path ?? "")} />
                </span>
                <Show when={w.dirty}>
                  <span class="tool-meta-inline text-warning">{t("tool.dirty")}</span>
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
  const vm = createMemo(() => {
    const payload = asRecord(parseToolPayload(props.tool));
    const rawPeers = Array.isArray(payload?.peers)
      ? payload.peers
      : Array.isArray(payload?.data)
        ? payload.data
        : null;
    const peers = rawPeers
      ? rawPeers.map((p) => asRecord(p)).filter((p): p is Record<string, unknown> => Boolean(p))
      : null;
    return { peers, rawOut: rawOutputText(props.tool) };
  });

  return (
    <div class="rich-tool-panel" data-rich-tool="peers">
      <Show
        when={vm().peers && vm().peers!.length > 0}
        fallback={<pre class="tool-pre"><BidiText text={vm().rawOut || t("tool.noActivePeers")} /></pre>}
      >
        <ul class="rich-list m-0 p-0 list-none">
          <For each={vm().peers ?? []}>
            {(p) => (
              <li class="rich-list-row">
                <code class="font-mono text-[13px] text-foreground font-medium">
                  <BidiLabel text={String(p.name ?? p.session_id ?? "peer")} />
                </code>
                <span class="text-[13px] text-muted-foreground truncate flex-1">
                  <BidiLabel text={String(p.cwd ?? "")} />
                </span>
                <span class="tool-meta-inline">{formatStatusLabel(String(p.status ?? p.state ?? "online"))}</span>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
}

export function ScheduleToolView(props: { tool: ToolCallView }): JSX.Element | null {
  const vm = createMemo(() => {
    const payload = asRecord(parseToolPayload(props.tool));
    const rawTasks = Array.isArray(payload?.data)
      ? payload.data
      : Array.isArray(payload?.tasks)
        ? payload.tasks
        : null;
    const tasks = rawTasks
      ? rawTasks.map((t) => asRecord(t)).filter((t): t is Record<string, unknown> => Boolean(t))
      : null;
    const single =
      asRecord(payload?.task) ??
      (typeof payload?.title === "string" || typeof props.tool.arguments?.title === "string"
        ? { ...props.tool.arguments, ...payload }
        : null);
    return { tasks, single, rawOut: rawOutputText(props.tool) };
  });

  return (
    <div class="rich-tool-panel" data-rich-tool="schedule">
      <Show when={vm().single}>
        {(task) => (
          <div class="rich-qa-row">
            <div class="flex items-center justify-between gap-2">
              <span class="font-medium text-foreground"><BidiLabel text={String(task().title ?? t("tool.scheduledJob"))} /></span>
              <Show when={typeof task().active === "boolean"}>
                <span class={`tool-meta-inline ${task().active ? "text-success" : "text-dim-foreground"}`}>
                  {formatStatusLabel(task().active ? "active" : "paused")}
                </span>
              </Show>
            </div>
            <Show when={typeof (task().rrule ?? asRecord(task().timing)?.rrule) === "string"}>
              <code class="font-mono text-[13px] text-muted-foreground">
                {String(task().rrule ?? asRecord(task().timing)?.rrule)}
              </code>
            </Show>
          </div>
        )}
      </Show>
      <Show when={vm().tasks && vm().tasks!.length > 0}>
        <ul class="rich-list m-0 p-0 list-none">
          <For each={vm().tasks ?? []}>
            {(task) => (
              <li class="rich-list-row">
                <span class="font-medium text-foreground truncate flex-1">
                  <BidiLabel text={String(task.title ?? task.id ?? "task")} />
                </span>
                <span class="tool-meta-inline">{formatStatusLabel(task.active === false ? "paused" : "active")}</span>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={!vm().single && (!vm().tasks || vm().tasks!.length === 0) && vm().rawOut}>
        <pre class="tool-pre"><BidiText text={vm().rawOut} /></pre>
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
  const vm = createMemo(() => {
    const base = getFileToolViewModel(props.tool, props.diff, props.workspaceCwd);
    if (!base) return null;
    const diffStats = base.diffData ? countDiffLines(base.diffData) : null;
    const writeLineCount =
      base.contentArg !== undefined
        ? base.contentArg.replace(/\n$/, "").split("\n").filter((l, i, arr) => l !== "" || i < arr.length - 1 || arr.length > 1).length
        : undefined;
    return { ...base, diffStats, writeLineCount };
  });

  return (
    <Show when={vm()}>
      {(m) => (
        <div class="file-card" data-rich-tool={props.tool.name === "read" ? "read" : "file"}>
          <div class="file-card-bar">
            <div class="flex items-center gap-2 min-w-0">
              <span class="file-path-chip" title={m().path ? stripBidiControls(m().path!) : undefined}>
                {m().isEdit ? (
                  <FileDiff size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />
                ) : m().isWrite ? (
                  <FilePlus2 size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />
                ) : m().lang !== "text" ? (
                  <FileCode2 size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />
                ) : (
                  <FileText size={13} class="text-muted-foreground shrink-0" aria-hidden="true" />
                )}
                <BidiLabel class="truncate" text={m().displayPath} />
              </span>
              <Show when={m().lang !== "text"}>
                <span class="tool-meta-inline">{m().lang}</span>
              </Show>
            </div>
            <div class="flex items-center gap-2 shrink-0 tabular-nums">
              <Show when={m().isWrite && m().writeLineCount !== undefined && !m().diffStats}>
                <span class="file-stat-add">+{m().writeLineCount}</span>
              </Show>
              <Show when={m().diffStats}>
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

          <Show when={m().isWrite && m().contentArg !== undefined}>
            <CodeBlock code={m().contentArg!} lang={m().lang} />
          </Show>
          <Show when={!m().isWrite && !m().isEdit && m().rawOut}>
            <CodeBlock code={m().rawOut} lang={m().lang} />
          </Show>
          <Show when={m().diffData && !(m().isWrite && m().contentArg !== undefined) ? m().diffData : null}>
            {(dd) => (
              <DiffView
                unified={dd().unified}
                oldText={dd().oldText}
                newText={dd().newText}
                path={dd().path}
                onFullDiffViewed={dd().onFullDiffViewed}
                hideHeader
              />
            )}
          </Show>
          <Show when={m().rawOut && (m().isWrite || m().isEdit)}>
            <div class="px-3 py-1.5 text-[13px] text-muted-foreground border-t border-border">
              <BidiLabel text={m().rawOut} />
            </div>
          </Show>
        </div>
      )}
    </Show>
  );
}

export function SpillToolView(props: { tool: ToolCallView }): JSX.Element | null {
  const vm = createMemo(() => {
    const handle =
      typeof props.tool.arguments?.handle === "string" ? props.tool.arguments.handle : undefined;
    const out = rawOutputText(props.tool);
    if (!handle && !out) return null;
    return {
      handle,
      out,
      offset: props.tool.arguments?.offset,
      limit: props.tool.arguments?.limit,
    };
  });

  return (
    <Show when={vm()}>
      {(m) => (
        <div class="rich-tool-panel" data-rich-tool="tool-spill">
          <div class="rich-tool-header">
            <code class="font-mono text-[13px] text-foreground font-medium"><BidiLabel text={m().handle || "spill"} /></code>
            <Show when={m().offset !== undefined}>
              <span class="tool-meta-inline tabular-nums">
                {t("tool.offsetLimit", { offset: String(m().offset), limit: String(m().limit ?? "") })}
              </span>
            </Show>
          </div>
          <Show when={m().out}>
            {(out) => <pre class="tool-pre"><BidiText text={out()} /></pre>}
          </Show>
        </div>
      )}
    </Show>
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
      objective || t("tool.goalFallback"),
      formatStatusLabel(status),
      ...(blocker && typeof blocker.message === "string" ? [blocker.message] : []),
    ];
  }

  if (n === "ask_user_question") {
    const qs = Array.isArray(tool.arguments?.questions) ? tool.arguments.questions : [];
    const payload = asRecord(parseToolPayload(tool));
    const answers = extractAskUserAnswers(payload);
    const hasAnswers = Object.keys(answers).length > 0;
    const rawOut = rawOutputText(tool);
    if (qs.length === 0 && !rawOut) return null;
    const out: string[] = [];
    qs.map((q) => asRecord(q))
      .filter((q): q is Record<string, unknown> => Boolean(q))
      .forEach((q, idx) => {
        out.push(String(q.question ?? ""));
        if (typeof q.header === "string") out.push(q.header);
        const key = typeof q.id === "string" ? q.id : String(idx);
        const ans = answers[key];
        if (ans !== undefined) out.push(ans);
      });
    if (rawOut && !hasAnswers) out.push(rawOut);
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
      out.push(rawOutputText(tool) || t("tool.noMatches"));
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
    return [rawOutputText(tool) || t("tool.noActivePeers")];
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
    if (single) out.push(String(single.title ?? t("tool.scheduledJob")));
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
