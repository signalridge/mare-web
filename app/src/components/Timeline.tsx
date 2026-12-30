import {
  ArrowDown,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Eye,
  FolderGit2,
  GitFork,
  Layers,
  Paperclip,
  RotateCcw,
  Search,
  Send,
  Square,
  X,
} from "lucide-solid";
import {
  BidiLabel,
  BidiText,
  copyCodeToClipboard,
  NodeView,
  SearchHighlightProvider,
  stripBidiControls,
  type WireNode,
} from "@mare-web/node-renderer";
import { createVirtualizer, elementScroll } from "@tanstack/solid-virtual";
import { createComputed, createEffect, createMemo, createSignal, createUniqueId, For, Index, Match, onCleanup, Show, Switch, untrack } from "solid-js";
import { t, tCount } from "../i18n";
import { focusElementSafely, formatErrorText, isComposingKeyEvent, workspaceBasename } from "../lib/utils";
import type { MarkdownPresentationSnapshot, SubagentSummary } from "../rpc/types";
import { hasOlder, type HistoryWindow } from "../state/historyWindow";
import { LoadedHistoryNotice } from "./LoadedHistoryNotice";
import {
  canForkTimelineEntry,
  firstCompletedTurnIndex,
  parseUserAttachedFiles,
  type AssistantBlock,
  type TimelineEntry,
  type ToolCallView,
} from "../state/timeline";
import { MareLogoMark } from "./MareLogoMark";
import { Markdown, renderMermaidCodeBlock } from "./Markdown";
import {
  aggregateEntryFileChanges,
  getToolRenderedHighlightTexts,
  parseToolDetailsRecord,
} from "./tool-registry";
import { ToolCard, toolMatchesSearchQuery } from "./ToolCard";
import { Button } from "./ui/button";
import { AppCollapsible, AppCollapsibleContent, AppCollapsibleTrigger } from "./ui/collapsible";
import {
  AppDialog,
  AppDialogBody,
  AppDialogDescription,
  AppDialogFooter,
  AppDialogHeader,
  AppDialogTitle,
} from "./ui/dialog";


function splitFileLabel(path: string): { basename: string; ext?: string } {
  const clean = stripBidiControls(path);
  const parts = clean.split(/[\\/]+/).filter(Boolean);
  const basename = parts[parts.length - 1] || clean;
  const dotIdx = basename.lastIndexOf(".");
  if (dotIdx > 0 && dotIdx < basename.length - 1) {
    return { basename, ext: basename.slice(dotIdx + 1).toUpperCase().slice(0, 6) };
  }
  return { basename };
}

function isMarkVisibleInScroller(scroller: HTMLElement, mark: HTMLElement): boolean {
  const sr = scroller.getBoundingClientRect();
  const mr = mark.getBoundingClientRect();
  if (sr.height <= 0 || mr.height <= 0) return false;
  return mr.top >= sr.top - 1 && mr.bottom <= sr.bottom + 1;
}

function scrollMarkIntoCenter(scroller: HTMLElement, mark: HTMLElement): void {
  const sr = scroller.getBoundingClientRect();
  const mr = mark.getBoundingClientRect();
  if (sr.height > 0 && mr.height > 0) {
    const targetOffset =
      scroller.scrollTop + (mr.top - sr.top) - (sr.height - mr.height) / 2;
    const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    scroller.scrollTop = Math.max(0, Math.min(maxScroll, targetOffset));
    const prevTop = scroller.scrollTop;
    mark.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    if (Math.abs(scroller.scrollTop - prevTop) > 1) {
      scroller.scrollTop = prevTop;
    }
  } else {
    mark.scrollIntoView?.({ block: "center", inline: "nearest" });
  }
}

