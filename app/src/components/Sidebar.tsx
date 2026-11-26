import { createMemo, createSignal, For, Show } from "solid-js";
import type { SessionSummary } from "../rpc/types";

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
          <span>Sessions</span>
          <div style={{ display: "flex", "align-items": "center", gap: "6px" }}>
            <button type="button" class="btn btn-primary btn-sm" onClick={props.onCreate}>
              + New
            </button>
            <Show when={props.onClose}>
              <button
                type="button"
                class="btn btn-ghost btn-sm sidebar-close-btn"
                aria-label="Close sessions sidebar"
                onClick={() => props.onClose?.()}
              >
                ✕
              </button>
            </Show>
          </div>
        </div>
        <input
          type="text"
          class="sidebar-search"
          aria-label="Search sessions"
          placeholder="Search sessions…"
          value={query()}
          onInput={(e) => setQuery(e.currentTarget.value)}
        />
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
          <For each={filtered()}>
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
                        ⑂
                      </button>
                      <button
                        type="button"
                        class="btn btn-ghost btn-sm"
                        title="Delete session"
                        aria-label={`Delete session ${title()}`}
                        onClick={() => props.onDelete(session.session_id)}
                      >
                        ✕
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
        </Show>
      </div>
    </aside>
  );
}
