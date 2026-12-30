import type { Accessor, Setter } from "solid-js";
import type { ThemeSnapshot, WireNode } from "@mare-web/node-renderer";
import type { PanelCallContext } from "@mare-web/panel-sdk";
import type { MareRpcClient, ConnectionState, RpcClientOptions } from "../rpc/client";
import type {
  AgentEventEnvelope,
  ApprovalDecision,
  ApprovalRequestParams,
  ApprovalRequestResult,
  CommandInfo,
  ConfigDescribeResult,
  InitializeResult,
  KeymapSnapshot,
  LiveSession,
  MarkdownPresentationSnapshot,
  MarkdownPresenterInfo,
  McpElicitationParams,
  McpListServersResult,
  McpPromptInfo,
  McpResourceInfo,
  McpServerStatus,
  McpToolInfo,
  ModelInfo,
  OpenPanelResult,
  PanelScope,
  PanelView,
  PermissionPresetEntry,
  PermissionStateSnapshot,
  PluginsActionResult,
  PluginsListResult,
  PluginUpdateCheck,
  QueuedInput,
  RequestId,
  ServerInfo,
  SessionItem,
  SessionSummary,
  SnapshotNotification,
  StatusSnapshot,
  SubagentSummary,
  SubagentWaitResult,
  UiConfirmParams,
  UiEditorConfigParams,
  UiEditorParams,
  UiEditorStateParams,
  UiInputParams,
  UiOverlayParams,
  UiQuestionsParams,
  UiQuestionsResult,
  UiSelectParams,
  UiSelectResult,
  UiShellSnapshot,
  UiStatusParams,
  UiViewport,
  UiWidgetParams,
  UsageSnapshot,
  WebAssetInfo,
  WebCatalogChangedEvent,
} from "../rpc/types";
import type { TranslationKey, TranslationParams } from "../i18n";
import type { Attention, AttentionState } from "./attention";
import type { SessionComposerDraft } from "./composerDrafts";
import type { HistoryWindow } from "./historyWindow";
import type { TimelineEntry } from "./timeline";

export interface ToastI18nPayload {
  key: TranslationKey;
  params?: TranslationParams;
}

export interface ToastNotice {
  id: number;
  notifyId?: string;
  level: "info" | "success" | "warning" | "error";
  text: string;
  i18n?: ToastI18nPayload;
  count?: number;
}

export interface MareStoreOptions extends RpcClientOptions {
  /**
   * Persist the tab's active session ID and local viewer overlay dismissals in `sessionStorage`
   * and coordinate open-tab leases via `localStorage`. Defaults to `true` in real browsers
   * (`!socketFactory`) and `false` under mock WebSocket unit tests unless explicitly enabled.
   */
  persistTabSession?: boolean;
}

export interface CloseOverlayTarget {
  session_id?: string | null;
  title?: string;
  opening_id?: string | null;
}

export interface PendingApproval {
  rpcId: RequestId;
  params: ApprovalRequestParams;
  ownerSessionId?: string | null;
  resolve: (result: ApprovalRequestResult) => void;
}

