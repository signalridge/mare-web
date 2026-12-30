import type { Component } from "solid-js";
import { t, tCount } from "../i18n";
import {
  applyUnifiedPatch,
  countDiffLines,
  formatWorkspaceRelativePath,
  getDiffLineTexts,
  reverseUnifiedPatch,
  splitMultiFileDiff,
} from "../lib/utils";
import type { TimelineEntry, ToolCallView } from "../state/timeline";
import type { DiffViewProps } from "./DiffView";
import {
  AskUserQuestionView,
  CodemodeToolView,
  FileToolView,
  getRichToolHighlightTexts,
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

export interface ToolBodyProps {
  tool: ToolCallView;
  diff?: DiffViewProps | null;
  workspaceCwd?: string;
}

export interface ToolPresenter {
  summarize: (tool: ToolCallView, workspaceCwd?: string) => string;
  extractDiff?: (tool: ToolCallView) => DiffViewProps | null;
  extractBodyDiff?: (tool: ToolCallView) => DiffViewProps | null;
  bodyComponent?: Component<ToolBodyProps>;
}

export function getToolPath(tool: ToolCallView): string | undefined {
  const d = tool.details;
  const args = tool.arguments;
  if (d && typeof d.path === "string") return d.path;
  if (args && typeof args.path === "string") return args.path;
  return undefined;
}

function displayToolPath(tool: ToolCallView, workspaceCwd?: string): string | undefined {
  const p = getToolPath(tool);
  return p ? formatWorkspaceRelativePath(p, workspaceCwd) : undefined;
}

function extractStoredDiff(tool: ToolCallView): DiffViewProps | null {
  const d = tool.details;
  const path = getToolPath(tool);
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
      return { oldText, newText, path: getToolPath(tool) };
    }
  }
  return null;
}

function extractWriteDiff(tool: ToolCallView): DiffViewProps | null {
  const stored = extractStoredDiff(tool);
  if (stored) return stored;
  const content = tool.arguments?.content;
  if (typeof content === "string") {
    const details = parseToolDetailsRecord(tool);
    if (details?.replaced === true && details?.diff === "") {
      return { oldText: content, newText: content, path: getToolPath(tool) };
    }
    return { oldText: "", newText: content, path: getToolPath(tool) };
  }
  return null;
}

interface ApplyPatchCompletedChange {
  path: string;
  kind?: string;
  diff?: string;
  moved: boolean;
}

/**
 * Extract completed file changes from Core `apply_patch` `details.changes` / `details.outcomes`.
 * Returns `null` when `details.changes` is absent (pending/streaming preview or legacy diff).
 */
function extractCompletedApplyPatchChanges(
  tool: ToolCallView,
): ApplyPatchCompletedChange[] | null {
  const details = parseToolDetailsRecord(tool);
  if (!details || !Array.isArray(details.changes)) return null;
  const outcomes = Array.isArray(details.outcomes) ? details.outcomes : undefined;
  const defaultCompleted =
    !tool.isError &&
    tool.status !== "error" &&
    tool.status !== "denied" &&
    tool.status !== "cancelled";
  const completed: ApplyPatchCompletedChange[] = [];
  for (let i = 0; i < details.changes.length; i += 1) {
    const rawChange = details.changes[i];
    if (!rawChange || typeof rawChange !== "object" || Array.isArray(rawChange)) continue;
    const ch = rawChange as Record<string, unknown>;
    const rawOutcome = outcomes?.[i];
    const outcome =
      rawOutcome && typeof rawOutcome === "object" && !Array.isArray(rawOutcome)
        ? (rawOutcome as Record<string, unknown>)
        : undefined;
    const outcomeStatus = typeof outcome?.status === "string" ? outcome.status : undefined;
    const isCompleted =
      outcomeStatus !== undefined ? outcomeStatus === "completed" : defaultCompleted;
    if (!isCompleted) continue;
    const moveTo = typeof ch.move_to === "string" && ch.move_to ? ch.move_to : undefined;
    const rawPath = typeof ch.path === "string" && ch.path ? ch.path : undefined;
    const outcomePath =
      typeof outcome?.path === "string" && outcome.path ? outcome.path : undefined;
    const path = moveTo ?? rawPath ?? outcomePath;
    if (!path) continue;
    const kind =
      typeof ch.kind === "string"
        ? ch.kind
        : typeof outcome?.kind === "string"
          ? outcome.kind
          : undefined;
    const diff = typeof ch.diff === "string" && ch.diff ? ch.diff : undefined;
    completed.push({ path, kind, diff, moved: Boolean(moveTo) });
  }
  return completed;
}

