import type { JSX } from "solid-js";
import { countDiffLines, splitMultiFileDiff } from "../lib/utils";
import type { TimelineEntry, ToolCallView } from "../state/timeline";
import type { DiffViewProps } from "./DiffView";
import {
  AskUserQuestionView,
  CodemodeToolView,
  FileToolView,
  GoalToolView,
  MermaidToolView,
  parseToolDetailsRecord,
  PeersToolView,
  PlanToolView,
  ScheduleToolView,
  SessionSearchToolView,
  SpillToolView,
  SubagentToolView,
  TerminalToolView,
  TodoToolView,
  WebToolView,
  WorktreeToolView,
} from "./tools/ToolRenderers";

export { parseToolDetailsRecord };

export interface ToolPresenter {
  summarize: (tool: ToolCallView) => string;
  extractDiff?: (tool: ToolCallView) => DiffViewProps | null;
  renderBody?: (tool: ToolCallView) => JSX.Element | null;
}

function getPath(tool: ToolCallView): string | undefined {
  const d = tool.details;
  const args = tool.arguments;
  if (d && typeof d.path === "string") return d.path;
  if (args && typeof args.path === "string") return args.path;
  return undefined;
}

function extractStoredDiff(tool: ToolCallView): DiffViewProps | null {
  const d = tool.details;
  const path = getPath(tool);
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
  return null;
}

function extractEditDiff(tool: ToolCallView): DiffViewProps | null {
  const stored = extractStoredDiff(tool);
  if (stored) return stored;
  const args = tool.arguments;
  if (args) {
    const oldText = args.old_string;
    const newText = args.new_string;
    if (typeof oldText === "string" && typeof newText === "string") {
      return { oldText, newText, path: getPath(tool) };
    }
  }
  return null;
}

function extractWriteDiff(tool: ToolCallView): DiffViewProps | null {
  const stored = extractStoredDiff(tool);
  if (stored) return stored;
  const content = tool.arguments?.content;
  if (typeof content === "string") {
    return { oldText: "", newText: content, path: getPath(tool) };
  }
  return null;
}

function extractApplyPatchDiff(tool: ToolCallView): DiffViewProps | null {
  const stored = extractStoredDiff(tool);
  if (stored) return stored;
  const input = tool.arguments?.input;
  if (typeof input === "string" && input) {
    return { unified: input, path: "apply_patch" };
  }
  return null;
}

const DEFAULT_PRESENTER: ToolPresenter = {
  summarize: (tool) => {
    const path = getPath(tool);
    return path ? `${tool.name}(${path})` : tool.name;
  },
  extractDiff: extractStoredDiff,
};

const TERMINAL_PRESENTER: ToolPresenter = {
  summarize: (tool) => {
    const cmd =
      typeof tool.arguments?.command === "string"
        ? tool.arguments.command.split("\n")[0]
        : typeof tool.arguments?.text === "string"
          ? tool.arguments.text.split("\n")[0]
          : typeof tool.arguments?.name === "string"
            ? tool.arguments.name
            : typeof tool.arguments?.session_id === "string"
              ? tool.arguments.session_id.slice(0, 12)
              : undefined;
    const label = tool.name === "bash" ? "Bash" : tool.name === "powershell" ? "PowerShell" : tool.name;
    return cmd ? `${label}(${cmd})` : label;
  },
  renderBody: (tool) => <TerminalToolView tool={tool} />,
};

const GOAL_PRESENTER: ToolPresenter = {
  summarize: (tool) => {
    const obj = typeof tool.arguments?.objective === "string" ? tool.arguments.objective : undefined;
    return obj ? `${tool.name}(${obj})` : tool.name;
  },
  renderBody: (tool) => <GoalToolView tool={tool} />,
};

const SUBAGENT_PRESENTER: ToolPresenter = {
  summarize: (tool) => {
    const t =
      typeof tool.arguments?.type === "string"
        ? tool.arguments.type
        : typeof tool.arguments?.subagent_id === "string"
          ? tool.arguments.subagent_id.slice(0, 10)
          : undefined;
    return t ? `${tool.name}(${t})` : tool.name;
  },
  renderBody: (tool) => <SubagentToolView tool={tool} />,
};

