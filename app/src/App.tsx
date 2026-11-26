import { Command, FolderGit2, PanelLeft, RefreshCw, X } from "lucide-solid";
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { MareThemeProvider } from "@mare-web/node-renderer";
import { ApprovalCard } from "./components/ApprovalCard";
import { Composer } from "./components/Composer";
import { InteractionDialog } from "./components/InteractionDialog";
import { Sidebar } from "./components/Sidebar";
import { StatusBar } from "./components/StatusBar";
import { Timeline } from "./components/Timeline";
import { createMareStore, type MareStore } from "./state/store";
import { CommandPalette, type PaletteItem } from "./surfaces/CommandPalette";
import { OverlaySurface } from "./surfaces/OverlaySurface";
import { measureViewport } from "./surfaces/viewport";
import { WidgetArea } from "./surfaces/WidgetArea";

export interface AppProps {
  store?: MareStore;
}

export function App(props: AppProps) {
  const store = props.store ?? createMareStore();
  const isNarrowViewport = () => typeof window !== "undefined" && window.innerWidth <= 760;
  const [sidebarOpen, setSidebarOpen] = createSignal(!isNarrowViewport());
  const [paletteOpen, setPaletteOpen] = createSignal(false);
  const [expandSignal, setExpandSignal] = createSignal({ seq: 0, expanded: false });
  const [renaming, setRenaming] = createSignal(false);
  const [renameDraft, setRenameDraft] = createSignal("");
  let mainColRef: HTMLDivElement | undefined;
  let sidebarToggleRef: HTMLButtonElement | undefined;
  let statusTriggers: { openModel: () => void; openPermission: () => void } | undefined;
  let composerApi: { focus: () => void; setDraft: (value: string) => void } | undefined;

  const closeSidebarIfNarrow = () => {
    if (isNarrowViewport()) {
      setSidebarOpen(false);
      queueMicrotask(() => sidebarToggleRef?.focus());
    }
  };

  const cycleModel = () => {
    const all = store.models();
    const pool = all.filter((m) => m.ready);
    const list = pool.length > 0 ? pool : all;
    if (list.length < 2) return;
    const curRef = store.currentModel()?.ref;
    const idx = curRef ? list.findIndex((m) => m.ref === curRef) : -1;
    const next = list[(idx + 1) % list.length];
    if (next) void store.selectModel(next.ref);
  };

  const stepEffort = (delta: -1 | 1) => {
    const efforts = store.currentModel()?.efforts ?? [];
    if (efforts.length === 0) return;
    const cur = store.currentEffort();
    const idx = cur ? efforts.indexOf(cur) : 0;
    const nextIdx = Math.max(0, Math.min(efforts.length - 1, idx + delta));
    const next = efforts[nextIdx];
    if (next && next !== cur) void store.selectEffort(next);
  };

  const toggleExpandAll = () => {
    setExpandSignal((prev) => ({ seq: prev.seq + 1, expanded: !prev.expanded }));
  };

  const paletteItems = createMemo<PaletteItem[]>(() => {
    const items: PaletteItem[] = [
      {
        id: "action:new-session",
        category: "Action",
        title: "New session",
        shortcut: "Ctrl+Shift+O",
        run: () => void store.createSession(),
      },
      {
        id: "action:toggle-sidebar",
        category: "Action",
        title: "Toggle sessions sidebar",
        shortcut: "Ctrl+B",
        run: () => void setSidebarOpen((v) => !v),
      },
      {
        id: "action:model-picker",
        category: "Action",
        title: "Select model & reasoning effort",
        shortcut: "Alt+P",
        run: () => statusTriggers?.openModel(),
      },
      {
        id: "action:cycle-model",
        category: "Action",
        title: "Cycle ready model",
        shortcut: "Alt+M",
        run: () => cycleModel(),
      },
      {
        id: "action:effort-up",
        category: "Action",
        title: "Raise reasoning effort",
        shortcut: "Alt+.",
        run: () => stepEffort(1),
      },
      {
        id: "action:effort-down",
        category: "Action",
        title: "Lower reasoning effort",
        shortcut: "Alt+,",
        run: () => stepEffort(-1),
      },
      {
        id: "action:permission-picker",
        category: "Action",
        title: "Switch permission preset",
        run: () => statusTriggers?.openPermission(),
      },
      {
        id: "action:toggle-expand",
        category: "Action",
        title: "Expand / collapse reasoning & tool cards",
        shortcut: "Ctrl+O",
        run: () => toggleExpandAll(),
      },
      {
        id: "action:focus-composer",
        category: "Action",
        title: "Focus message input",
        run: () => composerApi?.focus(),
      },
    ];
    if (store.busy()) {
      items.unshift({
        id: "action:cancel-turn",
        category: "Action",
        title: "Cancel active turn",
        shortcut: "Esc",
        run: () => void store.cancelTurn(),
      });
    }
    for (const cmd of store.commands()) {
      items.push({
        id: `cmd:${cmd.name}`,
        category: "Command",
        title: `/${cmd.name}${cmd.args ? ` ${cmd.args}` : ""}`,
        subtitle: cmd.description,
        run: () => {
          if (cmd.args) {
            composerApi?.setDraft(`/${cmd.name} `);
          } else {
            void store.sendPrompt(`/${cmd.name}`, "prompt");
          }
        },
      });
    }
    for (const sess of store.sessions().slice(0, 12)) {
      items.push({
        id: `session:${sess.session_id}`,
        category: "Session",
        title: sess.name || sess.session_id.slice(0, 8),
        subtitle: sess.cwd,
        run: () => void store.switchSession(sess.session_id),
      });
    }
    items.push(
      {
        id: "shortcut:palette",
        category: "Shortcut",
        title: "Command Palette / Shortcut Help",
        shortcut: "Ctrl+K / ?",
        run: () => void setPaletteOpen(true),
      },
      {
        id: "shortcut:steer",
        category: "Shortcut",
        title: "Steer running turn (in composer)",
        shortcut: "Ctrl+S",
        run: () => composerApi?.focus(),
      },
      {
        id: "shortcut:followup",
        category: "Shortcut",
        title: "Queue follow-up while running (in composer)",
        shortcut: "Alt+Enter",
        run: () => composerApi?.focus(),
      },
    );
    return items;
  });

  onMount(() => {
    store.start();
    const syncViewportNow = () => {
      if (mainColRef) {
        void store.setViewportAndInvalidate(measureViewport(mainColRef));
      }
    };
    syncViewportNow();
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    const scheduleViewportSync = () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(syncViewportNow, 150);
    };
    const observer =
      typeof ResizeObserver !== "undefined" && mainColRef
        ? new ResizeObserver(scheduleViewportSync)
        : null;
    if (observer && mainColRef) {
      observer.observe(mainColRef);
    }
    const onOnline = () => store.setNetworkAvailable(true);
    const onOffline = () => store.setNetworkAvailable(false);
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void store.probeOrReconnect();
      }
    };
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      const lower = e.key.toLowerCase();
      if (((e.metaKey || e.ctrlKey) && !e.altKey && lower === "k") || (e.altKey && !e.ctrlKey && !e.metaKey && lower === "x")) {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if (paletteOpen()) return;
      const hasModal = Boolean(store.overlay()?.open) || store.pendingDialogs().length > 0;
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && lower === "b") {
        e.preventDefault();
        setSidebarOpen((v) => !v);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && lower === "o") {
        e.preventDefault();
        void store.createSession();
        return;
      }
      if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && lower === "o") {
        e.preventDefault();
        toggleExpandAll();
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        if (lower === "p") {
          e.preventDefault();
          statusTriggers?.openModel();
          return;
        }
        if (lower === "m") {
          e.preventDefault();
          cycleModel();
          return;
        }
        if (e.key === ",") {
          e.preventDefault();
          stepEffort(-1);
          return;
        }
        if (e.key === ".") {
          e.preventDefault();
          stepEffort(1);
          return;
        }
      }
      if (e.key === "Escape" && !hasModal) {
        if (sidebarOpen() && isNarrowViewport()) {
          e.preventDefault();
          closeSidebarIfNarrow();
          return;
        }
        if (store.busy()) {
          e.preventDefault();
          void store.cancelTurn();
        }
      }
    };
    window.addEventListener("resize", scheduleViewportSync);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("keydown", onGlobalKeyDown);
    document.addEventListener("visibilitychange", onVisibility);
    onCleanup(() => {
      if (resizeTimer) clearTimeout(resizeTimer);
      observer?.disconnect();
      window.removeEventListener("resize", scheduleViewportSync);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("keydown", onGlobalKeyDown);
      document.removeEventListener("visibilitychange", onVisibility);
      if (!props.store) store.stop();
    });
  });

  const connLabel = () => {
    switch (store.connectionState()) {
      case "connected":
        return "Connected";
      case "connecting":
        return "Connecting…";
      case "reconnecting":
        return "Reconnecting…";
      case "auth_required":
        return "Login required";
      case "incompatible":
        return "Incompatible version";
      case "disconnected":
        return "Disconnected";
    }
  };

  const sessionTitle = () => {
    const s = store.activeSession();
    if (!s) return "mare";
    return s.name || s.session_id.slice(0, 8);
  };

  const startRename = () => {
    const s = store.activeSession();
    if (!s) return;
    setRenameDraft(s.name ?? "");
    setRenaming(true);
  };

  const commitRename = async () => {
    const s = store.activeSession();
    setRenaming(false);
    if (!s) return;
    const trimmed = renameDraft().trim();
    if (trimmed && trimmed !== s.name) {
      await store.renameSession(s.session_id, trimmed);
    }
  };

  return (
    <MareThemeProvider theme={store.theme()}>
      <div class="app-layout" data-component="mare-app">
      <a href="#main-timeline" class="skip-link">
        Skip to conversation
      </a>
      <Show when={sidebarOpen() && isNarrowViewport()}>
        <div
          class="sidebar-backdrop"
          data-component="sidebar-backdrop"
          onClick={closeSidebarIfNarrow}
        />
      </Show>
      <Sidebar
        open={sidebarOpen()}
        sessions={store.sessions()}
        activeSessionId={store.activeSession()?.session_id}
        onSelect={(sid) => {
          void store.switchSession(sid);
          closeSidebarIfNarrow();
        }}
        onCreate={() => {
          void store.createSession();
          closeSidebarIfNarrow();
        }}
        onFork={(sid) => {
          void store.forkSession(sid);
          closeSidebarIfNarrow();
        }}
        onDelete={(sid) => void store.deleteSession(sid)}
        onClose={closeSidebarIfNarrow}
      />

      <div ref={mainColRef} class="main-column">
        <header class="topbar">
          <div class="topbar-left">
            <button
              ref={sidebarToggleRef}
              type="button"
              class="btn btn-ghost btn-sm"
              onClick={() => setSidebarOpen((v) => !v)}
              aria-label="Toggle sessions sidebar"
              aria-expanded={sidebarOpen()}
              aria-controls="sessions-sidebar"
              title="Toggle sessions sidebar (Ctrl+B)"
            >
              <PanelLeft size={16} />
            </button>

            <Show
              when={!renaming()}
              fallback={
                <input
                  type="text"
                  class="sidebar-search"
                  style={{ width: "220px" }}
                  value={renameDraft()}
                  onInput={(e) => setRenameDraft(e.currentTarget.value)}
                  onBlur={() => void commitRename()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void commitRename();
                    if (e.key === "Escape") setRenaming(false);
                  }}
                />
              }
            >
              <button
                type="button"
                class="session-title-btn"
                onClick={startRename}
                title="Click to rename session"
              >
                {sessionTitle()}
              </button>
            </Show>

            <Show when={store.activeSession()?.cwd}>
              {(cwd) => (
                <span class="cwd-meta inline-flex items-center gap-1.5">
                  <FolderGit2 size={13} class="opacity-70 shrink-0" />
                  <span>{cwd()}</span>
                </span>
              )}
            </Show>
          </div>

          <div class="topbar-right">
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              aria-label="Open command palette"
              title="Command palette & shortcuts (Ctrl+K or ?)"
              onClick={() => setPaletteOpen(true)}
            >
              <Command size={13} />
              <span>K</span>
            </button>
            <Show when={store.connectionState() === "connected" && store.syncState() === "syncing"}>
              <span class="conn-badge">Syncing session…</span>
            </Show>
            <Show when={store.connectionState() === "connected" && store.syncState() === "error"}>
              <span class="conn-badge" style={{ color: "var(--warning)" }}>Sync error</span>
            </Show>
            <span class="conn-badge">
              <span class={`status-dot dot-${store.connectionState()}`} />
              <span>{connLabel()}</span>
            </span>
            <Show when={store.connectionState() !== "connected"}>
              <button type="button" class="btn btn-sm" onClick={() => store.reconnect()}>
                <RefreshCw size={13} />
                <span>Reconnect</span>
              </button>
            </Show>
          </div>
        </header>

        <Show when={store.connectionState() === "auth_required"}>
          <div class="auth-banner" role="alert">
            <div>
              <strong>Not authenticated.</strong> Run <code>mare web url</code> in your terminal and
              open the printed <code>/?token=...</code> link to establish a session cookie.
            </div>
            <button type="button" class="btn btn-sm" onClick={() => store.reconnect()}>
              Retry
            </button>
          </div>
        </Show>

        <Show when={store.connectionState() === "incompatible"}>
          <div class="auth-banner" role="alert" data-component="version-banner">
            <div>
              <strong>Incompatible mare RPC protocol version.</strong> Please upgrade{" "}
              <code>mare</code> or <code>mare-web</code>.
              <Show when={store.connectionDetail()}>
                {" "}
                <span style={{ color: "var(--text-muted)" }}>({store.connectionDetail()})</span>
              </Show>
            </div>
            <button type="button" class="btn btn-sm" onClick={() => store.reconnect()}>
              Retry
            </button>
          </div>
        </Show>

        <Show when={store.connectionState() === "disconnected" || store.connectionState() === "reconnecting"}>
          <div class="auth-banner" role="status">
            <div>
              Connection lost ({store.connectionDetail() || "retrying automatically"}). Make sure{" "}
              <code>mare --web</code> is running, or open the link from <code>mare web url</code>.
            </div>
            <button type="button" class="btn btn-sm" onClick={() => store.reconnect()}>
              Reconnect now
            </button>
          </div>
        </Show>

        <Show when={!store.uiResponder() && store.connectionState() === "connected"}>
          <div class="auth-banner" role="status" data-component="readonly-banner">
            <div>
              <strong>Read-only UI session.</strong> This connection does not hold the UI responder
              lease (interactive dialogs and approvals require local loopback or{" "}
              <code>remote_admin</code>).
            </div>
          </div>
        </Show>

        <main id="main-timeline" class="timeline-main" aria-label="Conversation">
          <Timeline
            entries={store.timeline()}
            loading={store.sessionLoading()}
            widthCols={store.viewport().width}
            presentations={store.markdownPresentations()}
            onRequestPresentation={(docId, source) => void store.requestMarkdownPresentation(docId, source)}
            onStarterPrompt={(prompt) => composerApi?.setDraft(prompt)}
            onOpenPalette={() => setPaletteOpen(true)}
            expandSignal={expandSignal()}
          />
        </main>

        <div class="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {store.busy() ? "Assistant is working" : `${connLabel()} · ${sessionTitle()}`}
        </div>

        <Show when={store.uiResponder() && store.pendingApprovals()[0]}>
          {(approval) => (
            <ApprovalCard
              approval={approval()}
              onAnswer={(decision, amendment, reason) =>
                store.answerApproval(approval().rpcId, decision, amendment, reason)
              }
            />
          )}
        </Show>

        <footer class="composer-area">
          <WidgetArea
            slot="above-editor"
            widgets={store.widgets()}
            widthCols={store.viewport().width}
          />
          <Composer
            disabled={store.connectionState() !== "connected" || !store.activeSession()}
            busy={store.busy()}
            queue={store.queue()}
            commands={store.commands()}
            onSend={(text, mode) => store.sendPrompt(text, mode)}
            onCancel={() => void store.cancelTurn()}
            onDeleteQueued={(id) => void store.deleteQueuedInput(id)}
            onOpenHelp={() => setPaletteOpen(true)}
            onRegisterApi={(api) => {
              composerApi = api;
            }}
          />

          <StatusBar
            model={store.currentModel()}
            models={store.models()}
            effort={store.currentEffort()}
            usage={store.usage()}
            permission={store.permission()}
            permissionPresets={store.permissionPresets()}
            statusSegments={store.statusSegments()}
            hostStatus={store.hostStatus()}
            busy={store.busy()}
            workingLabel={store.workingLabel()}
            canAnswerApprovals={store.capabilities().approvals && store.uiResponder()}
            onSelectModel={(ref) => store.selectModel(ref)}
            onSelectEffort={(eff) => store.selectEffort(eff)}
            onSelectPermission={(preset) => store.selectPermissionPreset(preset)}
            onRegisterTriggers={(api) => {
              statusTriggers = api;
            }}
          />
          <WidgetArea
            slot="below-editor"
            widgets={store.widgets()}
            widthCols={store.viewport().width}
          />
        </footer>
      </div>

      <OverlaySurface
        overlay={store.overlay()}
        widthCols={store.viewport().width}
        uiResponder={store.uiResponder()}
        onClose={store.closeOverlay}
        onGetKeymap={(ctx) => store.getKeymap(ctx)}
        onCallKeymap={(opts) => store.callKeymap(opts)}
      />
      <InteractionDialog
        dialog={store.uiResponder() ? store.pendingDialogs()[0] : undefined}
        onFetchSelectPreview={(sid, idx, tab) => store.fetchSelectPreview(sid, idx, tab)}
      />

      <Show when={store.toasts().length > 0}>
        <div class="toast-stack">
          <For each={store.toasts()}>
            {(t) => (
              <div class={`toast-item ${t.level}`}>
                <span>{t.text}</span>
                <button
                  type="button"
                  class="btn btn-ghost btn-sm"
                  aria-label="Dismiss notification"
                  style={{ padding: "2px 4px" }}
                  onClick={() => store.dismissToast(t.id)}
                >
                  <X size={13} />
                </button>
              </div>
            )}
          </For>
        </div>
      </Show>
      <CommandPalette
        open={paletteOpen()}
        onClose={() => setPaletteOpen(false)}
        items={paletteItems()}
      />
      </div>
    </MareThemeProvider>
  );
}
