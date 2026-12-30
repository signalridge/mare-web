import { createMemo, createSignal, type Setter } from "solid-js";
import type { ThemeSnapshot } from "@mare-web/node-renderer";
import { MareRpcClient, type ConnectionState } from "../rpc/client";
import type {
  CommandInfo,
  InitializeResult,
  LiveSession,
  MarkdownPresentationSnapshot,
  MarkdownPresenterInfo,
  ModelInfo,
  PanelView,
  PermissionPresetEntry,
  QueuedInput,
  ServerInfo,
  SessionSummary,
  StatusSnapshot,
  SubagentSummary,
  UiEditorConfigParams,
  UiEditorStateParams,
  UiOverlayParams,
  UiStatusParams,
  UiViewport,
  UiWidgetParams,
  UsageSnapshot,
  WebAssetInfo,
} from "../rpc/types";
import { sortPanelsDeterministic } from "../lib/panel-helpers";
import {
  clearDone,
  createAttentionNotifier,
  initialAttentionState,
  onStatus,
  type Attention,
  type AttentionState,
  type AttentionStep,
} from "./attention";
import { attentionStrings } from "../lib/strings/attention";
import { measureViewport } from "../lib/viewport";
import {
  loadPersistedSessionPreviews,
  resolveSessionDisplayTitle,
  type SessionComposerDraft,
} from "./composerDrafts";
import { createManagementSlice } from "./managementSlice";
import { createPanelsSlice } from "./panelsSlice";
import { createQueueSlice } from "./queueSlice";
import { createSessionsSlice } from "./sessionsSlice";
import type {
  CloseOverlayTarget,
  ComposerAttachment,
  MareStoreOptions,
  ModelTargetScope,
  PendingApproval,
  PendingDialog,
  PermissionState,
  StoreActions,
  StoreContext,
  StoreRuntime,
  StoreSignals,
  ToastNotice,
} from "./storeTypes";
import { createTimelineSyncSlice } from "./timelineSyncSlice";
import { createToastSlice } from "./toastSlice";
import { createUiSurfacesSlice } from "./uiSurfacesSlice";
import type { HistoryWindow } from "./historyWindow";
import type { TimelineEntry } from "./timeline";

export type {
  CloseOverlayTarget,
  ComposerAttachment,
  MareStoreOptions,
  ModelTargetScope,
  PendingApproval,
  PendingDialog,
  PermissionState,
  ToastNotice,
} from "./storeTypes";

