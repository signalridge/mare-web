import { createSignal } from "solid-js";
import { applyThemeToDocument, type ThemeSnapshot, type WireNode } from "@mare-web/node-renderer";
import { runViewTransition } from "../lib/utils";
import { MareRpcClient, RpcCallError, type ConnectionState, type RpcClientOptions } from "../rpc/client";
import type {
  AgentEventEnvelope,
  ApprovalDecision,
  ApprovalRequestParams,
  ApprovalRequestResult,
  BaselineActiveItem,
  CommandInfo,
  FsListEntry,
  InitializeResult,
  KeymapSnapshot,
  LiveSession,
  MarkdownPresentationSnapshot,
  MarkdownPresenterInfo,
  McpElicitationParams,
  ModelInfo,
  PermissionPresetEntry,
  PermissionStateSnapshot,
  QueuedInput,
  RequestId,
  ServerInfo,
  SessionItem,
  SessionSummary,
  SnapshotNotification,
  StatusSnapshot,
  SubagentSummary,
  UiAttachResult,
  UiComponentUpdateParams,
  UiConfirmParams,
  UiEditorConfigParams,
  UiEditorHintParams,
  UiEditorParams,
  UiEditorStateParams,
  UiInputParams,
  UiNotifyParams,
  UiOverlayParams,
  UiQuestionsParams,
  UiQuestionsResult,
  UiSelectCloseParams,
  UiSelectParams,
  UiSelectResult,
  UiSelectUpdateParams,
  UiSetEditorParams,
  UiShellSnapshot,
  UiStatusParams,
  UiViewport,
  UiWidgetParams,
  UiWorkingSnapshot,
  UsageSnapshot,
} from "../rpc/types";
import { measureViewport } from "../surfaces/viewport";
import {
  applyTimelineEvent,
  applyTimelineEventImmutable,
  buildTimelineFromBaseline,
  buildTimelineFromSessionItems,
  type TimelineEntry,
} from "./timeline";

export interface ToastNotice {
  id: number;
  level: "info" | "success" | "warning" | "error";
  text: string;
}

export interface PendingApproval {
  rpcId: RequestId;
  params: ApprovalRequestParams;
  resolve: (result: ApprovalRequestResult) => void;
}

export type PendingDialog =
  | {
      kind: "confirm";
      rpcId: RequestId;
      params: UiConfirmParams;
      resolve: (res: { confirmed: boolean | null }) => void;
    }
  | {
      kind: "input";
      rpcId: RequestId;
      params: UiInputParams;
      resolve: (res: { text: string | null }) => void;
    }
  | {
      kind: "editor";
      rpcId: RequestId;
      params: UiEditorParams;
      resolve: (res: { text: string | null }) => void;
    }
  | {
      kind: "select";
      rpcId: RequestId;
      params: UiSelectParams;
      resolve: (res: UiSelectResult) => void;
    }
  | {
      kind: "questions";
      rpcId: RequestId;
      params: UiQuestionsParams;
      resolve: (res: UiQuestionsResult) => void;
    }
  | {
      kind: "elicitation";
      rpcId: RequestId;
      params: McpElicitationParams;
      resolve: (res: { action: "accept" | "decline" | "cancel"; content?: Record<string, unknown> }) => void;
    };

export interface PermissionState {
  preset: string;
  label?: string;
  partial?: boolean;
  like?: string;
  level?: string;
  desc?: string;
}

export interface ComposerAttachment {
  id: string;
  kind: "image" | "file";
  name: string;
  mime: string;
  size: number;
  data?: string;
  textContent?: string;
  path?: string;
}

export type ModelTargetScope = "global" | "session";

const MAX_PRESENTATION_CACHE = 200;

