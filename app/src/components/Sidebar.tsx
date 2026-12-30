import {
  Archive,
  ArchiveRestore,
  Blocks,
  ChevronDown,
  ChevronRight,
  GitFork,
  PanelLeft,
  Search,
  Server,
  SlidersHorizontal,
  SquarePen,
  Trash2,
  X,
} from "lucide-solid";
import { BidiLabel, stripBidiControls } from "@mare-web/node-renderer";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { t } from "../i18n";
import { formatRelativeTime, formatShortDuration, formatStatusLabel } from "../i18n/format";
import type { SessionSummary, SubagentSummary } from "../rpc/types";
import { resolveSessionDisplayTitle } from "../state/composerDrafts";
import type { DiffStatTotals } from "./tool-registry";
import { MareLogoMark } from "./MareLogoMark";
import { Button } from "./ui/button";
import {
  AppDialog,
  AppDialogBody,
  AppDialogDescription,
  AppDialogFooter,
  AppDialogHeader,
  AppDialogTitle,
} from "./ui/dialog";

export type StudioView = "thread" | "plugins" | "mcp" | "settings";

function formatShortCwd(cwd: string): string {
  const clean = stripBidiControls(cwd);
  const parts = clean.split(/[\\/]+/).filter(Boolean);
  if (parts.length <= 2) return parts.join("/") || clean;
  return parts.slice(-2).join("/");
}

function sessionTimestampMs(s: SessionSummary): number | undefined {
  const raw = s.updated_at_ms ?? s.created_at_ms;
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : undefined;
}

type TimeBucketKey = "today" | "yesterday" | "week" | "older";

function getTimeBucket(tsMs?: number): TimeBucketKey {
  if (tsMs === undefined || !Number.isFinite(tsMs) || tsMs <= 0) return "older";
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const oneDay = 86_400_000;
  if (tsMs >= startOfToday) return "today";
  if (tsMs >= startOfToday - oneDay) return "yesterday";
  if (tsMs >= startOfToday - oneDay * 7) return "week";
  return "older";
}

function timeBucketLabel(key: TimeBucketKey): string {
  switch (key) {
    case "today":
      return t("sidebar.bucketToday");
    case "yesterday":
      return t("sidebar.bucketYesterday");
    case "week":
      return t("sidebar.bucketWeek");
    case "older":
      return t("sidebar.bucketOlder");
  }
}

export interface SidebarChildNode {
  id: string;
  kind: "session" | "subagent";
  label: string;
  status: string;
  metaText: string;
  tooltip: string;
  depth?: number;
  directParentId?: string;
}

function resolveRootParentId(
  parentId: string | undefined,
  map: Map<string, SessionSummary>,
  selfId?: string,
): { rootId: string; depth: number } | undefined {
  if (!parentId || parentId === selfId || !map.has(parentId)) return undefined;
  const visited = new Set<string>();
  if (selfId) visited.add(selfId);
  let cur: string = parentId;
  let depth = 1;
  while (!visited.has(cur)) {
    visited.add(cur);
    const nextParent = map.get(cur)?.parent_session_id;
    if (!nextParent || !map.has(nextParent)) {
      return { rootId: cur, depth };
    }
    if (visited.has(nextParent)) {
      return nextParent === selfId ? undefined : { rootId: cur, depth };
    }
    cur = nextParent;
    depth += 1;
  }
  return undefined;
}

