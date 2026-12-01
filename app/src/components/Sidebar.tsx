import { GitFork, Plus, Search, Trash2, X } from "lucide-solid";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import type { SessionSummary } from "../rpc/types";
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

function formatShortCwd(cwd: string): string {
  const parts = cwd.split(/[\\/]+/).filter(Boolean);
  if (parts.length <= 2) return parts.join("/") || cwd;
  return parts.slice(-2).join("/");
}

function sessionTimestampMs(s: SessionSummary): number | undefined {
  const raw = s.updated_at_ms ?? s.updated_at ?? s.created_at_ms ?? s.created_at;
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : undefined;
}

function formatRelativeTime(tsMs?: number): string {
  if (tsMs === undefined || !Number.isFinite(tsMs) || tsMs <= 0) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (diffSec < 60) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function getTimeBucket(tsMs?: number): "Today" | "Yesterday" | "Previous 7 days" | "Older" {
  if (tsMs === undefined || !Number.isFinite(tsMs) || tsMs <= 0) return "Older";
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const oneDay = 86_400_000;
  if (tsMs >= startOfToday) return "Today";
  if (tsMs >= startOfToday - oneDay) return "Yesterday";
  if (tsMs >= startOfToday - oneDay * 7) return "Previous 7 days";
  return "Older";
}

export interface SidebarProps {
  open: boolean;
  sessions: SessionSummary[];
  activeSessionId?: string;
  hasMore?: boolean;
  loadingMore?: boolean;
  onSelect: (sessionId: string) => void;
  onCreate: () => void;
  onFork: (sessionId: string) => void;
  onDelete: (sessionId: string) => void;
  onLoadMore?: () => void;
  onClose?: () => void;
  onDialogOpenChange?: (open: boolean) => void;
}

export function Sidebar(props: SidebarProps) {
  const [query, setQuery] = createSignal("");
  const [confirmDelete, setConfirmDelete] = createSignal<{ sessionId: string; title: string } | null>(null);
  let restoreSelectEl: HTMLButtonElement | null = null;
  let wasConfirmOpen = false;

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

  const filtered = createMemo(() => {
    const q = query().trim().toLowerCase();
    if (!q) return props.sessions;
    return props.sessions.filter(
      (s) =>
        (s.name ?? "").toLowerCase().includes(q) ||
        s.session_id.toLowerCase().includes(q) ||
        s.cwd.toLowerCase().includes(q),
    );
  });

  const grouped = createMemo(() => {
    const order: Array<"Today" | "Yesterday" | "Previous 7 days" | "Older"> = [
      "Today",
      "Yesterday",
      "Previous 7 days",
      "Older",
    ];
    const buckets = new Map<string, SessionSummary[]>();
    for (const s of filtered()) {
      const label = getTimeBucket(sessionTimestampMs(s));
      const list = buckets.get(label) ?? [];
      list.push(s);
      buckets.set(label, list);
    }
    return order
      .filter((label) => (buckets.get(label)?.length ?? 0) > 0)
      .map((label) => ({ label, items: buckets.get(label)! }));
  });

  return (
    <aside
      id="sessions-sidebar"
      class={`sidebar ${props.open ? "" : "collapsed"}`}
      data-component="sidebar"
      aria-label="Sessions"
      aria-hidden={!props.open}
    >
      <div class="sidebar-header">
        <div class="sidebar-brand">
          <div class="sidebar-brand-mark">
            <span class="sidebar-brand-icon" aria-hidden="true">
              <MareLogoMark size={15} />
            </span>
            <div class="flex flex-col leading-tight min-w-0">
              <span class="sidebar-brand-title">mare</span>
              <span class="sidebar-brand-sub">Sessions</span>
            </div>
          </div>
          <div class="flex items-center gap-1.5">
            <Button variant="primary" size="sm" aria-label="+ New" onClick={props.onCreate}>
              <Plus size={14} />
              <span>New</span>
            </Button>
            <Show when={props.onClose}>
              <Button
                variant="ghost"
                size="sm"
                class="sidebar-close-btn"
                aria-label="Close sessions sidebar"
                onClick={() => props.onClose?.()}
              >
                <X size={14} />
              </Button>
            </Show>
          </div>
        </div>
        <div class="sidebar-search-wrap">
          <span class="sidebar-search-icon" aria-hidden="true">
            <Search size={14} />
          </span>
          <input
            type="text"
            class="sidebar-search"
            aria-label="Search sessions"
            placeholder="Search sessions…"
            value={query()}
            onInput={(e) => setQuery(e.currentTarget.value)}
          />
        </div>
      </div>

      <div class="session-list">
        <Show
          when={filtered().length > 0}
          fallback={
            <div style={{ padding: "16px 10px", color: "var(--text-dim)", "font-size": "13px" }}>
              No sessions
            </div>
          }
        >
          <For each={grouped()}>
            {(group) => (
              <div class="flex flex-col gap-0.5">
                <div class="sidebar-group-label">{group.label}</div>
                <For each={group.items}>
                  {(session) => {
                    const isActive = () => session.session_id === props.activeSessionId;
                    const title = () => session.name || session.session_id.slice(0, 8);
                    return (
                      <div class={`session-item session-row ${isActive() ? "active" : ""}`}>
                        <button
                          type="button"
                          class="session-item-select"
                          aria-current={isActive() ? "true" : undefined}
                          onClick={() => props.onSelect(session.session_id)}
                        >
                          <div class="session-item-title-row">
                            <span class="session-item-title">
                              <Show when={session.status === "busy"}>
                                <span class="status-dot dot-running" style={{ "margin-right": "6px" }} />
                              </Show>
                              {title()}
                            </span>
                          </div>
                          <div class="session-item-meta">
                            <span>{formatShortCwd(session.cwd)}</span>
                            <span>{formatRelativeTime(sessionTimestampMs(session))}</span>
                          </div>
                        </button>
                        <div class="session-item-actions">
                          <button
                            type="button"
                            class="btn btn-ghost btn-sm"
                            title="Fork session"
                            aria-label={`Fork session ${title()}`}
                            onClick={() => props.onFork(session.session_id)}
                          >
                            <GitFork size={13} />
                          </button>
                          <button
                            type="button"
                            class="btn btn-ghost btn-sm"
                            title="Delete session"
                            aria-label={`Delete session ${title()}`}
                            onClick={(e) => {
                              restoreSelectEl =
                                (e.currentTarget
                                  .closest(".session-item")
                                  ?.querySelector("button.session-item-select") as HTMLButtonElement | null) ?? null;
                              setConfirmDelete({ sessionId: session.session_id, title: title() });
                            }}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                    );
                  }}
                </For>
              </div>
            )}
          </For>
        </Show>
        <Show when={props.hasMore && props.onLoadMore}>
          <div class="pt-2 px-1 pb-1">
            <Button
              size="sm"
              class="w-full justify-center"
              disabled={Boolean(props.loadingMore)}
              data-action="load-more-sessions"
              onClick={() => props.onLoadMore?.()}
            >
              {props.loadingMore ? "Loading…" : "Load more"}
            </Button>
          </div>
        </Show>
      </div>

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
                <AppDialogTitle>Delete session</AppDialogTitle>
              </AppDialogHeader>
              <AppDialogBody>
                <AppDialogDescription>
                  Delete session <strong>{target().title}</strong>? This action cannot be undone.
                </AppDialogDescription>
              </AppDialogBody>
              <AppDialogFooter>
                <Button onClick={() => setConfirmDelete(null)}>Cancel</Button>
                <Button
                  variant="danger"
                  onClick={() => {
                    const id = target().sessionId;
                    restoreSelectEl = null;
                    setConfirmDelete(null);
                    props.onDelete(id);
                  }}
                >
                  Delete
                </Button>
              </AppDialogFooter>
            </>
          )}
        </Show>
      </AppDialog>
    </aside>
  );
}