function formatApplyPatchChangeSection(ch: ApplyPatchCompletedChange): string {
  const header =
    ch.kind === "add"
      ? `*** Add File: ${ch.path}`
      : ch.kind === "delete"
        ? `*** Delete File: ${ch.path}`
        : `*** Update File: ${ch.path}`;
  return ch.diff ? `${header}\n${ch.diff.replace(/\n$/, "")}` : header;
}

function extractApplyPatchDiff(tool: ToolCallView): DiffViewProps | null {
  const completedChanges = extractCompletedApplyPatchChanges(tool);
  if (completedChanges !== null) {
    if (completedChanges.length === 0) return null;
    if (completedChanges.length === 1) {
      const ch = completedChanges[0]!;
      if (ch.diff) return { unified: ch.diff, path: ch.path };
      if (ch.kind === "delete") return { unified: `*** Delete File: ${ch.path}`, path: ch.path };
      if (ch.moved) return { unified: `*** Move to: ${ch.path}`, path: ch.path };
      return null;
    }
    return {
      unified: completedChanges.map(formatApplyPatchChangeSection).join("\n"),
      path: "apply_patch",
    };
  }
  const stored = extractStoredDiff(tool);
  if (stored) return stored;
  const input = tool.arguments?.input;
  if (typeof input === "string" && input) {
    return { unified: input, path: "apply_patch" };
  }
  return null;
}