export interface SidebarProps {
  open: boolean;
  inert?: boolean;
  sessions: SessionSummary[];
  sessionPreviews?: Record<string, string>;
  forkedSessionIds?: ReadonlySet<string>;
  archivedSessions?: SessionSummary[];
  subagents?: SubagentSummary[];
  activeSessionId?: string;
  activeThreadDiffStats?: DiffStatTotals;
  focusedSubagentId?: string | null;
  activeView?: StudioView;
  onNavigateView?: (view: StudioView) => void;
  hasMore?: boolean;
  loadingMore?: boolean;
  hasMoreArchived?: boolean;
  loadingMoreArchived?: boolean;
  creatingSession?: boolean;
  onSelect: (sessionId: string) => void;
  onPeekSubagent?: (subagentId: string, parentSessionId?: string) => void;
  onCreate: () => void;
  onFork: (sessionId: string) => void;
  onArchive?: (sessionId: string) => void;
  onUnarchive?: (sessionId: string) => void;
  onDelete: (sessionId: string) => void;
  onLoadMore?: () => void;
  onRefreshArchived?: () => void;
  onLoadMoreArchived?: () => void;
  onToggleCollapse?: () => void;
  onClose?: () => void;
  onDialogOpenChange?: (open: boolean) => void;
  onRegisterApi?: (api: { focusFirst: () => void; openArchived: () => void; clearFilter?: () => void }) => void;
}