const SESSION_SEARCH_PRESENTER: ToolPresenter = {
  summarize: (tool) => {
    const q =
      typeof tool.arguments?.query === "string"
        ? tool.arguments.query
        : typeof tool.arguments?.title_query === "string"
          ? tool.arguments.title_query
          : typeof tool.arguments?.seq === "number"
            ? `seq ${tool.arguments.seq}`
            : undefined;
    return q ? `${tool.name}(${q})` : tool.name;
  },
  renderBody: (tool) => <SessionSearchToolView tool={tool} />,
};

const WORKTREE_PRESENTER: ToolPresenter = {
  summarize: (tool) => {
    const action = typeof tool.arguments?.action === "string" ? tool.arguments.action : undefined;
    return action ? `${tool.name}(${action})` : tool.name;
  },
  renderBody: (tool) => <WorktreeToolView tool={tool} />,
};

const SCHEDULE_PRESENTER: ToolPresenter = {
  summarize: (tool) => {
    const t =
      typeof tool.arguments?.title === "string"
        ? tool.arguments.title
        : typeof tool.arguments?.id === "string"
          ? tool.arguments.id.slice(0, 10)
          : undefined;
    return t ? `${tool.name}(${t})` : tool.name;
  },
  renderBody: (tool) => <ScheduleToolView tool={tool} />,
};

const PEERS_PRESENTER: ToolPresenter = {
  summarize: (tool) => {
    const target = typeof tool.arguments?.target === "string" ? tool.arguments.target : undefined;
    return target ? `${tool.name}(${target})` : tool.name;
  },
  renderBody: (tool) => <PeersToolView tool={tool} />,
};