export function ReasoningBlock(props: {
  text: string;
  streaming: boolean;
  durationMs?: number;
  searchQuery?: string;
  expandSignal?: { seq: number; expanded: boolean };
}) {
  const [open, setOpen] = createSignal(false);
  let autoExpandedBySearch = false;
  createEffect(() => {
    const sig = props.expandSignal;
    if (sig && sig.seq > 0) {
      autoExpandedBySearch = false;
      setOpen(sig.expanded);
    }
  });
  const searchMatched = createMemo(() => {
    const q = props.searchQuery?.trim().toLowerCase() ?? "";
    if (!q) return false;
    return props.text.toLowerCase().includes(q);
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
  const lineCount = () => (props.text ? props.text.split("\n").length : 0);
  const titleText = () => {
    if (props.streaming) return t("timeline.thinkingStreaming");
    if (open()) return t("timeline.thinking");
    if (typeof props.durationMs === "number") {
      return t("timeline.thoughtFor", { secs: Math.max(0.1, props.durationMs / 1000).toFixed(1) });
    }
    const n = lineCount();
    return tCount(n, "timeline.thoughtLinesOne", "timeline.thoughtLinesOther");
  };

  return (
    <AppCollapsible
      open={open()}
      onOpenChange={(next) => {
        autoExpandedBySearch = false;
        setOpen(next);
      }}
      variant="inline"
      dataComponent="reasoning-block"
    >
      <AppCollapsibleTrigger class="collapsible-trigger reasoning-trigger" aria-expanded={open()}>
        <Show when={props.streaming}>
          <span class="status-dot dot-running" aria-hidden="true" />
        </Show>
        <span>{titleText()}</span>
        <span class="inline-flex items-center text-dim-foreground shrink-0" aria-hidden="true">
          <ChevronRight size={13} class="collapsible-chevron" />
        </span>
      </AppCollapsibleTrigger>
      <AppCollapsibleContent class="reasoning-body-wrap">
        <div class="reasoning-body"><BidiText text={props.text} /></div>
      </AppCollapsibleContent>
    </AppCollapsible>
  );
}

function PresentedTextBlock(props: {
  documentId: string;
  text: string;
  streaming: boolean;
  widthCols?: number;
  presentation?: MarkdownPresentationSnapshot;
  onRequestPresentation?: (documentId: string, source: string) => void;
}) {
  createEffect(() => {
    if (!props.streaming && props.text && props.onRequestPresentation) {
      props.onRequestPresentation(props.documentId, props.text);
    }
  });

  const activeNode = () => {
    const snap = props.presentation;
    if (!snap || props.streaming || !snap.enhanced || snap.source !== props.text || !snap.node) {
      return null;
    }
    return snap.node as WireNode;
  };

  return (
    <Show
      when={activeNode()}
      fallback={<Markdown text={props.text} streaming={props.streaming} />}
    >
      {(node) => <NodeView node={node()} widthCols={props.widthCols} renderCodeBlock={renderMermaidCodeBlock} />}
    </Show>
  );
}

function makeMarkdownFence(text: string): string {
  let maxRun = 2;
  const matches = text.match(/`+/g);
  if (matches) {
    for (const m of matches) {
      if (m.length > maxRun) maxRun = m.length;
    }
  }
  return "`".repeat(maxRun + 1);
}

export function serializeEntryToMarkdown(entry: TimelineEntry): string {
  if (entry.kind === "user") {
    return entry.text;
  }
  if (entry.kind === "assistant") {
    const parts: string[] = [];
    for (const blk of entry.blocks) {
      if (blk.type === "text" && blk.text) {
        parts.push(blk.text);
      } else if (blk.type === "reasoning" && blk.text) {
        parts.push(`<details>\n<summary>Thinking</summary>\n\n${blk.text}\n\n</details>`);
      } else if (blk.type === "tool_call") {
        const out = blk.resultText ?? blk.output ?? "";
        if (out) {
          const fence = makeMarkdownFence(out);
          parts.push(`\`${blk.name}\`\n${fence}\n${out}\n${fence}`);
        } else {
          parts.push(`\`${blk.name}\``);
        }
      }
    }
    if (entry.error) {
      parts.push(`**Error:** ${entry.error}`);
    }
    return parts.join("\n\n");
  }
  if (entry.kind === "notice" || entry.kind === "print") {
    return entry.text;
  }
  if (entry.kind === "compaction") {
    return entry.summary;
  }
  if (entry.kind === "custom") {
    return entry.text || (entry.data ? JSON.stringify(entry.data, null, 2) : entry.title || "");
  }
  return entry.tool.resultText ?? entry.tool.output ?? entry.tool.name;
}

function countSubstringOccurrences(haystack: string, lowerQuery: string): number {
  if (!haystack || !lowerQuery) return 0;
  const lower = haystack.toLowerCase();
  let count = 0;
  let pos = 0;
  while (pos < lower.length) {
    const idx = lower.indexOf(lowerQuery, pos);
    if (idx < 0) break;
    count += 1;
    pos = idx + lowerQuery.length;
  }
  return count;
}

function countToolMatches(tool: ToolCallView, q: string, workspaceCwd?: string): number {
  const lower = q.toLowerCase();
  let count = 0;
  for (const text of getToolRenderedHighlightTexts(tool, workspaceCwd)) {
    count += countSubstringOccurrences(text, lower);
  }
  if (count === 0 && toolMatchesSearchQuery(tool, q, workspaceCwd)) {
    count = 1;
  }
  return count;
}

function countEntryMatches(entry: TimelineEntry, q: string, workspaceCwd?: string): number {
  if (!q) return 0;
  const lower = q.toLowerCase();
  if (entry.kind === "user") {
    return countSubstringOccurrences(entry.text, lower);
  }
  if (entry.kind === "assistant") {
    let total = 0;
    for (const blk of entry.blocks) {
      if (blk.type === "text" || blk.type === "reasoning") {
        total += countSubstringOccurrences(blk.text, lower);
      } else if (blk.type === "tool_call") {
        total += countToolMatches(blk, q, workspaceCwd);
      }
    }
    if (entry.error) total += countSubstringOccurrences(entry.error, lower);
    return total;
  }
  if (entry.kind === "tool_call") {
    return countToolMatches(entry.tool, q, workspaceCwd);
  }
  if (entry.kind === "notice" || entry.kind === "print") {
    return (
      countSubstringOccurrences(entry.text, lower) +
      (entry.kind === "notice" && entry.title
        ? countSubstringOccurrences(entry.title, lower)
        : 0)
    );
  }
  if (entry.kind === "compaction") {
    return countSubstringOccurrences(entry.summary, lower);
  }
  return (
    countSubstringOccurrences(entry.title ?? "", lower) +
    countSubstringOccurrences(entry.text ?? "", lower)
  );
}

function TurnActions(props: {
  entry: TimelineEntry;
  canFork?: boolean;
  onForkEntry?: (itemId: string) => void;
  modelId?: string;
}) {
  const [copied, setCopied] = createSignal(false);
  const canCopy = () => props.entry.kind === "user" || props.entry.kind === "assistant";
  const forkTarget = () => {
    if (props.canFork === false) return undefined;
    if (props.entry.kind === "user") return props.entry.entryId;
    if (props.entry.kind === "assistant" && !props.entry.streaming) return props.entry.entryId;
    return undefined;
  };

  return (
    <Show when={canCopy()}>
      <div class="turn-actions" data-component="turn-actions">
        <button
          type="button"
          class="btn btn-ghost btn-sm"
          style={{ padding: "2px 6px" }}
          aria-label={t("timeline.copyMarkdown")}
          title={t("timeline.copyMarkdown")}
          onClick={() => copyCodeToClipboard(() => serializeEntryToMarkdown(props.entry), setCopied)}
        >
          {copied() ? <Check size={13} /> : <Copy size={13} />}
          <span>{copied() ? t("timeline.copied") : t("timeline.copy")}</span>
        </button>
        <Show when={props.onForkEntry && forkTarget()}>
          {(targetId) => (
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              style={{ padding: "2px 6px" }}
              aria-label={t("timeline.forkFromHere")}
              title={t("timeline.forkTitle")}
              onClick={() => props.onForkEntry?.(targetId())}
            >
              <GitFork size={13} />
              <span>{t("timeline.fork")}</span>
            </button>
          )}
        </Show>
        <Show when={props.modelId}>
          <span class="msg-model-meta">{props.modelId}</span>
        </Show>
      </div>
    </Show>
  );
}

function formatSubagentElapsed(startedMs?: number, endedMs?: number): string | null {
  if (!startedMs || startedMs <= 0) return null;
  const end = endedMs && endedMs >= startedMs ? endedMs : Date.now();
  const secs = Math.max(0, Math.round((end - startedMs) / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${mins}m${rem > 0 ? ` ${rem}s` : ""}`;
}

function normalizeSubagentToolStatus(
  raw: unknown,
  fallbackToolStatus: ToolCallView["status"],
): SubagentSummary["status"] {
  if (
    raw === "running" ||
    raw === "completed" ||
    raw === "failed" ||
    raw === "cancelled" ||
    raw === "interrupted"
  ) {
    return raw;
  }
  if (fallbackToolStatus === "error") return "failed";
  if (fallbackToolStatus === "completed") return "completed";
  if (fallbackToolStatus === "denied") return "cancelled";
  return "running";
}

function toSubagentError(raw: unknown): SubagentSummary["error"] {
  if (!raw) return undefined;
  if (typeof raw === "string") {
    return { code: "error", message: raw };
  }
  if (typeof raw === "object") {
    const rec = raw as Record<string, unknown>;
    const message = typeof rec.message === "string" ? rec.message : formatErrorText(raw) ?? "error";
    const code = typeof rec.code === "string" && rec.code ? rec.code : "error";
    return {
      code,
      message,
      ...(rec.data !== undefined ? { data: rec.data } : {}),
    };
  }
  return { code: "error", message: String(raw) };
}

function collectTurnSubagents(
  blocks: readonly AssistantBlock[],
  liveSubagents: readonly SubagentSummary[],
): SubagentSummary[] {
  const byLiveId = new Map<string, SubagentSummary>();
  for (const s of liveSubagents) {
    byLiveId.set(s.subagent_id, s);
  }
  const seen = new Map<string, SubagentSummary>();

  for (const blk of blocks) {
    if (blk.type !== "tool_call") continue;
    if (!blk.name.startsWith("subagent")) continue;
    const rec = parseToolDetailsRecord(blk);
    const args = blk.arguments;

    const listCandidate = Array.isArray(rec?.agents)
      ? rec.agents
      : Array.isArray(rec?.data)
        ? rec.data
        : Array.isArray(rec?.subagents)
          ? rec.subagents
          : null;
    if (listCandidate && blk.name === "subagent_list") {
      for (const raw of listCandidate) {
        if (!raw || typeof raw !== "object") continue;
        const item = raw as Record<string, unknown>;
        const sid = typeof item.subagent_id === "string" ? item.subagent_id : undefined;
        if (!sid) continue;
        const live = byLiveId.get(sid);
        seen.set(sid, {
          subagent_id: sid,
          parent_session_id: live?.parent_session_id,
          run_id: live?.run_id ?? (typeof item.run_id === "string" ? item.run_id : undefined),
          seq: live?.seq,
          type: live?.type ?? (typeof item.type === "string" ? item.type : undefined),
          name: live?.name ?? (typeof item.name === "string" ? item.name : undefined),
          label: live?.label ?? (typeof item.label === "string" ? item.label : undefined),
          task: live?.task ?? (typeof item.task === "string" ? item.task : undefined),
          status: live?.status ?? normalizeSubagentToolStatus(item.status, blk.status),
          started_at_ms:
            live?.started_at_ms ?? (typeof item.started_at_ms === "number" ? item.started_at_ms : 0),
          ended_at_ms:
            live?.ended_at_ms ?? (typeof item.ended_at_ms === "number" ? item.ended_at_ms : undefined),
          error: live?.error ?? toSubagentError(item.error),
        });
      }
      continue;
    }

    const explicitId =
      (typeof rec?.subagent_id === "string" ? rec.subagent_id : undefined) ??
      (typeof args?.subagent_id === "string" ? args.subagent_id : undefined);

    if (explicitId) {
      const live = byLiveId.get(explicitId);
      const existing = seen.get(explicitId);
      seen.set(explicitId, {
        subagent_id: explicitId,
        parent_session_id: live?.parent_session_id ?? existing?.parent_session_id,
        run_id: live?.run_id ?? existing?.run_id,
        seq: live?.seq ?? existing?.seq,
        type:
          live?.type ??
          existing?.type ??
          (typeof rec?.type === "string" ? rec.type : undefined) ??
          (typeof args?.type === "string" ? args.type : undefined),
        name:
          live?.name ??
          existing?.name ??
          (typeof rec?.name === "string" ? rec.name : undefined) ??
          (typeof args?.name === "string" ? args.name : undefined),
        label:
          live?.label ??
          existing?.label ??
          (typeof rec?.label === "string" ? rec.label : undefined) ??
          (typeof args?.label === "string" ? args.label : undefined),
        task:
          live?.task ??
          existing?.task ??
          (typeof rec?.task === "string" ? rec.task : undefined) ??
          (typeof args?.task === "string" ? args.task : undefined),
        status: live?.status ?? normalizeSubagentToolStatus(rec?.status, blk.status),
        started_at_ms:
          live?.started_at_ms ??
          existing?.started_at_ms ??
          (typeof rec?.started_at_ms === "number" ? rec.started_at_ms : 0),
        ended_at_ms:
          live?.ended_at_ms ??
          existing?.ended_at_ms ??
          (typeof rec?.ended_at_ms === "number" ? rec.ended_at_ms : undefined),
          error:
          live?.error ??
          existing?.error ??
          toSubagentError(rec?.error),
      });
      continue;
    }

    if (blk.name === "subagent" && blk.status === "running") {
      const label = typeof args?.label === "string" ? args.label : undefined;
      const name = typeof args?.name === "string" ? args.name : undefined;
      const task = typeof args?.task === "string" ? args.task : undefined;
      const matchedLive = liveSubagents.find(
        (s) =>
          !seen.has(s.subagent_id) &&
          ((label && s.label === label) || (name && s.name === name) || (task && s.task === task)),
      );
      if (matchedLive) {
        seen.set(matchedLive.subagent_id, matchedLive);
      }
    }
  }

  return Array.from(seen.values());
}

function SubagentRunCard(props: {
  subagents: SubagentSummary[];
  onPeekSubagent?: (subagentId: string) => void;
  onSteerSubagent?: (subagentId: string, text: string) => Promise<void>;
  onCancelSubagent?: (subagentId: string) => Promise<void>;
}) {
  const [steeringId, setSteeringId] = createSignal<string | null>(null);
  const [steerText, setSteerText] = createSignal("");
  const [busyId, setBusyId] = createSignal<string | null>(null);
  const [confirmCancel, setConfirmCancel] = createSignal<{ id: string; title: string } | null>(null);
  const steerBtnRefs = new Map<string, HTMLButtonElement>();
  let cancelRestoreEl: HTMLButtonElement | null = null;

  createEffect(() => {
    const activeSteerId = steeringId();
    if (!activeSteerId) return;
    const match = props.subagents.find((s) => s.subagent_id === activeSteerId);
    if (!match || match.status !== "running") {
      setSteeringId(null);
      setSteerText("");
    }
  });

  const summaryText = createMemo(() => {
    let running = 0;
    let completed = 0;
    let failed = 0;
    let cancelled = 0;
    let interrupted = 0;
    for (const s of props.subagents) {
      if (s.status === "running") running += 1;
      else if (s.status === "completed") completed += 1;
      else if (s.status === "failed") failed += 1;
      else if (s.status === "interrupted") interrupted += 1;
      else cancelled += 1;
    }
    const parts: string[] = [];
    if (running > 0) parts.push(t("timeline.subagentsRunning", { count: running }));
    if (completed > 0) parts.push(t("timeline.subagentsCompleted", { count: completed }));
    if (failed > 0) parts.push(t("timeline.subagentsFailed", { count: failed }));
    if (interrupted > 0) parts.push(t("timeline.subagentsInterrupted", { count: interrupted }));
    if (cancelled > 0) parts.push(t("timeline.subagentsCancelled", { count: cancelled }));
    return parts.join(" · ");
  });

  const submitSteer = async (subagentId: string) => {
    const text = steerText().trim();
    if (!text || !props.onSteerSubagent) return;
    const target = props.subagents.find((s) => s.subagent_id === subagentId);
    if (!target || target.status !== "running") {
      setSteeringId(null);
      setSteerText("");
      return;
    }
    setBusyId(subagentId);
    try {
      await props.onSteerSubagent(subagentId, text);
      setSteeringId(null);
      setSteerText("");
      queueMicrotask(() => focusElementSafely(steerBtnRefs.get(subagentId)));
    } catch {
      const refreshed = props.subagents.find((s) => s.subagent_id === subagentId);
      if (!refreshed || refreshed.status !== "running") {
        setSteeringId(null);
        setSteerText("");
      }
      // Error surfaced via toast in store.
    } finally {
      setBusyId((cur) => (cur === subagentId ? null : cur));
    }
  };

  const executeCancel = (subagentId: string) => {
    setConfirmCancel(null);
    setBusyId(subagentId);
    void props.onCancelSubagent?.(subagentId).finally(() => {
      setBusyId((cur) => (cur === subagentId ? null : cur));
    });
  };

  return (
    <div class="subagent-run-card" data-component="subagent-run-card">
      <div class="subagent-run-header">
        <span class="subagent-run-title">
          <Bot size={13} class="text-dim-foreground shrink-0" />
          <span>{t("timeline.subagentsTitle")}</span>
        </span>
        <span class="subagent-run-summary tabular-nums">{summaryText()}</span>
      </div>
      <div class="subagent-run-list">
        <For each={props.subagents}>
          {(sub) => {
            const title = () => sub.label || sub.name || sub.task || sub.subagent_id.slice(0, 12);
            const cleanTitle = () => stripBidiControls(title());
            const errorMsg = () => {
              const raw = formatErrorText(sub.error);
              if (!raw) return undefined;
              if (sub.status === "cancelled" && raw.trim().toLowerCase() === "cancelled") {
                return undefined;
              }
              return raw;
            };
            const elapsed = () => formatSubagentElapsed(sub.started_at_ms, sub.ended_at_ms);
            const dotClass = () =>
              sub.status === "running"
                ? "dot-running"
                : sub.status === "completed"
                  ? "dot-completed"
                  : sub.status === "failed"
                    ? "dot-error"
                    : "dot-denied";
            return (
              <div class="subagent-run-row-wrap" data-subagent-id={sub.subagent_id}>
                <div class="subagent-run-row">
                  <div class="subagent-run-main">
                    <span class={`status-dot ${dotClass()}`} />
                    <span class="subagent-run-label" title={stripBidiControls(sub.task || title())}>
                      <BidiLabel text={title()} />
                    </span>
                    <Show when={sub.type}>
                      {(t) => <span class="subagent-type-pill">{t()}</span>}
                    </Show>
                    <Show when={elapsed()}>
                      {(el) => <span class="subagent-run-meta tabular-nums">{el()}</span>}
                    </Show>
                  </div>
                  <div class="subagent-run-actions">
                    <Show when={props.onPeekSubagent}>
                      <button
                        type="button"
                        class="btn btn-ghost btn-sm"
                        aria-label={t("timeline.peekSubagentAria", { title: cleanTitle() })}
                        onClick={() => props.onPeekSubagent?.(sub.subagent_id)}
                      >
                        <Eye size={12} />
                        <span>{t("timeline.peek")}</span>
                      </button>
                    </Show>
                    <Show when={sub.status === "running" && props.onSteerSubagent}>
                      <button
                        ref={(el) => steerBtnRefs.set(sub.subagent_id, el)}
                        type="button"
                        class="btn btn-ghost btn-sm"
                        aria-label={t("timeline.steerSubagentAria", { title: cleanTitle() })}
                        onClick={() => {
                          if (steeringId() === sub.subagent_id) {
                            setSteeringId(null);
                          } else {
                            setSteeringId(sub.subagent_id);
                            setSteerText("");
                          }
                        }}
                      >
                        <Send size={12} />
                        <span>{t("timeline.steer")}</span>
                      </button>
                    </Show>
                    <Show when={sub.status === "running" && props.onCancelSubagent}>
                      <button
                        type="button"
                        class="btn btn-ghost btn-sm text-destructive"
                        disabled={busyId() === sub.subagent_id}
                        aria-label={t("timeline.cancelSubagentAria", { title: cleanTitle() })}
                        onClick={(e) => {
                          cancelRestoreEl = e.currentTarget;
                          setConfirmCancel({ id: sub.subagent_id, title: cleanTitle() });
                        }}
                      >
                        <Square size={11} />
                        <span>{t("timeline.cancel")}</span>
                      </button>
                    </Show>
                  </div>
                </div>
                <Show when={errorMsg()}>
                  {(err) => (
                    <div class="text-[12px] text-destructive px-1 truncate" title={stripBidiControls(err())}>
                      <BidiText text={err()} />
                    </div>
                  )}
                </Show>
                <Show when={steeringId() === sub.subagent_id && sub.status === "running"}>
                  <form
                    class="subagent-steer-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void submitSteer(sub.subagent_id);
                    }}
                  >
                    <input
                      ref={(el) => {
                        queueMicrotask(() => focusElementSafely(el));
                      }}
                      type="text"
                      class="input input-sm"
                      aria-label={t("timeline.steerPromptAria", { title: cleanTitle() })}
                      placeholder={t("timeline.steerPlaceholder")}
                      value={steerText()}
                      onInput={(e) => setSteerText(e.currentTarget.value)}
                      onKeyDown={(e) => {
                        if (isComposingKeyEvent(e)) {
                          if (e.key === "Enter") e.preventDefault();
                          e.stopPropagation();
                          return;
                        }
                        if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          setSteeringId(null);
                          queueMicrotask(() => focusElementSafely(steerBtnRefs.get(sub.subagent_id)));
                          return;
                        }
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void submitSteer(sub.subagent_id);
                        }
                      }}
                    />
                    <Button
                      size="sm"
                      type="submit"
                      disabled={!steerText().trim() || busyId() === sub.subagent_id}
                    >
                      {t("timeline.send")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setSteeringId(null);
                        queueMicrotask(() => focusElementSafely(steerBtnRefs.get(sub.subagent_id)));
                      }}
                    >
                      {t("timeline.close")}
                    </Button>
                  </form>
                </Show>
              </div>
            );
          }}
        </For>
      </div>
      <AppDialog
        open={Boolean(confirmCancel())}
        onOpenChange={(open) => {
          if (!open) setConfirmCancel(null);
        }}
        role="alertdialog"
        dataComponent="cancel-subagent-dialog"
        fallbackFocus={() => cancelRestoreEl}
        onCloseAutoFocus={(e) => {
          const target = cancelRestoreEl;
          cancelRestoreEl = null;
          if (focusElementSafely(target)) {
            e.preventDefault();
          }
        }}
      >
        <Show when={confirmCancel()}>
          {(target) => (
            <>
              <AppDialogHeader>
                <AppDialogTitle>{t("timeline.cancelSubagentTitle")}</AppDialogTitle>
              </AppDialogHeader>
              <AppDialogBody>
                <AppDialogDescription>
                  {t("timeline.cancelSubagentPromptBefore")}{" "}
                  <strong><BidiLabel text={target().title} /></strong>
                  {t("timeline.cancelSubagentPromptAfter")}
                </AppDialogDescription>
              </AppDialogBody>
              <AppDialogFooter>
                <Button onClick={() => setConfirmCancel(null)}>{t("timeline.keepRunning")}</Button>
                <Button variant="danger" onClick={() => executeCancel(target().id)}>
                  {t("timeline.cancelSubagentTitle")}
                </Button>
              </AppDialogFooter>
            </>
          )}
        </Show>
      </AppDialog>
    </div>
  );
}

function AssistantEntry(props: {
  entry: Extract<TimelineEntry, { kind: "assistant" }>;
  workspaceCwd?: string;
  searchQuery?: string;
  widthCols?: number;
  presentations?: Record<string, MarkdownPresentationSnapshot>;
  onRequestPresentation?: (documentId: string, source: string) => void;
  expandSignal?: { seq: number; expanded: boolean };
  canFork?: boolean;
  onForkEntry?: (itemId: string) => void;
  canRetry?: boolean;
  onRetryTurn?: () => void;
  onInspectChanges?: (filePath?: string) => void;
  subagents?: SubagentSummary[];
  onPeekSubagent?: (subagentId: string) => void;
  onSteerSubagent?: (subagentId: string, text: string) => Promise<void>;
  onCancelSubagent?: (subagentId: string) => Promise<void>;
}) {
  const turnFileChanges = createMemo(() =>
    aggregateEntryFileChanges(props.entry, props.workspaceCwd),
  );
  const turnSubagents = createMemo(() =>
    collectTurnSubagents(props.entry.blocks, props.subagents ?? []),
  );

  return (
    <div class="msg-assistant entry-turn-wrap" data-entry-kind="assistant">
      <Index each={props.entry.blocks}>
        {(blk, idx) => {
          const docId = () => `${props.entry.id}:text:${idx}`;
          return (
            <Switch>
              <Match when={blk().type === "reasoning"}>
                <ReasoningBlock
                  text={(blk() as Extract<AssistantBlock, { type: "reasoning" }>).text}
                  streaming={props.entry.streaming}
                  durationMs={(blk() as Extract<AssistantBlock, { type: "reasoning" }>).durationMs}
                  searchQuery={props.searchQuery}
                  expandSignal={props.expandSignal}
                />
              </Match>
              <Match when={blk().type === "text"}>
                <PresentedTextBlock
                  documentId={docId()}
                  text={(blk() as Extract<AssistantBlock, { type: "text" }>).text}
                  streaming={props.entry.streaming}
                  widthCols={props.widthCols}
                  presentation={props.presentations?.[docId()]}
                  onRequestPresentation={props.onRequestPresentation}
                />
              </Match>
              <Match when={blk().type === "tool_call"}>
                <ToolCard
                  tool={blk() as Extract<AssistantBlock, { type: "tool_call" }>}
                  workspaceCwd={props.workspaceCwd}
                  searchQuery={props.searchQuery}
                  expandSignal={props.expandSignal}
                />
              </Match>
            </Switch>
          );
        }}
      </Index>
      <Show when={props.entry.error}>
        <div class="notice-card error flex flex-wrap items-center justify-between gap-2">
          <span class="min-w-0 flex-1"><BidiText text={props.entry.error!} /></span>
          <Show when={props.canRetry && !props.entry.streaming && props.onRetryTurn}>
            <Button
              size="sm"
              variant="default"
              data-action="retry-turn"
              onClick={() => props.onRetryTurn?.()}
            >
              <RotateCcw size={12} aria-hidden="true" />
              <span>{t("timeline.retry")}</span>
            </Button>
          </Show>
        </div>
      </Show>
      <Show when={turnSubagents().length > 0}>
        <SubagentRunCard
          subagents={turnSubagents()}
          onPeekSubagent={props.onPeekSubagent}
          onSteerSubagent={props.onSteerSubagent}
          onCancelSubagent={props.onCancelSubagent}
        />
      </Show>
      <Show when={turnFileChanges().length > 0}>
        <div class="turn-file-chips" data-component="turn-file-chips">
          <For each={turnFileChanges()}>
            {(file) => {
              const safePath = () => stripBidiControls(file.path);
              const label = () => splitFileLabel(file.path);
              return (
                <button
                  type="button"
                  class="turn-file-chip"
                  title={t("timeline.inspectChangesAria", { path: safePath() })}
                  aria-label={t("timeline.inspectChangesAria", { path: safePath() })}
                  onClick={() => props.onInspectChanges?.(file.path)}
                >
                  <Show when={label().ext}>
                    {(ext) => <span class="turn-file-ext">{ext()}</span>}
                  </Show>
                  <BidiLabel class="turn-file-name" text={label().basename} highlightQuery="" />
                  <span class="turn-file-stats">
                    <Show when={file.adds > 0}>
                      <span class="file-stat-add">+{file.adds}</span>
                    </Show>
                    <Show when={file.dels > 0}>
                      <span class="file-stat-del">-{file.dels}</span>
                    </Show>
                    <Show when={file.adds === 0 && file.dels === 0}>
                      <span class="text-dim-foreground">+0</span>
                    </Show>
                  </span>
                </button>
              );
            }}
          </For>
        </div>
      </Show>
      <div class="msg-assistant-footer">
        <TurnActions
          entry={props.entry}
          canFork={props.canFork}
          onForkEntry={props.onForkEntry}
          modelId={props.entry.modelId}
        />
        <Show when={props.entry.streaming}>
          <span class="msg-streaming-pill">
            <span class="status-dot dot-running" />
            <span>{t("timeline.streaming")}</span>
          </span>
        </Show>
      </div>
    </div>
  );
}

export function TimelineEntryView(props: {
  entry: TimelineEntry;
  workspaceCwd?: string;
  searchQuery?: string;
  widthCols?: number;
  presentations?: Record<string, MarkdownPresentationSnapshot>;
  onRequestPresentation?: (documentId: string, source: string) => void;
  expandSignal?: { seq: number; expanded: boolean };
  canFork?: boolean;
  onForkEntry?: (itemId: string) => void;
  canRetry?: boolean;
  onRetryTurn?: () => void;
  onInspectChanges?: (filePath?: string) => void;
  subagents?: SubagentSummary[];
  onPeekSubagent?: (subagentId: string) => void;
  onSteerSubagent?: (subagentId: string, text: string) => Promise<void>;
  onCancelSubagent?: (subagentId: string) => Promise<void>;
}) {
  const userEntry = () => props.entry as Extract<TimelineEntry, { kind: "user" }>;
  const parsedUserFiles = createMemo(() => {
    if (props.entry.kind !== "user") return { displayText: "", files: [] };
    const u = userEntry();
    if (u.attachedFiles !== undefined) {
      return { displayText: u.text, files: u.attachedFiles };
    }
    return parseUserAttachedFiles(u.text);
  });
  const compactionEntry = () => props.entry as Extract<TimelineEntry, { kind: "compaction" }>;
  const noticeEntry = () => props.entry as Extract<TimelineEntry, { kind: "notice" }>;
  const printEntry = () => props.entry as Extract<TimelineEntry, { kind: "print" }>;

  return (
    <Switch>
      <Match when={props.entry.kind === "user"}>
        <div class="msg-user-turn entry-turn-wrap" data-entry-kind="user">
          <div class="msg-user">
            <Show when={parsedUserFiles().displayText}>
              <Markdown text={parsedUserFiles().displayText} />
            </Show>
            <Show when={parsedUserFiles().files.length > 0}>
              <div class="user-attachment-chips" data-component="user-attachment-chips">
                <For each={parsedUserFiles().files}>
                  {(file) => (
                    <span class="rich-chip user-file-chip" data-component="user-file-chip" title={stripBidiControls(file.label)}>
                      <Paperclip size={12} aria-hidden="true" />
                      <BidiLabel text={file.label} />
                    </span>
                  )}
                </For>
              </div>
            </Show>
            <Show when={userEntry().images.length > 0}>
              <div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap", "margin-top": "6px" }}>
                <For each={userEntry().images}>
                  {(img) => (
                    <Show when={img.data}>
                      <img
                        src={`data:${img.mime};base64,${img.data}`}
                        alt={img.path ? stripBidiControls(img.path) : t("timeline.attachmentAlt")}
                        style={{ "max-height": "160px", "border-radius": "6px" }}
                      />
                    </Show>
                  )}
                </For>
              </div>
            </Show>
          </div>
          <TurnActions entry={userEntry()} canFork={props.canFork} onForkEntry={props.onForkEntry} />
        </div>
      </Match>
      <Match when={props.entry.kind === "assistant"}>
        <AssistantEntry
          entry={props.entry as Extract<TimelineEntry, { kind: "assistant" }>}
          workspaceCwd={props.workspaceCwd}
          searchQuery={props.searchQuery}
          widthCols={props.widthCols}
          presentations={props.presentations}
          onRequestPresentation={props.onRequestPresentation}
          expandSignal={props.expandSignal}
          canFork={props.canFork}
          onForkEntry={props.onForkEntry}
          canRetry={props.canRetry}
          onRetryTurn={props.onRetryTurn}
          onInspectChanges={props.onInspectChanges}
          subagents={props.subagents}
          onPeekSubagent={props.onPeekSubagent}
          onSteerSubagent={props.onSteerSubagent}
          onCancelSubagent={props.onCancelSubagent}
        />
      </Match>
      <Match when={props.entry.kind === "tool_call"}>
        <ToolCard
          tool={(props.entry as Extract<TimelineEntry, { kind: "tool_call" }>).tool}
          workspaceCwd={props.workspaceCwd}
          searchQuery={props.searchQuery}
          expandSignal={props.expandSignal}
        />
      </Match>
      <Match when={props.entry.kind === "compaction"}>
        <div class="notice-card">
          <div class="flex items-center gap-2">
            <Layers size={14} class="text-muted-foreground shrink-0" aria-hidden="true" />
            <strong>{t("timeline.contextCompacted")}</strong>
          </div>
          <Show
            when={
              compactionEntry().tokensBefore !== undefined &&
              compactionEntry().tokensAfter !== undefined
            }
          >
            <span style={{ color: "var(--text-dim)", "margin-left": "8px" }}>
              {t("timeline.tokensRange", {
                before: compactionEntry().tokensBefore!,
                after: compactionEntry().tokensAfter!,
              })}
            </span>
          </Show>
          <div style={{ "margin-top": "4px", color: "var(--text-muted)" }}>
            <BidiText
              text={
                compactionEntry().summary === "Compacting conversation..."
                  ? t("timeline.compactingSummary")
                  : compactionEntry().summary === "Conversation compacted"
                    ? t("timeline.compactedSummary")
                    : compactionEntry().summary
              }
            />
          </div>
        </div>
      </Match>
      <Match when={props.entry.kind === "notice"}>
        <div class={`notice-card ${noticeEntry().level === "error" ? "error" : ""}`}>
          <Show when={noticeEntry().title}>
            <strong>
              <BidiLabel
                text={
                  noticeEntry().title === "Turn failed"
                    ? t("timeline.turnFailed")
                    : noticeEntry().title!
                }
              />
            </strong>
          </Show>
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="min-w-0 flex-1">
              <Markdown text={noticeEntry().text} />
            </div>
            <Show
              when={
                props.canRetry &&
                noticeEntry().level === "error" &&
                noticeEntry().title === "Turn failed" &&
                props.onRetryTurn
              }
            >
              <Button
                size="sm"
                variant="default"
                data-action="retry-turn"
                onClick={() => props.onRetryTurn?.()}
              >
                <RotateCcw size={12} aria-hidden="true" />
                <span>{t("timeline.retry")}</span>
              </Button>
            </Show>
          </div>
        </div>
      </Match>
      <Match when={props.entry.kind === "print"}>
        <div class="print-card" data-entry-kind="print">
          <Show
            when={printEntry().node !== undefined && printEntry().node !== null}
            fallback={<pre class="print-text"><BidiText text={printEntry().text} /></pre>}
          >
            <NodeView node={printEntry().node} widthCols={props.widthCols} />
          </Show>
        </div>
      </Match>
      <Match when={props.entry.kind === "custom"}>
        <CustomEntryCard entry={props.entry as Extract<TimelineEntry, { kind: "custom" }>} />
      </Match>
    </Switch>
  );
}

function CustomEntryCard(props: { entry: Extract<TimelineEntry, { kind: "custom" }> }) {
  const [open, setOpen] = createSignal(!props.entry.text && props.entry.data !== undefined);
  const dataPanelId = createUniqueId();
  const dataJson = () => {
    if (props.entry.data === undefined) return "";
    try {
      return JSON.stringify(props.entry.data, null, 2);
    } catch {
      return String(props.entry.data);
    }
  };
  const heading = () => props.entry.title || props.entry.customType || t("timeline.customEntry");

  return (
    <div class="notice-card" data-component="custom-entry-card">
      <div style={{ display: "flex", "align-items": "center", "justify-content": "space-between", gap: "8px" }}>
        <div style={{ display: "flex", "align-items": "center", gap: "8px", "min-width": 0 }}>
          <strong><BidiLabel text={heading()} /></strong>
          <Show when={props.entry.customType && props.entry.customType !== heading()}>
            <span class="tool-meta-inline"><BidiLabel text={props.entry.customType!} /></span>
          </Show>
        </div>
        <Show when={dataJson()}>
          <Button
            size="sm"
            aria-expanded={open()}
            aria-controls={dataPanelId}
            onClick={() => setOpen((v) => !v)}
          >
            {open() ? t("timeline.hideData") : t("timeline.showData")}
          </Button>
        </Show>
      </div>
      <Show when={props.entry.text}>
        <div style={{ "margin-top": "4px", color: "var(--text-muted)", "white-space": "pre-wrap" }}>
          <BidiText text={props.entry.text!} />
        </div>
      </Show>
      <Show when={open() && dataJson()}>
        <pre id={dataPanelId} class="tool-pre" style={{ "margin-top": "8px", "margin-bottom": "0" }}>
          <BidiText text={dataJson()} />
        </pre>
      </Show>
    </div>
  );
}

/** Height of the row above the first entry while older history can be loaded. */
const OLDER_SENTINEL_HEIGHT = 40;

export function Timeline(props: {
  entries: TimelineEntry[];
  loading?: boolean;
  /** What is loaded of the history; null when `entries` hold all of it. */
  history?: HistoryWindow | null;
  loadingAll?: boolean;
  onLoadOlder?: () => void;
  onLoadAll?: () => void;
  busy?: boolean;
  workspaceCwd?: string;
  widthCols?: number;
  presentations?: Record<string, MarkdownPresentationSnapshot>;
  onRequestPresentation?: (documentId: string, source: string) => void;
  onForkEntry?: (itemId: string) => void;
  onRetryTurn?: () => void;
  onInspectChanges?: (filePath?: string) => void;
  subagents?: SubagentSummary[];
  onPeekSubagent?: (subagentId: string) => void;
  onSteerSubagent?: (subagentId: string, text: string) => Promise<void>;
  onCancelSubagent?: (subagentId: string) => Promise<void>;
  hasPendingApproval?: boolean;
  searchOpen?: boolean;
  searchFocusSeq?: number;
  onCloseSearch?: () => void;
  expandSignal?: { seq: number; expanded: boolean };
  onRegisterApi?: (api: { scrollToBottom: () => void }) => void;
}) {
  let scrollRef!: HTMLDivElement;
  let innerRef: HTMLDivElement | undefined;
  let searchInputRef: HTMLInputElement | undefined;
  const [stickBottom, setStickBottom] = createSignal(true);
  const [searchQuery, setSearchQuery] = createSignal("");
  const [matchCursor, setMatchCursor] = createSignal(0);
  const [searchNavSeq, setSearchNavSeq] = createSignal(0);
  let activeCancelSearchScroll: (() => void) | null = null;
  const cancelPendingSearchScroll = () => {
    activeCancelSearchScroll?.();
  };

  const workspaceLabel = createMemo(() => (props.workspaceCwd ? workspaceBasename(props.workspaceCwd) : undefined));
  const firstCompletedIdx = createMemo(() => firstCompletedTurnIndex(props.entries));
  const activeSearchQuery = createMemo(() => (props.searchOpen ? searchQuery().trim() : ""));

  const searchOccurrences = createMemo<Array<{ entryIdx: number; occurrenceInEntry: number }>>(() => {
    const q = activeSearchQuery();
    if (!q) return [];
    const hits: Array<{ entryIdx: number; occurrenceInEntry: number }> = [];
    props.entries.forEach((e, entryIdx) => {
      const count = countEntryMatches(e, q, props.workspaceCwd);
      for (let occ = 0; occ < count; occ += 1) {
        hits.push({ entryIdx, occurrenceInEntry: occ });
      }
    });
    return hits;
  });

  const matchingEntryIndexSet = createMemo(() => {
    const set = new Set<number>();
    for (const hit of searchOccurrences()) set.add(hit.entryIdx);
    return set;
  });

  const activeMatch = createMemo(() => {
    const hits = searchOccurrences();
    if (hits.length === 0) return null;
    const clamped = Math.max(0, Math.min(hits.length - 1, matchCursor()));
    return hits[clamped] ?? null;
  });

  const activeMatchEntryIndex = createMemo(() => activeMatch()?.entryIdx ?? -1);

  createEffect(() => {
    void props.searchFocusSeq;
    if (props.searchOpen) {
      queueMicrotask(() => searchInputRef?.focus());
    }
  });

  createEffect(() => {
    const hits = searchOccurrences();
    if (matchCursor() >= hits.length) setMatchCursor(0);
  });

  // An older page puts its hits before the loaded ones: move the cursor along with its hit, and
  // aim a search scroll that is still running at the row's new index.
  createComputed<{ olderCursor?: string | null; hits: number }>(
    (prev) => {
      const next = { olderCursor: props.history?.olderCursor, hits: searchOccurrences().length };
      if (prev.hits > 0 && next.olderCursor !== prev.olderCursor) {
        setMatchCursor((c) => Math.max(0, c + next.hits - prev.hits));
        if (activeCancelSearchScroll) setSearchNavSeq((n) => n + 1);
      }
      return next;
    },
    { hits: 0 },
  );

  const virtualizer = createVirtualizer({
    get count() {
      return props.entries.length;
    },
    getItemKey: (index) => props.entries[index]?.id ?? index,
    getScrollElement: () => scrollRef,
    estimateSize: () => 140,
    measureElement: (el, entry) => {
      const box = entry?.borderBoxSize?.[0];
      if (box) return Math.round(box.blockSize);
      const htmlEl = el as HTMLElement;
      const rectHeight = el.getBoundingClientRect?.().height ?? 0;
      return Math.round(htmlEl.offsetHeight || rectHeight || 140);
    },
    overscan: 6,
    // Keeps the row at the top of the viewport in place when an older page is put before it.
    anchorTo: "end",
    // The virtualizer writes that offset before the render sets the new height, and the browser
    // would clamp it to the old scroll range. Set the height first.
    scrollToFn: (offset, options, instance) => {
      if (innerRef) innerRef.style.height = `${instance.getTotalSize()}px`;
      elementScroll(offset, options, instance);
    },
    get paddingStart() {
      return hasOlder(props.history) ? OLDER_SENTINEL_HEIGHT : 0;
    },
  });

  // Rows are drawn per key, so a row keeps its element, measured size and open cards when an older
  // page moves it to another index.
  const virtualRows = createMemo(() => new Map(virtualizer.getVirtualItems().map((row) => [row.key, row])));

  // The next older page is read once the first row shows. A failed read waits for Retry.
  const loadOlderIfAtTop = () => {
    const w = props.history;
    if (!w?.olderCursor || w.loading || w.error || !scrollRef) return;
    if ((virtualizer.getVirtualItemForOffset(scrollRef.scrollTop)?.index ?? 0) === 0) props.onLoadOlder?.();
  };

  createEffect(() => {
    // A short window may not scroll at all, so check again whenever the rows or their sizes change.
    void virtualizer.getTotalSize();
    if (!hasOlder(props.history) || props.history?.loading) return;
    const raf = requestAnimationFrame(loadOlderIfAtTop);
    onCleanup(() => cancelAnimationFrame(raf));
  });

  const jumpToMatch = (delta: -1 | 1) => {
    const hits = searchOccurrences();
    if (hits.length === 0) return;
    const next = (matchCursor() + delta + hits.length) % hits.length;
    setMatchCursor(next);
    setSearchNavSeq((s) => s + 1);
  };

  createEffect(() => {
    const q = activeSearchQuery();
    if (q) {
      setSearchNavSeq((s) => s + 1);
    }
  });

  // Effect 1: highlight-only (updates .search-highlight-current; never mutates scrollTop or calls scrollToIndex)
  createEffect(() => {
    const cur = activeMatch();
    const q = activeSearchQuery();
    void props.entries;
    const applyCurrentMarkHighlight = () => {
      if (!scrollRef) return;
      for (const prev of scrollRef.querySelectorAll("mark.search-highlight-current")) {
        prev.classList.remove("search-highlight-current");
      }
      if (!props.searchOpen || !cur || !q) return;
      const row = scrollRef.querySelector(`[data-index="${cur.entryIdx}"]`);
      if (!row) return;
      const marks = Array.from(row.querySelectorAll("mark.search-highlight:not(.search-highlight-cont)"));
      if (marks.length === 0) return;
      const target = marks[Math.min(cur.occurrenceInEntry, marks.length - 1)] as HTMLElement | undefined;
      if (target) {
        target.classList.add("search-highlight-current");
        if (target.dataset.splitHl === "start") {
          let sib = target.closest("[data-split-prefix], [data-split-dir]")?.nextElementSibling ?? null;
          while (sib && (sib.hasAttribute("data-split-dir") || sib.hasAttribute("data-split-file"))) {
            const first = sib.firstChild;
            if (first instanceof HTMLElement && first.matches('mark.search-highlight-cont[data-split-hl="cont"]')) {
              first.classList.add("search-highlight-current");
              sib = sib.nextElementSibling;
            } else {
              break;
            }
          }
        }
      }
    };
    queueMicrotask(applyCurrentMarkHighlight);
    const raf =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame(applyCurrentMarkHighlight)
        : undefined;
    let observerRaf: number | undefined;
    let observerMicrotask = false;
    let mo: MutationObserver | undefined;
    if (
      props.searchOpen &&
      cur &&
      q &&
      scrollRef &&
      typeof MutationObserver !== "undefined"
    ) {
      mo = new MutationObserver(() => {
        if (typeof requestAnimationFrame === "function") {
          if (observerRaf !== undefined) return;
          observerRaf = requestAnimationFrame(() => {
            observerRaf = undefined;
            applyCurrentMarkHighlight();
          });
        } else if (!observerMicrotask) {
          observerMicrotask = true;
          queueMicrotask(() => {
            observerMicrotask = false;
            applyCurrentMarkHighlight();
          });
        }
      });
      mo.observe(scrollRef, { childList: true, subtree: true });
    }
    onCleanup(() => {
      if (raf !== undefined && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(raf);
      }
      if (observerRaf !== undefined && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(observerRaf);
      }
      mo?.disconnect();
    });
  });

  // Effect 2: one-shot search navigation (runs only on query change / Next / Prev / search open)
  createEffect(() => {
    const navSeq = searchNavSeq();
    const isOpen = Boolean(props.searchOpen);
    const cur = untrack(activeMatch);
    const q = untrack(activeSearchQuery);
    if (!isOpen || !cur || !q || navSeq === 0 || !scrollRef) return;

    setStickBottom(false);

    let finished = false;
    let rafId: number | undefined;
    let settleRafId: number | undefined;
    let navTimer: ReturnType<typeof setTimeout> | undefined;
    let navObserver: MutationObserver | undefined;
    let settleFramesLeft = 6;
    let centeredOnce = false;
    let lastMarkTop = Number.NaN;

    const finish = (cancelVirtualScroll = false) => {
      if (finished) return;
      finished = true;
      if (cancelVirtualScroll) {
        (virtualizer as { cancelScroll?: () => void }).cancelScroll?.();
      }
      if (rafId !== undefined && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
        rafId = undefined;
      }
      if (settleRafId !== undefined && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(settleRafId);
        settleRafId = undefined;
      }
      if (navTimer !== undefined) {
        clearTimeout(navTimer);
        navTimer = undefined;
      }
      navObserver?.disconnect();
      navObserver = undefined;
      if (activeCancelSearchScroll === cancel) {
        activeCancelSearchScroll = null;
      }
    };

    const cancel = () => finish(true);
    activeCancelSearchScroll = cancel;

    const scheduleSettleCheck = (target: HTMLElement) => {
      if (finished || typeof requestAnimationFrame !== "function") {
        finish(false);
        return;
      }
      if (settleRafId !== undefined) return;
      settleRafId = requestAnimationFrame(() => {
        settleRafId = undefined;
        if (finished || !scrollRef || !target.isConnected) {
          finish(false);
          return;
        }
        const sr = scrollRef.getBoundingClientRect();
        const mr = target.getBoundingClientRect();
        if (sr.height <= 0 || mr.height <= 0) {
          finish(false);
          return;
        }
        const visible = isMarkVisibleInScroller(scrollRef, target);
        const drifted = !Number.isFinite(lastMarkTop) || Math.abs(mr.top - lastMarkTop) >= 2;
        if (!visible || drifted) {
          (virtualizer as { cancelScroll?: () => void }).cancelScroll?.();
          scrollMarkIntoCenter(scrollRef, target);
          lastMarkTop = target.getBoundingClientRect().top;
          settleFramesLeft -= 1;
          if (settleFramesLeft > 0) {
            scheduleSettleCheck(target);
            return;
          }
        }
        finish(false);
      });
    };

    const tryCenterTarget = (fallbackToRow = false) => {
      if (finished || !scrollRef) return;
      const row = scrollRef.querySelector(`[data-index="${cur.entryIdx}"]`) as HTMLElement | null;
      if (!row) return;
      const marks = Array.from(row.querySelectorAll("mark.search-highlight:not(.search-highlight-cont)"));
      const targetIdx =
        cur.occurrenceInEntry < marks.length
          ? cur.occurrenceInEntry
          : fallbackToRow && marks.length > 0
            ? marks.length - 1
            : -1;
      const target = targetIdx >= 0 ? (marks[targetIdx] as HTMLElement | undefined) : undefined;
      if (!target) {
        if (fallbackToRow && !centeredOnce) {
          (virtualizer as { cancelScroll?: () => void }).cancelScroll?.();
          scrollMarkIntoCenter(scrollRef, row);
          centeredOnce = true;
          finish(false);
        }
        return;
      }
      (virtualizer as { cancelScroll?: () => void }).cancelScroll?.();
      scrollMarkIntoCenter(scrollRef, target);
      centeredOnce = true;
      lastMarkTop = target.getBoundingClientRect().top;
      scheduleSettleCheck(target);
    };

    const existingRow = scrollRef.querySelector(`[data-index="${cur.entryIdx}"]`);
    if (!existingRow) {
      // Untracked: it reads the entries, and a later change of them must not repeat this jump.
      untrack(() => virtualizer.scrollToIndex(cur.entryIdx, { align: "center" }));
    } else {
      (virtualizer as { cancelScroll?: () => void }).cancelScroll?.();
    }

    queueMicrotask(() => tryCenterTarget(false));
    if (typeof requestAnimationFrame === "function") {
      rafId = requestAnimationFrame(() => {
        rafId = undefined;
        tryCenterTarget(false);
      });
    }
    if (typeof MutationObserver !== "undefined") {
      navObserver = new MutationObserver(() => {
        if (!centeredOnce) tryCenterTarget(false);
      });
      navObserver.observe(scrollRef, { childList: true, subtree: true });
    }
    navTimer = setTimeout(() => {
      tryCenterTarget(true);
      finish(false);
    }, 500);

    onCleanup(cancel);
  });

  createEffect(() => {
    void virtualizer.getTotalSize();
    if (stickBottom() && !activeSearchQuery() && scrollRef && props.entries.length > 0) {
      scrollRef.scrollTop = scrollRef.scrollHeight;
    }
  });

  const handleScroll = () => {
    if (!scrollRef) return;
    const gap = scrollRef.scrollHeight - scrollRef.scrollTop - scrollRef.clientHeight;
    setStickBottom(gap < 48);
    loadOlderIfAtTop();
  };

  const scrollToBottom = () => {
    cancelPendingSearchScroll();
    if (!scrollRef) return;
    scrollRef.scrollTop = scrollRef.scrollHeight;
    setStickBottom(true);
  };

  createEffect(() => {
    props.onRegisterApi?.({ scrollToBottom });
  });

  createEffect(() => {
    const el = scrollRef;
    if (!el) return;
    const onUserScrollIntent = () => cancelPendingSearchScroll();
    const onUserScrollKey = (e: KeyboardEvent) => {
      if (
        e.key === "End" ||
        e.key === "Home" ||
        e.key === "PageDown" ||
        e.key === "PageUp" ||
        e.key === "ArrowDown" ||
        e.key === "ArrowUp" ||
        e.key === " "
      ) {
        cancelPendingSearchScroll();
      }
    };
    el.addEventListener("wheel", onUserScrollIntent, { passive: true });
    el.addEventListener("touchstart", onUserScrollIntent, { passive: true });
    el.addEventListener("pointerdown", onUserScrollIntent, { passive: true });
    el.addEventListener("keydown", onUserScrollKey);
    onCleanup(() => {
      el.removeEventListener("wheel", onUserScrollIntent);
      el.removeEventListener("touchstart", onUserScrollIntent);
      el.removeEventListener("pointerdown", onUserScrollIntent);
      el.removeEventListener("keydown", onUserScrollKey);
    });
  });

  createEffect(() => {
    const len = props.entries.length;
    const last = props.entries[len - 1];
    // Track growing text/output lengths inside the last entry during streaming
    if (last?.kind === "assistant") {
      void last.blocks.length;
      const lastBlk = last.blocks[last.blocks.length - 1];
      if (lastBlk?.type === "text" || lastBlk?.type === "reasoning") {
        void lastBlk.text.length;
      } else if (lastBlk?.type === "tool_call") {
        void lastBlk.output.length;
        void lastBlk.argumentsText.length;
        void lastBlk.resultText?.length;
      }
    } else if (last?.kind === "tool_call") {
      void last.tool.output.length;
      void last.tool.argumentsText.length;
      void last.tool.resultText?.length;
    }
    if (stickBottom() && !activeSearchQuery() && scrollRef && len > 0) {
      const raf = requestAnimationFrame(() => {
        if (scrollRef) scrollRef.scrollTop = scrollRef.scrollHeight;
      });
      onCleanup(() => cancelAnimationFrame(raf));
    }
  });

  return (
    <div class="timeline-wrapper">
      <Show when={props.searchOpen}>
        <div class="timeline-search-bar" data-component="timeline-search">
          <Search size={14} class="text-dim-foreground shrink-0" />
          <input
            ref={searchInputRef}
            type="text"
            class="sidebar-search"
            aria-label={t("timeline.searchAria")}
            placeholder={t("timeline.searchPlaceholder")}
            value={searchQuery()}
            onInput={(e) => {
              setSearchQuery(e.currentTarget.value);
              setMatchCursor(0);
            }}
            onKeyDown={(e) => {
              if (isComposingKeyEvent(e)) return;
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                props.onCloseSearch?.();
              } else if (e.key === "Enter") {
                e.preventDefault();
                jumpToMatch(e.shiftKey ? -1 : 1);
              }
            }}
          />
          <span class="text-[13px] text-dim-foreground tabular-nums shrink-0" data-component="search-match-count">
            {searchOccurrences().length > 0
              ? t("timeline.searchMatchOf", {
                  current: matchCursor() + 1,
                  total: searchOccurrences().length,
                })
              : searchQuery().trim()
                ? t("timeline.searchZeroMatches")
                : ""}
          </span>
          <Button
            size="sm"
            variant="ghost"
            disabled={searchOccurrences().length === 0}
            aria-label={t("timeline.previousMatch")}
            onClick={() => jumpToMatch(-1)}
          >
            <ChevronUp size={14} />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={searchOccurrences().length === 0}
            aria-label={t("timeline.nextMatch")}
            onClick={() => jumpToMatch(1)}
          >
            <ChevronDown size={14} />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label={t("timeline.closeSearch")}
            onClick={() => props.onCloseSearch?.()}
          >
            <X size={14} />
          </Button>
          <LoadedHistoryNotice
            history={props.history}
            loadingAll={props.loadingAll}
            onLoadAll={props.onLoadAll}
            compact
          />
        </div>
      </Show>

      <div
        ref={scrollRef}
        class="timeline-scroll"
        role="log"
        tabIndex={0}
        aria-label={t("timeline.conversationLogAria")}
        aria-live="off"
        onScroll={handleScroll}
      >
        <Show
          when={props.entries.length > 0 || hasOlder(props.history)}
          fallback={
            <div class="timeline-empty-hero" data-component="empty-hero">
              <div class="empty-brand-mark" aria-hidden="true">
                <MareLogoMark size={24} />
              </div>
              <h1 class="hero-title">
                {props.loading ? t("timeline.loadingThread") : t("timeline.emptyHeroTitle")}
              </h1>
              <Show when={!props.loading && workspaceLabel()}>
                {(label) => (
                  <span class="empty-workspace-meta" title={props.workspaceCwd}>
                    <FolderGit2 size={13} aria-hidden="true" />
                    <span>{label()}</span>
                  </span>
                )}
              </Show>
            </div>
          }
        >
          <SearchHighlightProvider query={activeSearchQuery}>
            <div
              ref={innerRef}
              class="timeline-inner"
              style={{ height: `${virtualizer.getTotalSize()}px` }}
            >
              <Show when={hasOlder(props.history)}>
                <div
                  class="timeline-older"
                  data-component="older-history"
                  role="status"
                  style={{ height: `${OLDER_SENTINEL_HEIGHT}px` }}
                >
                  <Show when={props.history?.error} fallback={t("history.loadingEarlier")}>
                    <span>{t("history.loadEarlierFailed")}</span>
                    <Button size="sm" variant="ghost" onClick={() => props.onLoadOlder?.()}>
                      {t("history.retry")}
                    </Button>
                  </Show>
                </div>
              </Show>
              <For each={virtualizer.getVirtualItems().map((row) => row.key)}>
                {(key) => {
                  const vRow = () => virtualRows().get(key)!;
                  const entry = () => props.entries[vRow().index];
                  const isMatch = () => matchingEntryIndexSet().has(vRow().index);
                  const isCurrentMatch = () => activeMatchEntryIndex() === vRow().index;
                  const canRetryThis = () =>
                    !props.busy &&
                    Boolean(props.onRetryTurn) &&
                    vRow().index === props.entries.length - 1;
                  return (
                    <div
                      data-index={vRow().index}
                      ref={(el) => {
                        // measureElement also registers the row with the virtualizer's shared
                        // border-box ResizeObserver, which handles later size changes.
                        queueMicrotask(() => {
                          if (el.isConnected) virtualizer.measureElement(el);
                        });
                      }}
                      class={`entry-row ${isCurrentMatch() ? "entry-search-current" : isMatch() ? "entry-search-match" : ""}`}
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        width: "100%",
                        transform: `translateY(${vRow().start}px)`,
                      }}
                    >
                      <Show when={entry()}>
                        {(e) => (
                          <TimelineEntryView
                            entry={e()}
                            workspaceCwd={props.workspaceCwd}
                            searchQuery={activeSearchQuery()}
                            widthCols={props.widthCols}
                            presentations={props.presentations}
                            onRequestPresentation={props.onRequestPresentation}
                            expandSignal={props.expandSignal}
                            canFork={canForkTimelineEntry(
                              props.entries,
                              vRow().index,
                              hasOlder(props.history),
                              firstCompletedIdx(),
                            )}
                            onForkEntry={props.onForkEntry}
                            canRetry={canRetryThis()}
                            onRetryTurn={props.onRetryTurn}
                            onInspectChanges={props.onInspectChanges}
                            subagents={props.subagents}
                            onPeekSubagent={props.onPeekSubagent}
                            onSteerSubagent={props.onSteerSubagent}
                            onCancelSubagent={props.onCancelSubagent}
                          />
                        )}
                      </Show>
                    </div>
                  );
                }}
              </For>
            </div>
          </SearchHighlightProvider>
        </Show>
      </div>
      <Show when={!stickBottom() && props.entries.length > 0 && !props.hasPendingApproval}>
        <button
          type="button"
          class="jump-bottom-btn"
          aria-label={t("timeline.jumpToLatest")}
          title={t("timeline.jumpToLatest")}
          onClick={scrollToBottom}
        >
          <ArrowDown size={15} aria-hidden="true" />
        </button>
      </Show>
    </div>
  );
}