export function createMareStore(clientOptions: MareStoreOptions = {}) {
  const persistTabSession = clientOptions.persistTabSession ?? !clientOptions.socketFactory;
  const tabId =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `tab-${Date.now()}-${Math.random().toString(16).slice(2)}`;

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
  const [allowedMethods, setAllowedMethods] = createSignal<Set<string>>(new Set());
  const [hasMethodsList, setHasMethodsList] = createSignal(false);

  const [sessions, setSessions] = createSignal<SessionSummary[]>([]);
  const [sessionsCursor, setSessionsCursor] = createSignal<string | null>(null);
  const [loadingMoreSessions, setLoadingMoreSessions] = createSignal(false);
  const hasMoreSessions = () => sessionsCursor() !== null;
  const [archivedSessions, setArchivedSessions] = createSignal<SessionSummary[]>([]);
  const [archivedSessionsCursor, setArchivedSessionsCursor] = createSignal<string | null>(null);
  const [loadingMoreArchivedSessions, setLoadingMoreArchivedSessions] = createSignal(false);
  const hasMoreArchivedSessions = () => archivedSessionsCursor() !== null;
  const [sessionPreviews, setSessionPreviews] = createSignal<Record<string, string>>(
    persistTabSession ? loadPersistedSessionPreviews() : {},
  );
  const [forkedSessionIds, setForkedSessionIds] = createSignal<Set<string>>(new Set());
  const [activeSession, setActiveSession] = createSignal<LiveSession | null>(null);
  const [sessionLoading, setSessionLoading] = createSignal(false);
  const [creatingSession, setCreatingSession] = createSignal(false);
  const [sessionCreatedSeq, setSessionCreatedSeq] = createSignal(0);
  const [syncState, setSyncState] = createSignal<"idle" | "syncing" | "live" | "error">("idle");

  const [timeline, setTimeline] = createSignal<TimelineEntry[]>([]);
  const [historyWindow, setHistoryWindow] = createSignal<HistoryWindow | null>(null);
  const [loadingAllHistory, setLoadingAllHistory] = createSignal(false);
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
  const [hostStatus, writeHostStatus] = createSignal<StatusSnapshot | null>(null);
  const [attentionState, setAttentionState] = createSignal<AttentionState>(initialAttentionState());
  let attentionClickHandler: ((kind: "needs_you" | "done") => void) | null = null;
  const attentionNotifier = createAttentionNotifier((kind) => attentionClickHandler?.(kind));
  const notifyAttention = (attention: Attention) => {
    const s = activeSession();
    const title = s ? resolveSessionDisplayTitle(s, sessionPreviews()) : attentionStrings.appName;
    attentionNotifier.notify(attention, s?.session_id, title);
  };
  // Every write of the current status (live event, snapshot, status.get) also folds the attention.
  const setHostStatus = ((value: Parameters<Setter<StatusSnapshot | null>>[0]) => {
    const next = writeHostStatus(value);
    let prevKind: NonNullable<Attention>["kind"] | null = null;
    let step: AttentionStep = { next: initialAttentionState(), notify: false };
    setAttentionState((s) => {
      prevKind = s.attention?.kind ?? null;
      step = onStatus(s, next);
      return step.next;
    });
    if (prevKind === "needs_you" && step.next.attention?.kind !== "needs_you") {
      attentionNotifier.closeNeeds();
    }
    if (step.notify) {
      notifyAttention(step.next.attention);
    }
    return next;
  }) as Setter<StatusSnapshot | null>;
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
  const [uiResponder, setUiResponder] = createSignal(false);
  const [viewport, setViewport] = createSignal<UiViewport>(measureViewport(null));
  const [markdownPresenters, setMarkdownPresenters] = createSignal<MarkdownPresenterInfo[]>([]);
  const [markdownPresentations, setMarkdownPresentations] = createSignal<
    Record<string, MarkdownPresentationSnapshot>
  >({});

  const [connectionGeneration, setConnectionGeneration] = createSignal(0);
  const [serverMethods, setServerMethods] = createSignal<string[]>([]);
  const [panelsSupported, setPanelsSupported] = createSignal(false);
  const [workspaceFileSearchSupported, setWorkspaceFileSearchSupported] = createSignal(true);
  const [panelsError, setPanelsError] = createSignal<string | null>(null);
  const [hostPanels, setHostPanels] = createSignal<PanelView[]>([]);
  const [sessionPanels, setSessionPanels] = createSignal<PanelView[]>([]);
  const [webAssets, setWebAssets] = createSignal<WebAssetInfo[]>([]);
  const [activeMainPanel, setActiveMainPanel] = createSignal<{ plugin: string; panel_id: string } | null>(null);
  const [activeInspectorPanel, setActiveInspectorPanel] = createSignal<{
    plugin: string;
    panel_id: string;
  } | null>(null);

  const panels = createMemo<PanelView[]>(() => {
    const activeSid = activeSession()?.session_id;
    const combined = [
      ...hostPanels().filter((p) => p.scope === "host"),
      ...(activeSid ? sessionPanels().filter((p) => p.scope === "session") : []),
    ];
    return sortPanelsDeterministic(combined);
  });

  const selectedMainPanel = createMemo<PanelView | null>(() => {
    const key = activeMainPanel();
    if (!key) return null;
    return panels().find((p) => p.plugin === key.plugin && p.panel_id === key.panel_id) ?? null;
  });

  const selectedInspectorPanel = createMemo<PanelView | null>(() => {
    const key = activeInspectorPanel();
    if (!key) return null;
    return panels().find((p) => p.plugin === key.plugin && p.panel_id === key.panel_id) ?? null;
  });

  const [pendingApprovals, setPendingApprovals] = createSignal<PendingApproval[]>([]);
  const [pendingDialogs, setPendingDialogs] = createSignal<PendingDialog[]>([]);
  const [toasts, setToasts] = createSignal<ToastNotice[]>([]);
  const [toastOverflowCount, setToastOverflowCount] = createSignal(0);
  const [localQueueVersion, setLocalQueueVersion] = createSignal(0);

  const signals: StoreSignals = {
    connectionState,
    setConnectionState,
    connectionDetail,
    setConnectionDetail,
    serverInfo,
    setServerInfo,
    protocolVersion,
    setProtocolVersion,
    lastKnownProtocolVersion,
    setLastKnownProtocolVersion,
    capabilities,
    setCapabilities,
    allowedMethods,
    setAllowedMethods,
    hasMethodsList,
    setHasMethodsList,
    sessions,
    setSessions,
    sessionsCursor,
    setSessionsCursor,
    loadingMoreSessions,
    setLoadingMoreSessions,
    hasMoreSessions,
    archivedSessions,
    setArchivedSessions,
    archivedSessionsCursor,
    setArchivedSessionsCursor,
    loadingMoreArchivedSessions,
    setLoadingMoreArchivedSessions,
    hasMoreArchivedSessions,
    sessionPreviews,
    setSessionPreviews,
    forkedSessionIds,
    setForkedSessionIds,
    activeSession,
    setActiveSession,
    sessionLoading,
    setSessionLoading,
    creatingSession,
    setCreatingSession,
    sessionCreatedSeq,
    setSessionCreatedSeq,
    syncState,
    setSyncState,
    timeline,
    setTimeline,
    historyWindow,
    setHistoryWindow,
    loadingAllHistory,
    setLoadingAllHistory,
    busy,
    setBusy,
    activeTurnId,
    setActiveTurnId,
    queue,
    setQueue,
    subagents,
    setSubagents,
    models,
    setModels,
    currentModel,
    setCurrentModel,
    currentEffort,
    setCurrentEffort,
    modelScope,
    setModelScope,
    effortScope,
    setEffortScope,
    usage,
    setUsage,
    commands,
    setCommands,
    permission,
    setPermission,
    permissionPresets,
    setPermissionPresets,
    hostStatus,
    setHostStatus,
    attentionState,
    setAttentionState,
    theme,
    setTheme,
    workingLabel,
    setWorkingLabel,
    workingDetail,
    setWorkingDetail,
    widgets,
    setWidgets,
    statusSegments,
    setStatusSegments,
    overlay,
    setOverlay,
    editorState,
    setEditorState,
    editorHint,
    setEditorHint,
    editorConfig,
    setEditorConfig,
    flags,
    setFlags,
    keymapRevision,
    setKeymapRevision,
    uiResponder,
    setUiResponder,
    viewport,
    setViewport,
    markdownPresenters,
    setMarkdownPresenters,
    markdownPresentations,
    setMarkdownPresentations,
    connectionGeneration,
    setConnectionGeneration,
    serverMethods,
    setServerMethods,
    panelsSupported,
    setPanelsSupported,
    workspaceFileSearchSupported,
    setWorkspaceFileSearchSupported,
    panelsError,
    setPanelsError,
    hostPanels,
    setHostPanels,
    sessionPanels,
    setSessionPanels,
    webAssets,
    setWebAssets,
    activeMainPanel,
    setActiveMainPanel,
    activeInspectorPanel,
    setActiveInspectorPanel,
    panels,
    selectedMainPanel,
    selectedInspectorPanel,
    pendingApprovals,
    setPendingApprovals,
    pendingDialogs,
    setPendingDialogs,
    toasts,
    setToasts,
    toastOverflowCount,
    setToastOverflowCount,
    localQueueVersion,
    setLocalQueueVersion,
  };

  const runtime: StoreRuntime = {
    composerDraftsMap: new Map<string, SessionComposerDraft>(),
    fetchedPreviewSessionIds: new Set<string>(),
    toastTimers: new Map(),
    toastOverflowQueue: [],
    nextToastId: 1,
    lastCompactionCoreNoticeAt: 0,
    lastCompactionFallbackToast: null,
    pendingArchiveLabel: null,
    inflightModelUsage: new Map(),
    lastModelUsageRefresh: { sid: "", ref: "", at: 0 },
    nextPanelInstanceSeq: 1,
    presentationCache: new Map(),
    inflightPresentations: new Map(),
    presentationClearGen: 0,
    lastSeq: null,
    subscribedEpoch: null,
    hydratingBaseline: false,
    hydratingSnapshot: false,
    baselineCutSeq: 0,
    bufferedEvents: [],
    recoveryRetryCount: 0,
    recoveryRetrySid: null,
    baselineInvalidated: false,
    itemsCarryRecords: true,
    sessionTransitionGen: 0,
    subscribeGeneration: 0,
    attachGeneration: 0,
    subagentsGeneration: 0,
    sessionsFetchGen: 0,
    archivedFetchGen: 0,
    queueSyncGen: 0,
    agentTurnSeq: 0,
    effortChangeSeq: 0,
    promptHistoryMode: "save",
    promptHistorySeq: 0,
    pendingSwitchSessionId: null,
    panelsFetchGenHost: 0,
    panelsFetchGenSession: 0,
    assetsFetchGen: 0,
    serviceCatalogs: new Map(),
    inflightServicesByTarget: new Map(),
    lastPanelsChangeRevision: -1,
    lastAssetsChangeRevision: -1,
    switchingSession: false,
    deferredCatalogRefresh: false,
    recentlyDeletedSessionIds: new Set<string>(),
    activePanelInstances: new Map(),
    hasLivePermission: false,
    failedPromptRetry: null,
    pendingCreateRetry: null,
    stopGen: 0,
    localQueueAttachments: new Map(),
    toastActivitySeq: 0,
    overlayActivitySeq: 0,
    inflightCreateSession: null,
    inflightSwitch: null,
    sessionSyncChannel: null,
    storageListenerBound: false,
    focusListenerBound: false,
    visitedSessionIds: new Set<string>(),
    inflightSessionCloses: new Map(),
    deferredSessionCloses: new Map(),
    deferredSessionCloseTimer: null,
    locallyDismissedOverlays: new Map(),
  };

  function hasMethod(method: string): boolean {
    return hasMethodsList() ? allowedMethods().has(method) : true;
  }

  function methodExplicitlyMissing(method: string): boolean {
    return hasMethodsList() && !allowedMethods().has(method);
  }

  const actions = {
    hasMethod,
    methodExplicitlyMissing,
    notifyAttention,
  } as StoreActions;

  const rpc = new MareRpcClient({
    ...clientOptions,
    getSessionContext: () => activeSession()?.session_id ?? null,
    onStateChange: (state, detail) => {
      setConnectionState(state);
      setConnectionDetail(detail ?? "");
      clientOptions.onStateChange?.(state, detail);
    },
    onConnected: (init) => {
      setConnectionGeneration((g) => g + 1);
      setServerInfo(init.server ?? null);
      const ver = init.protocol_version ?? null;
      setProtocolVersion(ver);
      if (ver) setLastKnownProtocolVersion(ver);
      setCapabilities(init.capabilities.callbacks);
      const rawMethods = init.capabilities?.methods;
      const methods = Array.isArray(rawMethods) ? rawMethods : [];
      if (methods.length > 0) {
        setAllowedMethods(new Set(methods));
        setHasMethodsList(true);
      } else {
        setAllowedMethods(new Set<string>());
        setHasMethodsList(false);
      }
      setServerMethods(methods);
      setPanelsSupported(methods.includes("webserver.list_panels"));
      setWorkspaceFileSearchSupported(true);
      setPanelsError(null);
      runtime.inflightServicesByTarget.clear();
      runtime.serviceCatalogs.clear();
      runtime.inflightModelUsage.clear();
      runtime.pendingArchiveLabel = null;
      runtime.itemsCarryRecords = true;
      runtime.recentlyDeletedSessionIds.clear();
      runtime.lastPanelsChangeRevision = -1;
      runtime.lastAssetsChangeRevision = -1;
      runtime.deferredCatalogRefresh = false;
      runtime.activePanelInstances.clear();
      setSessionLoading(false);
      void actions.hydrateAfterConnect(init);
      clientOptions.onConnected?.(init);
    },
    onDisconnected: (reason) => {
      // Invalidate any in-flight connect/switch/hydration tasks and clear lease state,
      // panels, subagents, and pending interactive prompts on disconnect.
      runtime.sessionTransitionGen += 1;
      runtime.subscribeGeneration += 1;
      runtime.attachGeneration += 1;
      runtime.subagentsGeneration += 1;
      runtime.queueSyncGen += 1;
      runtime.agentTurnSeq += 1;
      runtime.effortChangeSeq += 1;
      runtime.promptHistorySeq += 1;
      runtime.pendingSwitchSessionId = null;
      runtime.inflightSwitch = null;
      runtime.archivedFetchGen += 1;
      runtime.hydratingBaseline = false;
      runtime.hydratingSnapshot = false;
      runtime.bufferedEvents = [];
      runtime.recoveryRetryCount = 0;
      runtime.recoveryRetrySid = null;
      runtime.baselineInvalidated = false;
      runtime.lastSeq = null;
      runtime.subscribedEpoch = null;
      runtime.panelsFetchGenHost += 1;
      runtime.panelsFetchGenSession += 1;
      runtime.assetsFetchGen += 1;
      runtime.inflightServicesByTarget.clear();
      runtime.serviceCatalogs.clear();
      runtime.inflightModelUsage.clear();
      runtime.pendingArchiveLabel = null;
      runtime.recentlyDeletedSessionIds.clear();
      sessionsSlice.pauseDeferredSessionCloses();
      runtime.switchingSession = false;
      runtime.deferredCatalogRefresh = false;
      runtime.inflightCreateSession = null;
      setCreatingSession(false);
      runtime.activePanelInstances.clear();
      setSessionLoading(false);
      setConnectionGeneration((g) => g + 1);
      setAllowedMethods(new Set<string>());
      setHasMethodsList(false);
      setProtocolVersion(null);
      setSyncState("idle");
      setUiResponder(false);
      setServerMethods([]);
      setPanelsSupported(false);
      setPanelsError(null);
      setHostPanels([]);
      setSessionPanels([]);
      setWebAssets([]);
      setSessionsCursor(null);
      setArchivedSessions([]);
      setArchivedSessionsCursor(null);
      setSubagents([]);
      actions.clearUiSurfaces(false);
      actions.clearPendingInteractiveCallbacks(false);
      clientOptions.onDisconnected?.(reason);
    },
  });

  const ctx: StoreContext = {
    rpc,
    clientOptions,
    persistTabSession,
    tabId,
    signals,
    runtime,
    actions,
  };

  const toastSlice = createToastSlice(ctx);
  Object.assign(actions, toastSlice);

  const uiSlice = createUiSurfacesSlice(ctx);
  Object.assign(actions, uiSlice);

  const panelsSlice = createPanelsSlice(ctx);
  Object.assign(actions, panelsSlice);

  const queueSlice = createQueueSlice(ctx);
  Object.assign(actions, queueSlice);

  const timelineSlice = createTimelineSyncSlice(ctx);
  Object.assign(actions, timelineSlice);

  const sessionsSlice = createSessionsSlice(ctx);
  Object.assign(actions, sessionsSlice);

  const managementSlice = createManagementSlice(ctx);
  Object.assign(actions, managementSlice);

  uiSlice.registerUiHandlers();
  panelsSlice.registerPanelHandlers();
  timelineSlice.registerTimelineHandlers();

  return {
    rpc,
    connectionState,
    connectionDetail,
    serverInfo,
    protocolVersion,
    lastKnownProtocolVersion,
    capabilities,
    allowedMethods,
    hasMethod,
    methodExplicitlyMissing,
    persistTabSession,
    sessions,
    archivedSessions,
    sessionPreviews,
    forkedSessionIds,
    activeSession,
    sessionLoading,
    creatingSession,
    sessionCreatedSeq,
    syncState,
    timeline,
    historyWindow,
    loadingAllHistory,
    loadOlderHistory: timelineSlice.loadOlderHistory,
    loadAllHistory: timelineSlice.loadAllHistory,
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
    attentionState,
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
    hasMoreSessions,
    loadingMoreSessions,
    hasMoreArchivedSessions,
    loadingMoreArchivedSessions,
    uiResponder,
    viewport,
    markdownPresentations,
    connectionGeneration,
    panelsSupported,
    canSearchWorkspaceFiles: () => hasMethod("file_ref.search") && workspaceFileSearchSupported(),
    panelsError,
    panels,
    hostPanels,
    sessionPanels,
    webAssets,
    activeMainPanel,
    activeInspectorPanel,
    selectedMainPanel,
    selectedInspectorPanel,
    pendingApprovals,
    pendingDialogs,
    toasts,
    toastOverflowCount,
    notify: toastSlice.pushToast,
    dismissToast: toastSlice.dismissToast,
    pauseToast: toastSlice.pauseToast,
    resumeToast: toastSlice.resumeToast,
    start: () => {
      sessionsSlice.startSessionSync();
      rpc.start();
    },
    stop: () => {
      sessionsSlice.stopSessionSync();
      runtime.sessionTransitionGen += 1;
      runtime.subscribeGeneration += 1;
      runtime.attachGeneration += 1;
      runtime.subagentsGeneration += 1;
      runtime.sessionsFetchGen += 1;
      runtime.archivedFetchGen += 1;
      runtime.queueSyncGen += 1;
      runtime.presentationClearGen += 1;
      runtime.presentationCache.clear();
      runtime.inflightPresentations.clear();
      runtime.pendingSwitchSessionId = null;
      runtime.inflightSwitch = null;
      runtime.hydratingBaseline = false;
      runtime.hydratingSnapshot = false;
      runtime.recoveryRetryCount = 0;
      runtime.recoveryRetrySid = null;
      runtime.baselineInvalidated = false;
      runtime.stopGen += 1;
      runtime.failedPromptRetry = null;
      runtime.pendingCreateRetry = null;
      runtime.localQueueAttachments.clear();
      runtime.composerDraftsMap.clear();
      runtime.fetchedPreviewSessionIds.clear();
      setAllowedMethods(new Set<string>());
      setHasMethodsList(false);
      runtime.panelsFetchGenHost += 1;
      runtime.panelsFetchGenSession += 1;
      runtime.assetsFetchGen += 1;
      runtime.agentTurnSeq += 1;
      runtime.effortChangeSeq += 1;
      runtime.promptHistoryMode = "save";
      runtime.promptHistorySeq += 1;
      runtime.inflightServicesByTarget.clear();
      runtime.serviceCatalogs.clear();
      runtime.recentlyDeletedSessionIds.clear();
      runtime.switchingSession = false;
      runtime.deferredCatalogRefresh = false;
      runtime.inflightCreateSession = null;
      setCreatingSession(false);
      runtime.activePanelInstances.clear();
      toastSlice.clearAllToastTimers();
      attentionNotifier.closeNeeds();
      setSessionLoading(false);
      setConnectionGeneration((g) => g + 1);
      rpc.stop();
      setProtocolVersion(null);
      setLastKnownProtocolVersion(null);
      setUiResponder(false);
      setServerMethods([]);
      setPanelsSupported(false);
      setPanelsError(null);
      setHostPanels([]);
      setSessionPanels([]);
      setWebAssets([]);
      setActiveMainPanel(null);
      setActiveInspectorPanel(null);
      setSessionsCursor(null);
      setArchivedSessions([]);
      setArchivedSessionsCursor(null);
      setSubagents([]);
      setLoadingAllHistory(false);
      uiSlice.clearUiSurfaces(false);
      uiSlice.clearPendingInteractiveCallbacks(false);
    },
    reconnect: () => rpc.reconnect(),
    probeOrReconnect: () => rpc.probeOrReconnect(),
    dismissDoneAttention: () => setAttentionState(clearDone),
    setAttentionClickHandler: (handler: ((kind: "needs_you" | "done") => void) | null) => {
      attentionClickHandler = handler;
    },
    setNetworkAvailable: (ok: boolean) => rpc.setNetworkAvailable(ok),
    refreshSessions: sessionsSlice.refreshSessions,
    refreshArchivedSessions: sessionsSlice.refreshArchivedSessions,
    loadMoreArchivedSessions: sessionsSlice.loadMoreArchivedSessions,
    refreshSubagents: managementSlice.refreshSubagents,
    refreshWebAssets: panelsSlice.refreshWebAssets,
    refreshHostPanels: panelsSlice.refreshHostPanels,
    refreshSessionPanels: panelsSlice.refreshSessionPanels,
    refreshPanels: panelsSlice.refreshPanels,
    openPanel: panelsSlice.openPanel,
    callPanelMethod: panelsSlice.callPanelMethod,
    closePanel: panelsSlice.closePanel,
    openPanelInSlot: panelsSlice.openPanelInSlot,
    closePanelSlot: panelsSlice.closePanelSlot,
    listWorkspaceFiles: managementSlice.listWorkspaceFiles,
    searchWorkspaceFiles: managementSlice.searchWorkspaceFiles,
    loadMoreSessions: sessionsSlice.loadMoreSessions,
    createSession: sessionsSlice.createSession,
    switchSession: sessionsSlice.switchSession,
    forkSession: sessionsSlice.forkSession,
    renameSession: sessionsSlice.renameSession,
    deleteSession: sessionsSlice.deleteSession,
    archiveSession: sessionsSlice.archiveSession,
    unarchiveSession: sessionsSlice.unarchiveSession,
    getComposerDraft: sessionsSlice.getComposerDraft,
    saveComposerDraft: sessionsSlice.saveComposerDraft,
    sendPrompt: queueSlice.sendPrompt,
    invalidatePromptRetry: queueSlice.invalidatePromptRetry,
    cancelTurn: queueSlice.cancelTurn,
    deleteQueuedInput: queueSlice.deleteQueuedInput,
    updateQueuedInput: queueSlice.updateQueuedInput,
    canEditQueuedItem: queueSlice.canEditQueuedItem,
    selectModel: managementSlice.selectModel,
    selectEffort: managementSlice.selectEffort,
    selectPermissionPreset: managementSlice.selectPermissionPreset,
    answerApproval: uiSlice.answerApproval,
    invalidateUi: uiSlice.invalidateUi,
    reclaimUiResponder: async () => {
      const sid = activeSession()?.session_id;
      if (sid && connectionState() === "connected") {
        await sessionsSlice.attachSessionUi(sid);
      }
    },
    setViewportAndInvalidate: uiSlice.setViewportAndInvalidate,
    fetchSelectPreview: uiSlice.fetchSelectPreview,
    closeOverlay: uiSlice.closeOverlay,
    getKeymap: uiSlice.getKeymap,
    callKeymap: uiSlice.callKeymap,
    requestMarkdownPresentation: uiSlice.requestMarkdownPresentation,
    applyShellSnapshot: uiSlice.applyShellSnapshot,
    syncDraftText: sessionsSlice.syncDraftText,
    listPlugins: managementSlice.listPlugins,
    checkPluginUpdates: managementSlice.checkPluginUpdates,
    installPlugin: managementSlice.installPlugin,
    updatePlugin: managementSlice.updatePlugin,
    uninstallPlugin: managementSlice.uninstallPlugin,
    listMcpServers: managementSlice.listMcpServers,
    listMcpTools: managementSlice.listMcpTools,
    listMcpResources: managementSlice.listMcpResources,
    readMcpResource: managementSlice.readMcpResource,
    listMcpPrompts: managementSlice.listMcpPrompts,
    getMcpPrompt: managementSlice.getMcpPrompt,
    connectMcpServer: managementSlice.connectMcpServer,
    reconnectMcpServer: managementSlice.reconnectMcpServer,
    describeConfig: managementSlice.describeConfig,
    getOptions: managementSlice.getOptions,
    setOptions: managementSlice.setOptions,
    fetchSubagentDetail: managementSlice.fetchSubagentDetail,
    steerSubagent: managementSlice.steerSubagent,
    cancelSubagent: managementSlice.cancelSubagent,
  };
}

export type MareStore = ReturnType<typeof createMareStore>;