const TOOL_PRESENTERS: Record<string, ToolPresenter> = {
  read: {
    summarize: (tool) => (getPath(tool) ? `Read(${getPath(tool)})` : "Read"),
    renderBody: (tool) => <FileToolView tool={tool} />,
  },
  write: {
    summarize: (tool) => (getPath(tool) ? `Write(${getPath(tool)})` : "Write"),
    extractDiff: extractWriteDiff,
    renderBody: (tool) => <FileToolView tool={tool} diff={extractStoredDiff(tool)} />,
  },
  edit: {
    summarize: (tool) => (getPath(tool) ? `Edit(${getPath(tool)})` : "Edit"),
    extractDiff: extractEditDiff,
    renderBody: (tool) => {
      return <FileToolView tool={tool} diff={extractEditDiff(tool)} />;
    },
  },
  apply_patch: {
    summarize: () => "ApplyPatch",
    extractDiff: extractApplyPatchDiff,
    renderBody: (tool) => {
      return <FileToolView tool={tool} diff={extractApplyPatchDiff(tool)} />;
    },
  },
  bash: TERMINAL_PRESENTER,
  powershell: TERMINAL_PRESENTER,
  terminal_open: TERMINAL_PRESENTER,
  terminal_send: TERMINAL_PRESENTER,
  terminal_read: TERMINAL_PRESENTER,
  terminal_list: TERMINAL_PRESENTER,
  terminal_signal: TERMINAL_PRESENTER,
  terminal_close: TERMINAL_PRESENTER,
  job_output: TERMINAL_PRESENTER,
  job_list: TERMINAL_PRESENTER,
  job_write: TERMINAL_PRESENTER,
  job_kill: TERMINAL_PRESENTER,
  grep: {
    summarize: (tool) => {
      const p = typeof tool.arguments?.pattern === "string" ? tool.arguments.pattern : undefined;
      return p ? `Grep(${p})` : "Grep";
    },
  },
  glob: {
    summarize: (tool) => {
      const p = typeof tool.arguments?.pattern === "string" ? tool.arguments.pattern : undefined;
      return p ? `Glob(${p})` : "Glob";
    },
  },
  ls: {
    summarize: (tool) => (getPath(tool) ? `List(${getPath(tool)})` : "List"),
  },
  todo_write: {
    summarize: (tool) => {
      const n = Array.isArray(tool.arguments?.todos) ? tool.arguments.todos.length : 0;
      return `Todo(${n} ${n === 1 ? "item" : "items"})`;
    },
    renderBody: (tool) => <TodoToolView tool={tool} />,
  },
  exit_plan_mode: {
    summarize: () => "Plan review",
    renderBody: (tool) => <PlanToolView tool={tool} />,
  },
  get_goal: GOAL_PRESENTER,
  create_goal: GOAL_PRESENTER,
  update_goal: GOAL_PRESENTER,
  ask_user_question: {
    summarize: (tool) => {
      const n = Array.isArray(tool.arguments?.questions) ? tool.arguments.questions.length : 0;
      return n > 0 ? `AskUserQuestion(${n})` : "AskUserQuestion";
    },
    renderBody: (tool) => <AskUserQuestionView tool={tool} />,
  },
  mermaid: {
    summarize: () => "Mermaid diagram",
    renderBody: (tool) => <MermaidToolView tool={tool} />,
  },
  codemode: {
    summarize: () => "Codemode (Lua)",
    renderBody: (tool) => <CodemodeToolView tool={tool} />,
  },
  codemode_wait: {
    summarize: (tool) =>
      typeof tool.arguments?.cell_id === "string"
        ? `codemode_wait(${tool.arguments.cell_id})`
        : "codemode_wait",
    renderBody: (tool) => <CodemodeToolView tool={tool} />,
  },
  subagent: SUBAGENT_PRESENTER,
  subagent_wait: SUBAGENT_PRESENTER,
  subagent_steer: SUBAGENT_PRESENTER,
  subagent_cancel: SUBAGENT_PRESENTER,
  subagent_list: SUBAGENT_PRESENTER,
  web_search: {
    summarize: (tool) => {
      const q = Array.isArray(tool.arguments?.queries) ? tool.arguments.queries[0] : undefined;
      return typeof q === "string" ? `WebSearch(${q})` : "WebSearch";
    },
    renderBody: (tool) => <WebToolView tool={tool} />,
  },
  web_fetch: {
    summarize: (tool) =>
      typeof tool.arguments?.url === "string" ? `WebFetch(${tool.arguments.url})` : "WebFetch",
    renderBody: (tool) => <WebToolView tool={tool} />,
  },
  session_search: SESSION_SEARCH_PRESENTER,
  session_event_search: SESSION_SEARCH_PRESENTER,
  session_trace: SESSION_SEARCH_PRESENTER,
  session_event_trace: SESSION_SEARCH_PRESENTER,
  session_event_read: SESSION_SEARCH_PRESENTER,
  worktree_inspect: WORKTREE_PRESENTER,
  worktree_manage: WORKTREE_PRESENTER,
  peer_list: PEERS_PRESENTER,
  peer_send: PEERS_PRESENTER,
  peer_status: PEERS_PRESENTER,
  schedule_create: SCHEDULE_PRESENTER,
  schedule_list: SCHEDULE_PRESENTER,
  schedule_view: SCHEDULE_PRESENTER,
  schedule_edit: SCHEDULE_PRESENTER,
  schedule_set_next_delay: SCHEDULE_PRESENTER,
  read_spill: {
    summarize: (tool) =>
      typeof tool.arguments?.handle === "string"
        ? `read_spill(${tool.arguments.handle})`
        : "read_spill",
    renderBody: (tool) => <SpillToolView tool={tool} />,
  },
};

export function resolveToolPresenter(name: string): ToolPresenter {
  return TOOL_PRESENTERS[name] ?? DEFAULT_PRESENTER;
}

export interface AggregatedFileChange {
  path: string;
  ops: number;
  lastTool: string;
  adds: number;
  dels: number;
  diffs: DiffViewProps[];
}

export interface DiffStatTotals {
  adds: number;
  dels: number;
}

interface ToolDiffContribution {
  path: string;
  lastTool: string;
  adds: number;
  dels: number;
  diff: DiffViewProps;
}