const DEFAULT_PRESENTER: ToolPresenter = {
  summarize: (tool, workspaceCwd) => {
    const path = displayToolPath(tool, workspaceCwd);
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
  bodyComponent: TerminalToolView,
};

const GOAL_PRESENTER: ToolPresenter = {
  summarize: (tool) => {
    const obj = typeof tool.arguments?.objective === "string" ? tool.arguments.objective : undefined;
    return obj ? `${tool.name}(${obj})` : tool.name;
  },
  bodyComponent: GoalToolView,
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
  bodyComponent: SubagentToolView,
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
  bodyComponent: SessionSearchToolView,
};

const WORKTREE_PRESENTER: ToolPresenter = {
  summarize: (tool) => {
    const action = typeof tool.arguments?.action === "string" ? tool.arguments.action : undefined;
    return action ? `${tool.name}(${action})` : tool.name;
  },
  bodyComponent: WorktreeToolView,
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
  bodyComponent: ScheduleToolView,
};

const PEERS_PRESENTER: ToolPresenter = {
  summarize: (tool) => {
    const target = typeof tool.arguments?.target === "string" ? tool.arguments.target : undefined;
    return target ? `${tool.name}(${target})` : tool.name;
  },
  bodyComponent: PeersToolView,
};

const TOOL_PRESENTERS: Record<string, ToolPresenter> = {
  read: {
    summarize: (tool, workspaceCwd) => {
      const p = displayToolPath(tool, workspaceCwd);
      return p ? `Read(${p})` : "Read";
    },
    bodyComponent: FileToolView,
  },
  write: {
    summarize: (tool, workspaceCwd) => {
      const p = displayToolPath(tool, workspaceCwd);
      return p ? `Write(${p})` : "Write";
    },
    extractDiff: extractWriteDiff,
    extractBodyDiff: extractStoredDiff,
    bodyComponent: FileToolView,
  },
  edit: {
    summarize: (tool, workspaceCwd) => {
      const p = displayToolPath(tool, workspaceCwd);
      return p ? `Edit(${p})` : "Edit";
    },
    extractDiff: extractEditDiff,
    bodyComponent: FileToolView,
  },
  apply_patch: {
    summarize: () => "ApplyPatch",
    extractDiff: extractApplyPatchDiff,
    bodyComponent: FileToolView,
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
    summarize: (tool, workspaceCwd) => {
      const p = displayToolPath(tool, workspaceCwd);
      return p ? `List(${p})` : "List";
    },
  },
  todo_write: {
    summarize: (tool) => {
      const n = Array.isArray(tool.arguments?.todos) ? tool.arguments.todos.length : 0;
      return tCount(n, "tool.summaryTodoOne", "tool.summaryTodoOther");
    },
    bodyComponent: TodoToolView,
  },
  exit_plan_mode: {
    summarize: () => t("tool.summaryPlanReview"),
    bodyComponent: PlanToolView,
  },
  get_goal: GOAL_PRESENTER,
  create_goal: GOAL_PRESENTER,
  update_goal: GOAL_PRESENTER,
  ask_user_question: {
    summarize: (tool) => {
      const n = Array.isArray(tool.arguments?.questions) ? tool.arguments.questions.length : 0;
      return n > 0 ? `AskUserQuestion(${n})` : "AskUserQuestion";
    },
    bodyComponent: AskUserQuestionView,
  },
  mermaid: {
    summarize: () => t("tool.summaryMermaid"),
    bodyComponent: MermaidToolView,
  },
  codemode: {
    summarize: () => t("tool.summaryCodemode"),
    bodyComponent: CodemodeToolView,
  },
  codemode_wait: {
    summarize: (tool) =>
      typeof tool.arguments?.cell_id === "string"
        ? `codemode_wait(${tool.arguments.cell_id})`
        : "codemode_wait",
    bodyComponent: CodemodeToolView,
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
    bodyComponent: WebToolView,
  },
  web_fetch: {
    summarize: (tool) =>
      typeof tool.arguments?.url === "string" ? `WebFetch(${tool.arguments.url})` : "WebFetch",
    bodyComponent: WebToolView,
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
    bodyComponent: SpillToolView,
  },
};

export function resolveToolPresenter(name: string): ToolPresenter {
  return Object.hasOwn(TOOL_PRESENTERS, name) ? TOOL_PRESENTERS[name]! : DEFAULT_PRESENTER;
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
  isFullWrite?: boolean;
  hasExplicitOldText?: boolean;
  isReplacementWrite?: boolean;
  oldText?: string;
  newText?: string;
  replaceAll?: boolean;
}

const EMPTY_CONTRIBUTIONS: readonly ToolDiffContribution[] = [];
const EMPTY_AGGREGATED: readonly AggregatedFileChange[] = [];
const toolDiffCache = new WeakMap<ToolCallView, readonly ToolDiffContribution[]>();
const entryContribCache = new WeakMap<TimelineEntry, readonly ToolDiffContribution[]>();
const entryChangesCache = new WeakMap<TimelineEntry, Map<string, readonly AggregatedFileChange[]>>();

function getToolDiffContributions(tool: ToolCallView): readonly ToolDiffContribution[] {
  if (tool.name === "apply_patch") {
    const completedChanges = extractCompletedApplyPatchChanges(tool);
    if (completedChanges !== null) {
      if (tool.status !== "completed" && tool.status !== "error") return EMPTY_CONTRIBUTIONS;
      const cached = toolDiffCache.get(tool);
      if (cached) return cached;
      const contributions: ToolDiffContribution[] = completedChanges.map((ch) => {
        const unified =
          ch.diff ??
          (ch.kind === "delete"
            ? `*** Delete File: ${ch.path}`
            : ch.moved
              ? `*** Move to: ${ch.path}`
              : "");
        const chunkDiff: DiffViewProps = { path: ch.path, unified };
        const st = countDiffLines(chunkDiff);
        return {
          path: ch.path,
          lastTool: tool.name,
          adds: st.adds,
          dels: st.dels,
          diff: chunkDiff,
        };
      });
      const result = contributions.length > 0 ? contributions : EMPTY_CONTRIBUTIONS;
      toolDiffCache.set(tool, result);
      return result;
    }
  }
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
  const replaceAll = Boolean(tool.arguments?.replace_all);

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
    const isNoopReplacement =
      tool.name === "write" && details?.replaced === true && details?.diff === "";
    const hasStoredPair =
      Boolean(details && (typeof details.old === "string" || typeof details.new === "string")) &&
      !(details && typeof details.diff === "string" && details.diff);
    const hasExactPair =
      resolvedDiff.oldText !== undefined &&
      resolvedDiff.newText !== undefined &&
      (tool.name !== "write" || hasStoredPair || isNoopReplacement);
    const hasExplicitOldText = hasExactPair || typeof details?.old === "string";
    const isReplacementWrite =
      Boolean(details?.replaced) || Boolean(resolvedDiff.unified && !hasExplicitOldText);
    let exactOld: string | undefined;
    let exactNew: string | undefined;
    let isFullWrite = false;
    if (hasExactPair) {
      exactOld = resolvedDiff.oldText;
      exactNew = resolvedDiff.newText;
      isFullWrite = tool.name === "write";
    } else {
      const detailsNew = typeof details?.new === "string" ? details.new : undefined;
      const contentArg =
        tool.name === "write" && typeof tool.arguments?.content === "string"
          ? tool.arguments.content
          : undefined;
      isFullWrite = tool.name === "write" && (contentArg !== undefined || detailsNew !== undefined);
      if (isFullWrite) {
        exactOld =
          typeof details?.old === "string"
            ? details.old
            : isReplacementWrite
              ? undefined
              : "";
        exactNew = detailsNew ?? contentArg;
      } else {
        const detailsOld = typeof details?.old === "string" ? details.old : undefined;
        if (detailsOld !== undefined && detailsNew !== undefined) {
          exactOld = detailsOld;
          exactNew = detailsNew;
        } else {
          const argOld = tool.arguments?.old_string;
          const argNew = tool.arguments?.new_string;
          if (typeof argOld === "string" && typeof argNew === "string") {
            exactOld = argOld;
            exactNew = argNew;
          }
        }
      }
    }
    contributions.push({
      path,
      lastTool: tool.name,
      adds: st.adds,
      dels: st.dels,
      diff: resolvedDiff,
      isFullWrite,
      hasExplicitOldText,
      isReplacementWrite,
      oldText: exactOld,
      newText: exactNew,
      replaceAll,
    });
  }

  toolDiffCache.set(tool, contributions);
  return contributions;
}