export function Sidebar(props: SidebarProps) {
  const [query, setQuery] = createSignal("");
  const [showArchived, setShowArchived] = createSignal(false);
  const [expandedParents, setExpandedParents] = createSignal<Record<string, boolean>>({});
  const [confirmDelete, setConfirmDelete] = createSignal<{ sessionId: string; title: string } | null>(null);
  let restoreSelectEl: HTMLButtonElement | null = null;
  let wasConfirmOpen = false;
  let closeBtnRef: HTMLButtonElement | undefined;
  let searchInputRef: HTMLInputElement | undefined;

  props.onRegisterApi?.({
    focusFirst: () => {
      if (closeBtnRef && typeof getComputedStyle === "function" && getComputedStyle(closeBtnRef).display !== "none") {
        closeBtnRef.focus();
      } else {
        searchInputRef?.focus();
      }
    },
    openArchived: () => {
      setShowArchived(true);
      props.onRefreshArchived?.();
    },
    clearFilter: () => {
      setQuery("");
    },
  });

  createEffect(() => {
    const isOpen = Boolean(confirmDelete());
    props.onDialogOpenChange?.(isOpen);
    if (wasConfirmOpen && !isOpen) {
      const target = restoreSelectEl;
      if (target && target.isConnected) {
        setTimeout(() => {
          if (restoreSelectEl === target && target.isConnected) {
            restoreSelectEl = null;
            target.focus();
          }
        }, 5);
      }
    }
    wasConfirmOpen = isOpen;
  });

  const sessionById = createMemo(() => {
    const map = new Map<string, SessionSummary>();
    for (const s of props.sessions) map.set(s.session_id, s);
    return map;
  });

  const unnamedNoPreviewCount = createMemo(() => {
    const previews = props.sessionPreviews;
    let count = 0;
    for (const s of props.sessions) {
      if (!s.name?.trim() && !previews?.[s.session_id]) count += 1;
    }
    return count;
  });

  const sessionTitleOf = (s: SessionSummary) =>
    resolveSessionDisplayTitle(s, props.sessionPreviews, unnamedNoPreviewCount() > 1);

  createEffect(() => {
    const activeSid = props.activeSessionId;
    if (!activeSid) return;
    const map = sessionById();
    const active = map.get(activeSid);
    const resolved = resolveRootParentId(active?.parent_session_id, map, activeSid);
    if (resolved) {
      setExpandedParents((prev) =>
        prev[resolved.rootId] ? prev : { ...prev, [resolved.rootId]: true },
      );
    }
  });

  const childrenByParent = createMemo(() => {
    const byParent = new Map<string, SidebarChildNode[]>();
    const map = sessionById();
    const directChildren = new Map<string, SidebarChildNode[]>();
    const seenByRoot = new Map<string, Map<string, SidebarChildNode>>();

    const addChild = (rootId: string, directParentId: string, node: SidebarChildNode) => {
      let rootSeen = seenByRoot.get(rootId);
      if (!rootSeen) {
        rootSeen = new Map();
        seenByRoot.set(rootId, rootSeen);
      }
      const existing = rootSeen.get(node.id);
      if (existing) {
        existing.kind = node.kind;
        existing.label = node.label || existing.label;
        existing.status = node.status;
        existing.metaText = node.metaText || existing.metaText;
        existing.tooltip = node.tooltip || existing.tooltip;
        existing.directParentId = node.directParentId || existing.directParentId;
        return;
      }
      const entry: SidebarChildNode = { ...node, directParentId };
      rootSeen.set(node.id, entry);
      const list = directChildren.get(directParentId) ?? [];
      list.push(entry);
      directChildren.set(directParentId, list);
    };

    for (const s of props.sessions) {
      const resolved = resolveRootParentId(s.parent_session_id, map, s.session_id);
      if (!resolved) continue;
      const label = resolveSessionDisplayTitle(s, props.sessionPreviews, true);
      const status = s.status === "busy" ? "running" : "idle";
      const knownSubagent = (props.subagents ?? []).some((sa) => sa.subagent_id === s.session_id);
      addChild(resolved.rootId, s.parent_session_id!, {
        id: s.session_id,
        kind: knownSubagent ? "subagent" : "session",
        label,
        status,
        metaText: formatRelativeTime(sessionTimestampMs(s)) || formatStatusLabel(status),
        tooltip: `${label}\n${s.session_id}`,
      });
    }

    for (const sa of props.subagents ?? []) {
      const parentId = sa.parent_session_id ?? props.activeSessionId;
      if (!parentId || !map.has(parentId)) continue;
      const resolved = resolveRootParentId(parentId, map);
      const rootId = resolved ? resolved.rootId : parentId;
      const label = sa.label || sa.name || sa.task || sa.subagent_id.slice(0, 10);
      const elapsed = formatShortDuration(sa.started_at_ms, sa.ended_at_ms);
      addChild(rootId, parentId, {
        id: sa.subagent_id,
        kind: "subagent",
        label,
        status: sa.status,
        metaText: elapsed || formatStatusLabel(sa.status),
        tooltip: [label, sa.type ? `[${sa.type}]` : "", formatStatusLabel(sa.status), sa.task || ""].filter(Boolean).join(" · "),
      });
    }

    for (const rootId of seenByRoot.keys()) {
      const flat: SidebarChildNode[] = [];
      const visited = new Set<string>([rootId]);
      const visit = (parentId: string, depth: number) => {
        for (const child of directChildren.get(parentId) ?? []) {
          if (visited.has(child.id)) continue;
          visited.add(child.id);
          flat.push({ ...child, depth });
          visit(child.id, depth + 1);
        }
      };
      visit(rootId, 1);
      for (const node of seenByRoot.get(rootId)!.values()) {
        if (!visited.has(node.id)) {
          visited.add(node.id);
          flat.push({ ...node, depth: 1 });
          visit(node.id, 2);
        }
      }
      if (flat.length > 0) {
        byParent.set(rootId, flat);
      }
    }

    return byParent;
  });

  const sessionMatchesQuery = (s: SessionSummary, q: string) =>
    (s.name ?? "").toLowerCase().includes(q) ||
    (props.sessionPreviews?.[s.session_id] ?? "").toLowerCase().includes(q) ||
    s.session_id.toLowerCase().includes(q) ||
    s.cwd.toLowerCase().includes(q);

  const filteredArchived = createMemo(() => {
    const list = props.archivedSessions ?? [];
    const q = query().trim().toLowerCase();
    if (!q) return list;
    return list.filter((s) => sessionMatchesQuery(s, q));
  });

  const filteredRoots = createMemo(() => {
    const map = sessionById();
    const roots = props.sessions.filter(
      (s) => !resolveRootParentId(s.parent_session_id, map, s.session_id),
    );
    const q = query().trim().toLowerCase();
    if (!q) return roots;
    const childMap = childrenByParent();
    return roots.filter((root) => {
      if (sessionMatchesQuery(root, q)) return true;
      const kids = childMap.get(root.session_id) ?? [];
      return kids.some(
        (k) => k.label.toLowerCase().includes(q) || k.id.toLowerCase().includes(q),
      );
    });
  });

  const grouped = createMemo(() => {
    const order: TimeBucketKey[] = ["today", "yesterday", "week", "older"];
    const buckets = new Map<TimeBucketKey, SessionSummary[]>();
    for (const s of filteredRoots()) {
      const key = getTimeBucket(sessionTimestampMs(s));
      const list = buckets.get(key) ?? [];
      list.push(s);
      buckets.set(key, list);
    }
    return order
      .filter((key) => (buckets.get(key)?.length ?? 0) > 0)
      .map((key) => ({ key, label: timeBucketLabel(key), items: buckets.get(key)! }));
  });

  const toggleParentTree = (parentId: string, currentlyExpanded: boolean) => {
    setExpandedParents((prev) => ({ ...prev, [parentId]: !currentlyExpanded }));
  };

  return (
    <aside
      id="sessions-sidebar"
      class={`sidebar ${props.open ? "" : "collapsed"}`}
      data-component="sidebar"
      aria-label={t("sidebar.regionAria")}
      aria-hidden={!props.open}
      inert={!props.open || Boolean(props.inert)}
    >
      <div class="sidebar-header">
        <div class="sidebar-brand">
          <div class="sidebar-brand-mark">
            <MareLogoMark size={17} />
            <span class="sidebar-brand-title">mare</span>
          </div>
          <div class="flex items-center gap-1">
            <Show when={props.onToggleCollapse}>
              <button
                type="button"
                class="icon-btn btn-icon-sm sidebar-collapse-btn"
                aria-label={t("sidebar.collapseAria")}
                title={t("sidebar.collapseTitle")}
                onClick={() => props.onToggleCollapse?.()}
              >
                <PanelLeft size={15} aria-hidden="true" />
              </button>
            </Show>
            <Show when={props.onClose}>
              <button
                ref={closeBtnRef}
                type="button"
                class="icon-btn btn-icon-sm sidebar-close-btn"
                aria-label={t("sidebar.closeAria")}
                onClick={() => props.onClose?.()}
              >
                <X size={15} aria-hidden="true" />
              </button>
            </Show>
          </div>
        </div>
        <button
          type="button"
          class="sidebar-new-btn"
          aria-label={t("sidebar.newThread")}
          title={t("sidebar.newThreadTitle")}
          disabled={props.creatingSession}
          onClick={() => {
            setQuery("");
            props.onCreate();
          }}
        >
          <SquarePen size={14} aria-hidden="true" />
          <span>{t("sidebar.newThread")}</span>
        </button>
        <div class="sidebar-search-wrap">
          <span class="sidebar-search-icon" aria-hidden="true">
            <Search size={13} />
          </span>
          <input
            ref={searchInputRef}
            type="text"
            class="sidebar-search"
            aria-label={t("sidebar.searchAria")}
            placeholder={t("sidebar.searchPlaceholder")}
            value={query()}
            onInput={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                if (query()) {
                  setQuery("");
                } else {
                  e.currentTarget.blur();
                }
              }
            }}
          />
        </div>
      </div>

      <div class="session-list">
        <Show
          when={filteredRoots().length > 0}
          fallback={
            <div style={{ padding: "16px 10px", color: "var(--text-dim)", "font-size": "13px" }}>
              <Show when={query().trim()} fallback={t("sidebar.noSessions")}>
                <div class="flex flex-col items-start gap-2">
                  <span>{t("sidebar.noMatchingSessions")}</span>
                  <button
                    type="button"
                    class="btn btn-sm"
                    onClick={() => setQuery("")}
                  >
                    {t("sidebar.clearFilter")}
                  </button>
                </div>
              </Show>
            </div>
          }
        >
          <For each={grouped()}>
            {(group, groupIdx) => {
              const labelId = `sidebar-group-${groupIdx()}`;
              return (
                <div class="flex flex-col gap-0.5">
                  <div id={labelId} class="sidebar-group-label">{group.label}</div>
                  <ul class="list-none m-0 p-0 flex flex-col gap-0.5" aria-labelledby={labelId}>
                    <For each={group.items}>
                      {(session) => {
                        const isActive = () =>
                          session.session_id === props.activeSessionId &&
                          (props.activeView ?? "thread") === "thread";
                        const title = () => sessionTitleOf(session);
                        const relTime = () => formatRelativeTime(sessionTimestampMs(session));
                        const activeDiffStats = () => {
                          if (
                            session.session_id !== props.activeSessionId ||
                            !props.activeThreadDiffStats
                          ) {
                            return null;
                          }
                          const { adds, dels } = props.activeThreadDiffStats;
                          return adds > 0 || dels > 0 ? { adds, dels } : null;
                        };
                        const shortCwd = () => formatShortCwd(session.cwd);
                        const rowTooltip = () =>
                          [
                            `${title()} (${session.session_id.slice(0, 8)})`,
                            `${shortCwd()} · ${stripBidiControls(session.cwd)}`,
                            relTime(),
                          ]
                            .filter(Boolean)
                            .join("\n");
                        const allChildren = () => childrenByParent().get(session.session_id) ?? [];
                        const visibleChildren = () => {
                          const q = query().trim().toLowerCase();
                          const list = allChildren();
                          if (!q || sessionMatchesQuery(session, q)) return list;
                          return list.filter(
                            (c) => c.label.toLowerCase().includes(q) || c.id.toLowerCase().includes(q),
                          );
                        };
                        const hasRunningChild = () =>
                          allChildren().some((c) => c.status === "running");
                        const hasActiveChild = () =>
                          allChildren().some(
                            (c) => c.kind === "session" && c.id === props.activeSessionId,
                          );
                        const isTreeExpanded = () => {
                          if (allChildren().length === 0) return false;
                          if (query().trim() && visibleChildren().length > 0 && !sessionMatchesQuery(session, query().trim().toLowerCase())) {
                            return true;
                          }
                          if (hasActiveChild()) return true;
                          const manual = expandedParents()[session.session_id];
                          return manual !== undefined ? manual : hasRunningChild();
                        };
                        const childGroupLabel = () => {
                          const kids = allChildren();
                          const hasSession = kids.some((c) => c.kind === "session");
                          const hasSubagent = kids.some((c) => c.kind === "subagent");
                          if (hasSession && hasSubagent) return t("sidebar.groupChildThreads");
                          return hasSubagent
                            ? t("sidebar.groupSubagents")
                            : t("sidebar.groupForkedSessions");
                        };
                        return (
                          <li class="sidebar-tree-group">
                            <div class={`session-item session-row ${isActive() ? "active" : ""}`}>
                              <Show when={allChildren().length > 0}>
                                <button
                                  type="button"
                                  class="sidebar-tree-chevron"
                                  aria-label={
                                    isTreeExpanded()
                                      ? t("sidebar.collapseChildrenAria", {
                                          group: childGroupLabel(),
                                          title: title(),
                                        })
                                      : t("sidebar.expandChildrenAria", {
                                          group: childGroupLabel(),
                                          title: title(),
                                        })
                                  }
                                  aria-expanded={isTreeExpanded()}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleParentTree(session.session_id, isTreeExpanded());
                                  }}
                                >
                                  {isTreeExpanded() ? (
                                    <ChevronDown size={12} aria-hidden="true" />
                                  ) : (
                                    <ChevronRight size={12} aria-hidden="true" />
                                  )}
                                </button>
                              </Show>
                              <button
                                type="button"
                                class="session-item-select"
                                aria-current={isActive() ? "true" : undefined}
                                title={rowTooltip()}
                                onClick={() => props.onSelect(session.session_id)}
                              >
                                <span class="session-item-title">
                                  <Show when={session.status === "busy"}>
                                    <span class="status-dot dot-running" aria-hidden="true" />
                                    <span class="sr-only">{t("sidebar.runningSrPrefix")}</span>
                                  </Show>
                                  <span class="truncate">{title()}</span>
                                </span>
                                <Show
                                  when={activeDiffStats()}
                                  fallback={
                                    <Show when={relTime()}>
                                      <span class="session-item-time">{relTime()}</span>
                                    </Show>
                                  }
                                >
                                  {(stats) => (
                                    <span
                                      class="session-item-time session-item-diff"
                                      data-component="session-diff-counter"
                                    >
                                      <Show when={stats().adds > 0}>
                                        <span class="file-stat-add">+{stats().adds}</span>
                                      </Show>
                                      <Show when={stats().dels > 0}>
                                        <span class="file-stat-del">-{stats().dels}</span>
                                      </Show>
                                    </span>
                                  )}
                                </Show>
                              </button>
                              <div class="session-item-actions">
                                <button
                                  type="button"
                                  class="icon-btn btn-icon-sm session-action-btn"
                                  title={t("sidebar.forkSessionTitle")}
                                  aria-label={t("sidebar.forkSessionAria", { title: title() })}
                                  onClick={() => props.onFork(session.session_id)}
                                >
                                  <GitFork size={13} aria-hidden="true" />
                                </button>
                                <Show when={props.onArchive}>
                                  <button
                                    type="button"
                                    class="icon-btn btn-icon-sm session-action-btn"
                                    data-action="archive-session"
                                    title={t("sidebar.archiveSessionTitle")}
                                    aria-label={t("sidebar.archiveSessionAria", { title: title() })}
                                    onClick={() => props.onArchive?.(session.session_id)}
                                  >
                                    <Archive size={13} aria-hidden="true" />
                                  </button>
                                </Show>
                                <button
                                  type="button"
                                  class="icon-btn btn-icon-sm session-action-btn"
                                  title={t("sidebar.deleteSessionTitle")}
                                  aria-label={t("sidebar.deleteSessionAria", { title: title() })}
                                  onClick={(e) => {
                                    restoreSelectEl =
                                      (e.currentTarget
                                        .closest(".session-item")
                                        ?.querySelector("button.session-item-select") as HTMLButtonElement | null) ?? null;
                                    setConfirmDelete({ sessionId: session.session_id, title: title() });
                                  }}
                                >
                                  <Trash2 size={13} aria-hidden="true" />
                                </button>
                              </div>
                            </div>
                            <Show when={isTreeExpanded() && visibleChildren().length > 0}>
                              <div class="sidebar-tree-children" data-component="sidebar-child-tree">
                                <For each={visibleChildren()}>
                                  {(child) => {
                                    const childDot = () =>
                                      child.status === "running"
                                        ? "dot-running"
                                        : child.status === "completed"
                                          ? "dot-completed"
                                          : child.status === "failed" || child.status === "error"
                                            ? "dot-error"
                                            : "dot-denied";
                                    const isChildSessionActive = () =>
                                      child.kind === "session" &&
                                      child.id === props.activeSessionId &&
                                      (props.activeView ?? "thread") === "thread";
                                    const isFocused = () =>
                                      isChildSessionActive() || props.focusedSubagentId === child.id;
                                    return (
                                      <button
                                        type="button"
                                        class={`sidebar-tree-child ${child.kind === "session" ? "session-item" : ""} ${isFocused() ? "active" : ""}`}
                                        data-tree-depth={child.depth ?? 1}
                                        style={
                                          (child.depth ?? 1) > 1
                                            ? { "padding-left": `${8 + Math.min((child.depth ?? 1) - 1, 4) * 12}px` }
                                            : undefined
                                        }
                                        aria-current={isChildSessionActive() ? "true" : undefined}
                                        title={child.tooltip ? stripBidiControls(child.tooltip) : undefined}
                                        aria-label={
                                          child.kind === "session"
                                            ? t("sidebar.openForkedAria", {
                                                title: stripBidiControls(child.label),
                                              })
                                            : t("sidebar.peekChildAria", {
                                                title: stripBidiControls(child.label),
                                              })
                                        }
                                        onClick={() => {
                                          if (child.kind === "session") {
                                            props.onSelect(child.id);
                                          } else if (props.onPeekSubagent) {
                                            const peekParentId = child.directParentId ?? session.session_id;
                                            if (peekParentId !== props.activeSessionId) {
                                              props.onSelect(peekParentId);
                                            }
                                            props.onPeekSubagent(child.id, peekParentId);
                                          } else {
                                            props.onSelect(child.id);
                                          }
                                        }}
                                      >
                                        <span class={`status-dot ${childDot()}`} aria-hidden="true" />
                                        <span class="sidebar-tree-child-label"><BidiLabel text={child.label} /></span>
                                        <span class="sidebar-tree-child-meta tabular-nums">{child.metaText}</span>
                                      </button>
                                    );
                                  }}
                                </For>
                              </div>
                            </Show>
                          </li>
                        );
                      }}
                    </For>
                  </ul>
                </div>
              );
            }}
          </For>
        </Show>
        <Show when={props.hasMore && props.onLoadMore}>
          <div class="pt-2 px-1 pb-1">
            <Button
              size="sm"
              variant="ghost"
              class="w-full justify-center"
              disabled={Boolean(props.loadingMore)}
              data-action="load-more-sessions"
              onClick={() => props.onLoadMore?.()}
            >
              {props.loadingMore ? t("sidebar.loading") : t("sidebar.loadMore")}
            </Button>
          </div>
        </Show>

        <Show when={props.onRefreshArchived || props.onUnarchive || (props.archivedSessions?.length ?? 0) > 0}>
          <div class="pt-2 mt-2 border-t border-[var(--border)] px-1">
            <button
              type="button"
              class={`sidebar-utility-btn w-full justify-between ${showArchived() ? "active" : ""}`}
              data-action="toggle-archived-sessions"
              aria-expanded={showArchived()}
              onClick={() => {
                const next = !showArchived();
                setShowArchived(next);
                if (next) props.onRefreshArchived?.();
              }}
            >
              <span class="inline-flex items-center gap-2">
                <Archive size={13} aria-hidden="true" />
                <span>{t("sidebar.archivedSessions")}</span>
              </span>
              <Show when={(props.archivedSessions?.length ?? 0) > 0}>
                <span class="text-[11px] text-dim-foreground tabular-nums">
                  {props.archivedSessions!.length}
                </span>
              </Show>
            </button>

            <Show when={showArchived()}>
              <div class="mt-1 flex flex-col gap-0.5" data-component="archived-sessions-list">
                <Show
                  when={filteredArchived().length > 0}
                  fallback={
                    <div class="px-2 py-2 text-[12.5px] text-dim-foreground">
                      {t("sidebar.noArchivedSessions")}
                    </div>
                  }
                >
                  <For each={filteredArchived()}>
                    {(arch) => {
                      const archTitle = () =>
                        resolveSessionDisplayTitle(arch, props.sessionPreviews, true);
                      const archTime = () => formatRelativeTime(sessionTimestampMs(arch));
                      return (
                        <div class="session-item session-row" data-archived-session-id={arch.session_id}>
                          <div class="session-item-select" title={`${archTitle()} (${arch.session_id.slice(0, 8)})`}>
                            <span class="session-item-title">
                              <span class="truncate"><BidiLabel text={archTitle()} /></span>
                            </span>
                            <Show when={archTime()}>
                              <span class="session-item-time">{archTime()}</span>
                            </Show>
                          </div>
                          <div class="session-item-actions" style={{ opacity: 1 }}>
                            <Show when={props.onUnarchive}>
                              <button
                                type="button"
                                class="icon-btn btn-icon-sm session-action-btn"
                                data-action="unarchive-session"
                                title={t("sidebar.unarchiveSessionTitle")}
                                aria-label={t("sidebar.unarchiveSessionAria", { title: archTitle() })}
                                onClick={() => props.onUnarchive?.(arch.session_id)}
                              >
                                <ArchiveRestore size={13} aria-hidden="true" />
                              </button>
                            </Show>
                            <button
                              type="button"
                              class="icon-btn btn-icon-sm session-action-btn"
                              title={t("sidebar.deleteArchivedTitle")}
                              aria-label={t("sidebar.deleteArchivedAria", { title: archTitle() })}
                              onClick={(e) => {
                                restoreSelectEl = e.currentTarget as HTMLButtonElement;
                                setConfirmDelete({ sessionId: arch.session_id, title: archTitle() });
                              }}
                            >
                              <Trash2 size={13} aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      );
                    }}
                  </For>
                  <Show when={props.hasMoreArchived && props.onLoadMoreArchived}>
                    <Button
                      size="sm"
                      variant="ghost"
                      class="w-full justify-center mt-1"
                      disabled={Boolean(props.loadingMoreArchived)}
                      data-action="load-more-archived-sessions"
                      onClick={() => props.onLoadMoreArchived?.()}
                    >
                      {props.loadingMoreArchived ? t("sidebar.loading") : t("sidebar.loadMoreArchived")}
                    </Button>
                  </Show>
                </Show>
              </div>
            </Show>
          </div>
        </Show>
      </div>

      <Show when={props.onNavigateView}>
        <nav class="sidebar-utility-footer" aria-label={t("sidebar.navAria")}>
          <button
            type="button"
            class={`sidebar-utility-btn ${props.activeView === "plugins" ? "active" : ""}`}
            aria-current={props.activeView === "plugins" ? "page" : undefined}
            onClick={() => props.onNavigateView?.("plugins")}
          >
            <Blocks size={14} />
            <span>{t("sidebar.plugins")}</span>
          </button>
          <button
            type="button"
            class={`sidebar-utility-btn ${props.activeView === "mcp" ? "active" : ""}`}
            aria-current={props.activeView === "mcp" ? "page" : undefined}
            onClick={() => props.onNavigateView?.("mcp")}
          >
            <Server size={14} />
            <span>{t("sidebar.mcpServers")}</span>
          </button>
          <button
            type="button"
            class={`sidebar-utility-btn ${props.activeView === "settings" ? "active" : ""}`}
            aria-current={props.activeView === "settings" ? "page" : undefined}
            onClick={() => props.onNavigateView?.("settings")}
          >
            <SlidersHorizontal size={14} />
            <span>{t("sidebar.settings")}</span>
          </button>
        </nav>
      </Show>

      <AppDialog
        open={Boolean(confirmDelete())}
        onOpenChange={(open) => {
          if (!open) setConfirmDelete(null);
        }}
        role="alertdialog"
        dataComponent="delete-session-dialog"
        onCloseAutoFocus={(e) => {
          const target = restoreSelectEl;
          restoreSelectEl = null;
          if (target && target.isConnected) {
            e.preventDefault();
            target.focus();
          }
        }}
      >
        <Show when={confirmDelete()}>
          {(target) => (
            <>
              <AppDialogHeader>
                <AppDialogTitle>{t("sidebar.deleteDialogTitle")}</AppDialogTitle>
              </AppDialogHeader>
              <AppDialogBody>
                <AppDialogDescription>
                  {t("sidebar.deleteDialogBodyBefore")} <strong>{target().title}</strong>
                  {t("sidebar.deleteDialogBodyAfter")}
                </AppDialogDescription>
              </AppDialogBody>
              <AppDialogFooter>
                <Button onClick={() => setConfirmDelete(null)}>{t("sidebar.cancel")}</Button>
                <Button
                  variant="danger"
                  onClick={() => {
                    const id = target().sessionId;
                    restoreSelectEl = null;
                    setConfirmDelete(null);
                    props.onDelete(id);
                  }}
                >
                  {t("sidebar.delete")}
                </Button>
              </AppDialogFooter>
            </>
          )}
        </Show>
      </AppDialog>
    </aside>
  );
}