const EMPTY_CONTRIBUTIONS: readonly ToolDiffContribution[] = [];
const EMPTY_AGGREGATED: readonly AggregatedFileChange[] = [];
const toolDiffCache = new WeakMap<ToolCallView, readonly ToolDiffContribution[]>();
const entryChangesCache = new WeakMap<TimelineEntry, readonly AggregatedFileChange[]>();

function getToolDiffContributions(tool: ToolCallView): readonly ToolDiffContribution[] {
  if (tool.status !== "completed" || tool.isError) return EMPTY_CONTRIBUTIONS;
  const cached = toolDiffCache.get(tool);
  if (cached) return cached;

  const presenter = resolveToolPresenter(tool.name);
  const diff = presenter.extractDiff?.(tool) ?? null;
  if (!diff) {
    toolDiffCache.set(tool, EMPTY_CONTRIBUTIONS);
    return EMPTY_CONTRIBUTIONS;
  }

  const details = parseToolDetailsRecord(tool);
  const argPath =
    (typeof details?.path === "string" ? details.path : undefined) ??
    (typeof tool.arguments?.path === "string" ? tool.arguments.path : undefined);

  const contributions: ToolDiffContribution[] = [];
  if (diff.unified && (tool.name === "apply_patch" || diff.path === "apply_patch" || !argPath)) {
    const split = splitMultiFileDiff(diff.unified, argPath ?? "workspace patch");
    for (const chunk of split) {
      const chunkDiff: DiffViewProps = { path: chunk.path, unified: chunk.unified };
      const st = countDiffLines(chunkDiff);
      contributions.push({
        path: chunk.path,
        lastTool: tool.name,
        adds: st.adds,
        dels: st.dels,
        diff: chunkDiff,
      });
    }
  } else {
    const path = diff.path ?? argPath ?? "workspace patch";
    const resolvedDiff: DiffViewProps = { ...diff, path };
    const st = countDiffLines(resolvedDiff);
    contributions.push({
      path,
      lastTool: tool.name,
      adds: st.adds,
      dels: st.dels,
      diff: resolvedDiff,
    });
  }

  toolDiffCache.set(tool, contributions);
  return contributions;
}

export function collectTimelineToolCalls(entries: TimelineEntry[]): ToolCallView[] {
  const out: ToolCallView[] = [];
  for (const entry of entries) {
    if (entry.kind === "tool_call") {
      out.push(entry.tool);
    } else if (entry.kind === "assistant") {
      for (const blk of entry.blocks) {
        if (blk.type === "tool_call") out.push(blk);
      }
    }
  }
  return out;
}

function mergeContributionsInto(
  byPath: Map<string, AggregatedFileChange>,
  contributions: readonly ToolDiffContribution[],
): void {
  for (const c of contributions) {
    const existing = byPath.get(c.path) ?? {
      path: c.path,
      ops: 0,
      lastTool: c.lastTool,
      adds: 0,
      dels: 0,
      diffs: [],
    };
    existing.ops += 1;
    existing.lastTool = c.lastTool;
    existing.adds += c.adds;
    existing.dels += c.dels;
    existing.diffs.push(c.diff);
    byPath.set(c.path, existing);
  }
}

/** Aggregate per-file diff statistics across completed tool calls, deduplicated by path. */
export function aggregateFileChangesFromTools(tools: Iterable<ToolCallView>): AggregatedFileChange[] {
  const byPath = new Map<string, AggregatedFileChange>();
  for (const tool of tools) {
    mergeContributionsInto(byPath, getToolDiffContributions(tool));
  }
  return Array.from(byPath.values());
}