export function createMareStore(clientOptions: RpcClientOptions = {}) {
  const [connectionState, setConnectionState] = createSignal<ConnectionState>("disconnected");
  const [connectionDetail, setConnectionDetail] = createSignal<string>("");
  const [serverInfo, setServerInfo] = createSignal<ServerInfo | null>(null);
  const [protocolVersion, setProtocolVersion] = createSignal<string | null>(null);
  const [lastKnownProtocolVersion, setLastKnownProtocolVersion] = createSignal<string | null>(null);
  const [capabilities, setCapabilities] = createSignal<InitializeResult["capabilities"]["callbacks"]>({
    callbacks: false,
    ui: false,
    approvals: false,
    elicitation: false,
  });

  const [sessions, setSessions] = createSignal<SessionSummary[]>([]);
  const [sessionsCursor, setSessionsCursor] = createSignal<string | null>(null);
  const [loadingMoreSessions, setLoadingMoreSessions] = createSignal(false);
  const hasMoreSessions = () => sessionsCursor() !== null;
  const [activeSession, setActiveSession] = createSignal<LiveSession | null>(null);
  const [sessionLoading, setSessionLoading] = createSignal(false);
  const [syncState, setSyncState] = createSignal<"idle" | "syncing" | "live" | "error">("idle");

  const [timeline, setTimeline] = createSignal<TimelineEntry[]>([]);
  const [busy, setBusy] = createSignal(false);
  const [activeTurnId, setActiveTurnId] = createSignal<string | null>(null);
  const [queue, setQueue] = createSignal<QueuedInput[]>([]);
  const [subagents, setSubagents] = createSignal<SubagentSummary[]>([]);

  const [models, setModels] = createSignal<ModelInfo[]>([]);
  const [currentModel, setCurrentModel] = createSignal<ModelInfo | null>(null);
  const [currentEffort, setCurrentEffort] = createSignal<string | null>(null);
  const [modelScope, setModelScope] = createSignal<ModelTargetScope>("global");
  const [effortScope, setEffortScope] = createSignal<ModelTargetScope>("global");
  const [usage, setUsage] = createSignal<UsageSnapshot | null>(null);
  const [commands, setCommands] = createSignal<CommandInfo[]>([]);
  const [permission, setPermission] = createSignal<PermissionState>({ preset: "auto" });
  const [permissionPresets, setPermissionPresets] = createSignal<PermissionPresetEntry[]>([]);
  const [hostStatus, setHostStatus] = createSignal<StatusSnapshot | null>(null);
  const [theme, setTheme] = createSignal<ThemeSnapshot | null>(null);
  const [workingLabel, setWorkingLabel] = createSignal<string | null>(null);
  const [workingDetail, setWorkingDetail] = createSignal<string | null>(null);
  const [widgets, setWidgets] = createSignal<UiWidgetParams[]>([]);
  const [statusSegments, setStatusSegments] = createSignal<UiStatusParams[]>([]);
  const [overlay, setOverlay] = createSignal<UiOverlayParams | null>(null);
  const [editorState, setEditorState] = createSignal<UiEditorStateParams | null>(null);
  const [editorHint, setEditorHint] = createSignal<string | null>(null);
  const [editorConfig, setEditorConfig] = createSignal<UiEditorConfigParams | null>(null);
  const [flags, setFlags] = createSignal<Record<string, boolean>>({});
  const [keymapRevision, setKeymapRevision] = createSignal(0);
  const [lastKeymapChange, setLastKeymapChange] = createSignal<Record<string, unknown> | null>(null);
  const [uiResponder, setUiResponder] = createSignal(false);
  const [viewport, setViewport] = createSignal<UiViewport>(measureViewport(null));
  const [markdownPresenters, setMarkdownPresenters] = createSignal<MarkdownPresenterInfo[]>([]);
  const [markdownPresentations, setMarkdownPresentations] = createSignal<
    Record<string, MarkdownPresentationSnapshot>
  >({});

  const [pendingApprovals, setPendingApprovals] = createSignal<PendingApproval[]>([]);
  const [pendingDialogs, setPendingDialogs] = createSignal<PendingDialog[]>([]);
  const [toasts, setToasts] = createSignal<ToastNotice[]>([]);

  let nextToastId = 1;
  const requestedPresentationKeys = new Set<string>();
  let lastSeq: number | null = null;
  let subscribedEpoch: string | null = null;
  let hydratingBaseline = false;
  let baselineCutSeq = 0;
  let bufferedEvents: AgentEventEnvelope[] = [];
  let subscribeGeneration = 0;
  let attachGeneration = 0;
  let subagentsGeneration = 0;
  let sessionsFetchGen = 0;
  let hasLivePermission = false;
  let pendingTimelineTransition = false;

  function applyReduceMotion(enabled: boolean): void {
    if (typeof document !== "undefined") {
      document.documentElement.dataset.reduceMotion = enabled ? "true" : "false";
    }
  }

  function pushToast(text: string, level: ToastNotice["level"] = "info"): void {
    const id = nextToastId++;
    setToasts((prev) => [...prev.slice(-4), { id, level, text }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5000);
  }

  function dismissToast(id: number): void {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }

  function clearUiSurfaces(keepPinnedStatus = false): void {
    setWidgets([]);
    setStatusSegments((prev) => (keepPinnedStatus ? prev.filter((s) => s.keep) : []));
    setOverlay(null);
    setWorkingLabel(null);
    setWorkingDetail(null);
    setEditorConfig(null);
    setEditorHint(null);
    setEditorState(null);
    setFlags({});
    setMarkdownPresentations({});
    requestedPresentationKeys.clear();
  }

  const rpc = new MareRpcClient({
    ...clientOptions,
    onStateChange: (state, detail) => {
      setConnectionState(state);
      setConnectionDetail(detail ?? "");
      clientOptions.onStateChange?.(state, detail);
    },
    onConnected: (init) => {
      setServerInfo(init.server ?? null);
      const ver = init.protocol_version ?? null;
      setProtocolVersion(ver);
      if (ver) setLastKnownProtocolVersion(ver);
      setCapabilities(init.capabilities.callbacks);
      void hydrateAfterConnect(init);
      clientOptions.onConnected?.(init);
    },
    onDisconnected: (reason) => {
      // Clear attachment lease, stale UI surfaces, subagents, and pending interactive prompts on disconnect.
      attachGeneration += 1;
      subagentsGeneration += 1;
      setProtocolVersion(null);
      setUiResponder(false);
      setSessionsCursor(null);
      setSubagents([]);
      clearUiSurfaces(false);
      clearPendingInteractiveCallbacks(false);
      clientOptions.onDisconnected?.(reason);
    },
  });

  function cancelPendingDialog(d: PendingDialog): void {
    switch (d.kind) {
      case "confirm":
        d.resolve({ confirmed: null });
        break;
      case "input":
      case "editor":
        d.resolve({ text: null });
        break;
      case "select":
        d.resolve({ index: null, reason: "cancelled" });
        break;
      case "questions":
        d.resolve({ answers: {}, dismissed: true, reason: "cancelled" });
        break;
      case "elicitation":
        d.resolve({ action: "cancel" });
        break;
    }
  }

  function clearPendingInteractiveCallbacks(sendCancelReply: boolean): void {
    if (sendCancelReply) {
      const settledIds = new Set<string>();
      for (const approval of pendingApprovals()) {
        settledIds.add(String(approval.rpcId));
        approval.resolve({ decision: "deny", reason: "cancelled" });
      }
      for (const dlg of pendingDialogs()) {
        settledIds.add(String(dlg.rpcId));
        cancelPendingDialog(dlg);
      }
      setPendingApprovals([]);
      setPendingDialogs([]);
      rpc.abortInflightCallbacks(settledIds);
      return;
    }
    rpc.abortInflightCallbacks();
    setPendingApprovals([]);
    setPendingDialogs([]);
  }

  // Register bidirectional callbacks
  rpc.onCallback<ApprovalRequestParams, ApprovalRequestResult>(
    "approval.request",
    (params, { id, signal }) => {
      return new Promise<ApprovalRequestResult>((resolve) => {
        const entry: PendingApproval = {
          rpcId: id,
          params,
          resolve: (res) => {
            setPendingApprovals((prev) => prev.filter((a) => a.rpcId !== id));
            resolve(res);
          },
        };
        signal.addEventListener("abort", () => {
          setPendingApprovals((prev) => prev.filter((a) => a.rpcId !== id));
          resolve({ decision: "deny", reason: "cancelled" });
        });
        setPendingApprovals((prev) => [...prev, entry]);
      });
    },
  );

  function registerDialogCallback<P, R>(
    method: string,
    makeDialog: (
      rpcId: RequestId,
      params: P,
      resolve: (res: R) => void,
    ) => PendingDialog,
    cancelValue: R,
  ): void {
    rpc.onCallback<P, R>(method, (params, { id, signal }) => {
      return new Promise<R>((resolve) => {
        const done = (res: R) => {
          setPendingDialogs((prev) => prev.filter((d) => d.rpcId !== id));
          resolve(res);
        };
        signal.addEventListener("abort", () => done(cancelValue));
        setPendingDialogs((prev) => [...prev, makeDialog(id, params, done)]);
      });
    });
  }

  registerDialogCallback<UiConfirmParams, { confirmed: boolean | null }>(
    "ui.confirm",
    (rpcId, params, resolve) => ({ kind: "confirm", rpcId, params, resolve }),
    { confirmed: null },
  );
  registerDialogCallback<UiInputParams, { text: string | null }>(
    "ui.input",
    (rpcId, params, resolve) => ({ kind: "input", rpcId, params, resolve }),
    { text: null },
  );
  registerDialogCallback<UiEditorParams, { text: string | null }>(
    "ui.editor",
    (rpcId, params, resolve) => ({ kind: "editor", rpcId, params, resolve }),
    { text: null },
  );
  registerDialogCallback<UiSelectParams, UiSelectResult>(
    "ui.select",
    (rpcId, params, resolve) => ({ kind: "select", rpcId, params, resolve }),
    { index: null, reason: "cancelled" },
  );
  registerDialogCallback<UiQuestionsParams, UiQuestionsResult>(
    "ui.questions",
    (rpcId, params, resolve) => ({ kind: "questions", rpcId, params, resolve }),
    { answers: {}, dismissed: true, reason: "cancelled" },
  );
  registerDialogCallback<
    McpElicitationParams,
    { action: "accept" | "decline" | "cancel"; content?: Record<string, unknown> }
  >(
    "mcp.elicitation",
    (rpcId, params, resolve) => ({ kind: "elicitation", rpcId, params, resolve }),
    { action: "cancel" },
  );

  // Notifications
  rpc.onNotification<UiNotifyParams>("ui.notify", (params) => {
    if (!params?.text) return;
    const lvl =
      params.level === "success" || params.level === "warning" || params.level === "error"
        ? params.level
        : "info";
    pushToast(params.text, lvl);
  });

  rpc.onNotification<StatusSnapshot>("status/changed", (status) => {
    if (!status) return;
    setHostStatus((prev) => {
      if (prev && status.seq < prev.seq) return prev;
      return status;
    });
  });

  function isActiveSessionTarget(sid?: string | null): boolean {
    const cur = activeSession()?.session_id;
    return !sid || !cur || sid === cur;
  }

  function extractPlainNodeText(node: unknown): string {
    if (typeof node === "string") return node;
    if (!node || typeof node !== "object") return "";
    const rec = node as Record<string, unknown>;
    if (typeof rec.text === "string") return rec.text;
    if (Array.isArray(rec.spans)) return rec.spans.map(extractPlainNodeText).join("");
    if (Array.isArray(rec.items)) return rec.items.map(extractPlainNodeText).join("\n");
    if (rec.child !== undefined) return extractPlainNodeText(rec.child);
    return "";
  }

  function widgetIdOf(w: UiWidgetParams): string {
    return w.widget_id ?? w.id ?? "";
  }

  function statusIdOf(s: UiStatusParams): string {
    return s.status_id ?? s.id ?? "";
  }

  function upsertWidget(w: UiWidgetParams): void {
    if (!w || !isActiveSessionTarget(w.session_id)) return;
    const id = widgetIdOf(w);
    if (!id) return;
    const normalized: UiWidgetParams = { ...w, id, widget_id: id };
    setWidgets((prev) => {
      const rest = prev.filter((item) => widgetIdOf(item) !== id);
      if (normalized.node === null || normalized.node === undefined) return rest;
      return [...rest, normalized].sort(
        (a, b) => (a.order ?? 0) - (b.order ?? 0) || widgetIdOf(a).localeCompare(widgetIdOf(b)),
      );
    });
  }

  function upsertStatusSegment(s: UiStatusParams): void {
    if (!s || !isActiveSessionTarget(s.session_id)) return;
    const id = statusIdOf(s);
    if (!id) return;
    if (id === "left" && s.node) {
      const text = extractPlainNodeText(s.node);
      if (text.includes("READ")) {
        setPermission((p) => ({ ...p, preset: "read-only", label: "READ", partial: text.includes("PARTIAL") }));
      } else if (text.includes("AUTO")) {
        setPermission((p) => ({ ...p, preset: "auto", label: "AUTO", partial: text.includes("PARTIAL") }));
      } else if (text.includes("FULL")) {
        setPermission((p) => ({ ...p, preset: "full-access", label: "FULL", partial: text.includes("PARTIAL") }));
      }
    }
    const normalized: UiStatusParams = { ...s, id, status_id: id };
    setStatusSegments((prev) => {
      const rest = prev.filter((item) => statusIdOf(item) !== id);
      if (normalized.node === null || normalized.node === undefined) return rest;
      return [...rest, normalized].sort(
        (a, b) => (a.order ?? 0) - (b.order ?? 0) || statusIdOf(a).localeCompare(statusIdOf(b)),
      );
    });
  }

  function applyOverlayState(o: UiOverlayParams): void {
    if (!o || !isActiveSessionTarget(o.session_id)) return;
    if (!o.open || o.node === null || o.node === undefined) {
      setOverlay(null);
    } else {
      setOverlay(o);
    }
  }

  function applyShellSnapshot(snap: UiShellSnapshot | null | undefined): void {
    if (!snap) return;
    setWidgets([]);
    setStatusSegments((prev) => prev.filter((s) => s.keep));
    setOverlay(null);
    setWorkingLabel(snap.working?.label ?? null);
    setWorkingDetail(snap.working?.detail ?? null);
    setEditorConfig(snap.editor_config ?? null);
    setEditorHint(snap.editor_hint ? snap.editor_hint : null);
    setEditorState(snap.editor_state ?? null);
    setFlags(snap.flags ? { ...snap.flags } : {});
    for (const w of snap.widgets ?? []) upsertWidget(w);
    for (const s of snap.statuses ?? []) upsertStatusSegment(s);
    const activeOverlay = (snap.overlays ?? []).find((o) => o.open && o.node != null);
    if (activeOverlay) applyOverlayState(activeOverlay);
  }

  rpc.onNotification<UiWidgetParams>("ui.widget", upsertWidget);

  rpc.onNotification<UiStatusParams>("ui.status", upsertStatusSegment);

  rpc.onNotification<UiOverlayParams>("ui.overlay", applyOverlayState);

  rpc.onNotification<{ session_id?: string | null; label?: string | null; detail?: string | null }>(
    "ui.working",
    (params) => {
      if (!params || !isActiveSessionTarget(params.session_id)) return;
      setWorkingLabel(params.label ?? null);
      setWorkingDetail(params.detail ?? null);
    },
  );

  rpc.onNotification<UiEditorStateParams>("ui.editor_state", (params) => {
    if (!params || !isActiveSessionTarget(params.session_id)) return;
    setEditorState(params);
  });

  rpc.onNotification<UiSetEditorParams>("ui.set_editor", (params) => {
    if (!params || !isActiveSessionTarget(params.session_id)) return;
    setEditorState((prev) => {
      const curText = prev?.text ?? "";
      if (params.keep_draft && curText.length > 0) return prev;
      let nextText = params.text ?? "";
      if (params.prepend && curText.length > 0) {
        if (!nextText) return prev;
        nextText = `${nextText}\n\n${curText}`;
      }
      return {
        session_id: params.session_id ?? prev?.session_id ?? activeSession()?.session_id,
        text: nextText,
        cursor: Array.from(nextText).length,
        shell_mode: prev?.shell_mode ?? false,
        image_markers: prev?.image_markers ?? [],
        attachments: prev?.attachments ?? [],
        external_editor_running: prev?.external_editor_running ?? false,
        revision: (prev?.revision ?? 0) + 1,
      };
    });
  });

  rpc.onNotification<UiEditorHintParams>("ui.editor_hint", (params) => {
    if (!params || !isActiveSessionTarget(params.session_id)) return;
    setEditorHint(params.text ? params.text : null);
  });

  rpc.onNotification<UiEditorConfigParams>("ui.editor_config", (params) => {
    if (!params || !isActiveSessionTarget(params.session_id)) return;
    setEditorConfig(params);
  });

  function setBoundedPresentation(snap: MarkdownPresentationSnapshot): void {
    setMarkdownPresentations((prev) => {
      const next: Record<string, MarkdownPresentationSnapshot> = { ...prev, [snap.document_id]: snap };
      const keys = Object.keys(next);
      if (keys.length > MAX_PRESENTATION_CACHE) {
        for (let i = 0; i < keys.length - MAX_PRESENTATION_CACHE; i++) {
          delete next[keys[i]!];
        }
      }
      return next;
    });
  }

  rpc.onNotification<MarkdownPresentationSnapshot>("ui.markdown_changed", (snap) => {
    if (!snap || !snap.document_id || !isActiveSessionTarget(snap.session_id)) return;
    setBoundedPresentation(snap);
  });

  function handleComponentUpdate(params: UiComponentUpdateParams): void {
    if (!params || !isActiveSessionTarget(params.session_id)) return;
    const payload = params.payload as Record<string, unknown> | undefined;
    if (params.component.startsWith("widget:") && payload && ("id" in payload || "widget_id" in payload)) {
      upsertWidget(payload as unknown as UiWidgetParams);
      return;
    }
    if (params.component === "status" && payload && ("id" in payload || "status_id" in payload)) {
      upsertStatusSegment(payload as unknown as UiStatusParams);
      return;
    }
    if (params.component === "overlay" && payload && "open" in payload) {
      applyOverlayState(payload as unknown as UiOverlayParams);
      return;
    }
    if (params.component === "working" && payload) {
      const w = payload as unknown as UiWorkingSnapshot;
      setWorkingLabel(w.label ?? null);
      setWorkingDetail(w.detail ?? null);
      return;
    }
    if (params.component === "editor" && payload && "text" in payload) {
      setEditorState(payload as unknown as UiEditorStateParams);
      return;
    }
    if (params.component.startsWith("widget:") || params.component === "status") {
      void invalidateUi(params.component);
    }
  }

  function handleSelectUpdate(params: UiSelectUpdateParams): void {
    if (!params?.select_id) return;
    setPendingDialogs((prev) =>
      prev.map((d) =>
        d.kind === "select" && d.params.select_id === params.select_id
          ? {
              ...d,
              params: {
                ...d.params,
                ...(Array.isArray(params.tabs) && params.tabs.length > 0
                  ? { tabs: params.tabs, items: params.items ?? [] }
                  : Array.isArray(params.items) && params.items.length > 0
                    ? { items: params.items, tabs: params.tabs ?? [] }
                    : {
                        ...(Array.isArray(params.items) ? { items: params.items } : {}),
                        ...(Array.isArray(params.tabs) ? { tabs: params.tabs } : {}),
                      }),
              },
            }
          : d,
      ),
    );
  }

  function handleSelectClose(params: UiSelectCloseParams): void {
    if (!params?.select_id) return;
    const matching = pendingDialogs().filter(
      (d): d is Extract<PendingDialog, { kind: "select" }> =>
        d.kind === "select" && d.params.select_id === params.select_id,
    );
    for (const d of matching) {
      d.resolve({ index: null });
    }
  }

  // Subscribe to both RPC 3.0 (dot-separated) and RPC 3.1 (slash-separated) notification names.
  rpc.onNotification<UiComponentUpdateParams>("ui.component.update", handleComponentUpdate);
  rpc.onNotification<UiComponentUpdateParams>("ui/component-updated", handleComponentUpdate);
  rpc.onNotification<UiSelectUpdateParams>("ui.select.update", handleSelectUpdate);
  rpc.onNotification<UiSelectUpdateParams>("ui/select-updated", handleSelectUpdate);
  rpc.onNotification<UiSelectCloseParams>("ui.select.close", handleSelectClose);
  rpc.onNotification<UiSelectCloseParams>("ui/select-closed", handleSelectClose);

  rpc.onNotification<{ error: string }>("stream.failed", (params) => {
    pushToast(`Event stream failed: ${params?.error ?? "unknown"}`, "error");
    const sid = activeSession()?.session_id;
    if (sid) {
      void subscribeToSession(sid, activeSession()?.session_epoch, true);
    }
  });

  rpc.onNotification<SnapshotNotification>("snapshot", (snap) => {
    void handleSnapshot(snap);
  });

  rpc.onNotification<AgentEventEnvelope>("event", (ev) => {
    const active = activeSession();
    if (active && ev.session_id && ev.session_id !== active.session_id) return;
    if (ev.session_epoch && subscribedEpoch && ev.session_epoch !== subscribedEpoch) return;

    if (hydratingBaseline) {
      if (ev.seq >= baselineCutSeq + 1) {
        bufferedEvents.push(ev);
      }
      return;
    }

    if (lastSeq !== null && ev.seq <= lastSeq) return;
    lastSeq = ev.seq;
    applyLiveEvent(ev);
  });

  async function handleSnapshot(snap: SnapshotNotification): Promise<void> {
    const active = activeSession();
    if (active && snap.session_id && snap.session_id !== active.session_id) return;

    const myGen = ++subscribeGeneration;
    hydratingBaseline = true;
    setSyncState("syncing");
    baselineCutSeq = snap.seq;
    subscribedEpoch = snap.session_epoch;
    bufferedEvents = [];

    // Apply retained snapshot metadata immediately
    const retained = snap.retained ?? {};
    setBusy(retained.state === "running");
    setActiveTurnId(retained.active_turn?.turn_id ?? null);
    const steer = retained.queue?.steer ?? [];
    const follow = retained.queue?.follow_up ?? [];
    setQueue([...steer, ...follow]);

    const permEv = retained.events?.["permission/changed"] as
      | { preset?: string; label?: string; partial?: boolean }
      | undefined;
    if (permEv?.preset) {
      hasLivePermission = true;
      setPermission({ preset: permEv.preset, label: permEv.label, partial: permEv.partial });
    }
    const themeEv = retained.events?.["theme/changed"] as ThemeSnapshot | undefined;
    if (themeEv?.styles) {
      applyThemeSnapshot(themeEv);
    }
    if (retained.events?.["ui/keymap-changed"]) {
      setKeymapRevision((n) => n + 1);
      setLastKeymapChange(retained.events["ui/keymap-changed"] as Record<string, unknown>);
    }

    try {
      const rawEntries: unknown[] = [];
      const activeItems: BaselineActiveItem[] = Array.isArray(retained.active_items)
        ? retained.active_items
        : [];

      if (snap.baseline_id && Array.isArray(snap.parts)) {
        if (snap.parts.includes("entries")) {
          let cursor: string | undefined;
          while (true) {
            if (myGen !== subscribeGeneration) return;
            const page = await rpc.call<{ data: unknown[]; next_cursor?: string }>(
              "baseline.read",
              { baseline_id: snap.baseline_id, part: "entries", ...(cursor ? { cursor } : {}) },
            );
            rawEntries.push(...(page.data ?? []));
            if (!page.next_cursor) break;
            cursor = page.next_cursor;
          }
        }
        if (snap.parts.includes("active_items")) {
          const fullActive: BaselineActiveItem[] = [];
          let cursor: string | undefined;
          while (true) {
            if (myGen !== subscribeGeneration) return;
            const page = await rpc.call<{ data: BaselineActiveItem[]; next_cursor?: string }>(
              "baseline.read",
              {
                baseline_id: snap.baseline_id,
                part: "active_items",
                ...(cursor ? { cursor } : {}),
              },
            );
            fullActive.push(...(page.data ?? []));
            if (!page.next_cursor) break;
            cursor = page.next_cursor;
          }
          if (fullActive.length > 0) {
            activeItems.splice(0, activeItems.length, ...fullActive);
          }
        }
      } else if (snap.session_id) {
        const res = await rpc.call<{ data: SessionItem[] }>("session.list_items", {
          session_id: snap.session_id,
          branch: "current",
        });
        const fromItems = buildTimelineFromSessionItems(res.data ?? []);
        if (myGen !== subscribeGeneration) return;
        setTimeline(fromItems);
        lastSeq = snap.seq;
        hydratingBaseline = false;
        setSyncState("live");
        replayBufferedEvents();
        return;
      }

      if (myGen !== subscribeGeneration) return;
      const nextEntries = buildTimelineFromBaseline(rawEntries, activeItems);
      lastSeq = snap.seq;
      hydratingBaseline = false;
      setSyncState("live");

      // Apply buffered events with offset validation
      bufferedEvents.sort((a, b) => a.seq - b.seq);
      let mismatch = false;
      for (const ev of bufferedEvents) {
        if (ev.seq <= lastSeq) continue;
        lastSeq = ev.seq;
        const res = applyTimelineEvent(nextEntries, ev);
        applySideEffects(ev);
        if (res.offsetMismatch) {
          mismatch = true;
          break;
        }
      }
      bufferedEvents = [];
      setTimeline(nextEntries);

      if (mismatch && activeSession()?.session_id) {
        await subscribeToSession(activeSession()!.session_id, undefined, true);
      }
    } catch (err) {
      hydratingBaseline = false;
      setSyncState("error");
      if (err instanceof RpcCallError && err.rpcCode === "baseline.stale") {
        const sid = activeSession()?.session_id;
        if (sid && myGen === subscribeGeneration) {
          await subscribeToSession(sid, undefined, true);
        }
      }
    }
  }

  function replayBufferedEvents(): void {
    const pending = bufferedEvents;
    bufferedEvents = [];
    pending.sort((a, b) => a.seq - b.seq);
    for (const ev of pending) {
      if (lastSeq !== null && ev.seq <= lastSeq) continue;
      lastSeq = ev.seq;
      applyLiveEvent(ev);
    }
  }

  function applySideEffects(ev: AgentEventEnvelope): void {
    const data = ev.data ?? {};
    if (ev.type === "turn/started") {
      setBusy(true);
      setActiveTurnId(typeof data.turn_id === "string" ? data.turn_id : ev.turn_id ?? null);
    } else if (ev.type === "turn/completed") {
      setBusy(false);
      setActiveTurnId(null);
      const sid = activeSession()?.session_id;
      if (sid) {
        void refreshUsage(sid);
        void refreshSessions();
        void refreshSubagents(sid);
      }
    } else if (ev.type === "queue/changed") {
      const items = Array.isArray(data.items) ? (data.items as QueuedInput[]) : [];
      setQueue(items);
    } else if (ev.type === "model/changed") {
      const sid = activeSession()?.session_id;
      if (sid) {
        void refreshModelAndUsage(sid);
      }
    } else if (ev.type === "permission/changed") {
      hasLivePermission = true;
      const preset = typeof data.preset === "string" ? data.preset : "auto";
      applyPermissionSnapshot({
        preset,
        label: typeof data.label === "string" ? data.label : preset.toUpperCase(),
        partial: typeof data.partial === "boolean" ? data.partial : false,
        like: typeof data.like === "string" ? data.like : undefined,
      });
    } else if (ev.type === "usage/changed") {
      const sid = activeSession()?.session_id;
      if (sid) void refreshUsage(sid);
    } else if ((ev.type === "host/notice" || ev.type === "notice") && typeof data.text === "string") {
      const lvl =
        data.level === "warning" || data.level === "error" || data.level === "success"
          ? data.level
          : "info";
      pushToast(data.text, lvl);
    } else if (ev.type === "theme/changed") {
      const candidate =
        data && typeof data === "object" && "snapshot" in data
          ? (data.snapshot as ThemeSnapshot | undefined)
          : (data as unknown as ThemeSnapshot);
      applyThemeSnapshot(candidate);
    } else if (ev.type === "option/changed" && data.name === "reduce_motion") {
      applyReduceMotion(Boolean(data.value));
    } else if (ev.type === "ui/presenter-changed") {
      void refreshMarkdownPresenters();
    } else if (ev.type === "ui/keymap-changed") {
      setKeymapRevision((n) => n + 1);
      setLastKeymapChange(data);
    } else if (ev.type === "session/changed") {
      const changedSid =
        typeof data.session_id === "string"
          ? data.session_id
          : typeof data.id === "string"
            ? data.id
            : undefined;
      if (changedSid) {
        if (changedSid === activeSession()?.session_id && typeof data.name === "string") {
          setActiveSession((cur) => (cur ? { ...cur, name: data.name as string } : cur));
        }
        void refreshSessions();
      }
    }
  }

  function applyLiveEvent(ev: AgentEventEnvelope): void {
    applySideEffects(ev);
    const res = applyTimelineEventImmutable(timeline(), ev);
    setTimeline(res.next);
    if (res.offsetMismatch && activeSession()?.session_id) {
      void subscribeToSession(activeSession()!.session_id, undefined, true);
    }
  }

  async function subscribeToSession(
    sessionId: string,
    epoch?: string,
    resetCursor = false,
  ): Promise<void> {
    const canResume = !resetCursor && epoch && subscribedEpoch === epoch && lastSeq !== null;
    if (resetCursor) {
      setSyncState("syncing");
    }
    const res = await rpc.call<{ mode?: string; session_epoch?: string; seq?: number }>(
      "events.subscribe",
      {
        session_id: sessionId,
        ...(canResume ? { session_epoch: epoch, last_seq: lastSeq } : {}),
        include: ["*"],
      },
    );
    if (res?.mode === "live") {
      if (activeSession()?.session_id !== sessionId) return;
      if (typeof res.session_epoch === "string") subscribedEpoch = res.session_epoch;
      if (typeof res.seq === "number" && lastSeq === null) {
        // In mare `live` subscriptions, `seq` is the next sequence number to be emitted.
        lastSeq = res.seq > 0 ? res.seq - 1 : null;
      }
      if (resetCursor || timeline().length === 0) {
        const itemsRes = await rpc.call<{ data: SessionItem[] }>("session.list_items", {
          session_id: sessionId,
          branch: "current",
        });
        if (activeSession()?.session_id !== sessionId) return;
        const nextEntries = buildTimelineFromSessionItems(itemsRes.data ?? []);
        if (pendingTimelineTransition) {
          pendingTimelineTransition = false;
          runViewTransition(() => setTimeline(nextEntries));
        } else {
          setTimeline(nextEntries);
        }
      }
      setSyncState("live");
    }
  }

  function normalizeSessionSummary<T extends SessionSummary>(s: T): T {
    const created = s.created_at_ms ?? s.created_at;
    const updated = s.updated_at_ms ?? s.updated_at ?? created;
    return {
      ...s,
      ...(created !== undefined ? { created_at_ms: created } : {}),
      ...(updated !== undefined ? { updated_at_ms: updated } : {}),
    };
  }

  function mergeLiveSession(list: SessionSummary[], current: LiveSession | null): SessionSummary[] {
    if (!current || current.archived) return list;
    const normalizedCurrent = normalizeSessionSummary(current);
    const idx = list.findIndex((s) => s.session_id === normalizedCurrent.session_id);
    if (idx === -1) {
      return [normalizedCurrent, ...list];
    }
    const next = list.slice();
    next[idx] = { ...next[idx]!, ...normalizedCurrent };
    return next;
  }

  async function attachSessionUi(sessionId: string): Promise<void> {
    const myAttachGen = ++attachGeneration;
    try {
      const res = await rpc.call<UiAttachResult>("ui.attach", {
        session_id: sessionId,
        takeover: [],
        viewport: viewport(),
      });
      if (myAttachGen !== attachGeneration || activeSession()?.session_id !== sessionId) return;
      setUiResponder(Boolean(res.responder));
      applyShellSnapshot(res.snapshot);
    } catch {
      if (myAttachGen !== attachGeneration || activeSession()?.session_id !== sessionId) return;
      setUiResponder(false);
      clearUiSurfaces(false);
      clearPendingInteractiveCallbacks(true);
    }
  }

  async function hydrateSessionState(session: LiveSession, resetCursor = true): Promise<void> {
    const normalized = normalizeSessionSummary(session);
    setActiveSession(normalized);
    setSessions((prev) => mergeLiveSession(prev, normalized));
    if (resetCursor) {
      lastSeq = null;
      subscribedEpoch = null;
      hasLivePermission = false;
    }
    await Promise.all([
      subscribeToSession(session.session_id, session.session_epoch, resetCursor),
      attachSessionUi(session.session_id),
      refreshModelAndUsage(session.session_id),
      refreshAgentState(session.session_id),
      refreshPermissions(session.session_id, session.session_epoch),
      refreshMotionPreference(session.session_id),
    ]);
    void refreshSubagents(session.session_id);
  }

  async function refreshMotionPreference(sessionId: string): Promise<void> {
    try {
      const res = await rpc.call<Record<string, unknown>>("options.get", {
        session_id: sessionId,
        keys: ["reduce_motion"],
      });
      if (typeof res?.reduce_motion === "boolean") {
        applyReduceMotion(res.reduce_motion);
      }
    } catch {
      // Non-fatal on older hosts
    }
  }

  function applyThemeSnapshot(snap: ThemeSnapshot | null | undefined): void {
    if (!snap || typeof snap !== "object" || !snap.styles) return;
    setTheme(snap);
    applyThemeToDocument(snap);
  }

  async function refreshTheme(): Promise<void> {
    try {
      const snap = await rpc.call<ThemeSnapshot>("theme.get", {});
      applyThemeSnapshot(snap);
    } catch {
      // Non-fatal
    }
  }

  async function refreshMarkdownPresenters(): Promise<void> {
    try {
      const res = await rpc.call<{ data: MarkdownPresenterInfo[] }>(
        "ui.list_markdown_presenters",
        {},
      );
      setMarkdownPresenters(res.data ?? []);
    } catch {
      // Non-fatal
    }
  }

  async function hydrateAfterConnect(init: InitializeResult): Promise<void> {
    const prevSid = activeSession()?.session_id;
    try {
      await Promise.all([
        refreshSessions(),
        refreshModels(),
        refreshCommands(),
        refreshStatus(),
        refreshTheme(),
        refreshMarkdownPresenters(),
        rpc
          .call("events.subscribe", {
            scope: "all",
            include: ["theme/changed", "option/changed"],
          })
          .catch(() => undefined),
      ]);
      let session = init.session ?? null;
      if (!session) {
        const list = sessions();
        const preferred = prevSid ? list.find((s) => s.session_id === prevSid) : undefined;
        const target = preferred ?? list[0];
        if (target) {
          try {
            session = await rpc.call<LiveSession>("session.load", {
              session_id: target.session_id,
            });
          } catch {
            const fallback = list.find((s) => s.session_id !== target.session_id);
            session = fallback
              ? await rpc.call<LiveSession>("session.load", { session_id: fallback.session_id })
              : await rpc.call<LiveSession>("session.create", {});
          }
        } else {
          session = await rpc.call<LiveSession>("session.create", {});
        }
      }
      if (session) {
        await hydrateSessionState(session, true);
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  async function refreshSessions(): Promise<void> {
    const fetchGen = ++sessionsFetchGen;
    try {
      const res = await rpc.call<{ data: SessionSummary[]; next_cursor?: string | null }>(
        "session.list",
        { limit: 50 },
      );
      if (fetchGen !== sessionsFetchGen) return;
      const list = (res.data ?? []).map(normalizeSessionSummary);
      setSessionsCursor(res.next_cursor ?? null);
      const cur = activeSession();
      if (cur) {
        const fresh = list.find((s) => s.session_id === cur.session_id);
        const curUpdated = cur.updated_at_ms ?? cur.updated_at;
        const freshUpdated = fresh?.updated_at_ms ?? fresh?.updated_at;
        if (
          fresh &&
          (fresh.name !== cur.name ||
            fresh.name_revision !== cur.name_revision ||
            freshUpdated !== curUpdated)
        ) {
          setActiveSession((prev) => (prev ? normalizeSessionSummary({ ...prev, ...fresh }) : prev));
        }
      }
      setSessions(mergeLiveSession(list, activeSession()));
    } catch {
      // Non-fatal
    }
  }

  async function loadMoreSessions(): Promise<void> {
    const cursor = sessionsCursor();
    if (!cursor || loadingMoreSessions()) return;
    const fetchGen = sessionsFetchGen;
    setLoadingMoreSessions(true);
    try {
      const res = await rpc.call<{ data: SessionSummary[]; next_cursor?: string | null }>(
        "session.list",
        { limit: 50, cursor },
      );
      if (fetchGen !== sessionsFetchGen) return;
      const more = (res.data ?? []).map(normalizeSessionSummary);
      setSessionsCursor(res.next_cursor ?? null);
      setSessions((prev) => {
        const seen = new Set(prev.map((s) => s.session_id));
        const merged = [...prev];
        for (const item of more) {
          if (!seen.has(item.session_id)) {
            seen.add(item.session_id);
            merged.push(item);
          }
        }
        return merged;
      });
    } catch (err) {
      if (fetchGen !== sessionsFetchGen) return;
      if (err instanceof RpcCallError && err.rpcCode === "stale_session") {
        await refreshSessions();
      } else {
        pushToast(err instanceof Error ? err.message : String(err), "error");
      }
    } finally {
      setLoadingMoreSessions(false);
    }
  }

  async function refreshModels(): Promise<void> {
    try {
      const res = await rpc.call<{ data: ModelInfo[] }>("llm.list_models", {});
      setModels(res.data ?? []);
    } catch {
      // Non-fatal
    }
  }

  async function refreshCommands(): Promise<void> {
    try {
      const res = await rpc.call<{ data: CommandInfo[] }>("commands.list", {});
      setCommands(res.data ?? []);
    } catch {
      // Non-fatal
    }
  }

  async function refreshStatus(): Promise<void> {
    try {
      const res = await rpc.call<StatusSnapshot>("status.get", {});
      setHostStatus(res);
    } catch {
      // Non-fatal
    }
  }

  async function refreshModelAndUsage(sessionId: string): Promise<void> {
    await Promise.all([
      rpc
        .call<ModelInfo>("llm.get_model", { session_id: sessionId })
        .then((m) => setCurrentModel(m))
        .catch(() => setCurrentModel(null)),
      refreshUsage(sessionId),
    ]);
  }

  async function refreshUsage(sessionId: string): Promise<void> {
    try {
      const res = await rpc.call<UsageSnapshot>("usage.get", { session_id: sessionId });
      setUsage(res);
    } catch {
      // Non-fatal
    }
  }

  async function refreshAgentState(sessionId: string): Promise<void> {
    try {
      const res = await rpc.call<{ busy: boolean; effort?: string; turn_id?: string }>(
        "agent.get",
        { session_id: sessionId },
      );
      setBusy(Boolean(res.busy));
      setActiveTurnId(res.turn_id ?? null);
      setCurrentEffort(res.effort ?? null);
    } catch {
      // Non-fatal
    }
  }

  async function refreshSubagents(sessionId: string): Promise<void> {
    const myGen = ++subagentsGeneration;
    const myAttachGen = attachGeneration;
    try {
      const res = await rpc.call<{ data?: SubagentSummary[] }>("subagent.list", {
        session_id: sessionId,
        limit: 50,
      });
      if (
        myGen !== subagentsGeneration ||
        myAttachGen !== attachGeneration ||
        activeSession()?.session_id !== sessionId
      ) {
        return;
      }
      setSubagents(Array.isArray(res?.data) ? res.data : []);
    } catch {
      if (
        myGen === subagentsGeneration &&
        myAttachGen === attachGeneration &&
        activeSession()?.session_id === sessionId
      ) {
        setSubagents([]);
      }
    }
  }

  async function listWorkspaceFiles(dirPath?: string): Promise<string[]> {
    const cwd = activeSession()?.cwd ?? hostStatus()?.cwd;
    const target = dirPath
      ? dirPath.startsWith("/")
        ? dirPath
        : cwd
          ? `${cwd.replace(/\/+$/, "")}/${dirPath}`
          : dirPath
      : cwd;
    if (!target) return [];
    try {
      const res = await rpc.call<{ data?: FsListEntry[] }>("fs.list", { path: target });
      const entries = res?.data ?? [];
      return entries
        .filter((e) => !e.file_name.startsWith("."))
        .sort((a, b) => Number(b.is_directory) - Number(a.is_directory) || a.file_name.localeCompare(b.file_name))
        .map((e) => {
          const base = dirPath ? `${dirPath.replace(/\/+$/, "")}/${e.file_name}` : e.file_name;
          return e.is_directory ? `${base}/` : base;
        });
    } catch {
      return [];
    }
  }

  function applyPermissionSnapshot(res: PermissionStateSnapshot): void {
    setPermission({
      preset: res.preset,
      label: res.label,
      partial: res.partial,
      like: res.like,
      level: res.level,
      desc: res.desc,
    });
    setPermissionPresets((prev) =>
      prev.length > 0 ? prev.map((p) => ({ ...p, current: p.name === res.preset })) : prev,
    );
  }

  async function refreshPermissions(sessionId: string, expectedEpoch?: string): Promise<void> {
    const params = expectedEpoch
      ? { session_id: sessionId, expected_epoch: expectedEpoch }
      : { session_id: sessionId };
    const [getRes, listRes] = await Promise.allSettled([
      rpc.call<PermissionStateSnapshot>("permissions.get", params),
      rpc.call<{ data: PermissionPresetEntry[] }>("permissions.list", params),
    ]);
    if (activeSession()?.session_id !== sessionId) return;
    if (listRes.status === "fulfilled" && Array.isArray(listRes.value?.data)) {
      setPermissionPresets(listRes.value.data);
    }
    if (getRes.status === "fulfilled" && getRes.value?.preset) {
      if (!hasLivePermission) {
        applyPermissionSnapshot(getRes.value);
      }
      return;
    }
    // Fallback for hosts before permissions.{get,list} RPCs exist.
    try {
      const opts = await rpc.call<Record<string, unknown>>("options.get", {
        session_id: sessionId,
        keys: ["plugins.permissions.preset"],
      });
      if (hasLivePermission || activeSession()?.session_id !== sessionId) return;
      if (typeof opts["plugins.permissions.preset"] === "string") {
        setPermission((p) => ({ ...p, preset: opts["plugins.permissions.preset"] as string }));
        return;
      }
      const cfg = await rpc.call<{
        options?: Record<string, { effective?: unknown }>;
      }>("config.describe", { keys: ["plugins.permissions.preset"] });
      if (hasLivePermission || activeSession()?.session_id !== sessionId) return;
      const eff = cfg?.options?.["plugins.permissions.preset"]?.effective;
      if (typeof eff === "string") {
        setPermission((p) => ({ ...p, preset: eff }));
      }
    } catch {
      // Ignore if permissions plugin is disabled
    }
  }

  function clearTransientSessionUi(): void {
    attachGeneration += 1;
    subagentsGeneration += 1;
    setTimeline([]);
    setQueue([]);
    setSubagents([]);
    clearUiSurfaces(true);
  }

  function syncDraftText(text: string): void {
    setEditorState((prev) => {
      if ((prev?.text ?? "") === text && (prev !== null || text === "")) {
        return prev;
      }
      return {
        session_id: prev?.session_id ?? activeSession()?.session_id,
        text,
        cursor: Array.from(text).length,
        shell_mode: prev?.shell_mode ?? false,
        image_markers: prev?.image_markers ?? [],
        attachments: prev?.attachments ?? [],
        external_editor_running: prev?.external_editor_running ?? false,
        revision: prev?.revision ?? 0,
      };
    });
  }

  // Public actions
  async function createSession(opts?: { cwd?: string; name?: string }): Promise<void> {
    setSessionLoading(true);
    try {
      const s = await rpc.call<LiveSession>("session.create", opts ?? {});
      clearTransientSessionUi();
      await hydrateSessionState(s, true);
      await refreshSessions();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setSessionLoading(false);
    }
  }

  async function switchSession(sessionId: string): Promise<void> {
    if (activeSession()?.session_id === sessionId) return;
    setSessionLoading(true);
    try {
      const s = await rpc.call<LiveSession>("session.load", { session_id: sessionId });
      pendingTimelineTransition = true;
      clearTransientSessionUi();
      await hydrateSessionState(s, true);
      await refreshSessions();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setSessionLoading(false);
    }
  }

  async function forkSession(sessionId: string, beforeItemId?: string): Promise<void> {
    setSessionLoading(true);
    try {
      const s = await rpc.call<LiveSession>("session.fork", {
        session_id: sessionId,
        ...(beforeItemId ? { before_item_id: beforeItemId } : {}),
      });
      clearTransientSessionUi();
      await hydrateSessionState(s, true);
      await refreshSessions();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setSessionLoading(false);
    }
  }

  async function renameSession(sessionId: string, name: string): Promise<void> {
    const updated = await rpc.call<LiveSession>("session.update", { session_id: sessionId, name });
    if (activeSession()?.session_id === sessionId) {
      setActiveSession(updated);
    }
    await refreshSessions();
  }

  async function deleteSession(sessionId: string): Promise<void> {
    try {
      const wasActive = activeSession()?.session_id === sessionId;
      await rpc.call("session.delete", { session_id: sessionId });
      if (wasActive) {
        setActiveSession(null);
      }
      await refreshSessions();
      if (wasActive) {
        const remaining = sessions();
        if (remaining.length > 0) {
          await switchSession(remaining[0]!.session_id);
        } else {
          await createSession();
        }
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  function buildPromptInput(
    text: string,
    attachments?: ComposerAttachment[],
  ): string | Array<Record<string, unknown>> {
    if (!attachments || attachments.length === 0) {
      return text;
    }
    const parts: Array<Record<string, unknown>> = [];
    if (text) {
      parts.push({ type: "text", text });
    }
    for (const att of attachments) {
      if (att.kind === "image" && att.data) {
        parts.push({
          type: "image",
          mime: att.mime,
          data: att.data,
          ...(att.path ? { path: att.path } : {}),
        });
      } else if (att.path) {
        parts.push({
          type: "file",
          path: att.path,
          name: att.name,
          ...(att.mime ? { mime: att.mime } : {}),
        });
      } else if (att.textContent !== undefined) {
        parts.push({
          type: "text",
          text: `\n<attached_file name="${att.name}">\n${att.textContent}\n</attached_file>`,
        });
      }
    }
    return parts.length > 0 ? parts : text;
  }

  async function sendPrompt(
    text: string,
    mode: "prompt" | "steer" = "prompt",
    attachments?: ComposerAttachment[],
  ): Promise<void> {
    const s = activeSession();
    if (!s) throw new Error("No active session");
    const trimmed = text.trim();
    const hasAttachments = Boolean(attachments && attachments.length > 0);
    if (!trimmed && !hasAttachments) return;

    try {
      if (trimmed.startsWith("/") && mode === "prompt" && !hasAttachments) {
        const res = await rpc.call<{ result?: unknown }>("commands.run", {
          line: trimmed,
          session_id: s.session_id,
        });
        if (res?.result !== undefined && res.result !== null) {
          pushToast(typeof res.result === "string" ? res.result : JSON.stringify(res.result), "info");
        }
        if (/^\/theme(?:\s|$)/.test(trimmed)) {
          void refreshTheme();
        }
        return;
      }

      const requestId =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `web-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const input = buildPromptInput(trimmed, attachments);

      if (mode === "steer" && busy()) {
        await rpc.call("agent.steer", {
          session_id: s.session_id,
          expected_epoch: s.session_epoch,
          input,
          request_id: requestId,
          source: "web",
        });
        return;
      }

      await rpc.call("agent.prompt", {
        session_id: s.session_id,
        expected_epoch: s.session_epoch,
        input,
        request_id: requestId,
        source: "web",
      });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), "error");
      throw err;
    }
  }

  async function cancelTurn(clearQueue = false): Promise<void> {
    const s = activeSession();
    if (!s) return;
    await rpc.call("agent.cancel", {
      session_id: s.session_id,
      expected_epoch: s.session_epoch,
      turn_id: activeTurnId() ?? undefined,
      clear_queue: clearQueue,
      reason: "user",
    });
  }

  async function deleteQueuedInput(inputId: string): Promise<void> {
    const s = activeSession();
    if (!s) return;
    await rpc.call("agent.delete_queued", {
      session_id: s.session_id,
      expected_epoch: s.session_epoch,
      input_id: inputId,
    });
  }

  async function updateQueuedInput(
    inputId: string,
    opts: { text?: string; lane?: "steer" | "follow_up" },
  ): Promise<void> {
    const s = activeSession();
    if (!s) return;
    try {
      const updated = await rpc.call<QueuedInput>("agent.update_queued", {
        session_id: s.session_id,
        input_id: inputId,
        ...(opts.text !== undefined ? { input: opts.text } : {}),
        ...(opts.lane ? { lane: opts.lane } : {}),
      });
      if (updated?.input_id ?? updated?.id) {
        setQueue((prev) =>
          prev.map((q) => ((q.input_id ?? q.id) === inputId ? { ...q, ...updated } : q)),
        );
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), "error");
      throw err;
    }
  }

  async function selectModel(ref: string, target: ModelTargetScope = "global"): Promise<void> {
    const s = activeSession();
    if (!s) return;
    try {
      const model = await rpc.call<ModelInfo>("llm.set_model", {
        session_id: s.session_id,
        expected_epoch: s.session_epoch,
        ref,
        target,
        save: target === "global",
      });
      setModelScope(target);
      setCurrentModel(model);
      await refreshAgentState(s.session_id);
      await refreshUsage(s.session_id);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), "error");
      throw err;
    }
  }

  async function selectEffort(effort: string, target: ModelTargetScope = "global"): Promise<void> {
    const s = activeSession();
    if (!s) return;
    try {
      await rpc.call("llm.set_effort", {
        session_id: s.session_id,
        expected_epoch: s.session_epoch,
        effort,
        target,
        save: target === "global",
      });
      setEffortScope(target);
      setCurrentEffort(effort);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), "error");
      throw err;
    }
  }

  async function selectPermissionPreset(preset: string): Promise<void> {
    const s = activeSession();
    if (!s) throw new Error("No active session");
    try {
      const res = await rpc.call<PermissionStateSnapshot>("permissions.set", {
        session_id: s.session_id,
        expected_epoch: s.session_epoch,
        name: preset,
        confirm: true,
      });
      if (res && typeof res.preset === "string") {
        hasLivePermission = true;
        applyPermissionSnapshot(res);
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), "error");
      throw err;
    }
  }

  function answerApproval(
    rpcId: RequestId,
    decision: ApprovalDecision,
    amendment?: unknown,
    reason?: string,
  ): void {
    const target = pendingApprovals().find((a) => a.rpcId === rpcId);
    if (!target) return;
    const trimmedReason = reason?.trim();
    target.resolve({
      decision,
      ...(decision === "allow_amend" && amendment !== undefined ? { amendment } : {}),
      ...((decision === "deny" || decision === "abort") && trimmedReason
        ? { reason: trimmedReason }
        : {}),
    });
  }

  async function invalidateUi(component?: string): Promise<void> {
    const sid = activeSession()?.session_id;
    if (!sid) return;
    try {
      await rpc.call("ui.invalidate", {
        session_id: sid,
        ...(component ? { component } : {}),
      });
    } catch {
      // Non-fatal
    }
  }

  async function fetchSelectPreview(
    selectId: string,
    index: number,
    tab?: number,
  ): Promise<WireNode | undefined> {
    const sid = activeSession()?.session_id;
    if (!sid) return undefined;
    try {
      const res = await rpc.call<{ preview?: WireNode }>("ui.get_select_preview", {
        session_id: sid,
        select_id: selectId,
        index,
        ...(tab !== undefined ? { tab } : {}),
      });
      return res?.preview;
    } catch {
      return undefined;
    }
  }

  async function setViewportAndInvalidate(next: UiViewport): Promise<void> {
    const prev = viewport();
    const changed =
      prev.width !== next.width ||
      prev.height !== next.height ||
      prev.supports_images !== next.supports_images ||
      prev.supports_artifact_images !== next.supports_artifact_images;
    setViewport(next);
    if (!changed) return;
    const sid = activeSession()?.session_id;
    if (!sid || connectionState() !== "connected") return;
    try {
      await rpc.call("ui.invalidate", { session_id: sid, viewport: next });
    } catch {
      // Non-fatal
    }
  }

  function closeOverlay(): void {
    setOverlay(null);
  }

  async function getKeymap(context?: string): Promise<KeymapSnapshot | null> {
    const sid = activeSession()?.session_id;
    if (!sid) return null;
    try {
      return await rpc.call<KeymapSnapshot>("ui.get_keymap", {
        session_id: sid,
        ...(context ? { context } : {}),
      });
    } catch {
      return null;
    }
  }

  async function callKeymap(opts: {
    context?: string;
    key?: string;
    action?: string;
  }): Promise<boolean> {
    const sid = activeSession()?.session_id;
    if (!sid || !uiResponder()) return false;
    try {
      const res = await rpc.call<{ handled?: boolean }>("ui.call_keymap", {
        session_id: sid,
        ...(opts.context ? { context: opts.context } : {}),
        ...(opts.key ? { key: opts.key } : {}),
        ...(opts.action ? { action: opts.action } : {}),
      });
      return Boolean(res?.handled);
    } catch {
      return false;
    }
  }

  function hasPresentableFence(source: string): boolean {
    const langs = new Set(markdownPresenters().map((p) => p.language.toLowerCase()));
    if (langs.size === 0) return false;
    const re = /(?:^|\n)[ \t]*```([a-zA-Z0-9_-]+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(source)) !== null) {
      if (langs.has((m[1] ?? "").toLowerCase())) return true;
    }
    return false;
  }

  async function requestMarkdownPresentation(documentId: string, source: string): Promise<void> {
    const sid = activeSession()?.session_id;
    if (!sid || !source || !hasPresentableFence(source)) return;
    const cacheKey = `${sid}\0${documentId}\0${source}`;
    if (requestedPresentationKeys.has(cacheKey)) return;
    if (requestedPresentationKeys.size >= MAX_PRESENTATION_CACHE) {
      requestedPresentationKeys.clear();
    }
    requestedPresentationKeys.add(cacheKey);
    try {
      const snap = await rpc.call<MarkdownPresentationSnapshot>("ui.render_markdown", {
        session_id: sid,
        document_id: documentId,
        source,
        viewport: viewport(),
      });
      if (snap && snap.document_id && activeSession()?.session_id === sid) {
        setBoundedPresentation(snap);
      }
    } catch {
      // Fall back silently to client Markdown rendering
    }
  }

  return {
    rpc,
    connectionState,
    connectionDetail,
    serverInfo,
    protocolVersion,
    lastKnownProtocolVersion,
    capabilities,
    sessions,
    activeSession,
    sessionLoading,
    syncState,
    timeline,
    busy,
    activeTurnId,
    queue,
    subagents,
    models,
    currentModel,
    currentEffort,
    modelScope,
    effortScope,
    usage,
    commands,
    permission,
    permissionPresets,
    hostStatus,
    theme,
    workingLabel,
    workingDetail,
    widgets,
    statusSegments,
    overlay,
    editorState,
    editorHint,
    editorConfig,
    flags,
    keymapRevision,
    lastKeymapChange,
    hasMoreSessions,
    loadingMoreSessions,
    uiResponder,
    viewport,
    markdownPresentations,
    pendingApprovals,
    pendingDialogs,
    toasts,
    notify: pushToast,
    dismissToast,
    start: () => rpc.start(),
    stop: () => {
      attachGeneration += 1;
      subagentsGeneration += 1;
      sessionsFetchGen += 1;
      rpc.stop();
      setProtocolVersion(null);
      setLastKnownProtocolVersion(null);
      setUiResponder(false);
      setSessionsCursor(null);
      setSubagents([]);
      clearUiSurfaces(false);
      clearPendingInteractiveCallbacks(false);
    },
    reconnect: () => rpc.reconnect(),
    probeOrReconnect: () => rpc.probeOrReconnect(),
    setNetworkAvailable: (ok: boolean) => rpc.setNetworkAvailable(ok),
    refreshSessions,
    refreshSubagents,
    listWorkspaceFiles,
    loadMoreSessions,
    createSession,
    switchSession,
    forkSession,
    renameSession,
    deleteSession,
    sendPrompt,
    cancelTurn,
    deleteQueuedInput,
    updateQueuedInput,
    selectModel,
    selectEffort,
    selectPermissionPreset,
    answerApproval,
    invalidateUi,
    setViewportAndInvalidate,
    fetchSelectPreview,
    closeOverlay,
    getKeymap,
    callKeymap,
    requestMarkdownPresentation,
    applyShellSnapshot,
    syncDraftText,
  };
}

export type MareStore = ReturnType<typeof createMareStore>;
