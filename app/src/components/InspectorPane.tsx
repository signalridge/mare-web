import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  Blocks,
  Bot,
  CheckCircle2,
  ChevronRight,
  Circle,
  Clock,
  FileDiff,
  Gauge,
  GitCommitHorizontal,
  Layers,
  ListTodo,
  RefreshCw,
  Send,
  ShieldCheck,
  Square,
  X,
} from "lucide-solid";
import { createEffect, createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import { BidiLabel, stripBidiControls, type ThemeSnapshot } from "@mare-web/node-renderer";
import {
  formatProvenanceDisplay,
  shortDigest,
  type PanelCallContext,
} from "@mare-web/panel-sdk";
import {
  asRecord,
  formatCompactNum,
  formatErrorText,
  formatWorkspaceRelativePath,
  isComposingKeyEvent,
} from "../lib/utils";
import { t } from "../i18n";
import {
  formatLocalizedUnavailableDetail,
  formatLocalizedWindowLabel,
  formatResetCountdown,
  formatStatusLabel,
} from "../i18n/format";
import type {
  LiveSession,
  ModelInfo,
  OpenPanelResult,
  PanelView,
  ServerInfo,
  SessionItem,
  SessionSummary,
  StatusSnapshot,
  SubagentSummary,
  SubagentWaitResult,
  UsageSnapshot,
  WebAssetInfo,
} from "../rpc/types";
import type { ModelTargetScope, PermissionState } from "../state/store";
import { hasOlder, type HistoryWindow } from "../state/historyWindow";
import type { TimelineEntry, ToolCallView } from "../state/timeline";
import { DiffView } from "./DiffView";
import { LoadedHistoryNotice } from "./LoadedHistoryNotice";
import { PanelHost } from "./PanelHost";
import { PanelIcon, PanelMetadataBadges, ProvenanceBadge, localizedProvenanceDisplay } from "./PanelProvenance";
import {
  formatUnavailableReason,
  isSupportedPanelSlot,
  resolvePanelProvenance,
} from "../lib/panel-helpers";
import {
  type AggregatedFileChange,
  aggregateFileChangesFromTools,
  collectTimelineToolCalls,
  parseToolDetailsRecord,
  reconcileAggregatedFileChanges,
  sameToolCallList,
} from "./tool-registry";
import { Button } from "./ui/button";

export type InspectorTab = "changes" | "tasks" | "runtime";

export interface InspectorPaneProps {
  open: boolean;
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  onClose: () => void;
  focusFilePath?: { path: string; seq: number };
  focusedSubagentId?: string | null;
  onFocusSubagent?: (subagentId: string | null) => void;
  sessions?: SessionSummary[];
  onSwitchSession?: (sessionId: string) => void;
  onFetchSubagentDetail?: (subagentId: string) => Promise<{
    summary: SubagentSummary | null;
    wait: SubagentWaitResult | null;
    items: SessionItem[];
  }>;
  onSteerSubagent?: (subagentId: string, text: string) => Promise<void>;
  onCancelSubagent?: (subagentId: string) => Promise<void>;
  entries: TimelineEntry[];
  /** Loaded history window when only part of the session is in `entries`. */
  history?: HistoryWindow | null;
  loadingAll?: boolean;
  onLoadAll?: () => void;
  /** Precomputed `collectTimelineToolCalls(entries)`; derived locally when omitted. */
  toolCalls?: ToolCallView[];
  /** Precomputed file changes for `entries`; derived locally when omitted. */
  fileChanges?: AggregatedFileChange[];
  subagents: SubagentSummary[];
  pendingApprovalsCount: number;
  usage: UsageSnapshot | null;
  model: ModelInfo | null;
  effort: string | null;
  modelScope: ModelTargetScope;
  effortScope: ModelTargetScope;
  permission: PermissionState;
  uiResponder: boolean;
  session: LiveSession | null;
  hostStatus: StatusSnapshot | null;
  serverInfo: ServerInfo | null;
  protocolVersion: string | null;
  panelsSupported?: boolean;
  panelsError?: string | null;
  panels?: PanelView[];
  webAssets?: WebAssetInfo[];
  activeMainPanel?: { plugin: string; panel_id: string } | null;
  activeInspectorPanel?: { plugin: string; panel_id: string } | null;
  selectedInspectorPanel?: PanelView | null;
  theme?: ThemeSnapshot | null;
  locale?: string;
  connectionGeneration?: number;
  onOpenPanel?: (panel: PanelView, triggerEl?: HTMLElement | null) => void;
  onCloseMainPanel?: () => void;
  onCloseInspectorPanel?: () => void;
  onRefreshPanels?: () => void;
  openPanelRpc?: (panel: PanelView, signal: AbortSignal) => Promise<OpenPanelResult>;
  callPanelRpc?: (
    instanceId: string,
    method: string,
    params: unknown,
    ctx: PanelCallContext,
    panel: PanelView,
  ) => Promise<unknown>;
  closePanelRpc?: (instanceId: string, reason: string) => Promise<void> | void;
}

interface ExtractedTodoItem {
  content: string;
  status: string;
  activeForm?: string;
}

interface ExtractedGoal {
  objective: string;
  status: string;
  tokensUsed?: number;
  tokenBudget?: number;
  rounds?: number;
  maxRounds?: number;
}

interface ExtractedAgentRow {
  id: string;
  label: string;
  type?: string;
  detail?: string;
  error?: string;
  status: string;
  startedAtMs?: number;
  endedAtMs?: number;
}


const formatSubagentError = formatErrorText;

export function splitInspectorChangePath(
  rawPath: string,
  cwd?: string | null,
): { dir: string; file: string; relative: string } {
  let rel = stripBidiControls(rawPath);
  if (cwd) {
    const normalizedCwd = stripBidiControls(cwd).replace(/[\\/]+$/, "");
    if (
      normalizedCwd &&
      (rel.startsWith(`${normalizedCwd}/`) || rel.startsWith(`${normalizedCwd}\\`))
    ) {
      rel = rel.slice(normalizedCwd.length + 1);
    }
  }
  const lastSep = Math.max(rel.lastIndexOf("/"), rel.lastIndexOf("\\"));
  if (lastSep < 0) {
    return { dir: "", file: rel, relative: rel };
  }
  return {
    dir: rel.slice(0, lastSep + 1),
    file: rel.slice(lastSep + 1),
    relative: rel,
  };
}

function formatSessionItemPreview(item: SessionItem): { role: string; text: string } {
  const msg = item.message;
  const role =
    item.type === "user_message"
      ? t("inspector.roleUser")
      : item.type === "tool_call"
        ? item.name || t("inspector.roleTool")
        : t("inspector.roleAssistant");
  if (msg && Array.isArray(msg.content)) {
    const parts = msg.content
      .map((blk) => {
        if (blk.type === "text" && typeof blk.text === "string") return blk.text;
        if (blk.type === "tool_call" && typeof blk.name === "string") return `[${blk.name}]`;
        return "";
      })
      .filter(Boolean);
    if (parts.length > 0) return { role, text: parts.join("\n") };
  }
  const fallback = item.summary || item.snippet || item.title || item.name || item.type;
  return { role, text: String(fallback ?? "") };
}

export function InspectorPane(props: InspectorPaneProps) {
  const [expandedFiles, setExpandedFiles] = createSignal<Record<string, boolean>>({});
  const [detailData, setDetailData] = createSignal<{
    id: string;
    summary: SubagentSummary | null;
    wait: SubagentWaitResult | null;
    items: SessionItem[];
  } | null>(null);
  const [detailLoading, setDetailLoading] = createSignal(false);
  const [detailSteerText, setDetailSteerText] = createSignal("");
  const [detailActionBusy, setDetailActionBusy] = createSignal(false);
  const [inspectorTrigger, setInspectorTrigger] = createSignal<{
    key: string;
    el: HTMLElement;
  } | null>(null);
  const resolveInspectorTrigger = (panel: PanelView): HTMLElement | null => {
    const trig = inspectorTrigger();
    const key = `${panel.plugin}:${panel.panel_id}`;
    return trig && trig.key === key && trig.el.isConnected ? trig.el : null;
  };
  let inspectorPanelSlotRef: HTMLDivElement | undefined;
  createEffect(() => {
    const active = props.selectedInspectorPanel;
    if (!active) return;
    queueMicrotask(() => {
      if (inspectorPanelSlotRef && typeof inspectorPanelSlotRef.scrollIntoView === "function") {
        inspectorPanelSlotRef.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    });
  });
  const tabRefs: Partial<Record<InspectorTab, HTMLSpanElement>> = {};
  const allTools = createMemo(() => props.toolCalls ?? collectTimelineToolCalls(props.entries), [], {
    equals: sameToolCallList,
  });

  createEffect(() => {
    const target = props.focusFilePath;
    if (target && target.seq > 0 && target.path) {
      setExpandedFiles((prev) => ({ ...prev, [target.path]: true }));
    }
  });

  const fileChanges = createMemo<AggregatedFileChange[]>(
    (prev) =>
      props.fileChanges ??
      reconcileAggregatedFileChanges(prev, aggregateFileChangesFromTools(allTools(), props.session?.cwd)),
    [],
  );

  const latestTodos = createMemo<{ items: ExtractedTodoItem[]; explanation?: string }>(() => {
    for (let i = allTools().length - 1; i >= 0; i--) {
      const tool = allTools()[i]!;
      if (tool.name !== "todo_write") continue;
      const details = parseToolDetailsRecord(tool);
      const raw =
        (Array.isArray(tool.arguments?.todos) ? tool.arguments?.todos : null) ??
        (Array.isArray(details?.todos) ? details?.todos : null);
      if (!raw) continue;
      const items = raw
        .map((x) => asRecord(x))
        .filter((x): x is Record<string, unknown> => Boolean(x))
        .map((x) => ({
          content: String(x.content ?? x.title ?? x.text ?? ""),
          status: String(x.status ?? "pending"),
          activeForm: typeof x.activeForm === "string" ? x.activeForm : undefined,
        }));
      const explanation =
        typeof tool.arguments?.explanation === "string"
          ? tool.arguments.explanation
          : typeof details?.explanation === "string"
            ? details.explanation
            : undefined;
      return { items, explanation };
    }
    return { items: [] };
  });

  const activeGoal = createMemo<ExtractedGoal | null>(() => {
    for (let i = allTools().length - 1; i >= 0; i--) {
      const tool = allTools()[i]!;
      if (tool.name !== "create_goal" && tool.name !== "update_goal" && tool.name !== "get_goal") {
        continue;
      }
      const details = parseToolDetailsRecord(tool);
      const goal = asRecord(details?.goal) ?? (typeof details?.objective === "string" ? details : null);
      const objective =
        (typeof goal?.objective === "string" ? goal.objective : undefined) ??
        (typeof tool.arguments?.objective === "string" ? tool.arguments.objective : undefined);
      if (!objective) continue;
      return {
        objective,
        status: typeof goal?.status === "string" ? goal.status : String(tool.arguments?.status ?? "active"),
        tokensUsed: typeof goal?.tokens_used === "number" ? goal.tokens_used : undefined,
        tokenBudget:
          typeof goal?.token_budget === "number"
            ? goal.token_budget
            : typeof tool.arguments?.token_budget === "number"
              ? tool.arguments.token_budget
              : undefined,
        rounds: typeof goal?.rounds === "number" ? goal.rounds : undefined,
        maxRounds: typeof goal?.max_rounds === "number" ? goal.max_rounds : undefined,
      };
    }
    return null;
  });

  const agentRows = createMemo<ExtractedAgentRow[]>(() => {
    const map = new Map<string, ExtractedAgentRow>();
    for (const sa of props.subagents) {
      const errText = formatSubagentError(sa.error);
      map.set(sa.subagent_id, {
        id: sa.subagent_id,
        label: sa.label || sa.name || sa.subagent_id.slice(0, 10),
        type: sa.type,
        detail: sa.task || errText,
        error: errText,
        status: sa.status,
        startedAtMs: sa.started_at_ms,
        endedAtMs: sa.ended_at_ms,
      });
    }
    for (const tool of allTools()) {
      if (!tool.name.startsWith("subagent")) continue;
      const details = parseToolDetailsRecord(tool);
      const list = Array.isArray(details?.agents) ? details.agents : null;
      if (list) {
        for (const raw of list) {
          const rec = asRecord(raw);
          if (!rec) continue;
          const id = String(rec.subagent_id ?? rec.id ?? rec.name ?? "");
          if (!id) continue;
          const existing = map.get(id);
          map.set(id, {
            id,
            label: existing?.label ?? String(rec.label ?? rec.name ?? rec.type ?? id.slice(0, 10)),
            type: existing?.type ?? (typeof rec.type === "string" ? rec.type : undefined),
            detail: existing?.detail ?? (typeof rec.model === "string" ? rec.model : undefined),
            error: existing?.error,
            status: existing?.status ?? String(rec.status ?? "unknown"),
            startedAtMs: existing?.startedAtMs,
            endedAtMs: existing?.endedAtMs,
          });
        }
        continue;
      }
      const sid =
        (typeof details?.subagent_id === "string" ? details.subagent_id : undefined) ??
        (typeof details?.id === "string" ? details.id : undefined) ??
        (typeof tool.arguments?.subagent_id === "string" ? tool.arguments.subagent_id : undefined) ??
        tool.toolCallId;
      const existing = map.get(sid);
      const role =
        existing?.label ??
        (typeof details?.label === "string" ? details.label : undefined) ??
        (typeof tool.arguments?.label === "string" ? tool.arguments.label : undefined) ??
        (typeof tool.arguments?.role === "string" ? tool.arguments.role : undefined) ??
        (typeof tool.arguments?.type === "string" ? tool.arguments.type : undefined) ??
        tool.name;
      const status =
        existing?.status ??
        (typeof details?.status === "string"
          ? details.status
          : tool.status === "running"
            ? "running"
            : tool.status);
      map.set(sid, {
        id: sid,
        label: role,
        type:
          existing?.type ??
          (typeof tool.arguments?.type === "string" ? tool.arguments.type : undefined),
        detail:
          existing?.detail ??
          (typeof tool.arguments?.task === "string"
            ? tool.arguments.task
            : typeof tool.arguments?.prompt === "string"
              ? tool.arguments.prompt
              : typeof details?.summary === "string"
                ? details.summary
                : undefined),
        error: existing?.error,
        status,
        startedAtMs: existing?.startedAtMs,
        endedAtMs: existing?.endedAtMs,
      });
    }
    return Array.from(map.values());
  });

  let detailFetchSeq = 0;
  const loadFocusedAgentDetail = async (id: string) => {
    if (!props.onFetchSubagentDetail) return;
    const seq = ++detailFetchSeq;
    setDetailLoading(true);
    try {
      const res = await props.onFetchSubagentDetail(id);
      if (seq !== detailFetchSeq || props.focusedSubagentId !== id) return;
      setDetailData({ id, ...res });
    } catch {
      // Non-fatal
    } finally {
      if (seq === detailFetchSeq) setDetailLoading(false);
    }
  };

  const focusedAgentFetchKey = createMemo(() => {
    const id = props.focusedSubagentId;
    if (!id || !props.open || props.activeTab !== "tasks") return "";
    const liveMatch = props.subagents.find((s) => s.subagent_id === id);
    return `${id}\0${liveMatch?.status ?? ""}\0${liveMatch?.ended_at_ms ?? ""}`;
  });

  createEffect(() => {
    const key = focusedAgentFetchKey();
    if (!key) {
      if (!props.focusedSubagentId) setDetailData(null);
      return;
    }
    const id = key.split("\0", 1)[0]!;
    setDetailSteerText("");
    void loadFocusedAgentDetail(id);
  });

  const focusedAgentInfo = createMemo(() => {
    const id = props.focusedSubagentId;
    if (!id) return null;
    const row = agentRows().find((a) => a.id === id);
    const live = props.subagents.find((s) => s.subagent_id === id);
    const childSession = (props.sessions ?? []).find(
      (s) => s.session_id === id || (live && (live as SubagentSummary & { child_session_id?: string }).child_session_id === s.session_id),
    );
    const fetched = detailData()?.id === id ? detailData()! : null;
    const summary = fetched?.summary ?? live ?? null;
    const wait = fetched?.wait ?? null;
    const errText =
      formatSubagentError(wait?.error) ??
      formatSubagentError(summary?.error) ??
      row?.error;
    const status = wait?.status ?? summary?.status ?? row?.status ?? (childSession?.status === "busy" ? "running" : "idle");
    const label =
      summary?.label ??
      summary?.name ??
      row?.label ??
      childSession?.name ??
      id.slice(0, 12);
    const task = summary?.task ?? row?.detail;
    const type = summary?.type ?? row?.type;
    const switchableSessionId = childSession?.session_id;
    return {
      id,
      label,
      type,
      task,
      error: errText,
      status,
      wait,
      items: fetched?.items ?? [],
      switchableSessionId,
    };
  });

  const todoDoneCount = createMemo(
    () => latestTodos().items.filter((t) => t.status === "completed").length,
  );
  const todoTotalCount = createMemo(() => latestTodos().items.length);
  const todoPct = createMemo(() =>
    todoTotalCount() > 0 ? Math.round((todoDoneCount() / todoTotalCount()) * 100) : 0,
  );

  const rateLimitEntries = createMemo(() =>
    Object.entries(props.usage?.rate_limits ?? {}),
  );

  const contextPct = createMemo(() => {
    const ctx = props.usage?.context_tokens ?? 0;
    const win = props.model?.context_window ?? 0;
    if (!win) return null;
    return Math.min(100, Math.round((ctx / win) * 100));
  });

  const tabs: Array<{ id: InspectorTab; label: () => string; count?: () => number; partial?: boolean }> = [
    { id: "changes", label: () => t("inspector.tabChanges"), count: () => fileChanges().length, partial: true },
    { id: "tasks", label: () => t("inspector.tabTasks"), count: () => todoTotalCount() + agentRows().length, partial: true },
    { id: "runtime", label: () => t("inspector.tabRuntime"), count: () => (props.panels?.length ?? 0) },
  ];

  const activateTab = (nextId: InspectorTab, moveFocus = false) => {
    props.onTabChange(nextId);
    if (moveFocus) {
      queueMicrotask(() => tabRefs[nextId]?.focus());
    }
  };

  const handleTabKeyDown = (e: KeyboardEvent, idx: number) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      activateTab(tabs[idx]!.id);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      activateTab(tabs[(idx + 1) % tabs.length]!.id, true);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      activateTab(tabs[(idx - 1 + tabs.length) % tabs.length]!.id, true);
    } else if (e.key === "Home") {
      e.preventDefault();
      activateTab(tabs[0]!.id, true);
    } else if (e.key === "End") {
      e.preventDefault();
      activateTab(tabs[tabs.length - 1]!.id, true);
    }
  };

  const toggleFile = (path: string) => {
    setExpandedFiles((prev) => ({ ...prev, [path]: !prev[path] }));
  };

  const setAllFilesExpanded = (expanded: boolean) => {
    const next: Record<string, boolean> = {};
    for (const f of fileChanges()) next[f.path] = expanded;
    setExpandedFiles(next);
  };

  return (
    <aside
      id="workbench-inspector"
      class={`inspector-pane ${props.open ? "" : "collapsed"}`}
      data-component="inspector-pane"
      aria-label={t("inspector.regionAria")}
      aria-hidden={!props.open}
    >
      <div class="inspector-header">
        <div class="segmented-tabs" role="tablist" aria-label={t("inspector.sectionsAria")}>
          <For each={tabs}>
            {(tab, idx) => {
              const selected = () => props.activeTab === tab.id;
              return (
                <span
                  ref={(el) => {
                    tabRefs[tab.id] = el;
                  }}
                  id={`inspector-tab-${tab.id}`}
                  role="tab"
                  tabIndex={selected() ? 0 : -1}
                  aria-selected={selected()}
                  aria-controls={`inspector-panel-${tab.id}`}
                  class="segmented-tab"
                  data-inspector-tab={tab.id}
                  onClick={() => activateTab(tab.id)}
                  onKeyDown={(e) => handleTabKeyDown(e, idx())}
                >
                  <span>{tab.label()}</span>
                  <Show when={tab.count && tab.count() > 0}>
                    <span class="text-dim-foreground tabular-nums">
                      ({tab.count!()}
                      {tab.partial && hasOlder(props.history) ? "+" : ""})
                    </span>
                  </Show>
                </span>
              );
            }}
          </For>
        </div>
        <Button
          variant="ghost"
          size="sm"
          class="inspector-close-btn"
          aria-label={t("inspector.closeAria")}
          onClick={props.onClose}
        >
          <X size={14} aria-hidden="true" />
        </Button>
      </div>

      <div
        id={`inspector-panel-${props.activeTab}`}
        role="tabpanel"
        aria-labelledby={`inspector-tab-${props.activeTab}`}
        class="inspector-scroll"
      >
        <Switch>
          <Match when={props.activeTab === "changes"}>
            <section class="inspector-section" data-inspector-panel="changes">
              <div class="inspector-section-title">
                <span class="inline-flex items-center gap-2">
                  <FileDiff size={14} class="text-muted-foreground" aria-hidden="true" />
                  <span>{t("inspector.modifiedFiles")}</span>
                </span>
                <Show when={fileChanges().length > 0}>
                  <div class="flex items-center gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setAllFilesExpanded(true)}
                    >
                      {t("inspector.expandAll")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setAllFilesExpanded(false)}
                    >
                      {t("inspector.collapse")}
                    </Button>
                  </div>
                </Show>
              </div>
              <LoadedHistoryNotice
                history={props.history}
                loadingAll={props.loadingAll}
                onLoadAll={props.onLoadAll}
              />
              <Show
                when={fileChanges().length > 0}
                fallback={
                  <p class="m-0 text-[13px] text-dim-foreground">
                    {t("inspector.changesEmpty")}
                  </p>
                }
              >
                <div class="inspector-list">
                  <For each={fileChanges()}>
                    {(item) => {
                      const isExpanded = () => Boolean(expandedFiles()[item.path]);
                      const pathParts = createMemo(() =>
                        splitInspectorChangePath(item.path, props.session?.cwd),
                      );
                      return (
                        <div class="inspector-row">
                          <button
                            type="button"
                            class="collapsible-trigger"
                            style={{ padding: "4px 2px" }}
                            aria-expanded={isExpanded()}
                            onClick={() => toggleFile(item.path)}
                          >
                            <span class="collapsible-trigger-left">
                              <ChevronRight
                                size={14}
                                class={`collapsible-chevron ${isExpanded() ? "open" : ""}`}
                                aria-hidden="true"
                              />
                              <span class="collapsible-title change-path" title={stripBidiControls(item.path)}>
                                <Show when={pathParts().dir}>
                                  {(dir) => <BidiLabel class="change-path-dir" text={dir()} />}
                                </Show>
                                <BidiLabel class="change-path-file" text={pathParts().file} />
                              </span>
                            </span>
                            <span class="inline-flex items-center gap-2 shrink-0 tabular-nums font-mono text-[13px]">
                              <Show when={item.adds > 0}>
                                <span class="text-success">+{item.adds}</span>
                              </Show>
                              <Show when={item.dels > 0}>
                                <span class="text-destructive">-{item.dels}</span>
                              </Show>
                            </span>
                          </button>
                          <Show when={isExpanded()}>
                            <div class="flex flex-col gap-2 pt-1">
                              <For each={item.diffs}>
                                {(diff) => (
                                  <DiffView
                                    {...diff}
                                    path={formatWorkspaceRelativePath(
                                      diff.path ?? item.path,
                                      props.session?.cwd,
                                    )}
                                  />
                                )}
                              </For>
                            </div>
                          </Show>
                        </div>
                      );
                    }}
                  </For>
                </div>
              </Show>
            </section>
          </Match>

          <Match when={props.activeTab === "tasks"}>
            <LoadedHistoryNotice
              history={props.history}
              loadingAll={props.loadingAll}
              onLoadAll={props.onLoadAll}
            />
            <Show when={props.pendingApprovalsCount > 0}>
              <section class="inspector-section" data-inspector-panel="approvals-summary">
                <div class="inspector-section-title text-warning">
                  <span class="inline-flex items-center gap-2">
                    <AlertTriangle size={15} />
                    <span>{t("inspector.waitingApproval")}</span>
                  </span>
                  <span class="tabular-nums font-mono text-[13px]">
                    {t("inspector.pendingCount", { count: props.pendingApprovalsCount })}
                  </span>
                </div>
              </section>
            </Show>

            <Show when={activeGoal()}>
              {(goal) => (
                <section class="inspector-section" data-inspector-panel="goal">
                  <div class="inspector-section-title">
                    <span class="inline-flex items-center gap-2">
                      <Layers size={14} class="text-muted-foreground" />
                      <span>{t("inspector.activeGoal")}</span>
                    </span>
                    <span class="tool-meta-inline">{formatStatusLabel(goal().status)}</span>
                  </div>
                  <p class="m-0 text-[13px] text-foreground">{goal().objective}</p>
                  <div class="flex flex-wrap gap-3 text-[13px] text-muted-foreground tabular-nums">
                    <Show when={goal().tokensUsed !== undefined}>
                      <span>
                        {t("inspector.goalTokens", { used: formatCompactNum(goal().tokensUsed!) })}
                        {goal().tokenBudget !== undefined ? ` / ${formatCompactNum(goal().tokenBudget!)}` : ""}
                      </span>
                    </Show>
                    <Show when={goal().rounds !== undefined}>
                      <span>
                        {t("inspector.goalRounds", { rounds: goal().rounds! })}
                        {goal().maxRounds ? ` / ${goal().maxRounds}` : ""}
                      </span>
                    </Show>
                  </div>
                </section>
              )}
            </Show>

            <section class="inspector-section" data-inspector-panel="todos">
              <div class="inspector-section-title">
                <span class="inline-flex items-center gap-2">
                  <ListTodo size={14} class="text-muted-foreground" />
                  <span>{t("inspector.tasksTitle")}</span>
                </span>
                <Show when={todoTotalCount() > 0}>
                  <span class="tool-meta-inline">
                    {todoDoneCount()}/{todoTotalCount()} ({todoPct()}%)
                  </span>
                </Show>
              </div>
              <Show when={todoTotalCount() > 0}>
                <div class="rate-limit-track" aria-hidden="true">
                  <div class="rate-limit-fill" style={{ width: `${todoPct()}%` }} />
                </div>
              </Show>
              <Show when={latestTodos().explanation}>
                <p class="m-0 text-[13px] text-muted-foreground">{latestTodos().explanation}</p>
              </Show>
              <Show
                when={todoTotalCount() > 0}
                fallback={
                  <p class="m-0 text-[13px] text-dim-foreground">
                    {t("inspector.tasksEmpty")}
                  </p>
                }
              >
                <ul class="rich-list m-0 p-0 list-none">
                  <For each={latestTodos().items}>
                    {(item) => (
                      <li class="rich-list-row">
                        <Switch fallback={<Circle size={13} class="text-dim-foreground shrink-0" />}>
                          <Match when={item.status === "completed"}>
                            <CheckCircle2 size={13} class="text-success shrink-0" />
                          </Match>
                          <Match when={item.status === "in_progress"}>
                            <Clock size={13} class="text-warning shrink-0" />
                          </Match>
                        </Switch>
                        <span
                          class={
                            item.status === "completed"
                              ? "text-[13px] line-through text-muted-foreground flex-1"
                              : "text-[13px] text-foreground flex-1"
                          }
                        >
                          {item.status === "in_progress" && item.activeForm ? item.activeForm : item.content}
                        </span>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            </section>

            <section class="inspector-section" data-inspector-panel="agents">
              <div class="inspector-section-title">
                <span class="inline-flex items-center gap-2">
                  <Show
                    when={focusedAgentInfo()}
                    fallback={
                      <>
                        <Bot size={14} class="text-muted-foreground" />
                        <span>{t("inspector.subagentsWorkflows")}</span>
                      </>
                    }
                  >
                    <button
                      type="button"
                      class="btn btn-ghost btn-sm"
                      style={{ padding: "2px 6px" }}
                      aria-label={t("inspector.backToAllAgentsAria")}
                      onClick={() => props.onFocusSubagent?.(null)}
                    >
                      <ArrowLeft size={13} />
                      <span>{t("inspector.allAgents")}</span>
                    </button>
                  </Show>
                </span>
                <Show when={!focusedAgentInfo() && agentRows().length > 0}>
                  <span class="tool-meta-inline">{agentRows().length}</span>
                </Show>
                <Show when={focusedAgentInfo()}>
                  {(info) => (
                    <button
                      type="button"
                      class="btn btn-ghost btn-sm"
                      disabled={detailLoading()}
                      aria-label={t("inspector.refreshAgentAria")}
                      onClick={() => void loadFocusedAgentDetail(info().id)}
                    >
                      <RefreshCw size={12} />
                    </button>
                  )}
                </Show>
              </div>
              <Show
                when={focusedAgentInfo()}
                fallback={
                  <Show
                    when={agentRows().length > 0}
                    fallback={
                      <p class="m-0 text-[13px] text-dim-foreground">
                        {t("inspector.agentsEmpty")}
                      </p>
                    }
                  >
                    <div class="inspector-list">
                      <For each={agentRows()}>
                        {(ag) => {
                          const dotClass = () =>
                            ag.status === "running" || ag.status === "working"
                              ? "dot-running"
                              : ag.status === "completed"
                                ? "dot-completed"
                                : ag.status === "failed" || ag.status === "error"
                                  ? "dot-error"
                                  : "dot-denied";
                          return (
                            <button
                              type="button"
                              class="inspector-row inspector-agent-row-btn"
                              onClick={() => props.onFocusSubagent?.(ag.id)}
                            >
                              <div class="flex items-center justify-between gap-2 w-full">
                                <span class="inline-flex items-center gap-2 min-w-0">
                                  <span class={`status-dot ${dotClass()}`} />
                                  <span class="font-mono text-[13px] font-medium text-foreground truncate">
                                    {ag.label}
                                  </span>
                                  <Show when={ag.type}>
                                    {(t) => <span class="subagent-type-pill">{t()}</span>}
                                  </Show>
                                </span>
                                <span
                                  class={`tool-meta-inline shrink-0 ${
                                    ag.status === "working" || ag.status === "running"
                                      ? "text-warning"
                                      : ag.status === "error" || ag.status === "failed"
                                        ? "text-destructive"
                                        : "text-success"
                                  }`}
                                >
                                  {formatStatusLabel(ag.status)}
                                </span>
                              </div>
                              <Show when={ag.detail}>
                                <div class="text-[13px] text-muted-foreground truncate w-full text-left">
                                  {ag.detail}
                                </div>
                              </Show>
                            </button>
                          );
                        }}
                      </For>
                    </div>
                  </Show>
                }
              >
                {(info) => {
                  const isRunning = () => info().status === "running" || info().status === "working";
                  const dotClass = () =>
                    isRunning()
                      ? "dot-running"
                      : info().status === "completed"
                        ? "dot-completed"
                        : info().status === "failed" || info().status === "error"
                          ? "dot-error"
                          : "dot-denied";
                  return (
                    <div class="inspector-agent-detail" data-component="inspector-agent-detail">
                      <div class="inspector-agent-header">
                        <div class="inline-flex items-center gap-2 min-w-0">
                          <span class={`status-dot ${dotClass()}`} />
                          <span class="font-mono text-[13px] font-semibold text-foreground truncate">
                            {info().label}
                          </span>
                          <Show when={info().type}>
                            {(t) => <span class="subagent-type-pill">{t()}</span>}
                          </Show>
                        </div>
                        <span class="tool-meta-inline shrink-0">{formatStatusLabel(info().status)}</span>
                      </div>

                      <Show when={info().task}>
                        <div class="inspector-agent-task">{info().task}</div>
                      </Show>

                      <Show when={info().error}>
                        <div class="notice-card error">{info().error}</div>
                      </Show>

                      <div class="flex flex-wrap items-center gap-2">
                        <Show when={info().switchableSessionId && props.onSwitchSession}>
                          <Button
                            size="sm"
                            onClick={() => props.onSwitchSession?.(info().switchableSessionId!)}
                          >
                            <ArrowUpRight size={13} />
                            <span>{t("inspector.openThread")}</span>
                          </Button>
                        </Show>
                        <Show when={isRunning() && props.onCancelSubagent}>
                          <Button
                            size="sm"
                            variant="danger"
                            disabled={detailActionBusy()}
                            onClick={() => {
                              setDetailActionBusy(true);
                              void props.onCancelSubagent?.(info().id).finally(() =>
                                setDetailActionBusy(false),
                              );
                            }}
                          >
                            <Square size={12} />
                            <span>{t("inspector.cancelRun")}</span>
                          </Button>
                        </Show>
                      </div>

                      <Show when={isRunning() && props.onSteerSubagent}>
                        <form
                          class="subagent-steer-form"
                          onSubmit={(e) => {
                            e.preventDefault();
                            const text = detailSteerText().trim();
                            if (!text || detailActionBusy()) return;
                            setDetailActionBusy(true);
                            void props.onSteerSubagent?.(info().id, text)
                              .then(() => setDetailSteerText(""))
                              .catch(() => {})
                              .finally(() => setDetailActionBusy(false));
                          }}
                        >
                          <input
                            type="text"
                            class="input input-sm"
                            aria-label={t("inspector.steerSubagentAria")}
                            placeholder={t("inspector.steerPlaceholder")}
                            value={detailSteerText()}
                            onInput={(e) => setDetailSteerText(e.currentTarget.value)}
                            onKeyDown={(e) => {
                              if (isComposingKeyEvent(e)) {
                                if (e.key === "Enter") e.preventDefault();
                                e.stopPropagation();
                                return;
                              }
                              if (e.key === "Enter") {
                                e.preventDefault();
                                const text = detailSteerText().trim();
                                if (!text || detailActionBusy()) return;
                                setDetailActionBusy(true);
                                void props.onSteerSubagent?.(info().id, text)
                                  .then(() => setDetailSteerText(""))
                                  .catch(() => {})
                                  .finally(() => setDetailActionBusy(false));
                              }
                            }}
                          />
                          <Button
                            size="sm"
                            type="submit"
                            disabled={!detailSteerText().trim() || detailActionBusy()}
                          >
                            <Send size={12} />
                            <span>{t("inspector.steer")}</span>
                          </Button>
                        </form>
                      </Show>

                      <div class="inspector-agent-transcript">
                        <div class="tool-section-label">
                          {detailLoading() ? t("inspector.loadingTranscript") : t("inspector.recentTranscript")}
                        </div>
                        <Show
                          when={info().items.length > 0}
                          fallback={
                            <Show
                              when={info().wait?.text}
                              fallback={
                                <Show
                                  when={info().wait?.messages && info().wait!.messages!.length > 0}
                                  fallback={
                                    <p class="m-0 text-[12px] text-dim-foreground">
                                      {isRunning()
                                        ? t("inspector.runInProgress")
                                        : t("inspector.noTranscript")}
                                    </p>
                                  }
                                >
                                  <div class="inspector-agent-messages">
                                    <For each={info().wait!.messages!.slice(-8)}>
                                      {(msg) => {
                                        const text = () =>
                                          (msg.content ?? [])
                                            .map((b) =>
                                              b.type === "text" && typeof b.text === "string"
                                                ? b.text
                                                : b.type === "tool_call" && typeof b.name === "string"
                                                  ? `[${b.name}]`
                                                  : "",
                                            )
                                            .filter(Boolean)
                                            .join("\n");
                                        return (
                                          <Show when={text()}>
                                            <div class="inspector-agent-msg">
                                              <span class="inspector-agent-role">{msg.role}</span>
                                              <span class="inspector-agent-msg-text">{text()}</span>
                                            </div>
                                          </Show>
                                        );
                                      }}
                                    </For>
                                  </div>
                                </Show>
                              }
                            >
                              {(text) => <pre class="tool-pre">{text()}</pre>}
                            </Show>
                          }
                        >
                          <div class="inspector-agent-messages">
                            <For each={info().items.slice(-10)}>
                              {(item) => {
                                const preview = () => formatSessionItemPreview(item);
                                return (
                                  <div class="inspector-agent-msg">
                                    <span class="inspector-agent-role">{preview().role}</span>
                                    <span class="inspector-agent-msg-text">{preview().text}</span>
                                  </div>
                                );
                              }}
                            </For>
                          </div>
                        </Show>
                      </div>
                    </div>
                  );
                }}
              </Show>
            </section>
          </Match>

          <Match when={props.activeTab === "runtime"}>
            <section class="inspector-section" data-inspector-panel="panels">
              <div class="inspector-section-title">
                <span class="inline-flex items-center gap-2">
                  <Blocks size={15} class="text-primary" />
                  <span>{t("inspector.panelsTitle")}</span>
                </span>
                <Show when={props.panelsSupported && props.onRefreshPanels}>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={t("inspector.refreshPanelsAria")}
                    title={t("inspector.refreshPanelsTitle")}
                    onClick={() => props.onRefreshPanels?.()}
                  >
                    <RefreshCw size={13} />
                  </Button>
                </Show>
              </div>

              <Show when={props.panelsError}>
                {(errMsg) => (
                  <div
                    class="panel-unavailable-inline"
                    data-component="panels-error"
                    role="alert"
                  >
                    <AlertTriangle size={12} class="text-destructive shrink-0" />
                    <span class="font-mono">panels_error</span>
                    <span class="text-muted-foreground truncate">· {errMsg()}</span>
                  </div>
                )}
              </Show>

              <Show when={props.selectedInspectorPanel}>
                {(activePanel) => {
                  const activeProv = createMemo(() =>
                    resolvePanelProvenance(activePanel(), props.webAssets),
                  );
                  return (
                    <div
                      ref={inspectorPanelSlotRef}
                      class="inspector-panel-slot"
                      data-panel-slot="inspector"
                      role="region"
                      aria-label={activePanel().title}
                    >
                      <div class="panel-slot-header">
                        <div class="flex items-center gap-1.5 min-w-0">
                          <PanelIcon icon={activePanel().icon} size={13} />
                          <span class="text-[13px] font-medium text-foreground truncate">
                            {activePanel().title}
                          </span>
                          <ProvenanceBadge provenance={activeProv()} />
                        </div>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={t("inspector.closeInspectorPanelAria")}
                          onClick={() => {
                            const current = activePanel();
                            const launcherKey = `${current.plugin}:${current.panel_id}`;
                            const trig = resolveInspectorTrigger(current);
                            setInspectorTrigger(null);
                            props.onCloseInspectorPanel?.();
                            queueMicrotask(() => {
                              const liveTrig =
                                trig && trig.isConnected
                                  ? trig
                                  : Array.from(
                                      document.querySelectorAll<HTMLElement>("[data-panel-launcher]"),
                                    ).find(
                                      (el) => el.getAttribute("data-panel-launcher") === launcherKey,
                                    );
                              liveTrig?.focus();
                            });
                          }}
                        >
                          <X size={13} />
                        </Button>
                      </div>
                      <PanelHost
                        panel={activePanel()}
                        sessionId={props.session?.session_id}
                        sessionEpoch={props.session?.session_epoch}
                        theme={props.theme ?? null}
                        locale={props.locale}
                        connectionGeneration={props.connectionGeneration ?? 0}
                        triggerElement={resolveInspectorTrigger(activePanel())}
                        openPanel={props.openPanelRpc}
                        callPanel={props.callPanelRpc}
                        closePanel={props.closePanelRpc}
                      />
                    </div>
                  );
                }}
              </Show>

              <Show
                when={(props.panels?.length ?? 0) > 0}
                fallback={
                  <p class="m-0 text-[13px] text-dim-foreground" data-component="panels-empty">
                    {props.panelsSupported
                      ? t("inspector.panelsEmpty")
                      : t("inspector.panelsUnavailable")}
                  </p>
                }
              >
                <div class="inspector-list inspector-panel-list">
                  <For
                    each={(props.panels ?? []).map(
                      (p) => `${p.scope}\u0000${p.plugin}\u0000${p.panel_id}`,
                    )}
                  >
                    {(rowKey) => {
                      const panelMemo = createMemo(() =>
                        (props.panels ?? []).find(
                          (p) => `${p.scope}\u0000${p.plugin}\u0000${p.panel_id}` === rowKey,
                        ),
                      );
                      return (
                        <Show when={panelMemo()}>
                          {(panel) => {
                            const prov = createMemo(() =>
                              resolvePanelProvenance(panel(), props.webAssets),
                            );
                            const provDisplay = createMemo(() =>
                              localizedProvenanceDisplay(prov()),
                            );
                            const reason = createMemo(() => {
                              if (panel().ready) return null;
                              const raw = formatUnavailableReason(panel().unavailable_reason);
                              return {
                                code: raw.code,
                                detail: formatLocalizedUnavailableDetail(raw),
                              };
                            });
                            const isActive = () =>
                              (panel().slot === "main" &&
                                props.activeMainPanel?.plugin === panel().plugin &&
                                props.activeMainPanel?.panel_id === panel().panel_id) ||
                              (panel().slot !== "main" &&
                                props.activeInspectorPanel?.plugin === panel().plugin &&
                                props.activeInspectorPanel?.panel_id === panel().panel_id);
                            const slotSupported = () => isSupportedPanelSlot(panel().slot);
                            return (
                              <div
                                class="inspector-row"
                                data-panel-entry={`${panel().plugin}:${panel().panel_id}`}
                                data-panel-ready={String(panel().ready)}
                                title={provDisplay().summary}
                              >
                                <div class="flex items-center justify-between gap-2">
                                  <span class="inline-flex items-center gap-1.5 min-w-0">
                                    <PanelIcon icon={panel().icon} size={14} />
                                    <span class="text-[13px] font-medium text-foreground truncate">
                                      {panel().title}
                                    </span>
                                    <span class="font-mono text-[11px] text-dim-foreground truncate">
                                      {panel().plugin}/{panel().panel_id}
                                    </span>
                                  </span>
                                  <Show
                                    when={panel().ready && slotSupported()}
                                    fallback={
                                      <span
                                        class="panel-pill panel-pill-warn shrink-0"
                                        data-panel-status={
                                          panel().ready ? "unsupported-slot" : "unavailable"
                                        }
                                      >
                                        {panel().ready
                                          ? t("inspector.unsupportedSlot")
                                          : t("inspector.unavailable")}
                                      </span>
                                    }
                                  >
                                    <Button
                                      size="sm"
                                      variant={isActive() ? "default" : "primary"}
                                      data-action={
                                        isActive() ? "close-panel-entry" : "open-panel-entry"
                                      }
                                      data-panel-launcher={`${panel().plugin}:${panel().panel_id}`}
                                      aria-pressed={isActive()}
                                      onClick={(e) => {
                                        const current = panel();
                                        if (isActive()) {
                                          if (current.slot === "main") {
                                            props.onCloseMainPanel?.();
                                          } else {
                                            setInspectorTrigger(null);
                                            props.onCloseInspectorPanel?.();
                                          }
                                          return;
                                        }
                                        if (current.slot !== "main") {
                                          setInspectorTrigger({
                                            key: `${current.plugin}:${current.panel_id}`,
                                            el: e.currentTarget,
                                          });
                                        }
                                        props.onOpenPanel?.(current, e.currentTarget);
                                      }}
                                    >
                                      {isActive() ? t("inspector.close") : t("inspector.open")}
                                    </Button>
                                  </Show>
                                </div>

                                <PanelMetadataBadges panel={panel()} provenance={prov()} />

                                <Show when={reason()}>
                                  {(r) => (
                                    <div
                                      class="panel-unavailable-inline"
                                      data-panel-unavailable-reason={r().code}
                                    >
                                      <AlertTriangle size={12} class="text-warning shrink-0" />
                                      <span class="font-mono">{r().code}</span>
                                      <span class="text-muted-foreground truncate">
                                        · {r().detail}
                                      </span>
                                    </div>
                                  )}
                                </Show>
                              </div>
                            );
                          }}
                        </Show>
                      );
                    }}
                  </For>
                </div>
              </Show>
            </section>

            <section class="inspector-section" data-inspector-panel="usage">
              <div class="inspector-section-title">
                <span class="inline-flex items-center gap-2">
                  <Gauge size={14} class="text-muted-foreground" />
                  <span>{t("inspector.contextUsageTitle")}</span>
                </span>
                <Show when={contextPct() !== null}>
                  <span class="tool-meta-inline">{contextPct()}%</span>
                </Show>
              </div>
              <Show when={contextPct() !== null}>
                <div class="rate-limit-track" aria-hidden="true">
                  <div
                    class={`rate-limit-fill ${contextPct()! >= 85 ? "danger" : contextPct()! >= 70 ? "warn" : ""}`}
                    style={{ width: `${contextPct()}%` }}
                  />
                </div>
              </Show>
              <div class="inspector-list">
                <div class="inspector-kv-row">
                  <span class="inspector-kv-key">{t("inspector.contextLabel")}</span>
                  <span class="inspector-kv-val">
                    {formatCompactNum(props.usage?.context_tokens ?? 0)}
                    {props.model?.context_window ? ` / ${formatCompactNum(props.model.context_window)}` : ""}
                  </span>
                </div>
                <Show when={props.usage?.totals}>
                  {(totals) => (
                    <>
                      <div class="inspector-kv-row">
                        <span class="inspector-kv-key">{t("inspector.inputOutput")}</span>
                        <span class="inspector-kv-val">
                          {formatCompactNum(totals().input ?? 0)} / {formatCompactNum(totals().output ?? 0)}
                        </span>
                      </div>
                      <div class="inspector-kv-row">
                        <span class="inspector-kv-key">{t("inspector.cacheReadWrite")}</span>
                        <span class="inspector-kv-val">
                          {formatCompactNum(totals().cache_read ?? 0)} / {formatCompactNum(totals().cache_write ?? 0)}
                        </span>
                      </div>
                      <Show when={(totals().cost ?? 0) > 0 || (totals().requests ?? 0) > 0}>
                        <div class="inspector-kv-row">
                          <span class="inspector-kv-key">{t("inspector.requestsCost")}</span>
                          <span class="inspector-kv-val">
                            {totals().requests ?? 0}
                            {(totals().cost ?? 0) > 0 ? ` · $${totals().cost!.toFixed(4)}` : ""}
                          </span>
                        </div>
                      </Show>
                    </>
                  )}
                </Show>
              </div>
            </section>

            <section class="inspector-section" data-inspector-panel="rate-limits">
              <div class="inspector-section-title">
                <span class="inline-flex items-center gap-2">
                  <Activity size={14} class="text-muted-foreground" />
                  <span>{t("inspector.rateLimitsTitle")}</span>
                </span>
              </div>
              <Show
                when={rateLimitEntries().length > 0}
                fallback={
                  <p class="m-0 text-[13px] text-dim-foreground">
                    {t("inspector.rateLimitsEmpty")}
                  </p>
                }
              >
                <div class="inspector-list">
                  <For each={rateLimitEntries()}>
                    {([key, rl]) => {
                      const primaryPct = () =>
                        rl.primary ? Math.min(100, Math.max(0, Math.round(rl.primary.used_percent))) : null;
                      const secondaryPct = () =>
                        rl.secondary ? Math.min(100, Math.max(0, Math.round(rl.secondary.used_percent))) : null;
                      const primaryReset = () =>
                        formatResetCountdown(rl.primary?.reset_at_ms);
                      const secondaryReset = () =>
                        formatResetCountdown(rl.secondary?.reset_at_ms);
                      return (
                        <div class="inspector-row">
                          <div class="flex items-center justify-between gap-2">
                            <span class="font-medium text-[13px] text-foreground">
                              {rl.limit_name || key}
                            </span>
                            <Show when={rl.credits}>
                              <span class="tool-meta-inline">{rl.credits}</span>
                            </Show>
                          </div>
                          <Show when={rl.reached}>
                            <div class="text-[13px] text-destructive">{rl.reached}</div>
                          </Show>
                          <Show when={primaryPct() !== null}>
                            <div class="flex flex-col gap-1">
                              <div class="flex items-center justify-between text-[13px] text-muted-foreground tabular-nums">
                                <span>
                                  {rl.primary?.window_minutes
                                    ? formatLocalizedWindowLabel(rl.primary.window_minutes)
                                    : t("inspector.primaryWindow")}
                                  {primaryReset() ? ` · ${primaryReset()}` : ""}
                                </span>
                                <span class="font-mono">{primaryPct()}%</span>
                              </div>
                              <div class="rate-limit-track">
                                <div
                                  class={`rate-limit-fill ${primaryPct()! >= 90 ? "danger" : primaryPct()! >= 75 ? "warn" : ""}`}
                                  style={{ width: `${primaryPct()}%` }}
                                />
                              </div>
                            </div>
                          </Show>
                          <Show when={secondaryPct() !== null}>
                            <div class="flex flex-col gap-1">
                              <div class="flex items-center justify-between text-[13px] text-muted-foreground tabular-nums">
                                <span>
                                  {rl.secondary?.window_minutes
                                    ? formatLocalizedWindowLabel(rl.secondary.window_minutes)
                                    : t("inspector.secondaryWindow")}
                                  {secondaryReset() ? ` · ${secondaryReset()}` : ""}
                                </span>
                                <span class="font-mono">{secondaryPct()}%</span>
                              </div>
                              <div class="rate-limit-track">
                                <div
                                  class={`rate-limit-fill ${secondaryPct()! >= 90 ? "danger" : secondaryPct()! >= 75 ? "warn" : ""}`}
                                  style={{ width: `${secondaryPct()}%` }}
                                />
                              </div>
                            </div>
                          </Show>
                        </div>
                      );
                    }}
                  </For>
                </div>
              </Show>
            </section>

            <section class="inspector-section" data-inspector-panel="provenance">
              <div class="inspector-section-title">
                <span class="inline-flex items-center gap-2">
                  <GitCommitHorizontal size={14} class="text-muted-foreground" />
                  <span>{t("inspector.provenanceTitle")}</span>
                </span>
              </div>
              <div class="inspector-list">
                <div class="inspector-kv-row">
                  <span class="inspector-kv-key">{t("inspector.modelLabel")}</span>
                  <span class="inspector-kv-val" title={props.model?.ref}>
                    {props.model?.ref ?? t("inspector.none")}
                    <span class="text-dim-foreground">
                      {" "}· {props.modelScope === "session" ? t("inspector.scopeSession") : t("inspector.scopeGlobal")}
                    </span>
                  </span>
                </div>
                <Show when={props.effort}>
                  <div class="inspector-kv-row">
                    <span class="inspector-kv-key">{t("inspector.effortLabel")}</span>
                    <span class="inspector-kv-val">
                      {props.effort}
                      <span class="text-dim-foreground">
                        {" "}· {props.effortScope === "session" ? t("inspector.scopeSession") : t("inspector.scopeGlobal")}
                      </span>
                    </span>
                  </div>
                </Show>
                <div class="inspector-kv-row">
                  <span class="inspector-kv-key">{t("inspector.permissionLabel")}</span>
                  <span class="inspector-kv-val">
                    {props.permission.label || props.permission.preset}
                    {props.permission.partial ? t("inspector.partialSuffix") : ""}
                  </span>
                </div>
                <div class="inspector-kv-row">
                  <span class="inspector-kv-key">{t("inspector.uiLeaseLabel")}</span>
                  <span class="inspector-kv-val">
                    {props.uiResponder ? t("inspector.leaseInteractive") : t("inspector.leaseReadonly")}
                  </span>
                </div>
                <Show when={props.serverInfo}>
                  {(srv) => (
                    <>
                      <div class="inspector-kv-row">
                        <span class="inspector-kv-key">{t("inspector.hostLabel")}</span>
                        <span class="inspector-kv-val">
                          {srv().name} {srv().version}
                          {props.protocolVersion ? ` (RPC ${props.protocolVersion})` : ""}
                        </span>
                      </div>
                      <Show when={srv().branch || srv().commit}>
                        <div class="inspector-kv-row">
                          <span class="inspector-kv-key">{t("inspector.buildLabel")}</span>
                          <span class="inspector-kv-val">
                            {[srv().branch, srv().commit?.slice(0, 9), srv().dirty ? t("inspector.dirtyFlag") : undefined]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        </div>
                      </Show>
                      <Show when={srv().locked_commit}>
                        <div class="inspector-kv-row">
                          <span class="inspector-kv-key">{t("inspector.lockedCommit")}</span>
                          <span class="inspector-kv-val">{srv().locked_commit!.slice(0, 9)}</span>
                        </div>
                      </Show>
                      <Show when={srv().dist_digest}>
                        <div class="inspector-kv-row">
                          <span class="inspector-kv-key">{t("inspector.assetDigest")}</span>
                          <span class="inspector-kv-val" title={srv().dist_digest ?? undefined}>
                            {srv().dist_digest!.slice(0, 14)}
                          </span>
                        </div>
                      </Show>
                      <Show when={srv().local !== undefined}>
                        <div class="inspector-kv-row">
                          <span class="inspector-kv-key">{t("inspector.sourceMode")}</span>
                          <span class="inspector-kv-val">
                            {srv().local ? t("inspector.sourceLocal") : t("inspector.sourceBundled")}
                          </span>
                        </div>
                      </Show>
                    </>
                  )}
                </Show>
                <Show when={props.session}>
                  {(sess) => (
                    <>
                      <div class="inspector-kv-row">
                        <span class="inspector-kv-key">{t("inspector.sessionLabel")}</span>
                        <span class="inspector-kv-val" title={sess().session_id}>
                          {sess().session_id.slice(0, 14)}
                        </span>
                      </div>
                      <div class="inspector-kv-row">
                        <span class="inspector-kv-key">{t("inspector.workspaceLabel")}</span>
                        <span class="inspector-kv-val" title={sess().cwd}>
                          {sess().cwd}
                        </span>
                      </div>
                    </>
                  )}
                </Show>
              </div>
            </section>

            <Show when={(props.webAssets?.length ?? 0) > 0}>
              <section class="inspector-section" data-inspector-panel="web-assets">
                <div class="inspector-section-title">
                  <span class="inline-flex items-center gap-2">
                    <ShieldCheck size={15} class="text-primary" />
                    <span>{t("inspector.webAssetsTitle")}</span>
                  </span>
                  <span class="tool-meta-inline">{props.webAssets!.length}</span>
                </div>
                <div class="inspector-list">
                  <For each={props.webAssets ?? []}>
                    {(asset) => {
                      const prov = createMemo(() => formatProvenanceDisplay(asset));
                      const provDisplay = createMemo(() => localizedProvenanceDisplay(prov()));
                      return (
                        <div class="inspector-row" data-web-asset={asset.asset_id}>
                          <div class="flex items-center justify-between gap-2">
                            <span class="font-mono text-[12px] text-foreground truncate">
                              {asset.plugin || asset.asset_id}
                              <span class="text-dim-foreground"> · {asset.prefix}</span>
                            </span>
                            <ProvenanceBadge provenance={prov()} />
                          </div>
                          <div class="text-[11px] font-mono text-dim-foreground truncate" title={provDisplay().summary}>
                            {provDisplay().summary}
                          </div>
                          <Show when={asset.dist_digest}>
                            <div
                              class="text-[11px] font-mono text-dim-foreground truncate"
                              title={asset.dist_digest}
                            >
                              {t("inspector.digestPrefix", { digest: shortDigest(asset.dist_digest!) })}
                            </div>
                          </Show>
                        </div>
                      );
                    }}
                  </For>
                </div>
              </section>
            </Show>
          </Match>
        </Switch>
      </div>
    </aside>
  );
}
