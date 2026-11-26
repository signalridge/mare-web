import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { MareThemeProvider } from "@mare-web/node-renderer";
import { ApprovalCard } from "./components/ApprovalCard";
import { Composer } from "./components/Composer";
import { InteractionDialog } from "./components/InteractionDialog";
import { Sidebar } from "./components/Sidebar";
import { StatusBar } from "./components/StatusBar";
import { Timeline } from "./components/Timeline";
import { createMareStore, type MareStore } from "./state/store";
import { OverlaySurface } from "./surfaces/OverlaySurface";
import { measureViewport } from "./surfaces/viewport";
import { WidgetArea } from "./surfaces/WidgetArea";

export interface AppProps {
  store?: MareStore;
}

export function App(props: AppProps) {
  const store = props.store ?? createMareStore();
  const [sidebarOpen, setSidebarOpen] = createSignal(true);
  const [renaming, setRenaming] = createSignal(false);
  const [renameDraft, setRenameDraft] = createSignal("");
  let mainColRef: HTMLDivElement | undefined;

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
    window.addEventListener("resize", scheduleViewportSync);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisibility);
    onCleanup(() => {
      if (resizeTimer) clearTimeout(resizeTimer);
      observer?.disconnect();
      window.removeEventListener("resize", scheduleViewportSync);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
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
      <Sidebar
        open={sidebarOpen()}
        sessions={store.sessions()}
        activeSessionId={store.activeSession()?.session_id}
        onSelect={(sid) => void store.switchSession(sid)}
        onCreate={() => void store.createSession()}
        onFork={(sid) => void store.forkSession(sid)}
        onDelete={(sid) => void store.deleteSession(sid)}
      />

      <div ref={mainColRef} class="main-column">
        <header class="topbar">
          <div class="topbar-left">
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              onClick={() => setSidebarOpen((v) => !v)}
              title="Toggle sessions sidebar"
            >
              ☰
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
              {(cwd) => <span class="cwd-pill">{cwd()}</span>}
            </Show>
          </div>

          <div class="topbar-right">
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
                Reconnect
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

        <Timeline
          entries={store.timeline()}
          loading={store.sessionLoading()}
          widthCols={store.viewport().width}
          presentations={store.markdownPresentations()}
          onRequestPresentation={(docId, source) => void store.requestMarkdownPresentation(docId, source)}
        />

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
            canAnswerApprovals={store.capabilities().approvals && store.uiResponder()}
            onSelectModel={(ref) => store.selectModel(ref)}
            onSelectEffort={(eff) => store.selectEffort(eff)}
            onSelectPermission={(preset) => store.selectPermissionPreset(preset)}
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
                  style={{ padding: "0 4px" }}
                  onClick={() => store.dismissToast(t.id)}
                >
                  ✕
                </button>
              </div>
            )}
          </For>
        </div>
      </Show>
      </div>
    </MareThemeProvider>
  );
}