export type PendingDialog =
  | {
      kind: "confirm";
      rpcId: RequestId;
      params: UiConfirmParams;
      ownerSessionId?: string | null;
      resolve: (res: { confirmed: boolean | null }) => void;
    }
  | {
      kind: "input";
      rpcId: RequestId;
      params: UiInputParams;
      ownerSessionId?: string | null;
      resolve: (res: { text: string | null }) => void;
    }
  | {
      kind: "editor";
      rpcId: RequestId;
      params: UiEditorParams;
      ownerSessionId?: string | null;
      resolve: (res: { text: string | null }) => void;
    }
  | {
      kind: "select";
      rpcId: RequestId;
      params: UiSelectParams;
      ownerSessionId?: string | null;
      resolve: (res: UiSelectResult) => void;
    }
  | {
      kind: "questions";
      rpcId: RequestId;
      params: UiQuestionsParams;
      ownerSessionId?: string | null;
      resolve: (res: UiQuestionsResult) => void;
    }
  | {
      kind: "elicitation";
      rpcId: RequestId;
      params: McpElicitationParams;
      ownerSessionId?: string | null;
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

export const MAX_PRESENTATION_CACHE = 200;
export const SESSION_LIST_ITEMS_PAGE_LIMIT = 200;
export const MAX_STALE_PAGINATION_RETRIES = 2;
export const TAB_SESSION_STORAGE_KEY = "mare:web:tab-session-id";
export const DISMISSED_OVERLAYS_STORAGE_KEY = "mare:web:dismissed-overlays";
export const SESSION_SYNC_CHANNEL_NAME = "mare:web:session-sync";
export const SESSION_SYNC_STORAGE_KEY = "mare:web:session-sync-event";
export const MAX_LOCAL_DISMISSED_OVERLAYS = 64;
export const MAX_VISIBLE_TOASTS = 5;
export const MAX_QUEUED_TOASTS = 64;
export const DEFAULT_TOAST_TIMEOUT_MS = 5_000;
export const ERROR_TOAST_TIMEOUT_MS = 10_000;
export const MAX_RECOVERY_RETRIES = 3;
export const MAX_BUFFERED_HYDRATION_EVENTS = 2048;
export const PENDING_CREATE_RETRY_TTL_MS = 60_000;
export const HOST_CATALOG_KEY = "__host__";
export const COMPACTION_CORE_NOTICE_RE = /^Compaction (?:skipped|failed):/i;

export interface ServiceDescriptorMeta {
  scope: string;
  acceptsSessionId: boolean;
  acceptsExpectedEpoch: boolean;
}

export type QueueMergeMode = "authoritative" | "local_patch" | "event";

export interface LocalQueueEntry {
  attachments: ComposerAttachment[];
  submittedText: string;
  pendingFirstEvent: boolean;
}

export interface SessionSyncMessage {
  sourceTabId: string;
  kind: "catalog-changed" | "session-renamed" | "session-deleted" | "session-archived" | "preview-updated";
  sessionId?: string;
  name?: string;
  preview?: string;
  at: number;
}

export interface StoreRuntime {
  composerDraftsMap: Map<string, SessionComposerDraft>;
  fetchedPreviewSessionIds: Set<string>;
  toastTimers: Map<number, { timer?: ReturnType<typeof setTimeout>; remainingMs: number; startedAt: number }>;
  toastOverflowQueue: Array<{
    level: ToastNotice["level"];
    text: string;
    i18n?: ToastI18nPayload;
    notifyId?: string;
    count?: number;
  }>;
  nextToastId: number;
  lastCompactionCoreNoticeAt: number;
  lastCompactionFallbackToast: { at: number; text: string; kind: "skipped" | "failed" } | null;
  pendingArchiveLabel: string | null;
  inflightModelUsage: Map<string, Promise<void>>;
  lastModelUsageRefresh: { sid: string; ref: string; at: number };
  nextPanelInstanceSeq: number;
  presentationCache: Map<string, { key: string | null; snap: MarkdownPresentationSnapshot }>;
  inflightPresentations: Map<string, { promise: Promise<void>; token: object }>;
  presentationClearGen: number;
  lastSeq: number | null;
  subscribedEpoch: string | null;
  hydratingBaseline: boolean;
  hydratingSnapshot: boolean;
  baselineCutSeq: number;
  bufferedEvents: AgentEventEnvelope[];
  recoveryRetryCount: number;
  recoveryRetrySid: string | null;
  /** The retained timeline no longer matches the server branch (navigation / offset gap) until rebuilt. */
  baselineInvalidated: boolean;
  /** False once this connection's mare rejected `record` items; history then loads whole. */
  itemsCarryRecords: boolean;
  sessionTransitionGen: number;
  subscribeGeneration: number;
  attachGeneration: number;
  subagentsGeneration: number;
  sessionsFetchGen: number;
  archivedFetchGen: number;
  queueSyncGen: number;
  agentTurnSeq: number;
  effortChangeSeq: number;
  promptHistoryMode: "save" | "memory";
  promptHistorySeq: number;
  pendingSwitchSessionId: string | null;
  panelsFetchGenHost: number;
  panelsFetchGenSession: number;
  assetsFetchGen: number;
  serviceCatalogs: Map<string, Map<string, ServiceDescriptorMeta>>;
  inflightServicesByTarget: Map<string, { promise: Promise<void>; token: object; queued: boolean }>;
  lastPanelsChangeRevision: number;
  lastAssetsChangeRevision: number;
  switchingSession: boolean;
  deferredCatalogRefresh: boolean;
  recentlyDeletedSessionIds: Set<string>;
  activePanelInstances: Map<
    string,
    { methods: Set<string>; scope: PanelScope; mountGeneration: string }
  >;
  hasLivePermission: boolean;
  failedPromptRetry: { key: string; requestId: string } | null;
  pendingCreateRetry: {
    key: string;
    requestId: string;
    createdAt: number;
    stopGen: number;
    reconnectsRemaining: number;
  } | null;
  stopGen: number;
  localQueueAttachments: Map<string, LocalQueueEntry>;
  toastActivitySeq: number;
  overlayActivitySeq: number;
  inflightCreateSession: Promise<void> | null;
  inflightSwitch: { sessionId: string; promise: Promise<void> } | null;
  sessionSyncChannel: BroadcastChannel | null;
  storageListenerBound: boolean;
  focusListenerBound: boolean;
  visitedSessionIds: Set<string>;
  inflightSessionCloses: Map<string, Promise<void>>;
  /** Busy sessions switched away from: session_id -> session_epoch, retried on refresh. */
  deferredSessionCloses: Map<string, string | undefined>;
  deferredSessionCloseTimer: ReturnType<typeof setInterval> | null;
  locallyDismissedOverlays: Map<string, string[]>;
}

export interface StoreSignals {
  connectionState: Accessor<ConnectionState>;
  setConnectionState: Setter<ConnectionState>;
  connectionDetail: Accessor<string>;
  setConnectionDetail: Setter<string>;
  serverInfo: Accessor<ServerInfo | null>;
  setServerInfo: Setter<ServerInfo | null>;
  protocolVersion: Accessor<string | null>;
  setProtocolVersion: Setter<string | null>;
  lastKnownProtocolVersion: Accessor<string | null>;
  setLastKnownProtocolVersion: Setter<string | null>;
  capabilities: Accessor<InitializeResult["capabilities"]["callbacks"]>;
  setCapabilities: Setter<InitializeResult["capabilities"]["callbacks"]>;
  allowedMethods: Accessor<Set<string>>;
  setAllowedMethods: Setter<Set<string>>;
  hasMethodsList: Accessor<boolean>;
  setHasMethodsList: Setter<boolean>;
  sessions: Accessor<SessionSummary[]>;
  setSessions: Setter<SessionSummary[]>;
  sessionsCursor: Accessor<string | null>;
  setSessionsCursor: Setter<string | null>;
  loadingMoreSessions: Accessor<boolean>;
  setLoadingMoreSessions: Setter<boolean>;
  hasMoreSessions: Accessor<boolean>;
  archivedSessions: Accessor<SessionSummary[]>;
  setArchivedSessions: Setter<SessionSummary[]>;
  archivedSessionsCursor: Accessor<string | null>;
  setArchivedSessionsCursor: Setter<string | null>;
  loadingMoreArchivedSessions: Accessor<boolean>;
  setLoadingMoreArchivedSessions: Setter<boolean>;
  hasMoreArchivedSessions: Accessor<boolean>;
  sessionPreviews: Accessor<Record<string, string>>;
  setSessionPreviews: Setter<Record<string, string>>;
  forkedSessionIds: Accessor<Set<string>>;
  setForkedSessionIds: Setter<Set<string>>;
  activeSession: Accessor<LiveSession | null>;
  setActiveSession: Setter<LiveSession | null>;
  sessionLoading: Accessor<boolean>;
  setSessionLoading: Setter<boolean>;
  creatingSession: Accessor<boolean>;
  setCreatingSession: Setter<boolean>;
  sessionCreatedSeq: Accessor<number>;
  setSessionCreatedSeq: Setter<number>;
  syncState: Accessor<"idle" | "syncing" | "live" | "error">;
  setSyncState: Setter<"idle" | "syncing" | "live" | "error">;
  timeline: Accessor<TimelineEntry[]>;
  setTimeline: Setter<TimelineEntry[]>;
  /** Null while no history is loaded or when all of it was loaded at once. */
  historyWindow: Accessor<HistoryWindow | null>;
  setHistoryWindow: Setter<HistoryWindow | null>;
  loadingAllHistory: Accessor<boolean>;
  setLoadingAllHistory: Setter<boolean>;
  busy: Accessor<boolean>;
  setBusy: Setter<boolean>;
  activeTurnId: Accessor<string | null>;
  setActiveTurnId: Setter<string | null>;
  queue: Accessor<QueuedInput[]>;
  setQueue: Setter<QueuedInput[]>;
  subagents: Accessor<SubagentSummary[]>;
  setSubagents: Setter<SubagentSummary[]>;
  models: Accessor<ModelInfo[]>;
  setModels: Setter<ModelInfo[]>;
  currentModel: Accessor<ModelInfo | null>;
  setCurrentModel: Setter<ModelInfo | null>;
  currentEffort: Accessor<string | null>;
  setCurrentEffort: Setter<string | null>;
  modelScope: Accessor<ModelTargetScope>;
  setModelScope: Setter<ModelTargetScope>;
  effortScope: Accessor<ModelTargetScope>;
  setEffortScope: Setter<ModelTargetScope>;
  usage: Accessor<UsageSnapshot | null>;
  setUsage: Setter<UsageSnapshot | null>;
  commands: Accessor<CommandInfo[]>;
  setCommands: Setter<CommandInfo[]>;
  permission: Accessor<PermissionState>;
  setPermission: Setter<PermissionState>;
  permissionPresets: Accessor<PermissionPresetEntry[]>;
  setPermissionPresets: Setter<PermissionPresetEntry[]>;
  hostStatus: Accessor<StatusSnapshot | null>;
  setHostStatus: Setter<StatusSnapshot | null>;
  attentionState: Accessor<AttentionState>;
  setAttentionState: Setter<AttentionState>;
  theme: Accessor<ThemeSnapshot | null>;
  setTheme: Setter<ThemeSnapshot | null>;
  workingLabel: Accessor<string | null>;
  setWorkingLabel: Setter<string | null>;
  workingDetail: Accessor<string | null>;
  setWorkingDetail: Setter<string | null>;
  widgets: Accessor<UiWidgetParams[]>;
  setWidgets: Setter<UiWidgetParams[]>;
  statusSegments: Accessor<UiStatusParams[]>;
  setStatusSegments: Setter<UiStatusParams[]>;
  overlay: Accessor<UiOverlayParams | null>;
  setOverlay: Setter<UiOverlayParams | null>;
  editorState: Accessor<UiEditorStateParams | null>;
  setEditorState: Setter<UiEditorStateParams | null>;
  editorHint: Accessor<string | null>;
  setEditorHint: Setter<string | null>;
  editorConfig: Accessor<UiEditorConfigParams | null>;
  setEditorConfig: Setter<UiEditorConfigParams | null>;
  flags: Accessor<Record<string, boolean>>;
  setFlags: Setter<Record<string, boolean>>;
  keymapRevision: Accessor<number>;
  setKeymapRevision: Setter<number>;
  uiResponder: Accessor<boolean>;
  setUiResponder: Setter<boolean>;
  viewport: Accessor<UiViewport>;
  setViewport: Setter<UiViewport>;
  markdownPresenters: Accessor<MarkdownPresenterInfo[]>;
  setMarkdownPresenters: Setter<MarkdownPresenterInfo[]>;
  markdownPresentations: Accessor<Record<string, MarkdownPresentationSnapshot>>;
  setMarkdownPresentations: Setter<Record<string, MarkdownPresentationSnapshot>>;
  connectionGeneration: Accessor<number>;
  setConnectionGeneration: Setter<number>;
  serverMethods: Accessor<string[]>;
  setServerMethods: Setter<string[]>;
  panelsSupported: Accessor<boolean>;
  setPanelsSupported: Setter<boolean>;
  workspaceFileSearchSupported: Accessor<boolean>;
  setWorkspaceFileSearchSupported: Setter<boolean>;
  panelsError: Accessor<string | null>;
  setPanelsError: Setter<string | null>;
  hostPanels: Accessor<PanelView[]>;
  setHostPanels: Setter<PanelView[]>;
  sessionPanels: Accessor<PanelView[]>;
  setSessionPanels: Setter<PanelView[]>;
  webAssets: Accessor<WebAssetInfo[]>;
  setWebAssets: Setter<WebAssetInfo[]>;
  activeMainPanel: Accessor<{ plugin: string; panel_id: string } | null>;
  setActiveMainPanel: Setter<{ plugin: string; panel_id: string } | null>;
  activeInspectorPanel: Accessor<{ plugin: string; panel_id: string } | null>;
  setActiveInspectorPanel: Setter<{ plugin: string; panel_id: string } | null>;
  panels: Accessor<PanelView[]>;
  selectedMainPanel: Accessor<PanelView | null>;
  selectedInspectorPanel: Accessor<PanelView | null>;
  pendingApprovals: Accessor<PendingApproval[]>;
  setPendingApprovals: Setter<PendingApproval[]>;
  pendingDialogs: Accessor<PendingDialog[]>;
  setPendingDialogs: Setter<PendingDialog[]>;
  toasts: Accessor<ToastNotice[]>;
  setToasts: Setter<ToastNotice[]>;
  toastOverflowCount: Accessor<number>;
  setToastOverflowCount: Setter<number>;
  localQueueVersion: Accessor<number>;
  setLocalQueueVersion: Setter<number>;
}

/**
 * Cross-slice action hooks bound during `createMareStore` assembly so domain
 * slices can invoke sibling actions without circular imports or stale closures.
 */
export interface StoreActions {
  hasMethod: (method: string) => boolean;
  methodExplicitlyMissing: (method: string) => boolean;
  notifyAttention: (attention: Attention) => void;
  pushToast: (
    text: string,
    level?: ToastNotice["level"],
    opts?: { notifyId?: string | null; i18n?: ToastI18nPayload },
  ) => void;
  pushLocalizedToast: (
    key: TranslationKey,
    level?: ToastNotice["level"],
    params?: TranslationParams,
    opts?: { notifyId?: string | null },
  ) => void;
  dismissToast: (id: number) => void;
  pauseToast: (id: number) => void;
  resumeToast: (id: number) => void;
  clearAllToastTimers: () => void;
  dismissQueuedOrVisibleToastByText: (text: string) => boolean;
  pushNoticeToast: (text: string, level: ToastNotice["level"], opts?: { notifyId?: string | null }) => void;
  clearUiSurfaces: (keepPinnedStatus?: boolean) => void;
  clearPendingInteractiveCallbacks: (sendCancelReply: boolean, onlySessionId?: string | null) => void;
  hasPendingInteractiveForSession: (sessionId: string) => boolean;
  /** `authoritative` (a subscribe snapshot) replaces the status even when its seq is older. */
  applyHostStatusSnapshot: (status: StatusSnapshot | undefined, opts?: { authoritative?: boolean }) => void;
  applyShellSnapshot: (snap: UiShellSnapshot | null | undefined) => void;
  clearLocallyDismissedOverlays: (sessionId: string) => void;
  invalidateUi: (component?: string) => Promise<void>;
  closeOverlay: (target?: CloseOverlayTarget) => void;
  requestMarkdownPresentation: (documentId: string, source: string) => Promise<void>;
  reconcileSelectedPanelsAfterRefresh: () => void;
  refreshWebAssets: () => Promise<void>;
  refreshHostPanels: () => Promise<void>;
  refreshSessionPanels: (sessionId?: string | null, sessionEpoch?: string | null) => Promise<void>;
  refreshServiceCatalog: (opts?: { scope?: PanelScope; sessionId?: string | null; sessionEpoch?: string | null }) => Promise<void>;
  refreshPanels: () => Promise<void>;
  handleWebCatalogChanged: (kind: "panels" | "assets", ev: WebCatalogChangedEvent) => void;
  openPanel: (panel: PanelView, signal?: AbortSignal) => Promise<OpenPanelResult>;
  callPanelMethod: (instanceId: string, method: string, params: unknown, ctx: PanelCallContext, panel: PanelView) => Promise<unknown>;
  closePanel: (instanceId: string, reason?: string) => Promise<void>;
  openPanelInSlot: (panel: PanelView) => void;
  closePanelSlot: (slot: "main" | "inspector") => void;
  clearSessionPanelsForTransition: () => void;
  flushDeferredCatalogRefresh: (session?: LiveSession | null) => boolean;
  invalidatePromptRetry: () => void;
  mergeQueueWithLocal: (
    serverQueue: QueuedInput[],
    opts?: {
      pruneMissing?: boolean;
      mode?: QueueMergeMode;
      targetIds?: ReadonlySet<string>;
      authoritativeIds?: ReadonlySet<string>;
      knownIds?: ReadonlySet<string>;
    },
  ) => QueuedInput[];
  reconcileQueueMetadata: (sessionId: string, transGen?: number) => Promise<void>;
  handleSnapshot: (snap: SnapshotNotification) => Promise<void>;
  triggerRecoverySubscribe: (sid: string, transGen: number) => void;
  applyLiveEvent: (ev: AgentEventEnvelope) => void;
  loadOlderHistory: () => Promise<boolean>;
  loadAllHistory: () => Promise<boolean>;
  subscribeToSession: (sessionId: string, sessionEpoch?: string, resetCursor?: boolean, transGen?: number) => Promise<void>;
  recordSessionPreview: (sessionId: string | null | undefined, rawText: string) => void;
  prefetchLoadedSessionPreviews: (list: SessionSummary[]) => Promise<void>;
  extractPreviewFromTimeline: (sessionId: string, entries: readonly TimelineEntry[]) => void;
  broadcastSessionSync: (kind: SessionSyncMessage["kind"], sessionId?: string, extra?: { name?: string; preview?: string }) => void;
  startSessionSync: () => void;
  stopSessionSync: () => void;
  attachSessionUi: (sessionId: string, transGen?: number) => Promise<void>;
  hydrateSessionState: (session: LiveSession, resetCursor?: boolean, transGen?: number) => Promise<void>;
  hydrateAfterConnect: (init: InitializeResult) => Promise<void>;
  fetchAndApplySessions: () => Promise<SessionSummary[] | null>;
  refreshSessions: () => Promise<void>;
  refreshArchivedSessions: () => Promise<void>;
  loadMoreSessions: () => Promise<void>;
  createSession: (opts?: { cwd?: string; name?: string }) => Promise<void>;
  switchSession: (sessionId: string) => Promise<void>;
  forkSession: (sessionId: string, beforeItemId?: string) => Promise<void>;
  clearTransientSessionUi: () => void;
  beginSessionTransition: () => number;
  recoverFailedSessionTransition: (prevActive: LiveSession | null, myTransGen: number) => void;
  isSessionLikelyUnsaved: (wasActive: boolean, targetSummary?: SessionSummary) => boolean;
  retireSessionAndSelectNext: (targetSessionId: string, removedFromLists: boolean, myTransGen: number, isArchive?: boolean) => Promise<void>;
  refreshModels: () => Promise<void>;
  refreshCommands: () => Promise<void>;
  refreshStatus: () => Promise<void>;
  refreshModelAndUsage: (sessionId: string, transGen?: number, hintRef?: string) => Promise<void>;
  refreshUsage: (sessionId: string, transGen?: number) => Promise<void>;
  refreshAgentState: (sessionId: string, transGen?: number) => Promise<void>;
  refreshSubagents: (sessionId: string, transGen?: number) => Promise<void>;
  applyPermissionSnapshot: (res: PermissionStateSnapshot) => void;
  refreshPermissions: (sessionId: string, expectedEpoch?: string, transGen?: number) => Promise<void>;
  refreshMotionPreference: (sessionId: string, transGen?: number) => Promise<void>;
  applyThemeSnapshot: (snap: ThemeSnapshot | null | undefined) => void;
  refreshTheme: () => Promise<void>;
  applyLocaleSnapshot: (raw: string | null | undefined) => void;
  refreshLocale: () => Promise<void>;
  refreshMarkdownPresenters: () => Promise<void>;
}

export interface StoreContext {
  rpc: MareRpcClient;
  clientOptions: MareStoreOptions;
  persistTabSession: boolean;
  tabId: string;
  signals: StoreSignals;
  runtime: StoreRuntime;
  actions: StoreActions;
}