/** Cached per-entry file diff aggregation; safe across immutable streaming entry updates. */
export function aggregateEntryFileChanges(entry: TimelineEntry): readonly AggregatedFileChange[] {
  const cached = entryChangesCache.get(entry);
  if (cached) return cached;

  let result: readonly AggregatedFileChange[] = EMPTY_AGGREGATED;
  if (entry.kind === "tool_call") {
    const changes = aggregateFileChangesFromTools([entry.tool]);
    if (changes.length > 0) result = changes;
  } else if (entry.kind === "assistant") {
    const byPath = new Map<string, AggregatedFileChange>();
    for (const blk of entry.blocks) {
      if (blk.type === "tool_call") {
        mergeContributionsInto(byPath, getToolDiffContributions(blk));
      }
    }
    if (byPath.size > 0) result = Array.from(byPath.values());
  }

  // Only cache entry-level summary when all tool calls on the entry are settled (not pending/running).
  const hasRunningTool =
    (entry.kind === "tool_call" &&
      (entry.tool.status === "running" || entry.tool.status === "pending")) ||
    (entry.kind === "assistant" &&
      entry.blocks.some(
        (b) => b.type === "tool_call" && (b.status === "running" || b.status === "pending"),
      ));
  if (!hasRunningTool) {
    entryChangesCache.set(entry, result);
  }
  return result;
}

/** Return true if two DiffViewProps describe the exact same rendered diff. */
function diffPropsEqual(a: DiffViewProps, b: DiffViewProps): boolean {
  return (
    a === b ||
    (a.path === b.path &&
      a.unified === b.unified &&
      a.oldText === b.oldText &&
      a.newText === b.newText &&
      a.hideHeader === b.hideHeader &&
      a.onFullDiffViewed === b.onFullDiffViewed)
  );
}

function reconcileDiffArray(
  prev: DiffViewProps[],
  next: DiffViewProps[],
): DiffViewProps[] {
  if (prev === next) return prev;
  if (prev.length === next.length && prev.every((d, i) => diffPropsEqual(d, next[i]!))) {
    return prev;
  }
  return next.map((d, i) => (i < prev.length && diffPropsEqual(prev[i]!, d) ? prev[i]! : d));
}

/**
 * Reconcile ordered file-change summaries against the previous snapshot, preserving
 * array and per-file/per-diff object identity whenever ordered contents are unchanged.
 */
export function reconcileAggregatedFileChanges(
  prev: readonly AggregatedFileChange[],
  next: AggregatedFileChange[],
): AggregatedFileChange[] {
  if (prev.length === 0 && next.length === 0) {
    return prev as AggregatedFileChange[];
  }
  const prevByPath = new Map<string, AggregatedFileChange>();
  for (const item of prev) {
    prevByPath.set(item.path, item);
  }
  let allSame = prev.length === next.length;
  const reconciled: AggregatedFileChange[] = next.map((item, idx) => {
    const old = prevByPath.get(item.path);
    if (old) {
      const diffs = reconcileDiffArray(old.diffs, item.diffs);
      if (
        old.ops === item.ops &&
        old.lastTool === item.lastTool &&
        old.adds === item.adds &&
        old.dels === item.dels &&
        diffs === old.diffs
      ) {
        if (allSame && prev[idx] !== old) allSame = false;
        return old;
      }
      allSame = false;
      return { ...item, diffs };
    }
    allSame = false;
    return item;
  });
  return allSame ? (prev as AggregatedFileChange[]) : reconciled;
}

/** Cached timeline-wide file diff aggregation reusing per-entry and per-tool caches. */
export function aggregateTimelineFileChanges(
  entries: readonly TimelineEntry[],
): AggregatedFileChange[] {
  const byPath = new Map<string, AggregatedFileChange>();
  for (const entry of entries) {
    const changes = aggregateEntryFileChanges(entry);
    for (const c of changes) {
      const existing = byPath.get(c.path);
      if (!existing) {
        byPath.set(c.path, {
          path: c.path,
          ops: c.ops,
          lastTool: c.lastTool,
          adds: c.adds,
          dels: c.dels,
          diffs: c.diffs.slice(),
        });
      } else {
        existing.ops += c.ops;
        existing.lastTool = c.lastTool;
        existing.adds += c.adds;
        existing.dels += c.dels;
        for (const d of c.diffs) existing.diffs.push(d);
      }
    }
  }
  return Array.from(byPath.values());
}

export function summarizeFileChangeTotals(
  changes: Iterable<Pick<AggregatedFileChange, "adds" | "dels">>,
): DiffStatTotals {
  let adds = 0;
  let dels = 0;
  for (const item of changes) {
    adds += item.adds;
    dels += item.dels;
  }
  return { adds, dels };
}
