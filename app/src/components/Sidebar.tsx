import { GitFork, Plus, Search, Sparkles, Trash2, X } from "lucide-solid";
import { createMemo, createSignal, For, Show } from "solid-js";
import type { SessionSummary } from "../rpc/types";
import { Button } from "./ui/button";

function formatRelativeTime(tsMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (diffSec < 60) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function getTimeBucket(tsMs: number): "Today" | "Yesterday" | "Previous 7 days" | "Older" {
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
  onSelect: (sessionId: string) => void;
  onCreate: () => void;
  onFork: (sessionId: string) => void;
  onDelete: (sessionId: string) => void;
  onClose?: () => void;
}

export function Sidebar(props: SidebarProps) {
  const [query, setQuery] = createSignal("");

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
      const label = getTimeBucket(s.updated_at_ms);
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
              <Sparkles size={13} />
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
            <div style={{ padding: "16px 10px", color: "var(--text-dim)", "font-size": "12.5px" }}>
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
                      <div
                        class={`session-item ${isActive() ? "active" : ""}`}
                        role="button"
                        tabIndex={0}
                        onClick={() => props.onSelect(session.session_id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            props.onSelect(session.session_id);
                          }
                        }}
                      >
                        <div class="session-item-title-row">
                          <span class="session-item-title">
                            <Show when={session.status === "busy"}>
                              <span class="status-dot dot-running" style={{ "margin-right": "6px" }} />
                            </Show>
                            {title()}
                          </span>
                          <div class="session-item-actions" onClick={(e) => e.stopPropagation()}>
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
                              onClick={() => props.onDelete(session.session_id)}
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>
                        <div class="session-item-meta">
                          <span>{session.cwd.split("/").slice(-2).join("/")}</span>
                          <span>{formatRelativeTime(session.updated_at_ms)}</span>
                        </div>
                      </div>
                    );
                  }}
                </For>
              </div>
            )}
          </For>
        </Show>
      </div>
    </aside>
  );
}