/** Memo `equals` for tool-call lists: unchanged when every tool view keeps its identity. */
export function sameToolCallList(a: readonly ToolCallView[], b: readonly ToolCallView[]): boolean {
  return a.length === b.length && a.every((tool, i) => tool === b[i]);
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

interface PendingSnippet {
  initial: string;
  current: string;
  replaceAll?: boolean;
}

interface NetFileAccumulator {
  path: string;
  ops: number;
  lastTool: string;
  singleContrib?: ToolDiffContribution;
  initialText?: string;
  currentText?: string;
  pendingSnippets: PendingSnippet[];
  fallbackDiffs: DiffViewProps[];
}

function replaceTextOccurrence(
  haystack: string,
  needle: string,
  replacement: string,
  replaceAll?: boolean,
): string | null {
  if (!needle) return null;
  if (replaceAll) {
    return haystack.includes(needle) ? haystack.split(needle).join(replacement) : null;
  }
  const idx = haystack.indexOf(needle);
  if (idx < 0) return null;
  return haystack.slice(0, idx) + replacement + haystack.slice(idx + needle.length);
}

function normalizeToolContributionPath(rawPath: string, workspaceCwd?: string): string {
  const rel = workspaceCwd ? formatWorkspaceRelativePath(rawPath, workspaceCwd) : rawPath;
  return rel.length > 2 && rel.startsWith("./") ? rel.slice(2) : rel;
}

/** Find longest line-aligned suffix of `left` matching a prefix of `right`. */
function findLongestLineAlignedOverlap(left: string, right: string): number {
  const maxLen = Math.min(left.length, right.length);
  if (maxLen === 0) return 0;
  const minStart = left.length - maxLen;
  let pos = minStart;
  if (pos > 0 && left[pos - 1] !== "\n") {
    const nl = left.indexOf("\n", pos - 1);
    if (nl < 0) return 0;
    pos = nl + 1;
  }
  while (pos < left.length) {
    const len = left.length - pos;
    const endAligned =
      len === right.length || right[len] === "\n" || right[len - 1] === "\n";
    if (endAligned && right.startsWith(left.slice(pos))) {
      return len;
    }
    const nl = left.indexOf("\n", pos);
    if (nl < 0) break;
    pos = nl + 1;
  }
  return 0;
}

function mergeEarlierWithLater(
  earlier: PendingSnippet,
  later: PendingSnippet,
): PendingSnippet | null {
  const forward = replaceTextOccurrence(earlier.current, later.initial, later.current, false);
  if (forward !== null) {
    return {
      initial: earlier.initial,
      current: forward,
      ...(earlier.replaceAll ? { replaceAll: true } : {}),
    };
  }
  const suffixPrefixLen = findLongestLineAlignedOverlap(earlier.current, later.initial);
  if (suffixPrefixLen > 0) {
    return {
      initial: earlier.initial + later.initial.slice(suffixPrefixLen),
      current: earlier.current.slice(0, -suffixPrefixLen) + later.current,
    };
  }
  const prefixSuffixLen = findLongestLineAlignedOverlap(later.initial, earlier.current);
  if (prefixSuffixLen > 0) {
    return {
      initial: later.initial.slice(0, -prefixSuffixLen) + earlier.initial,
      current: later.current + earlier.current.slice(prefixSuffixLen),
    };
  }
  return null;
}

function collapseIntoPendingSnippets(
  pendingSnippets: PendingSnippet[],
  latest: PendingSnippet,
): void {
  let cur = latest;
  let mergedAny = true;
  while (mergedAny) {
    mergedAny = false;
    // Reverse containment + transitive collapse when a later edit spans prior snippet(s).
    const parts: Array<{ text: string; restored: boolean }> = [
      { text: cur.initial, restored: false },
    ];
    const absorbed = new Set<number>();
    for (let idx = 0; idx < pendingSnippets.length; idx += 1) {
      const snip = pendingSnippets[idx]!;
      if (!snip.current) continue;
      for (let pIdx = 0; pIdx < parts.length; pIdx += 1) {
        const part = parts[pIdx]!;
        if (part.restored) continue;
        const matchIdx = part.text.indexOf(snip.current);
        if (matchIdx < 0) continue;
        const nextParts: Array<{ text: string; restored: boolean }> = [];
        if (matchIdx > 0) {
          nextParts.push({ text: part.text.slice(0, matchIdx), restored: false });
        }
        nextParts.push({ text: snip.initial, restored: true });
        const after = part.text.slice(matchIdx + snip.current.length);
        if (after) {
          nextParts.push({ text: after, restored: false });
        }
        parts.splice(pIdx, 1, ...nextParts);
        absorbed.add(idx);
        break;
      }
    }

    if (absorbed.size > 0) {
      const reconstructedInitial = parts.map((p) => p.text).join("");
      const kept = pendingSnippets.filter((_, idx) => !absorbed.has(idx));
      pendingSnippets.length = 0;
      pendingSnippets.push(...kept);
      cur = { initial: reconstructedInitial, current: cur.current };
      mergedAny = true;
      continue;
    }

    for (let idx = 0; idx < pendingSnippets.length; idx += 1) {
      const snip = pendingSnippets[idx]!;
      const merged = mergeEarlierWithLater(snip, cur);
      if (merged) {
        pendingSnippets.splice(idx, 1);
        cur = merged;
        mergedAny = true;
        break;
      }
    }
  }

  pendingSnippets.push(cur);
}

function mergeSnippetContribution(
  pendingSnippets: PendingSnippet[],
  oldText: string,
  newText: string,
  replaceAll?: boolean,
): void {
  for (const snip of pendingSnippets) {
    const updated = replaceTextOccurrence(snip.current, oldText, newText, replaceAll);
    if (updated !== null) {
      snip.current = updated;
      if (replaceAll) snip.replaceAll = true;
      return;
    }
  }

  collapseIntoPendingSnippets(pendingSnippets, {
    initial: oldText,
    current: newText,
    ...(replaceAll ? { replaceAll: true } : {}),
  });
}

function recoverSessionStartFromWriteBefore(
  beforeWrite: string,
  pendingSnippets: readonly PendingSnippet[],
): string | null {
  let recovered = beforeWrite;
  for (let i = pendingSnippets.length - 1; i >= 0; i -= 1) {
    const snip = pendingSnippets[i]!;
    if (snip.initial === snip.current) continue;
    const next = replaceTextOccurrence(recovered, snip.current, snip.initial, snip.replaceAll);
    if (next === null) return null;
    recovered = next;
  }
  return recovered;
}

function mergeContributionsInto(
  byPath: Map<string, NetFileAccumulator>,
  contributions: readonly ToolDiffContribution[],
  workspaceCwd?: string,
): void {
  for (const c of contributions) {
    const normPath = normalizeToolContributionPath(c.path, workspaceCwd);
    let acc = byPath.get(normPath);
    if (!acc) {
      acc = {
        path: normPath,
        ops: 1,
        lastTool: c.lastTool,
        singleContrib: c,
        pendingSnippets: [],
        fallbackDiffs: [],
      };
      if (c.isFullWrite && c.newText !== undefined) {
        if (c.hasExplicitOldText && c.oldText !== undefined) {
          acc.initialText = c.oldText;
          acc.currentText = c.newText;
        } else if (c.isReplacementWrite) {
          const beforeWrite = c.diff.unified
            ? reverseUnifiedPatch(c.newText, c.diff.unified)
            : c.diff.oldText === c.newText
              ? c.newText
              : null;
          if (beforeWrite !== null) {
            acc.initialText = beforeWrite;
            acc.currentText = c.newText;
          } else {
            acc.fallbackDiffs.push(c.diff);
          }
        } else {
          acc.initialText = c.oldText ?? "";
          acc.currentText = c.newText;
        }
      } else if (c.oldText !== undefined && c.newText !== undefined) {
        acc.pendingSnippets.push({
          initial: c.oldText,
          current: c.newText,
          ...(c.replaceAll ? { replaceAll: true } : {}),
        });
      } else {
        acc.fallbackDiffs.push(c.diff);
      }
      byPath.set(normPath, acc);
      continue;
    }

    acc.ops += 1;
    acc.lastTool = c.lastTool;
    acc.singleContrib = undefined;

    if (c.isFullWrite && c.newText !== undefined) {
      if (acc.initialText !== undefined) {
        acc.currentText = c.newText;
        acc.pendingSnippets = [];
        acc.fallbackDiffs = [];
        continue;
      }
      if (c.hasExplicitOldText && c.oldText !== undefined) {
        const recovered =
          acc.fallbackDiffs.length === 0
            ? recoverSessionStartFromWriteBefore(c.oldText, acc.pendingSnippets)
            : null;
        if (recovered !== null) {
          acc.initialText = recovered;
          acc.currentText = c.newText;
          acc.pendingSnippets = [];
          acc.fallbackDiffs = [];
        } else {
          acc.fallbackDiffs.push(c.diff);
        }
        continue;
      }
      if (c.isReplacementWrite) {
        const beforeWrite = c.diff.unified
          ? reverseUnifiedPatch(c.newText, c.diff.unified)
          : c.diff.oldText === c.newText
            ? c.newText
            : null;
        const recovered =
          beforeWrite !== null && acc.fallbackDiffs.length === 0
            ? recoverSessionStartFromWriteBefore(beforeWrite, acc.pendingSnippets)
            : null;
        if (recovered !== null) {
          acc.initialText = recovered;
          acc.currentText = c.newText;
          acc.pendingSnippets = [];
          acc.fallbackDiffs = [];
        } else {
          acc.fallbackDiffs.push(c.diff);
        }
        continue;
      }
      acc.initialText = c.oldText ?? "";
      acc.currentText = c.newText;
      acc.pendingSnippets = [];
      acc.fallbackDiffs = [];
      continue;
    }

    if (acc.currentText !== undefined) {
      let nextText: string | null = null;
      if (c.oldText !== undefined && c.newText !== undefined) {
        nextText = replaceTextOccurrence(acc.currentText, c.oldText, c.newText, c.replaceAll);
      }
      if (nextText === null && c.diff.unified) {
        nextText = applyUnifiedPatch(acc.currentText, c.diff.unified);
      }
      if (nextText !== null) {
        acc.currentText = nextText;
      } else {
        acc.fallbackDiffs.push(c.diff);
      }
      continue;
    }

    if (c.oldText !== undefined && c.newText !== undefined) {
      mergeSnippetContribution(acc.pendingSnippets, c.oldText, c.newText, c.replaceAll);
      continue;
    }

    acc.fallbackDiffs.push(c.diff);
  }
}

function finalizeNetFileChanges(byPath: Map<string, NetFileAccumulator>): AggregatedFileChange[] {
  const out: AggregatedFileChange[] = [];
  for (const acc of byPath.values()) {
    if (acc.singleContrib) {
      const c = acc.singleContrib;
      out.push({
        path: acc.path,
        ops: 1,
        lastTool: acc.lastTool,
        adds: c.adds,
        dels: c.dels,
        diffs: [c.diff],
      });
      continue;
    }
    const diffs: DiffViewProps[] = [];
    if (acc.initialText !== undefined && acc.currentText !== undefined) {
      if (acc.initialText !== acc.currentText) {
        diffs.push({ path: acc.path, oldText: acc.initialText, newText: acc.currentText });
      }
    }
    for (const snip of acc.pendingSnippets) {
      if (snip.initial !== snip.current) {
        diffs.push({ path: acc.path, oldText: snip.initial, newText: snip.current });
      }
    }
    for (const fb of acc.fallbackDiffs) {
      diffs.push(fb);
    }
    let adds = 0;
    let dels = 0;
    for (const d of diffs) {
      const st = countDiffLines(d);
      adds += st.adds;
      dels += st.dels;
    }
    out.push({
      path: acc.path,
      ops: acc.ops,
      lastTool: acc.lastTool,
      adds,
      dels,
      diffs,
    });
  }
  return out;
}

/** Aggregate per-file net diff statistics across completed tool calls, deduplicated by path. */
export function aggregateFileChangesFromTools(
  tools: Iterable<ToolCallView>,
  workspaceCwd?: string,
): AggregatedFileChange[] {
  const byPath = new Map<string, NetFileAccumulator>();
  for (const tool of tools) {
    mergeContributionsInto(byPath, getToolDiffContributions(tool), workspaceCwd);
  }
  return finalizeNetFileChanges(byPath);
}

function getEntryDiffContributions(entry: TimelineEntry): readonly ToolDiffContribution[] {
  const cached = entryContribCache.get(entry);
  if (cached) return cached;

  let contribs: readonly ToolDiffContribution[] = EMPTY_CONTRIBUTIONS;
  if (entry.kind === "tool_call") {
    contribs = getToolDiffContributions(entry.tool);
  } else if (entry.kind === "assistant") {
    const list: ToolDiffContribution[] = [];
    for (const blk of entry.blocks) {
      if (blk.type === "tool_call") {
        for (const c of getToolDiffContributions(blk)) list.push(c);
      }
    }
    if (list.length > 0) contribs = list;
  }

  const hasRunningTool =
    (entry.kind === "tool_call" &&
      (entry.tool.status === "running" || entry.tool.status === "pending")) ||
    (entry.kind === "assistant" &&
      entry.blocks.some(
        (b) => b.type === "tool_call" && (b.status === "running" || b.status === "pending"),
      ));
  if (!hasRunningTool) {
    entryContribCache.set(entry, contribs);
  }
  return contribs;
}

/** Cached per-entry file diff aggregation; safe across immutable streaming entry updates. */
export function aggregateEntryFileChanges(
  entry: TimelineEntry,
  workspaceCwd?: string,
): readonly AggregatedFileChange[] {
  const cacheKey = workspaceCwd ?? "";
  const cachedMap = entryChangesCache.get(entry);
  const cached = cachedMap?.get(cacheKey);
  if (cached) return cached;

  const contribs = getEntryDiffContributions(entry);
  let result: readonly AggregatedFileChange[] = EMPTY_AGGREGATED;
  if (contribs.length > 0) {
    const byPath = new Map<string, NetFileAccumulator>();
    mergeContributionsInto(byPath, contribs, workspaceCwd);
    result = finalizeNetFileChanges(byPath);
  }

  const hasRunningTool =
    (entry.kind === "tool_call" &&
      (entry.tool.status === "running" || entry.tool.status === "pending")) ||
    (entry.kind === "assistant" &&
      entry.blocks.some(
        (b) => b.type === "tool_call" && (b.status === "running" || b.status === "pending"),
      ));
  if (!hasRunningTool) {
    let map = cachedMap;
    if (!map) {
      map = new Map();
      entryChangesCache.set(entry, map);
    }
    map.set(cacheKey, result);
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

/** Cached timeline-wide net file diff aggregation reusing per-entry and per-tool caches. */
export function aggregateTimelineFileChanges(
  entries: readonly TimelineEntry[],
  workspaceCwd?: string,
): AggregatedFileChange[] {
  const byPath = new Map<string, NetFileAccumulator>();
  for (const entry of entries) {
    mergeContributionsInto(byPath, getEntryDiffContributions(entry), workspaceCwd);
  }
  return finalizeNetFileChanges(byPath);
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

export const TOOL_OUTPUT_PREVIEW_CHARS = 16_000;

export function formatToolArgumentsText(tool: ToolCallView): string {
  if (!tool.arguments || Object.keys(tool.arguments).length === 0) return "";
  return typeof tool.arguments.command === "string"
    ? tool.arguments.command
    : JSON.stringify(tool.arguments, null, 2);
}

export function formatToolExtraDetails(tool: ToolCallView, diff: DiffViewProps | null): string {
  const d = tool.details;
  if (!d || typeof d !== "object") return "";
  const entries = Object.entries(d).filter(
    ([k]) => !(diff && (k === "diff" || k === "old" || k === "new")),
  );
  if (entries.length === 0) return "";
  return JSON.stringify(Object.fromEntries(entries), null, 2);
}

export function hasRichToolBody(
  tool: ToolCallView,
  diff: DiffViewProps | null,
  workspaceCwd?: string,
): boolean {
  const presenter = resolveToolPresenter(tool.name);
  if (!presenter.bodyComponent) return false;
  const bodyDiff = presenter.extractBodyDiff ? presenter.extractBodyDiff(tool) : diff;
  return getRichToolHighlightTexts(tool, bodyDiff, workspaceCwd) !== null;
}

/**
 * Collect the exact text segments rendered with `<mark class="search-highlight">`
 * when `ToolCard` auto-expands for a transcript search match.
 */
export function getToolRenderedHighlightTexts(
  tool: ToolCallView,
  workspaceCwd?: string,
): string[] {
  const presenter = resolveToolPresenter(tool.name);
  const out: string[] = [presenter.summarize(tool, workspaceCwd)];
  const diff = presenter.extractDiff?.(tool) ?? null;

  if (presenter.bodyComponent) {
    const bodyDiff = presenter.extractBodyDiff ? presenter.extractBodyDiff(tool) : diff;
    const richTexts = getRichToolHighlightTexts(tool, bodyDiff, workspaceCwd);
    if (richTexts !== null) {
      out.push(...richTexts);
      return out;
    }
  }

  const argsText = formatToolArgumentsText(tool);
  if (argsText) out.push(argsText);
  if (diff) {
    out.push(diff.path ?? "diff");
    out.push(...getDiffLineTexts(diff));
  }
  const rawBody = tool.resultText ?? tool.output ?? "";
  if (rawBody) out.push(rawBody.slice(0, TOOL_OUTPUT_PREVIEW_CHARS));
  const extraDetails = formatToolExtraDetails(tool, diff);
  if (extraDetails) out.push(extraDetails);
  return out;
}
