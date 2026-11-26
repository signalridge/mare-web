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
  SessionItem,
  SessionSummary,
  SnapshotNotification,
  StatusSnapshot,
  UiAttachResult,
  UiComponentUpdateParams,
  UiConfirmParams,
  UiEditorParams,
  UiInputParams,
  UiNotifyParams,
  UiOverlayParams,
  UiQuestionsParams,
  UiSelectParams,
  UiShellSnapshot,
  UiStatusParams,
  UiViewport,
  UiWidgetParams,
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
      resolve: (res: { index: number | null; indices?: number[]; tab?: number; filter?: string }) => void;
    }
  | {
      kind: "questions";
      rpcId: RequestId;
      params: UiQuestionsParams;
      resolve: (res: { answers: Record<string, unknown> | null }) => void;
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

const MAX_PRESENTATION_CACHE = 200;

export function createMareStore(clientOptions: RpcClientOptions = {}) {
  const [connectionState, setConnectionState] = createSignal<ConnectionState>("disconnected");
  const [connectionDetail, setConnectionDetail] = createSignal<string>("");
  const [serverInfo, setServerInfo] = createSignal<{ name: string; version: string } | null>(null);
  const [capabilities, setCapabilities] = createSignal<InitializeResult["capabilities"]["callbacks"]>({
    callbacks: false,
    ui: false,
    approvals: false,
    elicitation: false,
  });

  const [sessions, setSessions] = createSignal<SessionSummary[]>([]);
  const [activeSession, setActiveSession] = createSignal<LiveSession | null>(null);
  const [sessionLoading, setSessionLoading] = createSignal(false);
  const [syncState, setSyncState] = createSignal<"idle" | "syncing" | "live" | "error">("idle");

  const [timeline, setTimeline] = createSignal<TimelineEntry[]>([]);
  const [busy, setBusy] = createSignal(false);
  const [activeTurnId, setActiveTurnId] = createSignal<string | null>(null);
  const [queue, setQueue] = createSignal<QueuedInput[]>([]);

  const [models, setModels] = createSignal<ModelInfo[]>([]);
  const [currentModel, setCurrentModel] = createSignal<ModelInfo | null>(null);
  const [currentEffort, setCurrentEffort] = createSignal<string | null>(null);
  const [usage, setUsage] = createSignal<UsageSnapshot | null>(null);
  const [commands, setCommands] = createSignal<CommandInfo[]>([]);
  const [permission, setPermission] = createSignal<PermissionState>({ preset: "auto" });
  const [permissionPresets, setPermissionPresets] = createSignal<PermissionPresetEntry[]>([]);
  const [hostStatus, setHostStatus] = createSignal<StatusSnapshot | null>(null);
  const [theme, setTheme] = createSignal<ThemeSnapshot | null>(null);
  const [reduceMotion, setReduceMotion] = createSignal(false);
  const [workingLabel, setWorkingLabel] = createSignal<string | null>(null);
  const [widgets, setWidgets] = createSignal<UiWidgetParams[]>([]);
  const [statusSegments, setStatusSegments] = createSignal<UiStatusParams[]>([]);
  const [overlay, setOverlay] = createSignal<UiOverlayParams | null>(null);
  const [uiResponder, setUiResponder] = createSignal(true);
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
  let hasLivePermission = false;
  let pendingTimelineTransition = false;

  function applyReduceMotion(enabled: boolean): void {
    setReduceMotion(enabled);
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

  const rpc = new MareRpcClient({
    ...clientOptions,
    onStateChange: (state, detail) => {
      setConnectionState(state);
      setConnectionDetail(detail ?? "");
      clientOptions.onStateChange?.(state, detail);
    },
    onConnected: (init) => {
      setServerInfo(init.server);
      setCapabilities(init.capabilities.callbacks);
      void hydrateAfterConnect(init);
      clientOptions.onConnected?.(init);
    },
    onDisconnected: (reason) => {
      // Clear pending interactive prompts that belonged to the dropped connection.
      setPendingApprovals([]);
      setPendingDialogs([]);
      clientOptions.onDisconnected?.(reason);
    },
  });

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
  registerDialogCallback<
    UiSelectParams,
    { index: number | null; indices?: number[]; tab?: number; filter?: string }
  >(
    "ui.select",
    (rpcId, params, resolve) => ({ kind: "select", rpcId, params, resolve }),
    { index: null },
  );
  registerDialogCallback<UiQuestionsParams, { answers: Record<string, unknown> | null }>(
    "ui.questions",
    (rpcId, params, resolve) => ({ kind: "questions", rpcId, params, resolve }),
    { answers: null },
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

  function upsertWidget(w: UiWidgetParams): void {
    if (!w || !isActiveSessionTarget(w.session_id)) return;
    setWidgets((prev) => {
      const rest = prev.filter((item) => item.widget_id !== w.widget_id);
      if (w.node === null || w.node === undefined) return rest;
      return [...rest, w].sort(
        (a, b) => (a.order ?? 0) - (b.order ?? 0) || a.widget_id.localeCompare(b.widget_id),
      );
    });
  }

  function upsertStatusSegment(s: UiStatusParams): void {
    if (!s || !isActiveSessionTarget(s.session_id)) return;
    if (s.status_id === "left" && s.node) {
      const text = extractPlainNodeText(s.node);
      if (text.includes("READ")) {
        setPermission((p) => ({ ...p, preset: "read-only", label: "READ", partial: text.includes("PARTIAL") }));
      } else if (text.includes("AUTO")) {
        setPermission((p) => ({ ...p, preset: "auto", label: "AUTO", partial: text.includes("PARTIAL") }));
      } else if (text.includes("FULL")) {
        setPermission((p) => ({ ...p, preset: "full-access", label: "FULL", partial: text.includes("PARTIAL") }));
      }
    }
    setStatusSegments((prev) => {
      const rest = prev.filter((item) => item.status_id !== s.status_id);
      if (s.node === null || s.node === undefined) return rest;
      return [...rest, s].sort(
        (a, b) => (a.order ?? 0) - (b.order ?? 0) || a.status_id.localeCompare(b.status_id),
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
    for (const w of snap.widgets ?? []) upsertWidget(w);
    for (const s of snap.statuses ?? []) upsertStatusSegment(s);
    const activeOverlay = (snap.overlays ?? []).find((o) => o.open && o.node != null);
    if (activeOverlay) applyOverlayState(activeOverlay);
  }

  rpc.onNotification<UiWidgetParams>("ui.widget", upsertWidget);

  rpc.onNotification<UiStatusParams>("ui.status", upsertStatusSegment);

  rpc.onNotification<UiOverlayParams>("ui.overlay", applyOverlayState);

  rpc.onNotification<{ session_id?: string | null; label?: string | null }>("ui.working", (params) => {
    if (!params || !isActiveSessionTarget(params.session_id)) return;
    setWorkingLabel(params.label ?? null);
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

  rpc.onNotification<UiComponentUpdateParams>("ui/component-updated", (params) => {
    if (!params || !isActiveSessionTarget(params.session_id)) return;
    const payload = params.payload as Record<string, unknown> | undefined;
    if (params.component.startsWith("widget:") && payload && "widget_id" in payload) {
      upsertWidget(payload as unknown as UiWidgetParams);
      return;
    }
    if (params.component === "status" && payload && "status_id" in payload) {
      upsertStatusSegment(payload as unknown as UiStatusParams);
      return;
    }
    if (params.component === "overlay" && payload && "open" in payload) {
      applyOverlayState(payload as unknown as UiOverlayParams);
      return;
    }
    if (params.component.startsWith("widget:") || params.component === "status") {
      void invalidateUi(params.component);
    }
  });

  rpc.onNotification("ui/select-updated", (params: { select_id: string; items?: UiSelectParams["items"]; tabs?: UiSelectParams["tabs"] }) => {
    setPendingDialogs((prev) =>
      prev.map((d) =>
        d.kind === "select" && d.params.select_id === params.select_id
          ? {
              ...d,
              params: {
                ...d.params,
                ...(params.items ? { items: params.items } : {}),
                ...(params.tabs ? { tabs: params.tabs } : {}),
              },
            }
          : d,
      ),
    );
  });

  rpc.onNotification("ui/select-closed", (params: { select_id: string }) => {
    setPendingDialogs((prev) =>
      prev.filter((d) => !(d.kind === "select" && d.params.select_id === params.select_id)),
    );
  });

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
    } else if (ev.type === "host/notice" && typeof data.text === "string") {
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
    } else if (ev.type === "session/changed" && typeof data.session_id === "string") {
      if (data.session_id === activeSession()?.session_id && typeof data.name === "string") {
        setActiveSession((cur) => (cur ? { ...cur, name: data.name as string } : cur));
      }
      void refreshSessions();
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

  function mergeLiveSession(list: SessionSummary[], current: LiveSession | null): SessionSummary[] {
    if (!current || current.archived) return list;
    const idx = list.findIndex((s) => s.session_id === current.session_id);
    if (idx === -1) {
      return [current, ...list];
    }
    const next = list.slice();
    next[idx] = { ...next[idx]!, ...current };
    return next;
  }

  async function attachSessionUi(sessionId: string): Promise<void> {
    try {
      const res = await rpc.call<UiAttachResult>("ui.attach", {
        session_id: sessionId,
        takeover: [],
        viewport: viewport(),
      });
      if (activeSession()?.session_id !== sessionId) return;
      setUiResponder(res.responder !== false);
      applyShellSnapshot(res.snapshot);
    } catch {
      // Older or restricted hosts may decline ui.attach; keep fallback event state.
    }
  }

  async function hydrateSessionState(session: LiveSession, resetCursor = true): Promise<void> {
    setActiveSession(session);
    setSessions((prev) => mergeLiveSession(prev, session));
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
    try {
      const res = await rpc.call<{ data: SessionSummary[] }>("session.list", { limit: 50 });
      const list = res.data ?? [];
      const cur = activeSession();
      if (cur) {
        const fresh = list.find((s) => s.session_id === cur.session_id);
        if (
          fresh &&
          (fresh.name !== cur.name ||
            fresh.name_revision !== cur.name_revision ||
            fresh.updated_at_ms !== cur.updated_at_ms)
        ) {
          setActiveSession((prev) => (prev ? { ...prev, ...fresh } : prev));
        }
      }
      setSessions(mergeLiveSession(list, activeSession()));
    } catch {
      // Non-fatal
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

  // Public actions
  async function createSession(opts?: { cwd?: string; name?: string }): Promise<void> {
    setSessionLoading(true);
    try {
      const s = await rpc.call<LiveSession>("session.create", opts ?? {});
      setTimeline([]);
      setQueue([]);
      setWidgets([]);
      setOverlay(null);
      setStatusSegments((prev) => prev.filter((seg) => seg.keep));
      setMarkdownPresentations({});
      requestedPresentationKeys.clear();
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
      setTimeline([]);
      setQueue([]);
      setWidgets([]);
      setOverlay(null);
      setStatusSegments((prev) => prev.filter((seg) => seg.keep));
      setMarkdownPresentations({});
      requestedPresentationKeys.clear();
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
      setTimeline([]);
      setQueue([]);
      setWidgets([]);
      setOverlay(null);
      setStatusSegments((prev) => prev.filter((seg) => seg.keep));
      setMarkdownPresentations({});
      requestedPresentationKeys.clear();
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
  }

  async function sendPrompt(text: string, mode: "prompt" | "steer" = "prompt"): Promise<void> {
    const s = activeSession();
    if (!s) throw new Error("No active session");
    const trimmed = text.trim();
    if (!trimmed) return;

    try {
      if (trimmed.startsWith("/") && mode === "prompt") {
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

      if (mode === "steer" && busy()) {
        await rpc.call("agent.steer", {
          session_id: s.session_id,
          expected_epoch: s.session_epoch,
          input: trimmed,
          request_id: requestId,
          source: "web",
        });
        return;
      }

      await rpc.call("agent.prompt", {
        session_id: s.session_id,
        expected_epoch: s.session_epoch,
        input: trimmed,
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

  async function selectModel(ref: string): Promise<void> {
    const s = activeSession();
    if (!s) return;
    const model = await rpc.call<ModelInfo>("llm.set_model", {
      session_id: s.session_id,
      expected_epoch: s.session_epoch,
      ref,
      target: "global",
      save: true,
    });
    setCurrentModel(model);
    await refreshAgentState(s.session_id);
    await refreshUsage(s.session_id);
  }

  async function selectEffort(effort: string): Promise<void> {
    const s = activeSession();
    if (!s) return;
    await rpc.call("llm.set_effort", {
      session_id: s.session_id,
      expected_epoch: s.session_epoch,
      effort,
      target: "global",
      save: true,
    });
    setCurrentEffort(effort);
  }

  async function selectPermissionPreset(preset: string): Promise<void> {
    const s = activeSession();
    if (!s) throw new Error("No active session");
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
    capabilities,
    sessions,
    activeSession,
    sessionLoading,
    syncState,
    timeline,
    busy,
    activeTurnId,
    queue,
    models,
    currentModel,
    currentEffort,
    usage,
    commands,
    permission,
    permissionPresets,
    hostStatus,
    theme,
    reduceMotion,
    workingLabel,
    widgets,
    statusSegments,
    overlay,
    uiResponder,
    viewport,
    markdownPresentations,
    pendingApprovals,
    pendingDialogs,
    toasts,
    dismissToast,
    start: () => rpc.start(),
    stop: () => rpc.stop(),
    reconnect: () => rpc.reconnect(),
    probeOrReconnect: () => rpc.probeOrReconnect(),
    setNetworkAvailable: (ok: boolean) => rpc.setNetworkAvailable(ok),
    refreshSessions,
    createSession,
    switchSession,
    forkSession,
    renameSession,
    deleteSession,
    sendPrompt,
    cancelTurn,
    deleteQueuedInput,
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
    // Expose internal snapshot/event handlers for deterministic tests
    _handleSnapshotForTest: handleSnapshot,
  };
}

export type MareStore = ReturnType<typeof createMareStore>;
