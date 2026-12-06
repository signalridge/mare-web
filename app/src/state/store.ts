import { createMemo, createSignal } from "solid-js";
import { applyThemeToDocument, type ThemeSnapshot, type WireNode } from "@mare-web/node-renderer";
import { PanelSdkError, isPlainObject, type PanelCallContext } from "@mare-web/panel-sdk";
import {
  resolveMountGeneration,
  resolvePanelAllowedMethods,
  sortPanelsDeterministic,
} from "../lib/panel-helpers";
import { MareRpcClient, RpcCallError, type ConnectionState, type RpcClientOptions } from "../rpc/client";
import type {
  AgentEventEnvelope,
  ApprovalDecision,
  ApprovalRequestParams,
  ApprovalRequestResult,
  BaselineActiveItem,
  CommandInfo,
  ConfigDescribeResult,
  ContentBlock,
  FsListEntry,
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
  PanelSnapshot,
  PanelView,
  PermissionPresetEntry,
  PermissionStateSnapshot,
  PluginsActionResult,
  PluginsListResult,
  PluginUpdateCheck,
  QueuedInput,
  RequestId,
  ServerInfo,
  ServiceCatalogEntry,
  ServicesListResult,
  SessionItem,
  SessionCloseParams,
  SessionCloseResult,
  SessionSummary,
  SnapshotNotification,
  StatusSnapshot,
  SubagentSummary,
  SubagentWaitResult,
  UiAttachResult,
  UiCloseOverlayParams,
  UiCloseOverlayResult,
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
  UiResponderChangedParams,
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
  WebAssetInfo,
  WebCatalogChangedEvent,
} from "../rpc/types";
import { formatErrorText } from "../lib/utils";
import { measureViewport } from "../lib/viewport";
import {
  applyTimelineEvent,
  applyTimelineEventImmutable,
  buildTimelineFromBaseline,
  buildTimelineFromSessionItems,
  findLastForkableUserEntry,
  mergeActiveItemsIntoTimeline,
  parseUserAttachedFiles,
  type TimelineEntry,
} from "./timeline";
import {
  consumeDroppedLargeAttachmentNames,
  formatSessionPreviewText,
  loadPersistedComposerDraft,
  loadPersistedSessionPreviews,
  removePersistedComposerDraft,
  removePersistedSessionPreview,
  resolveSessionDisplayTitle,
  savePersistedComposerDraft,
  savePersistedSessionPreview,
  type SessionComposerDraft,
} from "./composerDrafts";

export interface ToastNotice {
  id: number;
  notifyId?: string;
  level: "info" | "success" | "warning" | "error";
  text: string;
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

const MAX_PRESENTATION_CACHE = 200;
const SESSION_LIST_ITEMS_PAGE_LIMIT = 200;
const MAX_STALE_PAGINATION_RETRIES = 2;
const TAB_SESSION_STORAGE_KEY = "mare:web:tab-session-id";
const DISMISSED_OVERLAYS_STORAGE_KEY = "mare:web:dismissed-overlays";
const ACTIVE_TABS_STORAGE_KEY = "mare:web:active-tabs";
const SESSION_SYNC_CHANNEL_NAME = "mare:web:session-sync";
const SESSION_SYNC_STORAGE_KEY = "mare:web:session-sync-event";
const TAB_LEASE_TTL_MS = 45_000;
const TAB_HEARTBEAT_MS = 15_000;
const MAX_LOCAL_DISMISSED_OVERLAYS = 64;

function nonEmptyStr(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function escapeAttachedFileName(name: string): string {
  return name.replace(/"/g, "&quot;");
}

function formatAttachedFileOpenTag(name: string): string {
  return `<attached_file name="${escapeAttachedFileName(name)}">`;
}

function overlayMatchesTarget(
  active: UiOverlayParams | null,
  target: { session_id?: string | null; title?: string | null; opening_id?: string | null },
  fallbackSessionId?: string | null,
): boolean {
  if (!active) return false;
  const targetSessionId = nonEmptyStr(target.session_id);
  const activeSessionId = nonEmptyStr(active.session_id) ?? nonEmptyStr(fallbackSessionId);
  if (targetSessionId && activeSessionId && targetSessionId !== activeSessionId) {
    return false;
  }
  const targetOpeningId = nonEmptyStr(target.opening_id);
  const activeOpeningId = nonEmptyStr(active.opening_id);
  if (targetOpeningId && activeOpeningId && targetOpeningId !== activeOpeningId) {
    return false;
  }
  const targetTitle = nonEmptyStr(target.title);
  const activeTitle = nonEmptyStr(active.title);
  if (targetTitle && activeTitle && targetTitle !== activeTitle) {
    return false;
  }
  return true;
}

function formatSessionInUseReason(reason?: string | null): string {
  const cleaned = nonEmptyStr(reason);
  if (!cleaned) {
    return "Session is in use by another tab, client, or active task.";
  }
  switch (cleaned) {
    case "in_use":
      return "Session is in use by another tab, client, or active task.";
    case "other_attachments":
    case "attached":
      return "Session is in use in another tab or client.";
    case "busy":
      return "Session is in use by an active turn.";
    case "running_subagents":
    case "subagents":
      return "Session is in use by running subagents.";
    case "background_jobs":
    case "jobs":
      return "Session is in use by running background jobs.";
    case "pending_interactive":
    case "pending_approvals":
      return "Session is in use by a pending approval or prompt.";
    default:
      if (/^session is in use/i.test(cleaned)) {
        return cleaned;
      }
      return cleaned.includes(" ")
        ? `Session is in use: ${cleaned}`
        : `Session is in use (${cleaned}).`;
  }
}

function formatSessionDeleteError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (/session is already open/i.test(raw)) {
    return "Cannot delete this thread while it is open in another tab or client.";
  }
  return raw
    .replace(/\s*\((?:\/|[A-Za-z]:[\\/])[^)]*\)/g, "")
    .replace(/:\s*(?:\/|[A-Za-z]:[\\/])\S+/g, "");
}

function formatSlashCommandItem(item: unknown): string | null {
  if (typeof item === "string") {
    return nonEmptyStr(item);
  }
  if (typeof item === "number" || typeof item === "boolean") {
    return String(item);
  }
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return null;
  }
  const rawRec = item as Record<string, unknown>;
  const rec: Record<string, unknown> =
    rawRec.record && typeof rawRec.record === "object" && !Array.isArray(rawRec.record)
      ? { ...(rawRec.record as Record<string, unknown>), ...rawRec }
      : rawRec;
  const primary =
    nonEmptyStr(rec.title) ??
    nonEmptyStr(rec.name) ??
    nonEmptyStr(rec.label) ??
    nonEmptyStr(rec.prompt) ??
    nonEmptyStr(rec.command) ??
    nonEmptyStr(rec.description) ??
    nonEmptyStr(rec.text) ??
    nonEmptyStr(rec.message) ??
    nonEmptyStr(rec.id) ??
    nonEmptyStr(rec.key);
  const scheduleExpr =
    nonEmptyStr(rec.cron) ??
    nonEmptyStr(rec.schedule) ??
    nonEmptyStr(rec.rrule) ??
    nonEmptyStr(rec.interval) ??
    nonEmptyStr(rec.kind) ??
    nonEmptyStr(rec.when) ??
    nonEmptyStr(rec.at);
  const stateTag =
    rec.paused === true
      ? "paused"
      : rec.enabled === false || rec.active === false
        ? "disabled"
        : nonEmptyStr(rec.status);
  const nextRun =
    nonEmptyStr(rec.next_run) ?? nonEmptyStr(rec.nextRun) ?? nonEmptyStr(rec.scheduled_at);
  const meta: string[] = [];
  if (scheduleExpr && scheduleExpr !== primary) meta.push(scheduleExpr);
  if (stateTag && stateTag !== primary) meta.push(stateTag);
  if (nextRun && nextRun !== primary) meta.push(`next: ${nextRun}`);
  const idTag = nonEmptyStr(rec.id);
  if (primary) {
    const prefix = idTag && idTag !== primary ? `[${idTag}] ` : "";
    return meta.length > 0 ? `${prefix}${primary} (${meta.join(", ")})` : `${prefix}${primary}`;
  }
  const pairs = Object.entries(rec)
    .filter(
      ([, val]) => typeof val === "string" || typeof val === "number" || typeof val === "boolean",
    )
    .map(([k, val]) => `${k}: ${String(val)}`);
  return pairs.length > 0 ? pairs.join(", ") : null;
}

function formatSlashCommandList(items: unknown[], heading?: string | null): string | null {
  if (items.length === 0) {
    return heading ? `${heading}: None` : "No items.";
  }
  const lines = items
    .map((entry) => formatSlashCommandItem(entry))
    .filter((line): line is string => Boolean(line));
  if (lines.length === 0) return heading ?? null;
  const body = lines.map((line) => `• ${line}`).join("\n");
  return heading ? `${heading}\n${body}` : body;
}

function extractSlashCommandMessage(
  result: unknown,
): { text: string; level: ToastNotice["level"] } | null {
  if (typeof result === "string") {
    const trimmed = result.trim();
    return trimmed ? { text: trimmed, level: "info" } : null;
  }
  if (Array.isArray(result)) {
    const formatted = formatSlashCommandList(result);
    return formatted ? { text: formatted, level: "info" } : null;
  }
  if (!result || typeof result !== "object") {
    return null;
  }
  const obj = result as Record<string, unknown>;
  const level: ToastNotice["level"] =
    obj.ok === false || obj.status === "error" || nonEmptyStr(obj.error)
      ? "error"
      : obj.status === "rejected" || obj.status === "skipped" || nonEmptyStr(obj.reason)
        ? "warning"
        : "info";
  const directMsg =
    nonEmptyStr(obj.error) ??
    nonEmptyStr(obj.message) ??
    nonEmptyStr(obj.summary) ??
    nonEmptyStr(obj.reason);
  const heading = directMsg ?? nonEmptyStr(obj.title) ?? nonEmptyStr(obj.label);
  const listValue =
    Array.isArray(obj.items)
      ? obj.items
      : Array.isArray(obj.schedules)
        ? obj.schedules
        : Array.isArray(obj.tasks)
          ? obj.tasks
          : Array.isArray(obj.jobs)
            ? obj.jobs
            : Array.isArray(obj.entries)
              ? obj.entries
              : Array.isArray(obj.data)
                ? obj.data
                : null;
  if (listValue) {
    if (listValue.length === 0 && directMsg) {
      return { text: directMsg, level };
    }
    const formattedList = formatSlashCommandList(listValue, heading);
    if (formattedList) {
      return { text: formattedList, level };
    }
  }
  if (directMsg) {
    return { text: directMsg, level };
  }
  const hasDescriptiveKeys = Boolean(
    nonEmptyStr(obj.title) ??
      nonEmptyStr(obj.name) ??
      nonEmptyStr(obj.label) ??
      nonEmptyStr(obj.text) ??
      nonEmptyStr(obj.description) ??
      nonEmptyStr(obj.prompt) ??
      nonEmptyStr(obj.command) ??
      nonEmptyStr(obj.cron) ??
      nonEmptyStr(obj.schedule),
  );
  if (hasDescriptiveKeys) {
    const formattedItem = formatSlashCommandItem(obj);
    if (formattedItem) {
      return { text: formattedItem, level };
    }
  }
  return null;
}

const MAX_VISIBLE_TOASTS = 5;
const MAX_QUEUED_TOASTS = 64;
const DEFAULT_TOAST_TIMEOUT_MS = 5_000;
const ERROR_TOAST_TIMEOUT_MS = 10_000;

function formatUiNotificationText(text: string, archiveFallbackLabel?: string | null): string {
  const archiveMatch = /^Archived\s+(.+?)\s*\(\/resume,\s*Ctrl\+A lists archived sessions\)$/.exec(
    text.trim(),
  );
  if (archiveMatch) {
    const rawTarget = archiveMatch[1]!.trim();
    const displayTarget =
      rawTarget.endsWith(".jsonl")
        ? nonEmptyStr(archiveFallbackLabel) ?? "session"
        : rawTarget;
    return `Archived ${displayTarget} (see Archived in the sidebar to restore)`;
  }
  const trimmed = text.trim();
  const jsonStart = trimmed.startsWith("{")
    ? 0
    : trimmed.search(/\n\{/);
  if (jsonStart < 0) return text;
  const candidate = (jsonStart === 0 ? trimmed : trimmed.slice(jsonStart + 1)).trim();
  if (!candidate.startsWith("{") || !candidate.endsWith("}")) return text;
  try {
    const parsed = JSON.parse(candidate) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return text;
    if (!Array.isArray((parsed as Record<string, unknown>).items)) return text;
    const formatted = extractSlashCommandMessage(parsed);
    if (!formatted?.text) return text;
    return formatted.text === "No items." ? "No scheduled tasks." : formatted.text;
  } catch {
    return text;
  }
}

function safeStorageGet(kind: "session" | "local", key: string): string | null {
  try {
    if (typeof window === "undefined") return null;
    const storage = kind === "session" ? window.sessionStorage : window.localStorage;
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function safeStorageSet(kind: "session" | "local", key: string, value: string | null): void {
  try {
    if (typeof window === "undefined") return;
    const storage = kind === "session" ? window.sessionStorage : window.localStorage;
    if (!storage) return;
    if (value === null) storage.removeItem(key);
    else storage.setItem(key, value);
  } catch {
    // Storage may be unavailable or full under private/test modes
  }
}

/**
 * Methods that run under `Scope::Session` (or host-routed `session.*` epoch guards)
 * and accept both `session_id` and `expected_epoch`.
 */
const EPOCH_GUARDED_SESSION_METHODS = new Set([
  "usage.get",
  "agent.prompt",
  "agent.steer",
  "agent.cancel",
  "agent.continue",
  "agent.wait",
  "agent.get",
  "agent.list_queue",
  "agent.update_queued",
  "agent.delete_queued",
  "agent.list_messages",
  "subagent.start",
  "subagent.register_type",
  "subagent.list_types",
  "subagent.drain",
  "subagent.list",
  "subagent.get",
  "subagent.wait",
  "subagent.steer",
  "subagent.cancel",
  "permissions.get",
  "permissions.list",
  "permissions.set",
  "terminal.create",
  "terminal.send",
  "terminal.read",
  "terminal.signal",
  "terminal.resize",
  "terminal.close",
  "terminal.list",
  "cells.start",
  "cells.wait",
  "cells.cancel",
  "cells.list",
  "cells.get",
  "cells.reset",
  "cells.list_tools",
  "jobs.list",
  "jobs.read",
  "jobs.background",
  "jobs.cancel",
  "compact.run",
  "llm.get_model",
  "llm.set_model",
  "llm.set_effort",
  "session.list_items",
  "session.add_record",
  "session.list_records",
  "session.update",
  "session.label_item",
  "session.fork",
  "session.snapshot",
  "session.close",
  "session.rewind",
  "ui.render_markdown",
  "ui.get_markdown",
  "ui.cancel_markdown",
  "ui.delete_markdown",
  "ui.invalidate",
  "ui.invalidate_presentations",
  "ui.get_keymap",
  "ui.set_keymap",
  "ui.delete_keymap",
  "ui.call_keymap",
  "ui.get_select_preview",
  "ui.update_editor",
  "ui.send_editor",
  "ui.set_external_editor",
  "spill.save",
  "spill.read",
  "spill.delete",
  "message.append",
]);

/**
 * Methods that target a named `session_id` but reject `expected_epoch`
 * under strict contract/serde validation.
 */
const SESSION_ID_ONLY_METHODS = new Set([
  "options.get",
  "options.set",
  "session.get",
  "session.archive",
  "session.unarchive",
  "session.delete",
  "session.get_item",
  "session.search_items",
  "session.trace",
  "session.trace_item",
  "ui.attach",
  "ui.detach",
  "ui.close_overlay",
  "commands.run",
  "ui.artifact_image",
]);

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
  const composerDraftsMap = new Map<string, SessionComposerDraft>();
  const fetchedPreviewSessionIds = new Set<string>();
  const [activeSession, setActiveSession] = createSignal<LiveSession | null>(null);
  const [sessionLoading, setSessionLoading] = createSignal(false);
  const [creatingSession, setCreatingSession] = createSignal(false);
  const [sessionCreatedSeq, setSessionCreatedSeq] = createSignal(0);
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

  const [connectionGeneration, setConnectionGeneration] = createSignal(0);
  const [serverMethods, setServerMethods] = createSignal<string[]>([]);
  const [panelsSupported, setPanelsSupported] = createSignal(false);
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

  let nextToastId = 1;
  const toastTimers = new Map<
    number,
    { timer?: ReturnType<typeof setTimeout>; remainingMs: number; startedAt: number }
  >();
  const toastOverflowQueue: Array<{
    level: ToastNotice["level"];
    text: string;
    notifyId?: string;
    count?: number;
  }> = [];
  const COMPACTION_CORE_NOTICE_RE = /^Compaction (?:skipped|failed):/i;
  let lastCompactionCoreNoticeAt = 0;
  let lastCompactionFallbackToast: { at: number; text: string; kind: "skipped" | "failed" } | null = null;
  let pendingArchiveLabel: string | null = null;
  const inflightModelUsage = new Map<string, Promise<void>>();
  let nextPanelInstanceSeq = 1;
  const presentationCache = new Map<
    string,
    { key: string | null; snap: MarkdownPresentationSnapshot }
  >();
  const inflightPresentations = new Map<
    string,
    { promise: Promise<void>; token: object }
  >();
  let presentationClearGen = 0;
  let lastSeq: number | null = null;
  let subscribedEpoch: string | null = null;
  let hydratingBaseline = false;
  let hydratingSnapshot = false;
  let baselineCutSeq = 0;
  let bufferedEvents: AgentEventEnvelope[] = [];
  const MAX_RECOVERY_RETRIES = 3;
  let recoveryRetryCount = 0;
  let recoveryRetrySid: string | null = null;
  let sessionTransitionGen = 0;
  let subscribeGeneration = 0;
  let attachGeneration = 0;
  let subagentsGeneration = 0;
  let sessionsFetchGen = 0;
  let queueSyncGen = 0;
  let agentTurnSeq = 0;
  let effortChangeSeq = 0;
  let pendingSwitchSessionId: string | null = null;
  let panelsFetchGenHost = 0;
  let panelsFetchGenSession = 0;
  let assetsFetchGen = 0;
  let servicesFetchGen = 0;
  const HOST_CATALOG_KEY = "__host__";
  type ServiceDescriptorMeta = {
    scope: string;
    acceptsSessionId: boolean;
    acceptsExpectedEpoch: boolean;
  };
  const serviceCatalogs = new Map<string, Map<string, ServiceDescriptorMeta>>();
  const inflightServicesByTarget = new Map<
    string,
    { promise: Promise<void>; token: object; queued: boolean }
  >();
  let lastPanelsChangeRevision = -1;
  let lastAssetsChangeRevision = -1;
  let switchingSession = false;
  let deferredCatalogRefresh = false;
  const recentlyDeletedSessionIds = new Set<string>();
  const activePanelInstances = new Map<
    string,
    {
      methods: Set<string>;
      scope: PanelScope;
      sessionId?: string;
      sessionEpoch?: string;
      mountGeneration: string;
    }
  >();
  let hasLivePermission = false;
  type QueueMergeMode = "authoritative" | "local_patch" | "event";

  interface LocalQueueEntry {
    attachments: ComposerAttachment[];
    submittedText: string;
    pendingFirstEvent: boolean;
  }

  let failedPromptRetry: { key: string; requestId: string } | null = null;
  const localQueueAttachments = new Map<string, LocalQueueEntry>();
  const [localQueueVersion, setLocalQueueVersion] = createSignal(0);
  let toastActivitySeq = 0;
  let overlayActivitySeq = 0;
  let inflightCreateSession: Promise<void> | null = null;
  let inflightSwitch: { sessionId: string; promise: Promise<void> } | null = null;
  let tabLeaseTimer: ReturnType<typeof setInterval> | null = null;
  let sessionSyncChannel: BroadcastChannel | null = null;
  let unloadListenerBound = false;
  let storageListenerBound = false;
  let focusListenerBound = false;
  const visitedSessionIds = new Set<string>();
  const inflightSessionCloses = new Map<string, Promise<void>>();
  const locallyDismissedOverlays = new Map<string, string[]>();

  function loadDismissedOverlaysMap(): Record<string, string[]> {
    if (!persistTabSession) return {};
    const raw = safeStorageGet("session", DISMISSED_OVERLAYS_STORAGE_KEY);
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, string[]>)
        : {};
    } catch {
      return {};
    }
  }

  function isLocallyDismissedOverlay(sessionId: string | null | undefined, openingId?: string | null): boolean {
    const sid = nonEmptyStr(sessionId);
    const oid = nonEmptyStr(openingId);
    if (!sid || !oid) return false;
    const mem = locallyDismissedOverlays.get(sid);
    if (mem?.includes(oid)) return true;
    const persisted = loadDismissedOverlaysMap()[sid];
    return Array.isArray(persisted) && persisted.includes(oid);
  }

  function markOverlayLocallyDismissed(sessionId: string | null | undefined, openingId?: string | null): void {
    const sid = nonEmptyStr(sessionId);
    const oid = nonEmptyStr(openingId);
    if (!sid || !oid) return;
    let list = locallyDismissedOverlays.get(sid);
    if (!list) {
      const persisted = loadDismissedOverlaysMap()[sid];
      list = Array.isArray(persisted)
        ? persisted.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
        : [];
      if (list.length > 0) {
        locallyDismissedOverlays.set(sid, list);
      }
    }
    if (!list.includes(oid)) {
      const next = [...list, oid].slice(-MAX_LOCAL_DISMISSED_OVERLAYS);
      locallyDismissedOverlays.set(sid, next);
      if (persistTabSession) {
        const persisted = loadDismissedOverlaysMap();
        persisted[sid] = next;
        safeStorageSet("session", DISMISSED_OVERLAYS_STORAGE_KEY, JSON.stringify(persisted));
      }
    }
  }

  function clearLocallyDismissedOverlays(sessionId: string) {
    const sid = nonEmptyStr(sessionId);
    if (!sid) return;
    locallyDismissedOverlays.delete(sid);
    if (persistTabSession) {
      const persisted = loadDismissedOverlaysMap();
      if (Object.prototype.hasOwnProperty.call(persisted, sid)) {
        delete persisted[sid];
        safeStorageSet(
          "session",
          DISMISSED_OVERLAYS_STORAGE_KEY,
          Object.keys(persisted).length > 0 ? JSON.stringify(persisted) : null,
        );
      }
    }
  }

  function readPersistedTabSessionId(): string | null {
    if (!persistTabSession) return null;
    return nonEmptyStr(safeStorageGet("session", TAB_SESSION_STORAGE_KEY));
  }

  function persistTabSessionId(sid: string | null): void {
    if (!persistTabSession) return;
    safeStorageSet("session", TAB_SESSION_STORAGE_KEY, sid);
  }

  function readActiveTabsMap(): Record<string, { sessionId: string | null; updatedAt: number }> {
    if (!persistTabSession) return {};
    const raw = safeStorageGet("local", ACTIVE_TABS_STORAGE_KEY);
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      const now = Date.now();
      const cleaned: Record<string, { sessionId: string | null; updatedAt: number }> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (
          v &&
          typeof v === "object" &&
          typeof (v as { updatedAt?: unknown }).updatedAt === "number" &&
          now - (v as { updatedAt: number }).updatedAt < TAB_LEASE_TTL_MS
        ) {
          const sid = nonEmptyStr((v as { sessionId?: unknown }).sessionId);
          cleaned[k] = { sessionId: sid, updatedAt: (v as { updatedAt: number }).updatedAt };
        }
      }
      return cleaned;
    } catch {
      return {};
    }
  }

  function syncTabLease(sessionId: string | null): void {
    if (!persistTabSession) return;
    const map = readActiveTabsMap();
    map[tabId] = { sessionId: nonEmptyStr(sessionId), updatedAt: Date.now() };
    safeStorageSet("local", ACTIVE_TABS_STORAGE_KEY, JSON.stringify(map));
  }

  function removeTabLease(): void {
    if (!persistTabSession) return;
    const map = readActiveTabsMap();
    if (tabId in map) {
      delete map[tabId];
      const keys = Object.keys(map);
      safeStorageSet("local", ACTIVE_TABS_STORAGE_KEY, keys.length > 0 ? JSON.stringify(map) : null);
    }
  }

  function isSessionHeldByOtherTab(sessionId: string): boolean {
    if (!persistTabSession) return false;
    const map = readActiveTabsMap();
    const now = Date.now();
    return Object.entries(map).some(
      ([id, entry]) => id !== tabId && entry.sessionId === sessionId && now - entry.updatedAt < TAB_LEASE_TTL_MS,
    );
  }

  function getComposerDraft(sessionId: string): SessionComposerDraft | null {
    const sid = nonEmptyStr(sessionId);
    if (!sid) return null;
    const mem = composerDraftsMap.get(sid);
    if (mem) return mem;
    if (!persistTabSession) return null;
    const loaded = loadPersistedComposerDraft(sid);
    const droppedNames = consumeDroppedLargeAttachmentNames(sid);
    if (droppedNames.length > 0) {
      const preview =
        droppedNames.slice(0, 3).join(", ") +
        (droppedNames.length > 3 ? ` (+${droppedNames.length - 3})` : "");
      pushToast(
        `Unsent attachment${droppedNames.length > 1 ? "s" : ""} (${preview}) exceeded the 512 KB draft limit and must be re-attached.`,
        "warning",
      );
    }
    if (loaded) {
      composerDraftsMap.set(sid, loaded);
    }
    return loaded;
  }

  function saveComposerDraft(sessionId: string, draft: SessionComposerDraft): void {
    const sid = nonEmptyStr(sessionId);
    if (!sid || recentlyDeletedSessionIds.has(sid)) return;
    composerDraftsMap.set(sid, draft);
    if (persistTabSession) {
      savePersistedComposerDraft(sid, draft);
    }
  }

  function recordSessionPreview(sessionId: string | null | undefined, rawText: string): void {
    const sid = nonEmptyStr(sessionId);
    if (!sid) return;
    const formatted = formatSessionPreviewText(rawText);
    if (!formatted) return;
    setSessionPreviews((prev) => {
      if (prev[sid] === formatted) return prev;
      return { ...prev, [sid]: formatted };
    });
    if (persistTabSession) {
      savePersistedSessionPreview(sid, formatted);
    }
  }

  function extractPreviewFromTimeline(sessionId: string, entries: readonly TimelineEntry[]): void {
    const firstUser = entries.find((e): e is Extract<TimelineEntry, { kind: "user" }> => e.kind === "user");
    if (!firstUser) return;
    const raw =
      firstUser.attachedFiles !== undefined
        ? firstUser.text
        : parseUserAttachedFiles(firstUser.text).displayText || firstUser.text;
    if (raw.trim()) {
      recordSessionPreview(sessionId, raw);
    }
  }

  type SessionSyncMessage = {
    sourceTabId: string;
    kind: "catalog-changed" | "session-renamed" | "session-deleted" | "session-archived" | "preview-updated";
    sessionId?: string;
    name?: string;
    preview?: string;
    at: number;
  };

  function applySessionSyncMessage(msg: SessionSyncMessage | null | undefined): void {
    if (!msg || msg.sourceTabId === tabId) return;
    if (msg.kind === "session-renamed" && msg.sessionId && typeof msg.name === "string") {
      if (activeSession()?.session_id === msg.sessionId) {
        setActiveSession((cur) => (cur ? { ...cur, name: msg.name } : cur));
      }
      setSessions((prev) =>
        prev.map((s) => (s.session_id === msg.sessionId ? { ...s, name: msg.name } : s)),
      );
    } else if (msg.kind === "preview-updated" && msg.sessionId && typeof msg.preview === "string") {
      recordSessionPreview(msg.sessionId, msg.preview);
    } else if ((msg.kind === "session-archived" || msg.kind === "session-deleted") && msg.sessionId) {
      const targetSid = msg.sessionId;
      if (msg.kind === "session-deleted") {
        recentlyDeletedSessionIds.add(targetSid);
        composerDraftsMap.delete(targetSid);
        setArchivedSessions((prev) => prev.filter((s) => s.session_id !== targetSid));
      } else {
        setActiveSession((cur) =>
          cur && cur.session_id === targetSid ? { ...cur, archived: true } : cur,
        );
      }
      setSessions((prev) => prev.filter((s) => s.session_id !== targetSid));
      if (activeSession()?.session_id === targetSid || pendingSwitchSessionId === targetSid) {
        if (connectionState() === "connected") {
          const myTransGen = beginSessionTransition();
          const pendingTag = msg.kind === "session-archived" ? "__archiving__" : "__deleting__";
          pendingSwitchSessionId = pendingTag;
          setSessionLoading(true);
          void retireSessionAndSelectNext(
            targetSid,
            true,
            myTransGen,
            msg.kind === "session-archived",
          ).finally(() => {
            if (myTransGen === sessionTransitionGen) {
              switchingSession = false;
              if (pendingSwitchSessionId === pendingTag) {
                pendingSwitchSessionId = null;
              }
              setSessionLoading(false);
            }
          });
          return;
        }
        clearTransientSessionUi();
        setActiveSession(null);
        syncTabLease(null);
        return;
      }
    }
    if (connectionState() === "connected") {
      void refreshSessions();
      if (archivedSessions().length > 0) {
        void refreshArchivedSessions();
      }
    }
  }

  function broadcastSessionSync(
    kind: SessionSyncMessage["kind"],
    sessionId?: string,
    extra?: { name?: string; preview?: string },
  ): void {
    if (!persistTabSession || typeof window === "undefined") return;
    const payload: SessionSyncMessage = {
      sourceTabId: tabId,
      kind,
      ...(sessionId ? { sessionId } : {}),
      ...(extra?.name !== undefined ? { name: extra.name } : {}),
      ...(extra?.preview !== undefined ? { preview: extra.preview } : {}),
      at: Date.now(),
    };
    if (sessionSyncChannel) {
      try {
        sessionSyncChannel.postMessage(payload);
        return;
      } catch {
        // Fallback to localStorage storage event below
      }
    }
    safeStorageSet("local", SESSION_SYNC_STORAGE_KEY, JSON.stringify(payload));
  }

  const handlePageUnload = () => {
    removeTabLease();
  };

  const handleTabLeaseStorage = (ev: StorageEvent) => {
    if (ev.key === SESSION_SYNC_STORAGE_KEY && ev.newValue) {
      try {
        applySessionSyncMessage(JSON.parse(ev.newValue) as SessionSyncMessage);
      } catch {
        // Ignore malformed cross-tab payload
      }
      return;
    }
    if (ev.key !== ACTIVE_TABS_STORAGE_KEY && ev.key !== null) return;
    if (connectionState() !== "connected" || uiResponder()) return;
    const sid = activeSession()?.session_id;
    if (!sid || isSessionHeldByOtherTab(sid)) return;
    void attachSessionUi(sid);
  };

  const handleWindowFocusOrVisible = () => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    if (connectionState() === "connected") {
      void refreshSessions();
    }
  };

  function startTabLeaseHeartbeat(): void {
    if (!persistTabSession || typeof window === "undefined") return;
    syncTabLease(activeSession()?.session_id ?? null);
    if (!sessionSyncChannel && typeof BroadcastChannel !== "undefined") {
      try {
        sessionSyncChannel = new BroadcastChannel(SESSION_SYNC_CHANNEL_NAME);
        sessionSyncChannel.onmessage = (ev) => {
          applySessionSyncMessage(ev.data as SessionSyncMessage);
        };
      } catch {
        sessionSyncChannel = null;
      }
    }
    if (!unloadListenerBound) {
      window.addEventListener("pagehide", handlePageUnload);
      window.addEventListener("beforeunload", handlePageUnload);
      unloadListenerBound = true;
    }
    if (!storageListenerBound) {
      window.addEventListener("storage", handleTabLeaseStorage);
      storageListenerBound = true;
    }
    if (!focusListenerBound) {
      window.addEventListener("focus", handleWindowFocusOrVisible);
      document.addEventListener("visibilitychange", handleWindowFocusOrVisible);
      focusListenerBound = true;
    }
    if (!tabLeaseTimer) {
      tabLeaseTimer = setInterval(() => {
        syncTabLease(activeSession()?.session_id ?? null);
      }, TAB_HEARTBEAT_MS);
    }
  }

  function stopTabLeaseHeartbeat(): void {
    if (tabLeaseTimer) {
      clearInterval(tabLeaseTimer);
      tabLeaseTimer = null;
    }
    if (sessionSyncChannel) {
      try {
        sessionSyncChannel.close();
      } catch {
        // Ignore
      }
      sessionSyncChannel = null;
    }
    if (unloadListenerBound && typeof window !== "undefined") {
      window.removeEventListener("pagehide", handlePageUnload);
      window.removeEventListener("beforeunload", handlePageUnload);
      unloadListenerBound = false;
    }
    if (storageListenerBound && typeof window !== "undefined") {
      window.removeEventListener("storage", handleTabLeaseStorage);
      storageListenerBound = false;
    }
    if (focusListenerBound && typeof window !== "undefined") {
      window.removeEventListener("focus", handleWindowFocusOrVisible);
      document.removeEventListener("visibilitychange", handleWindowFocusOrVisible);
      focusListenerBound = false;
    }
    removeTabLease();
  }

  function supportsSessionClose(): boolean {
    return (
      serverMethods().includes("session.close") ||
      serviceCatalogs.get(HOST_CATALOG_KEY)?.has("session.close") === true
    );
  }

  function supportsAtomicSessionClose(): boolean {
    return (
      supportsSessionClose() &&
      ((hasMethodsList() && hasMethod("ui.close_overlay")) ||
        serviceCatalogs.get(HOST_CATALOG_KEY)?.has("ui.close_overlay") === true)
    );
  }

  function resolveCallbackOwnerSessionId(params: unknown): string | null {
    if (params && typeof params === "object") {
      const sid = nonEmptyStr((params as { session_id?: unknown }).session_id);
      if (sid) return sid;
    }
    return activeSession()?.session_id ?? null;
  }

  function hasPendingInteractiveForSession(sessionId: string): boolean {
    return (
      pendingApprovals().some((a) => (a.ownerSessionId ?? null) === sessionId) ||
      pendingDialogs().some((d) => (d.ownerSessionId ?? null) === sessionId)
    );
  }

  async function awaitInflightSessionClose(sessionId: string): Promise<void> {
    const pending = inflightSessionCloses.get(sessionId);
    if (pending) await pending;
  }

  function closeSessionIfUnused(
    prevSession: LiveSession | null | undefined,
    wasBusy: boolean,
    hadPendingInteractive: boolean,
    hadRunningSubagents: boolean,
  ): void {
    const sid = nonEmptyStr(prevSession?.session_id);
    if (!sid || activeSession()?.session_id === sid) return;
    if (!supportsAtomicSessionClose()) return;
    if (wasBusy || hadPendingInteractive || hadRunningSubagents) return;
    if (isSessionHeldByOtherTab(sid)) return;
    if (inflightSessionCloses.has(sid)) return;
    const params: SessionCloseParams = {
      session_id: sid,
      ...(prevSession?.session_epoch ? { expected_epoch: prevSession.session_epoch } : {}),
      if_unused: true,
    };
    const promise = rpc
      .call<SessionCloseResult>("session.close", params)
      .then(
        (res) => {
          if (res?.closed !== false) {
            visitedSessionIds.delete(sid);
          }
        },
        () => {},
      )
      .finally(() => {
        if (inflightSessionCloses.get(sid) === promise) {
          inflightSessionCloses.delete(sid);
        }
      });
    inflightSessionCloses.set(sid, promise);
  }

  function hasImageBytes<T extends { mime?: unknown; data?: unknown }>(
    img: T | undefined | null,
  ): img is T & { mime: string; data: string } {
    return (
      typeof img?.mime === "string" &&
      img.mime.length > 0 &&
      typeof img?.data === "string" &&
      img.data.length > 0
    );
  }

  function filterConsumedInlineAttachments(
    attachments: ComposerAttachment[],
    nextText: string,
  ): ComposerAttachment[] {
    return attachments.filter((att) => {
      if (att.kind === "image" || att.path) return true;
      if (att.textContent !== undefined) {
        return !nextText.includes(formatAttachedFileOpenTag(att.name));
      }
      return true;
    });
  }

  function imagesMetaCompatible(
    retained: Array<{ mime: string; path?: string; size?: number; data?: string }>,
    server: Array<{ mime: string; path?: string; size?: number }>,
  ): boolean {
    if (retained.length !== server.length) return false;
    for (let i = 0; i < retained.length; i++) {
      const r = retained[i]!;
      const s = server[i]!;
      if (r.mime !== s.mime) return false;
      if ((r.path ?? undefined) !== (s.path ?? undefined)) return false;
      if (
        typeof s.size === "number" &&
        typeof r.size === "number" &&
        s.size !== r.size &&
        s.size !== r.data?.length
      ) {
        return false;
      }
    }
    return true;
  }

  function contentMetaCompatible(
    retained: ContentBlock[] | undefined,
    server: ContentBlock[],
  ): boolean {
    if (!retained || retained.length === 0) return false;
    const retImages = retained.filter((b) => b.type === "image");
    const srvImages = server.filter((b) => b.type === "image");
    if (retImages.length !== srvImages.length) return false;
    for (let i = 0; i < retImages.length; i++) {
      const r = retImages[i]!;
      const s = srvImages[i]!;
      if (r.mime !== s.mime) return false;
      if ((r.path ?? undefined) !== (s.path ?? undefined)) return false;
    }
    const retFiles = retained.filter((b) => b.type === "file" || b.type === "mention");
    const srvFiles = server.filter((b) => b.type === "file" || b.type === "mention");
    if (retFiles.length !== srvFiles.length) return false;
    for (let i = 0; i < retFiles.length; i++) {
      if (retFiles[i]!.path !== srvFiles[i]!.path) return false;
    }
    return true;
  }

  function localReceiptMatchesServerItem(entry: LocalQueueEntry, item: QueuedInput): boolean {
    const localImages = entry.attachments.filter((a) => a.kind === "image");
    const localPathFiles = entry.attachments.filter((a) => a.kind !== "image" && Boolean(a.path));
    const localInlineFiles = entry.attachments.filter(
      (a) => a.kind !== "image" && !a.path && a.textContent !== undefined,
    );

    if (Array.isArray(item.images)) {
      if (item.images.length !== localImages.length) return false;
      for (let i = 0; i < localImages.length; i++) {
        const srv = item.images[i]!;
        const loc = localImages[i]!;
        if (srv.mime !== loc.mime) return false;
        if ((srv.path ?? undefined) !== (loc.path ?? undefined)) return false;
        if (
          typeof srv.size === "number" &&
          srv.size !== loc.data?.length &&
          srv.size !== loc.size
        ) {
          return false;
        }
      }
    } else if (localImages.length > 0) {
      return false;
    }

    const contentBlocks = Array.isArray(item.content) ? item.content : [];
    const srvFiles = contentBlocks.filter((b) => b.type === "file" || b.type === "mention");
    const srvOtherNonText = contentBlocks.filter(
      (b) => b.type !== "text" && b.type !== "image" && b.type !== "file" && b.type !== "mention",
    );
    if (srvOtherNonText.length > 0) return false;

    const srvContentImages = contentBlocks.filter((b) => b.type === "image");
    if (srvContentImages.length > 0) {
      if (srvContentImages.length !== localImages.length) return false;
      for (let i = 0; i < localImages.length; i++) {
        const blk = srvContentImages[i]!;
        const loc = localImages[i]!;
        if (blk.mime !== loc.mime) return false;
        if ((blk.path ?? undefined) !== (loc.path ?? undefined)) return false;
      }
    }

    if (contentBlocks.length > 0) {
      if (srvFiles.length !== localPathFiles.length) return false;
      for (let i = 0; i < localPathFiles.length; i++) {
        const blk = srvFiles[i]!;
        const loc = localPathFiles[i]!;
        if (blk.path !== loc.path) return false;
        if (loc.mime && blk.mime && blk.mime !== loc.mime) return false;
      }
    } else if (localPathFiles.length > 0) {
      return false;
    }

    if (localInlineFiles.length === 0) {
      if (item.text !== entry.submittedText) return false;
    } else {
      for (const att of localInlineFiles) {
        if (!item.text.includes(formatAttachedFileOpenTag(att.name))) {
          return false;
        }
      }
    }
    return true;
  }

  function hasMethod(method: string): boolean {
    return hasMethodsList() ? allowedMethods().has(method) : true;
  }

  function methodExplicitlyMissing(method: string): boolean {
    return hasMethodsList() && !allowedMethods().has(method);
  }

  function invalidatePromptRetry(): void {
    failedPromptRetry = null;
  }

  function mergeQueueWithLocal(
    items: QueuedInput[],
    opts: {
      pruneMissing?: boolean;
      mode?: QueueMergeMode;
      targetIds?: ReadonlySet<string>;
      authoritativeIds?: ReadonlySet<string>;
      knownIds?: ReadonlySet<string>;
    } = {},
  ): QueuedInput[] {
    const pruneMissing = opts.pruneMissing ?? true;
    const mode: QueueMergeMode = opts.mode ?? "event";
    const prevById = new Map<string, QueuedInput>();
    for (const q of queue()) {
      const id = q.input_id ?? q.id;
      if (id) prevById.set(id, q);
    }
    const activeIds = new Set<string>();
    const merged = items.map((item) => {
      const id = item.input_id ?? item.id;
      if (id) activeIds.add(id);
      if (mode === "local_patch" && (!id || !opts.targetIds?.has(id))) {
        return item;
      }
      const isAuthoritativeItem =
        mode === "authoritative" || Boolean(id && opts.authoritativeIds?.has(id));
      const prev = id ? prevById.get(id) : undefined;
      let localEntry = id ? localQueueAttachments.get(id) : undefined;
      if (isAuthoritativeItem && id && localEntry && !localReceiptMatchesServerItem(localEntry, item)) {
        localQueueAttachments.delete(id);
        setLocalQueueVersion((n) => n + 1);
        localEntry = undefined;
      }
      const localAtts = localEntry?.attachments;

      const hasImages = Array.isArray(item.images) && item.images.length > 0;
      const serverClearedImages =
        isAuthoritativeItem &&
        Array.isArray(item.images) &&
        item.images.length === 0;
      const serverHasUsableImages =
        hasImages && item.images!.every((img) => hasImageBytes(img));
      const prevHasUsableImages =
        Array.isArray(prev?.images) &&
        prev!.images.length > 0 &&
        prev!.images.every((img) => hasImageBytes(img)) &&
        (!hasImages || mode === "event" || imagesMetaCompatible(prev!.images!, item.images!));
      const localImageParts = localAtts
        ?.filter((a) => a.kind === "image" && hasImageBytes(a))
        .map((a) => ({
          mime: a.mime,
          size: a.size,
          data: a.data!,
          ...(a.path ? { path: a.path } : {}),
        }));
      const nextImages = serverHasUsableImages
        ? item.images
        : serverClearedImages
          ? undefined
          : prevHasUsableImages
            ? prev!.images
            : localImageParts && localImageParts.length > 0
              ? localImageParts
              : hasImages
                ? item.images
                : prev?.images;

      const hasServerContent = Array.isArray(item.content) && item.content.length > 0;
      const hasServerNonTextContent = Boolean(item.content?.some((b) => b.type !== "text"));
      const serverClearedContent =
        isAuthoritativeItem &&
        (Array.isArray(item.images) || Array.isArray(item.content)) &&
        !hasServerNonTextContent;
      const serverContentHasUsableMedia =
        hasServerContent &&
        item.content!.every((b) => b.type !== "image" || hasImageBytes(b));
      const prevContentHasUsableMedia =
        Array.isArray(prev?.content) &&
        prev!.content.length > 0 &&
        prev!.content.every((b) => b.type !== "image" || hasImageBytes(b)) &&
        (!hasServerContent || mode === "event" || contentMetaCompatible(prev!.content, item.content!));
      const localFileContent = localAtts
        ?.filter((a) => a.kind === "file" && Boolean(a.path))
        .map((a) => ({
          type: "file",
          path: a.path!,
          name: a.name,
          ...(a.mime ? { mime: a.mime } : {}),
        }));
      const nextContent = serverContentHasUsableMedia
        ? item.content
        : serverClearedContent
          ? hasServerContent
            ? item.content
            : undefined
          : prevContentHasUsableMedia
            ? prev!.content
            : localFileContent && localFileContent.length > 0
              ? localFileContent
              : hasServerContent
                ? item.content
                : prev?.content;

      const itemHasExplicitMeta = Array.isArray(item.images) || Array.isArray(item.content);
      let attachmentsKnown = false;
      if (isAuthoritativeItem) {
        attachmentsKnown = true;
      } else if (mode === "local_patch") {
        if (id && opts.knownIds?.has(id)) {
          attachmentsKnown = true;
        } else {
          attachmentsKnown = Boolean(prev?.attachmentsKnown && (!prev || item.text === prev.text));
        }
      } else {
        const localInlineFiles = localEntry?.attachments.filter(
          (a) => a.kind !== "image" && !a.path && a.textContent !== undefined,
        );
        const matchesInitialLocal =
          !prev &&
          localEntry?.pendingFirstEvent === true &&
          (localInlineFiles && localInlineFiles.length > 0
            ? localInlineFiles.every((a) => item.text.includes(formatAttachedFileOpenTag(a.name)))
            : item.text === localEntry.submittedText);
        if (localEntry) {
          localEntry.pendingFirstEvent = false;
        }
        attachmentsKnown = Boolean(itemHasExplicitMeta || matchesInitialLocal);
      }
      return {
        ...item,
        ...(nextImages && nextImages.length > 0 ? { images: nextImages } : {}),
        ...(nextContent && nextContent.length > 0 ? { content: nextContent } : {}),
        attachmentsKnown,
      };
    });
    if (pruneMissing) {
      for (const key of localQueueAttachments.keys()) {
        if (!activeIds.has(key)) localQueueAttachments.delete(key);
      }
    }
    return merged;
  }

  function applyReduceMotion(enabled: boolean): void {
    if (typeof document !== "undefined") {
      document.documentElement.dataset.reduceMotion = enabled ? "true" : "false";
    }
  }

  function toastDelayMs(level: ToastNotice["level"]): number {
    return level === "error" ? ERROR_TOAST_TIMEOUT_MS : DEFAULT_TOAST_TIMEOUT_MS;
  }

  function scheduleToastDismiss(id: number, delayMs: number): void {
    const entry = toastTimers.get(id);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.startedAt = Date.now();
    entry.remainingMs = delayMs;
    entry.timer = setTimeout(() => {
      dismissToast(id);
    }, delayMs);
  }

  function startToastTimer(id: number, level: ToastNotice["level"]): void {
    const delayMs = toastDelayMs(level);
    toastTimers.set(id, { remainingMs: delayMs, startedAt: Date.now() });
    scheduleToastDismiss(id, delayMs);
  }

  function clearToastTimer(id: number): void {
    const entry = toastTimers.get(id);
    if (entry?.timer) clearTimeout(entry.timer);
    toastTimers.delete(id);
  }

  function pushToast(
    text: string,
    level: ToastNotice["level"] = "info",
    opts?: { notifyId?: string | null },
  ): void {
    toastActivitySeq += 1;
    const notifyId = nonEmptyStr(opts?.notifyId) ?? undefined;
    if (notifyId) {
      const existingVisible = toasts().find((t) => t.notifyId === notifyId);
      if (existingVisible) {
        clearToastTimer(existingVisible.id);
        const newId = nextToastId++;
        setToasts((prev) =>
          prev.map((t) =>
            t.id === existingVisible.id ? { id: newId, notifyId, level, text } : t,
          ),
        );
        startToastTimer(newId, level);
        return;
      }
      const queuedIdx = toastOverflowQueue.findIndex((q) => q.notifyId === notifyId);
      if (queuedIdx >= 0) {
        toastOverflowQueue[queuedIdx] = { level, text, notifyId };
        return;
      }
    } else {
      const canUpgradeOrDedupe = (existingLevel: ToastNotice["level"]) =>
        existingLevel === level ||
        (level === "error" && (existingLevel === "warning" || existingLevel === "info")) ||
        (existingLevel === "error" && (level === "warning" || level === "info"));

      const dupVisible = toasts().find(
        (t) => !t.notifyId && t.text === text && canUpgradeOrDedupe(t.level),
      );
      if (dupVisible) {
        clearToastTimer(dupVisible.id);
        const newId = nextToastId++;
        const nextLevel: ToastNotice["level"] =
          dupVisible.level === "error" || level === "error" ? "error" : level;
        const nextCount = dupVisible.level === level ? (dupVisible.count ?? 1) + 1 : dupVisible.count;
        setToasts((prev) =>
          prev.map((t) =>
            t.id === dupVisible.id
              ? { ...t, id: newId, level: nextLevel, ...(nextCount ? { count: nextCount } : {}) }
              : t,
          ),
        );
        startToastTimer(newId, nextLevel);
        return;
      }
      const dupQueued = toastOverflowQueue.find(
        (q) => !q.notifyId && q.text === text && canUpgradeOrDedupe(q.level),
      );
      if (dupQueued) {
        if (dupQueued.level === level) {
          dupQueued.count = (dupQueued.count ?? 1) + 1;
        } else if (dupQueued.level !== "error") {
          dupQueued.level = level;
        }
        return;
      }
    }

    const current = toasts();
    if (current.length >= MAX_VISIBLE_TOASTS) {
      let newestNonErrorIdx = -1;
      if (level === "error") {
        for (let i = current.length - 1; i >= 0; i -= 1) {
          if (current[i]!.level !== "error") {
            newestNonErrorIdx = i;
            break;
          }
        }
      }

      if (newestNonErrorIdx < 0) {
        if (toastOverflowQueue.length < MAX_QUEUED_TOASTS) {
          toastOverflowQueue.push({
            level,
            text,
            ...(notifyId ? { notifyId } : {}),
          });
          setToastOverflowCount(toastOverflowQueue.length);
        }
        return;
      }

      const victim = current[newestNonErrorIdx]!;
      clearToastTimer(victim.id);
      if (toastOverflowQueue.length < MAX_QUEUED_TOASTS) {
        toastOverflowQueue.unshift({
          level: victim.level,
          text: victim.text,
          ...(victim.notifyId ? { notifyId: victim.notifyId } : {}),
          ...(victim.count ? { count: victim.count } : {}),
        });
        setToastOverflowCount(toastOverflowQueue.length);
      }
      const newId = nextToastId++;
      setToasts((prev) => [
        ...prev.filter((t) => t.id !== victim.id),
        { id: newId, ...(notifyId ? { notifyId } : {}), level, text },
      ]);
      startToastTimer(newId, level);
      return;
    }

    const id = nextToastId++;
    setToasts((prev) => [
      ...prev,
      { id, ...(notifyId ? { notifyId } : {}), level, text },
    ]);
    startToastTimer(id, level);
  }

  function pauseToast(id: number): void {
    const entry = toastTimers.get(id);
    if (!entry || !entry.timer) return;
    clearTimeout(entry.timer);
    entry.timer = undefined;
    entry.remainingMs = Math.max(1000, entry.remainingMs - (Date.now() - entry.startedAt));
  }

  function resumeToast(id: number): void {
    const entry = toastTimers.get(id);
    if (!entry || entry.timer) return;
    scheduleToastDismiss(id, entry.remainingMs);
  }

  function dismissToast(id: number): void {
    const entry = toastTimers.get(id);
    if (entry?.timer) clearTimeout(entry.timer);
    toastTimers.delete(id);
    setToasts((prev) => prev.filter((t) => t.id !== id));
    if (toastOverflowQueue.length > 0 && toasts().length < MAX_VISIBLE_TOASTS) {
      const next = toastOverflowQueue.shift()!;
      setToastOverflowCount(toastOverflowQueue.length);
      const nextId = nextToastId++;
      setToasts((prev) => [
        ...prev,
        {
          id: nextId,
          ...(next.notifyId ? { notifyId: next.notifyId } : {}),
          ...(next.count ? { count: next.count } : {}),
          level: next.level,
          text: next.text,
        },
      ]);
      startToastTimer(nextId, next.level);
    }
  }

  function clearAllToastTimers(): void {
    for (const entry of toastTimers.values()) {
      if (entry.timer) clearTimeout(entry.timer);
    }
    toastTimers.clear();
    toastOverflowQueue.length = 0;
    setToastOverflowCount(0);
    lastCompactionCoreNoticeAt = 0;
    lastCompactionFallbackToast = null;
  }

  function dismissQueuedOrVisibleToastByText(text: string): boolean {
    const visible = toasts().find((t) => t.text === text);
    if (visible) {
      clearToastTimer(visible.id);
      setToasts((prev) => prev.filter((t) => t.id !== visible.id));
      return true;
    }
    const qIdx = toastOverflowQueue.findIndex((q) => q.text === text);
    if (qIdx >= 0) {
      toastOverflowQueue.splice(qIdx, 1);
      setToastOverflowCount(toastOverflowQueue.length);
      return true;
    }
    return false;
  }

  function pushNoticeToast(
    text: string,
    level: ToastNotice["level"],
    opts?: { notifyId?: string | null },
  ): void {
    if (COMPACTION_CORE_NOTICE_RE.test(text)) {
      const noticeKind = /^Compaction skipped:/i.test(text) ? "skipped" : "failed";
      const removedFallback =
        lastCompactionFallbackToast !== null &&
        lastCompactionFallbackToast.kind === noticeKind &&
        Date.now() - lastCompactionFallbackToast.at < 2_000 &&
        dismissQueuedOrVisibleToastByText(lastCompactionFallbackToast.text);
      lastCompactionFallbackToast = null;
      lastCompactionCoreNoticeAt = removedFallback ? 0 : Date.now();
    }
    pushToast(text, level, opts);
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
    presentationClearGen += 1;
    presentationCache.clear();
    inflightPresentations.clear();
    setMarkdownPresentations({});
  }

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
      setPanelsError(null);
      servicesFetchGen += 1;
      inflightServicesByTarget.clear();
      serviceCatalogs.clear();
      inflightModelUsage.clear();
      pendingArchiveLabel = null;
      recentlyDeletedSessionIds.clear();
      lastPanelsChangeRevision = -1;
      lastAssetsChangeRevision = -1;
      deferredCatalogRefresh = false;
      activePanelInstances.clear();
      setSessionLoading(false);
      void hydrateAfterConnect(init);
      clientOptions.onConnected?.(init);
    },
    onDisconnected: (reason) => {
      // Invalidate any in-flight connect/switch/hydration tasks and clear lease state,
      // panels, subagents, and pending interactive prompts on disconnect.
      sessionTransitionGen += 1;
      subscribeGeneration += 1;
      attachGeneration += 1;
      subagentsGeneration += 1;
      queueSyncGen += 1;
      agentTurnSeq += 1;
      effortChangeSeq += 1;
      pendingSwitchSessionId = null;
      inflightSwitch = null;
      archivedFetchGen += 1;
      hydratingBaseline = false;
      hydratingSnapshot = false;
      bufferedEvents = [];
      recoveryRetryCount = 0;
      recoveryRetrySid = null;
      lastSeq = null;
      subscribedEpoch = null;
      panelsFetchGenHost += 1;
      panelsFetchGenSession += 1;
      assetsFetchGen += 1;
      servicesFetchGen += 1;
      inflightServicesByTarget.clear();
      serviceCatalogs.clear();
      inflightModelUsage.clear();
      pendingArchiveLabel = null;
      recentlyDeletedSessionIds.clear();
      switchingSession = false;
      deferredCatalogRefresh = false;
      inflightCreateSession = null;
      setCreatingSession(false);
      activePanelInstances.clear();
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
      setSessionLoading(false);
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

  function clearPendingInteractiveCallbacks(
    sendCancelReply: boolean,
    onlySessionId?: string | null,
  ): void {
    const scopeSid = nonEmptyStr(onlySessionId);
    const matchesScope = (ownerSid?: string | null) =>
      scopeSid === null || (ownerSid ?? null) === scopeSid;

    if (sendCancelReply) {
      const settledIds = new Set<string>();
      const remainingApprovals: PendingApproval[] = [];
      for (const approval of pendingApprovals()) {
        if (matchesScope(approval.ownerSessionId)) {
          settledIds.add(String(approval.rpcId));
          approval.resolve({ decision: "deny", reason: "cancelled" });
        } else {
          remainingApprovals.push(approval);
        }
      }
      const remainingDialogs: PendingDialog[] = [];
      for (const dlg of pendingDialogs()) {
        if (matchesScope(dlg.ownerSessionId)) {
          settledIds.add(String(dlg.rpcId));
          cancelPendingDialog(dlg);
        } else {
          remainingDialogs.push(dlg);
        }
      }
      setPendingApprovals(remainingApprovals);
      setPendingDialogs(remainingDialogs);
      rpc.abortInflightCallbacks(
        scopeSid !== null ? { excludeIds: settledIds, sessionId: scopeSid } : settledIds,
      );
      return;
    }

    if (scopeSid !== null) {
      rpc.abortInflightCallbacks({ sessionId: scopeSid });
      setPendingApprovals((prev) => prev.filter((a) => !matchesScope(a.ownerSessionId)));
      setPendingDialogs((prev) => prev.filter((d) => !matchesScope(d.ownerSessionId)));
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
      const ownerSessionId = resolveCallbackOwnerSessionId(params);
      return new Promise<ApprovalRequestResult>((resolve) => {
        const entry: PendingApproval = {
          rpcId: id,
          params,
          ownerSessionId,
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
      const ownerSessionId = resolveCallbackOwnerSessionId(params);
      overlayActivitySeq += 1;
      return new Promise<R>((resolve) => {
        const done = (res: R) => {
          setPendingDialogs((prev) => prev.filter((d) => d.rpcId !== id));
          resolve(res);
        };
        signal.addEventListener("abort", () => done(cancelValue));
        setPendingDialogs((prev) => [
          ...prev,
          { ...makeDialog(id, params, done), ownerSessionId },
        ]);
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
    const fallbackLabel =
      pendingArchiveLabel ??
      (activeSession() ? resolveSessionDisplayTitle(activeSession()!, sessionPreviews()) : null);
    pushNoticeToast(formatUiNotificationText(params.text, fallbackLabel), lvl, {
      notifyId: params.id,
    });
  });

  function applyHostStatusSnapshot(status: StatusSnapshot | undefined): void {
    if (!status || typeof status !== "object") return;
    setHostStatus((prev) => {
      if (
        prev &&
        typeof status.seq === "number" &&
        typeof prev.seq === "number" &&
        status.seq < prev.seq
      ) {
        return prev;
      }
      return status;
    });
  }

  rpc.onNotification<StatusSnapshot>("status/changed", (status) => {
    applyHostStatusSnapshot(status);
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
    const activeSid = activeSession()?.session_id ?? null;
    const sid = nonEmptyStr(o.session_id) ?? activeSid;
    if (!o.open || o.node === null || o.node === undefined) {
      const cur = overlay();
      if (cur && overlayMatchesTarget(cur, o, activeSid)) {
        setOverlay(null);
      }
      return;
    }
    if (isLocallyDismissedOverlay(sid, o.opening_id)) {
      return;
    }
    overlayActivitySeq += 1;
    setOverlay(
      sid && !nonEmptyStr(o.session_id)
        ? { ...o, session_id: sid }
        : o,
    );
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
    const sid = activeSession()?.session_id ?? null;
    const activeOverlay = (snap.overlays ?? []).find(
      (o) =>
        o.open &&
        o.node != null &&
        !isLocallyDismissedOverlay(nonEmptyStr(o.session_id) ?? sid, o.opening_id),
    );
    if (activeOverlay) applyOverlayState(activeOverlay);
  }

  function handleResponderChanged(params: UiResponderChangedParams): void {
    if (!params || typeof params.responder !== "boolean") return;
    const curSid = nonEmptyStr(activeSession()?.session_id);
    if (!curSid) return;
    const targetSid = nonEmptyStr(params.session_id);
    if (targetSid && targetSid !== curSid) return;
    setUiResponder(params.responder);
  }

  rpc.onNotification<UiWidgetParams>("ui.widget", upsertWidget);

  rpc.onNotification<UiStatusParams>("ui.status", upsertStatusSegment);

  rpc.onNotification<UiOverlayParams>("ui.overlay", applyOverlayState);

  rpc.onNotification<UiResponderChangedParams>("ui.responder_changed", handleResponderChanged);
  rpc.onNotification<UiResponderChangedParams>("ui/responder-changed", handleResponderChanged);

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

  function syncMarkdownPresentationsSignal(): void {
    const next: Record<string, MarkdownPresentationSnapshot> = {};
    for (const [docId, entry] of presentationCache) {
      next[docId] = entry.snap;
    }
    setMarkdownPresentations(next);
  }

  function isIncomingPresentationFresher(
    cur: MarkdownPresentationSnapshot,
    next: MarkdownPresentationSnapshot,
  ): boolean {
    if (cur.session_id && next.session_id && cur.session_id !== next.session_id) {
      return true;
    }
    if (cur.session_epoch && next.session_epoch && cur.session_epoch !== next.session_epoch) {
      return true;
    }
    if (typeof next.render_seq === "number" && typeof cur.render_seq === "number") {
      if (next.render_seq < cur.render_seq) return false;
      if (next.render_seq > cur.render_seq) return true;
    }
    if (typeof next.revision === "number" && typeof cur.revision === "number") {
      if (next.revision < cur.revision) return false;
      if (next.revision > cur.revision) return true;
    }
    if (!cur.source || !next.source || cur.source === next.source) {
      if (typeof next.pending === "number" && typeof cur.pending === "number") {
        if (next.pending > cur.pending) return false;
        if (next.pending < cur.pending) return true;
      }
      if (cur.enhanced && !next.enhanced) {
        return false;
      }
    }
    return true;
  }

  function setBoundedPresentation(
    snap: MarkdownPresentationSnapshot,
    cacheKey: string | null = null,
  ): void {
    const existing = presentationCache.get(snap.document_id);
    if (existing && !isIncomingPresentationFresher(existing.snap, snap)) {
      if (cacheKey && existing.key === null && existing.snap.source === snap.source) {
        presentationCache.delete(snap.document_id);
        presentationCache.set(snap.document_id, { key: cacheKey, snap: existing.snap });
      }
      return;
    }
    const nextKey =
      cacheKey ??
      (existing && existing.snap.source === snap.source ? existing.key : null);
    presentationCache.delete(snap.document_id);
    presentationCache.set(snap.document_id, { key: nextKey, snap });
    while (presentationCache.size > MAX_PRESENTATION_CACHE) {
      const oldestDocId = presentationCache.keys().next().value;
      if (oldestDocId === undefined) break;
      presentationCache.delete(oldestDocId);
    }
    syncMarkdownPresentationsSignal();
  }

  function handleMarkdownChangedNotification(snap: MarkdownPresentationSnapshot): void {
    if (!snap || !snap.document_id || !isActiveSessionTarget(snap.session_id)) return;
    setBoundedPresentation(snap, null);
  }

  rpc.onNotification<MarkdownPresentationSnapshot>(
    "ui.markdown_changed",
    handleMarkdownChangedNotification,
  );
  rpc.onNotification<MarkdownPresentationSnapshot>(
    "ui/markdown-changed",
    handleMarkdownChangedNotification,
  );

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
                items: Array.isArray(params.items) ? params.items : [],
                tabs: Array.isArray(params.tabs) ? params.tabs : [],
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
  rpc.onNotification<WebCatalogChangedEvent>("webserver/panels-changed", (ev) => {
    handleWebCatalogChanged("panels", ev);
  });
  rpc.onNotification<WebCatalogChangedEvent>("webserver/assets-changed", (ev) => {
    handleWebCatalogChanged("assets", ev);
  });

  rpc.onNotification<{ error: string }>("stream.failed", (params) => {
    pushToast(`Event stream failed: ${params?.error ?? "unknown"}`, "error");
    const s = activeSession();
    if (s) {
      triggerRecoverySubscribe(s.session_id, sessionTransitionGen);
    }
  });

  rpc.onNotification<{ count?: number; session_id?: string | null; session_epoch?: string | null }>(
    "dropped",
    (params) => {
      const s = activeSession();
      if (!s) return;
      if (params?.session_id && params.session_id !== s.session_id) return;
      if (params?.session_epoch && subscribedEpoch && params.session_epoch !== subscribedEpoch) return;
      triggerRecoverySubscribe(s.session_id, sessionTransitionGen);
    },
  );

  rpc.onNotification<SnapshotNotification>("snapshot", (snap) => {
    void handleSnapshot(snap);
  });

  rpc.onNotification<AgentEventEnvelope>("event", (ev) => {
    const active = activeSession();
    if (!active) return;
    if (ev.session_id && ev.session_id !== active.session_id) return;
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

  async function fetchAllCurrentBranchItems(
    sessionId: string,
    loadGen: number,
    transGen: number,
    expectedEpoch?: string,
    pageLimit: number = SESSION_LIST_ITEMS_PAGE_LIMIT,
    partialOut?: SessionItem[],
  ): Promise<SessionItem[] | null> {
    const isValid = () =>
      loadGen === subscribeGeneration &&
      transGen === sessionTransitionGen &&
      activeSession()?.session_id === sessionId &&
      (!expectedEpoch || !subscribedEpoch || subscribedEpoch === expectedEpoch);

    for (let attempt = 0; attempt <= MAX_STALE_PAGINATION_RETRIES; attempt++) {
      if (!isValid()) return null;
      const all: SessionItem[] = [];
      let cursor: string | undefined;
      const seenCursors = new Set<string>();
      let restart = false;

      while (true) {
        if (!isValid()) return null;
        try {
          const res = await rpc.call<{ data: SessionItem[]; next_cursor?: string | null }>(
            "session.list_items",
            {
              session_id: sessionId,
              ...(expectedEpoch ? { expected_epoch: expectedEpoch } : {}),
              branch: "current",
              direction: "asc",
              limit: pageLimit,
              ...(cursor ? { cursor } : {}),
            },
          );
          if (!isValid()) return null;
          all.push(...(res.data ?? []));
          const next = res.next_cursor ?? undefined;
          if (!next || seenCursors.has(next)) break;
          seenCursors.add(next);
          cursor = next;
        } catch (err) {
          if (!isValid()) return null;
          if (
            err instanceof RpcCallError &&
            err.rpcCode === "stale_session" &&
            attempt < MAX_STALE_PAGINATION_RETRIES
          ) {
            restart = true;
            break;
          }
          if (partialOut) {
            partialOut.splice(0, partialOut.length, ...all);
          }
          throw err;
        }
      }

      if (!restart) {
        return all;
      }
    }
    return null;
  }

  async function handleSnapshot(snap: SnapshotNotification): Promise<void> {
    if (pendingSwitchSessionId && (!snap.session_id || snap.session_id !== pendingSwitchSessionId)) {
      return;
    }
    const active = activeSession();
    if (!active) return;
    if (snap.session_id && snap.session_id !== active.session_id) return;

    const snapSid = active.session_id;
    const myTransGen = sessionTransitionGen;
    const myGen = ++subscribeGeneration;
    hydratingBaseline = true;
    hydratingSnapshot = true;
    setSyncState("syncing");
    baselineCutSeq = snap.seq;
    subscribedEpoch = snap.session_epoch;
    bufferedEvents = [];

    const isCurrent = () =>
      myGen === subscribeGeneration &&
      myTransGen === sessionTransitionGen &&
      activeSession()?.session_id === snapSid &&
      subscribedEpoch === snap.session_epoch;
    const bail = () => {
      if (myGen === subscribeGeneration) {
        hydratingBaseline = false;
        hydratingSnapshot = false;
      }
    };

    if (snap.session_epoch && active.session_epoch !== snap.session_epoch) {
      setActiveSession((cur) =>
        cur && cur.session_id === snapSid ? { ...cur, session_epoch: snap.session_epoch } : cur,
      );
      if (panelsSupported() && !switchingSession) {
        void refreshSessionPanels(snapSid, snap.session_epoch);
      }
      if (serverMethods().includes("services.list") && !switchingSession) {
        void refreshServiceCatalog({
          scope: "session",
          sessionId: snapSid,
          sessionEpoch: snap.session_epoch,
        });
      }
    }

    // Apply retained snapshot metadata immediately
    const retained = snap.retained ?? {};
    agentTurnSeq += 1;
    setBusy(retained.state === "running");
    setActiveTurnId(retained.active_turn?.turn_id ?? null);
    const steer = retained.queue?.steer ?? [];
    const follow = retained.queue?.follow_up ?? [];
    queueSyncGen += 1;
    setQueue(mergeQueueWithLocal([...steer, ...follow], { pruneMissing: true, mode: "authoritative" }));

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

      const readBaselinePart = async <T>(
        part: "entries" | "active_items",
        into: T[],
      ): Promise<boolean> => {
        let cursor: string | undefined;
        while (true) {
          if (!isCurrent()) return false;
          const page = await rpc.call<{ data: T[]; next_cursor?: string }>("baseline.read", {
            baseline_id: snap.baseline_id!,
            part,
            ...(cursor ? { cursor } : {}),
          });
          if (!isCurrent()) return false;
          into.push(...(page.data ?? []));
          if (!page.next_cursor) return true;
          cursor = page.next_cursor;
        }
      };

      const readActiveItemsFallbackSafe = async (): Promise<boolean> => {
        if (!snap.baseline_id || !Array.isArray(snap.parts) || !snap.parts.includes("active_items")) {
          return true;
        }
        const fullActive: BaselineActiveItem[] = [];
        try {
          const ok = await readBaselinePart("active_items", fullActive);
          if (!ok) return false;
          if (fullActive.length > 0) {
            activeItems.splice(0, activeItems.length, ...fullActive);
          }
        } catch (activeErr) {
          if (activeErr instanceof RpcCallError && activeErr.rpcCode === "baseline.item_too_large") {
            // Keep `retained.active_items` when full active_items paging hits an oversized entry.
            if (fullActive.length > 0) {
              activeItems.splice(0, activeItems.length, ...fullActive);
            }
          } else {
            throw activeErr;
          }
        }
        return true;
      };

      if (snap.baseline_id && Array.isArray(snap.parts)) {
        if (snap.parts.includes("entries")) {
          try {
            const ok = await readBaselinePart("entries", rawEntries);
            if (!ok) {
              bail();
              return;
            }
          } catch (entriesErr) {
            if (!(entriesErr instanceof RpcCallError && entriesErr.rpcCode === "baseline.item_too_large")) {
              throw entriesErr;
            }
            const activeOk = await readActiveItemsFallbackSafe();
            if (!activeOk) {
              bail();
              return;
            }

            const partialListItems: SessionItem[] = [];
            if (snap.session_id && hasMethod("session.list_items")) {
              let items: SessionItem[] | null = null;
              try {
                items = await fetchAllCurrentBranchItems(
                  snap.session_id,
                  myGen,
                  myTransGen,
                  snap.session_epoch,
                );
              } catch {
                if (isCurrent()) {
                  try {
                    items = await fetchAllCurrentBranchItems(
                      snap.session_id,
                      myGen,
                      myTransGen,
                      snap.session_epoch,
                      1,
                      partialListItems,
                    );
                  } catch {
                    items = null;
                  }
                }
              }
              if (!isCurrent()) {
                bail();
                return;
              }
              if (items !== null) {
                const fromItems = mergeActiveItemsIntoTimeline(
                  buildTimelineFromSessionItems(items, { turnActive: retained.state === "running" }),
                  activeItems,
                );
                commitHydratedTimeline(
                  fromItems,
                  snap.seq,
                  snapSid,
                  myGen,
                  myTransGen,
                  snap.session_epoch,
                );
                return;
              }
            }

            if (!isCurrent()) {
              bail();
              return;
            }
            let partialEntries: TimelineEntry[];
            if (partialListItems.length > 0) {
              partialEntries = mergeActiveItemsIntoTimeline(
                buildTimelineFromSessionItems(partialListItems, {
                  turnActive: retained.state === "running",
                }),
                activeItems,
              );
            } else if (rawEntries.length > 0 || activeItems.length > 0) {
              const retainedLeafId =
                typeof retained.leaf_entry_id === "string" && retained.leaf_entry_id.length > 0
                  ? retained.leaf_entry_id
                  : null;
              const explicitNullLeaf = "leaf_entry_id" in retained && retained.leaf_entry_id === null;
              const leafPresent = Boolean(
                retainedLeafId &&
                  rawEntries.some(
                    (entry) =>
                      Boolean(entry) &&
                      typeof entry === "object" &&
                      (entry as { entry_id?: unknown }).entry_id === retainedLeafId,
                  ),
              );
              partialEntries = buildTimelineFromBaseline(rawEntries, activeItems, {
                hasLeafEntryId: explicitNullLeaf || leafPresent,
                leafEntryId: leafPresent ? retainedLeafId : null,
                turnActive: retained.state === "running",
              });
            } else {
              partialEntries = [];
            }
            partialEntries.push({
              kind: "notice",
              id: `baseline-oversized-${snap.baseline_id}`,
              level: "warning",
              title: "Partial session history",
              text: "An oversized session entry exceeded the baseline transfer limit and could not be loaded.",
            });
            commitHydratedTimeline(
              partialEntries,
              snap.seq,
              snapSid,
              myGen,
              myTransGen,
              snap.session_epoch,
            );
            pushToast(
              "Loaded partial session history; an oversized baseline entry could not be transferred.",
              "warning",
            );
            return;
          }
        }
        const activeOk = await readActiveItemsFallbackSafe();
        if (!activeOk) {
          bail();
          return;
        }
      } else if (snap.session_id) {
        const items = await fetchAllCurrentBranchItems(
          snap.session_id,
          myGen,
          myTransGen,
          snap.session_epoch,
        );
        if (items === null) {
          if (isCurrent()) {
            hydratingBaseline = false;
            hydratingSnapshot = false;
            setSyncState("error");
          } else {
            bail();
          }
          return;
        }
        if (!isCurrent()) {
          bail();
          return;
        }
        const fromItems = mergeActiveItemsIntoTimeline(
          buildTimelineFromSessionItems(items, { turnActive: retained.state === "running" }),
          activeItems,
        );
        commitHydratedTimeline(
          fromItems,
          snap.seq,
          snapSid,
          myGen,
          myTransGen,
          snap.session_epoch,
        );
        return;
      }

      const nextEntries = buildTimelineFromBaseline(rawEntries, activeItems, {
        hasLeafEntryId: "leaf_entry_id" in retained,
        leafEntryId: typeof retained.leaf_entry_id === "string" ? retained.leaf_entry_id : null,
        turnActive: retained.state === "running",
      });
      commitHydratedTimeline(
        nextEntries,
        snap.seq,
        snapSid,
        myGen,
        myTransGen,
        snap.session_epoch,
      );
    } catch (err) {
      if (myGen !== subscribeGeneration || myTransGen !== sessionTransitionGen) return;
      hydratingBaseline = false;
      hydratingSnapshot = false;
      setSyncState("error");
      if (err instanceof RpcCallError && err.rpcCode === "baseline.stale") {
        const sid = activeSession()?.session_id;
        if (sid && sid === snapSid) {
          triggerRecoverySubscribe(sid, myTransGen);
        }
      }
    }
  }

  function triggerRecoverySubscribe(sid: string, transGen: number): void {
    if (recoveryRetrySid !== sid) {
      recoveryRetrySid = sid;
      recoveryRetryCount = 0;
    }
    recoveryRetryCount += 1;
    if (recoveryRetryCount > MAX_RECOVERY_RETRIES) {
      hydratingBaseline = false;
      hydratingSnapshot = false;
      setSyncState("error");
      pushToast("Stream sync paused after repeated retries; reconnect or reload thread.", "warning");
      return;
    }
    void subscribeToSession(sid, undefined, true, transGen);
  }

  function commitHydratedTimeline(
    entries: TimelineEntry[],
    nextSeq: number | null,
    sessionId: string,
    myGen: number,
    myTransGen: number,
    expectedEpoch?: string | null,
  ): boolean {
    if (
      myGen !== subscribeGeneration ||
      myTransGen !== sessionTransitionGen ||
      activeSession()?.session_id !== sessionId ||
      (expectedEpoch && subscribedEpoch !== expectedEpoch)
    ) {
      if (myGen === subscribeGeneration) {
        hydratingBaseline = false;
        hydratingSnapshot = false;
      }
      return false;
    }

    const pending = bufferedEvents;
    bufferedEvents = [];
    pending.sort((a, b) => a.seq - b.seq);
    let resolvedSeq = nextSeq;
    let mismatch = false;
    for (const ev of pending) {
      if (resolvedSeq !== null && ev.seq <= resolvedSeq) continue;
      resolvedSeq = ev.seq;
      const res = applyTimelineEvent(entries, ev);
      applySideEffects(ev);
      if (res.offsetMismatch) {
        mismatch = true;
        break;
      }
    }

    lastSeq = resolvedSeq;
    hydratingBaseline = false;
    hydratingSnapshot = false;
    setTimeline(entries);
    extractPreviewFromTimeline(sessionId, entries);
    setSyncState("live");

    if (mismatch) {
      triggerRecoverySubscribe(sessionId, myTransGen);
    }
    return true;
  }

  function applySideEffects(ev: AgentEventEnvelope): void {
    const data = ev.data ?? {};
    if (ev.type === "turn/started") {
      agentTurnSeq += 1;
      setBusy(true);
      setActiveTurnId(typeof data.turn_id === "string" ? data.turn_id : ev.turn_id ?? null);
    } else if (ev.type === "turn/completed") {
      agentTurnSeq += 1;
      setBusy(false);
      setActiveTurnId(null);
      const sid = activeSession()?.session_id;
      if (sid) {
        void refreshUsage(sid);
        void refreshSessions();
        void refreshSubagents(sid);
        broadcastSessionSync("catalog-changed", sid);
      }
    } else if (ev.type === "status/changed") {
      const statusPayload = {
        ...(data as unknown as StatusSnapshot),
        seq: typeof data.seq === "number" ? data.seq : ev.seq,
      } as StatusSnapshot;
      applyHostStatusSnapshot(statusPayload);
    } else if (ev.type === "queue/changed") {
      queueSyncGen += 1;
      const items = Array.isArray(data.items) ? (data.items as QueuedInput[]) : [];
      const merged = mergeQueueWithLocal(items, { pruneMissing: true, mode: "event" });
      setQueue(merged);
      const sid = activeSession()?.session_id;
      if (sid && merged.some((q) => q.attachmentsKnown === false) && hasMethod("agent.list_queue")) {
        void reconcileQueueMetadata(sid, sessionTransitionGen);
      }
    } else if (ev.type === "item/started" || ev.type === "item/completed") {
      const sid = activeSession()?.session_id;
      const it = (data.item ?? data) as {
        type?: string;
        name?: string;
        message?: { content?: Array<{ type?: string; name?: string }> };
      };
      const isSubagentTool =
        (typeof it?.name === "string" && it.name.startsWith("subagent")) ||
        Boolean(it?.message?.content?.some((c) => c.type === "tool_call" && c.name?.startsWith("subagent")));
      if (sid && isSubagentTool) {
        void refreshSubagents(sid);
      }
      if (sid && ev.type === "item/completed" && it?.type === "user_message") {
        void refreshSessions();
        broadcastSessionSync("catalog-changed", sid);
      }
    } else if (ev.type.startsWith("subagent/")) {
      const sid = activeSession()?.session_id;
      if (sid) {
        void refreshSubagents(sid);
      }
    } else if (ev.type === "model/changed") {
      const sid = activeSession()?.session_id;
      const evRef = typeof data.ref === "string" ? data.ref : "";
      if (sid) {
        const now = Date.now();
        const sameRefBurst =
          now - lastModelUsageRefresh.at < 250 &&
          lastModelUsageRefresh.sid === sid &&
          (evRef ? lastModelUsageRefresh.ref === evRef : true);
        if (!sameRefBurst) {
          void refreshModelAndUsage(sid, sessionTransitionGen, evRef || undefined);
        }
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
      if (panelsSupported() && !switchingSession) {
        void refreshHostPanels();
        const cur = activeSession();
        if (cur?.session_id && cur.session_epoch) {
          void refreshSessionPanels(cur.session_id, cur.session_epoch);
        }
      }
    } else if (ev.type === "usage/changed") {
      const sid = activeSession()?.session_id;
      if (sid) void refreshUsage(sid);
    } else if (ev.type === "compact/completed") {
      const sid = activeSession()?.session_id;
      if (sid) void refreshUsage(sid);
      if (!data.cancelled) {
        if (!data.error && (data.changed || data.status === "completed")) {
          const fmtTok = (n: unknown) =>
            typeof n === "number" && Number.isFinite(n)
              ? n >= 1000
                ? `${Math.floor(n / 1000)}k`
                : String(n)
              : null;
          const b = fmtTok(data.tokens_before);
          const a = fmtTok(data.tokens_after);
          pushToast(
            b && a
              ? `Compacted conversation (${b} → ${a} tokens)`
              : "Conversation compacted.",
            "success",
          );
        } else {
          const errText = formatErrorText(data.error);
          const fallbackText =
            !errText || /not_compacted/i.test(errText)
              ? "Nothing to compact right now."
              : errText;
          const fallbackLevel: ToastNotice["level"] =
            fallbackText === "Nothing to compact right now." ? "info" : "error";
          if (lastCompactionCoreNoticeAt > 0 && Date.now() - lastCompactionCoreNoticeAt < 2_000) {
            lastCompactionCoreNoticeAt = 0;
          } else {
            lastCompactionFallbackToast = {
              at: Date.now(),
              text: fallbackText,
              kind: fallbackLevel === "info" ? "skipped" : "failed",
            };
            pushToast(fallbackText, fallbackLevel);
          }
        }
      }
    } else if ((ev.type === "host/notice" || ev.type === "notice") && typeof data.text === "string") {
      const lvl =
        data.level === "warning" || data.level === "error" || data.level === "success"
          ? data.level
          : "info";
      const notifyId = typeof data.id === "string" && data.id ? data.id : undefined;
      pushNoticeToast(data.text, lvl, notifyId ? { notifyId } : undefined);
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
    } else if (ev.type === "webserver/panels-changed") {
      handleWebCatalogChanged("panels", data as unknown as WebCatalogChangedEvent);
    } else if (ev.type === "webserver/assets-changed") {
      handleWebCatalogChanged("assets", data as unknown as WebCatalogChangedEvent);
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
    } else if (ev.type === "session/named") {
      const targetSid =
        typeof ev.session_id === "string"
          ? ev.session_id
          : typeof data.session_id === "string"
            ? data.session_id
            : activeSession()?.session_id;
      const nextName = typeof data.name === "string" ? data.name : undefined;
      if (targetSid && nextName !== undefined) {
        if (targetSid === activeSession()?.session_id) {
          setActiveSession((cur) => (cur ? { ...cur, name: nextName } : cur));
        }
        setSessions((prev) =>
          prev.map((item) => (item.session_id === targetSid ? { ...item, name: nextName } : item)),
        );
        broadcastSessionSync("session-renamed", targetSid, { name: nextName });
      }
      void refreshSessions();
    } else if (
      ev.type === "session/new" ||
      ev.type === "session/deleted" ||
      ev.type === "session/closed"
    ) {
      if (!switchingSession) {
        void refreshSessions();
      }
    }
  }

  function applyLiveEvent(ev: AgentEventEnvelope): void {
    applySideEffects(ev);
    const res = applyTimelineEventImmutable(timeline(), ev);
    setTimeline(res.next);
    const sid = activeSession()?.session_id;
    if (sid && (ev.type === "item/started" || ev.type === "item/completed")) {
      extractPreviewFromTimeline(sid, res.next);
    }
    if (res.offsetMismatch && sid) {
      triggerRecoverySubscribe(sid, sessionTransitionGen);
    } else if (!res.offsetMismatch && !hydratingBaseline) {
      recoveryRetryCount = 0;
    }
  }

  async function subscribeToSession(
    sessionId: string,
    epoch?: string,
    resetCursor = false,
    transGen = sessionTransitionGen,
  ): Promise<void> {
    const myGen = ++subscribeGeneration;
    hydratingSnapshot = false;
    const canResume = !resetCursor && epoch && subscribedEpoch === epoch && lastSeq !== null;
    if (resetCursor) {
      setSyncState("syncing");
    }
    const isCurrent = () =>
      myGen === subscribeGeneration &&
      transGen === sessionTransitionGen &&
      activeSession()?.session_id === sessionId;

    let res: { mode?: string; session_epoch?: string; seq?: number } | undefined;
    try {
      res = await rpc.call<{ mode?: string; session_epoch?: string; seq?: number }>(
        "events.subscribe",
        {
          session_id: sessionId,
          ...(canResume ? { session_epoch: epoch, last_seq: lastSeq } : { last_seq: 0 }),
          include: ["*"],
        },
      );
    } catch {
      if (isCurrent()) {
        hydratingBaseline = false;
        hydratingSnapshot = false;
        setSyncState("error");
      }
      return;
    }
    if (!isCurrent()) return;
    if (res?.mode === "live") {
      if (typeof res.session_epoch === "string" && res.session_epoch) {
        subscribedEpoch = res.session_epoch;
        setActiveSession((cur) =>
          cur && cur.session_id === sessionId ? { ...cur, session_epoch: res.session_epoch! } : cur,
        );
        if (res.session_epoch !== epoch) {
          if (panelsSupported()) {
            void refreshSessionPanels(sessionId, res.session_epoch);
          }
          if (serverMethods().includes("services.list")) {
            void refreshServiceCatalog({
              scope: "session",
              sessionId,
              sessionEpoch: res.session_epoch,
            });
          }
        }
      }
      const snapSeq = typeof res.seq === "number" ? (res.seq > 0 ? res.seq - 1 : 0) : lastSeq;
      if (resetCursor || timeline().length === 0) {
        hydratingBaseline = true;
        baselineCutSeq = snapSeq ?? 0;
        bufferedEvents = [];
        try {
          const items = await fetchAllCurrentBranchItems(
            sessionId,
            myGen,
            transGen,
            subscribedEpoch ?? undefined,
          );
          if (items === null) {
            if (isCurrent()) {
              hydratingBaseline = false;
              setSyncState("error");
            } else if (myGen === subscribeGeneration) {
              hydratingBaseline = false;
            }
            return;
          }
          if (!isCurrent()) {
            if (myGen === subscribeGeneration) hydratingBaseline = false;
            return;
          }
          const nextEntries = buildTimelineFromSessionItems(items);
          commitHydratedTimeline(
            nextEntries,
            snapSeq,
            sessionId,
            myGen,
            transGen,
            subscribedEpoch,
          );
        } catch {
          if (isCurrent()) {
            hydratingBaseline = false;
            setSyncState("error");
          }
          return;
        }
      } else {
        if (snapSeq !== null && lastSeq === null) {
          lastSeq = snapSeq;
        }
        setSyncState("live");
      }
    }
  }

  function normalizeSessionSummary<T extends SessionSummary>(s: T): T {
    const created = s.created_at_ms ?? s.created_at;
    const updated = s.updated_at_ms ?? s.updated_at ?? created;
    return {
      ...s,
      name: s.name ?? undefined,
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

  async function attachSessionUi(sessionId: string, transGen = sessionTransitionGen): Promise<void> {
    const myAttachGen = ++attachGeneration;
    try {
      const res = await rpc.call<UiAttachResult>("ui.attach", {
        session_id: sessionId,
        takeover: [],
        viewport: viewport(),
      });
      if (
        myAttachGen !== attachGeneration ||
        transGen !== sessionTransitionGen ||
        activeSession()?.session_id !== sessionId
      ) {
        return;
      }
      setUiResponder(Boolean(res.responder));
      applyShellSnapshot(res.snapshot);
    } catch {
      if (
        myAttachGen !== attachGeneration ||
        transGen !== sessionTransitionGen ||
        activeSession()?.session_id !== sessionId
      ) {
        return;
      }
      setUiResponder(false);
      clearUiSurfaces(false);
      clearPendingInteractiveCallbacks(true, sessionId);
    }
  }

  async function hydrateSessionState(
    session: LiveSession,
    resetCursor = true,
    transGen = sessionTransitionGen,
  ): Promise<void> {
    if (transGen !== sessionTransitionGen) return;
    const normalized = normalizeSessionSummary(session);
    setActiveSession(normalized);
    persistTabSessionId(normalized.session_id);
    visitedSessionIds.add(normalized.session_id);
    syncTabLease(normalized.session_id);
    setSessions((prev) => mergeLiveSession(prev, normalized));
    if (resetCursor) {
      lastSeq = null;
      subscribedEpoch = null;
      hasLivePermission = false;
      agentTurnSeq += 1;
      effortChangeSeq += 1;
      recoveryRetryCount = 0;
      recoveryRetrySid = null;
    }
    const sessionCatalogKey = buildSessionCatalogKey(session.session_id, session.session_epoch);
    const shouldFetchSessionCatalog =
      serverMethods().includes("services.list") &&
      !deferredCatalogRefresh &&
      !serviceCatalogs.has(sessionCatalogKey) &&
      !inflightServicesByTarget.has(sessionCatalogKey);
    await Promise.all([
      subscribeToSession(session.session_id, session.session_epoch, resetCursor, transGen),
      attachSessionUi(session.session_id, transGen),
      refreshModelAndUsage(session.session_id, transGen),
      refreshAgentState(session.session_id, transGen),
      refreshPermissions(session.session_id, session.session_epoch, transGen),
      refreshMotionPreference(session.session_id, transGen),
      ...(panelsSupported() ? [refreshSessionPanels(session.session_id, session.session_epoch)] : []),
      ...(shouldFetchSessionCatalog
        ? [
            refreshServiceCatalog({
              scope: "session",
              sessionId: session.session_id,
              sessionEpoch: session.session_epoch,
            }),
          ]
        : []),
    ]);
    if (transGen === sessionTransitionGen && activeSession()?.session_id === session.session_id) {
      void refreshSubagents(session.session_id, transGen);
    }
  }

  function isMethodNotFoundError(err: unknown): boolean {
    return err instanceof RpcCallError && (err.code === -32601 || err.rpcCode === "method_not_found");
  }

  function reconcileSelectedPanelsAfterRefresh(): void {
    const cur = panels();
    const mainKey = activeMainPanel();
    if (mainKey && !cur.some((p) => p.plugin === mainKey.plugin && p.panel_id === mainKey.panel_id)) {
      setActiveMainPanel(null);
    }
    const inspKey = activeInspectorPanel();
    if (inspKey && !cur.some((p) => p.plugin === inspKey.plugin && p.panel_id === inspKey.panel_id)) {
      setActiveInspectorPanel(null);
    }
  }

  async function refreshWebAssets(): Promise<void> {
    const myGen = ++assetsFetchGen;
    const myConnGen = connectionGeneration();
    try {
      const res = await rpc.call<{ data?: WebAssetInfo[] }>("webserver.list_assets", {});
      if (myGen !== assetsFetchGen || myConnGen !== connectionGeneration()) return;
      setWebAssets(Array.isArray(res?.data) ? res.data : []);
    } catch {
      // Non-fatal on hosts without webserver.list_assets
    }
  }

  async function refreshHostPanels(): Promise<void> {
    const myGen = ++panelsFetchGenHost;
    const myConnGen = connectionGeneration();
    try {
      const res = await rpc.call<PanelSnapshot>("webserver.list_panels", {});
      if (myGen !== panelsFetchGenHost || myConnGen !== connectionGeneration()) return;
      const list = Array.isArray(res?.data) ? res.data : [];
      setPanelsSupported(true);
      setPanelsError(null);
      setHostPanels(sortPanelsDeterministic(list.filter((p) => p.scope === "host")));
      reconcileSelectedPanelsAfterRefresh();
    } catch (err) {
      if (myGen !== panelsFetchGenHost || myConnGen !== connectionGeneration()) return;
      if (isMethodNotFoundError(err)) {
        setPanelsSupported(false);
        setPanelsError(null);
        setHostPanels([]);
      } else {
        setPanelsError(err instanceof Error ? err.message : String(err));
      }
    }
  }

  async function refreshSessionPanels(
    sessionId = activeSession()?.session_id,
    sessionEpoch = activeSession()?.session_epoch,
  ): Promise<void> {
    const myGen = ++panelsFetchGenSession;
    const myConnGen = connectionGeneration();
    if (!sessionId || !sessionEpoch) {
      setSessionPanels([]);
      return;
    }
    if (switchingSession) {
      return;
    }
    try {
      const res = await rpc.call<PanelSnapshot>("webserver.list_panels", {
        session_id: sessionId,
      });
      const cur = activeSession();
      if (
        myGen !== panelsFetchGenSession ||
        myConnGen !== connectionGeneration() ||
        switchingSession ||
        cur?.session_id !== sessionId ||
        cur?.session_epoch !== sessionEpoch
      ) {
        return;
      }
      const list = Array.isArray(res?.data) ? res.data : [];
      setPanelsSupported(true);
      setPanelsError(null);
      setHostPanels(sortPanelsDeterministic(list.filter((p) => p.scope === "host")));
      setSessionPanels(sortPanelsDeterministic(list.filter((p) => p.scope === "session")));
      reconcileSelectedPanelsAfterRefresh();
    } catch (err) {
      if (myGen !== panelsFetchGenSession || myConnGen !== connectionGeneration()) return;
      if (isMethodNotFoundError(err)) {
        setPanelsSupported(false);
        setPanelsError(null);
        setSessionPanels([]);
      } else if (!(err instanceof RpcCallError && err.rpcCode === "unknown_session" && activeSession()?.session_id !== sessionId)) {
        setPanelsError(err instanceof Error ? err.message : String(err));
      }
    }
  }

  function buildSessionCatalogKey(sessionId?: string | null, sessionEpoch?: string | null): string {
    if (!sessionId) return HOST_CATALOG_KEY;
    return `session:${sessionId}\u0000${sessionEpoch ?? ""}`;
  }

  function resolveCatalogTarget(opts?: {
    scope?: PanelScope;
    sessionId?: string | null;
    sessionEpoch?: string | null;
  }): { key: string; scope: PanelScope; sessionId?: string; sessionEpoch?: string } {
    if (opts?.scope === "host") {
      return { key: HOST_CATALOG_KEY, scope: "host" };
    }
    const sid = opts?.sessionId !== undefined ? opts.sessionId : activeSession()?.session_id;
    const epoch =
      opts?.sessionId !== undefined ? opts.sessionEpoch : activeSession()?.session_epoch;
    if (!sid) {
      return { key: HOST_CATALOG_KEY, scope: "host" };
    }
    return {
      key: buildSessionCatalogKey(sid, epoch),
      scope: "session",
      sessionId: sid,
      sessionEpoch: epoch ?? undefined,
    };
  }

  async function refreshServiceCatalog(opts?: {
    scope?: PanelScope;
    sessionId?: string | null;
    sessionEpoch?: string | null;
  }): Promise<void> {
    const target = resolveCatalogTarget(opts);
    const existing = inflightServicesByTarget.get(target.key);
    if (existing) {
      existing.queued = true;
      return existing.promise;
    }
    const myConnGen = connectionGeneration();
    const myToken = {};
    const entry = {
      promise: Promise.resolve(),
      token: myToken,
      queued: false,
    };
    inflightServicesByTarget.set(target.key, entry);

    const pending = (async () => {
      try {
        do {
          entry.queued = false;
          const myGen = ++servicesFetchGen;
          try {
            let res: ServicesListResult;
            if (target.scope === "session" && target.sessionId) {
              try {
                res = await rpc.call<ServicesListResult>("services.list", {
                  session_id: target.sessionId,
                });
              } catch (err) {
                if (
                  err instanceof RpcCallError &&
                  (err.code === -32602 ||
                    err.rpcCode === "invalid_arguments" ||
                    err.rpcCode === "invalid_params")
                ) {
                  res = await rpc.call<ServicesListResult>("services.list", {});
                } else {
                  throw err;
                }
              }
            } else {
              res = await rpc.call<ServicesListResult>("services.list", {});
            }
            const curEntry = inflightServicesByTarget.get(target.key);
            if (
              myGen !== servicesFetchGen ||
              myConnGen !== connectionGeneration() ||
              !curEntry ||
              curEntry.token !== myToken
            ) {
              return;
            }
            if (target.scope === "session" && target.sessionId) {
              const cur = activeSession();
              if (cur && cur.session_id !== target.sessionId) {
                return;
              }
              if (
                target.sessionEpoch &&
                cur?.session_id === target.sessionId &&
                cur.session_epoch &&
                cur.session_epoch !== target.sessionEpoch
              ) {
                return;
              }
            }
            if (curEntry.queued) {
              // Another reload/refresh arrived while this RPC was in flight; re-fetch before committing.
              continue;
            }
            const nextCatalog = new Map<string, ServiceDescriptorMeta>();
            const list: ServiceCatalogEntry[] = Array.isArray(res?.data) ? res.data : [];
            for (const svc of list) {
              if (!svc || typeof svc.name !== "string" || !isPlainObject(svc.methods)) continue;
              for (const [mName, mDesc] of Object.entries(svc.methods)) {
                if (!mDesc || typeof mDesc !== "object") continue;
                const fullMethod = `${svc.name}.${mName}`;
                const scope = typeof mDesc.scope === "string" ? mDesc.scope : "host";
                const props = isPlainObject(mDesc.parameters?.properties)
                  ? mDesc.parameters.properties
                  : undefined;
                const hasSessionProp = Boolean(props && "session_id" in props);
                const hasEpochProp = Boolean(props && "expected_epoch" in props);
                const acceptsSessionId = scope === "session" || hasSessionProp;
                const acceptsExpectedEpoch =
                  scope === "session"
                    ? !props || !hasSessionProp || hasEpochProp
                    : hasSessionProp && hasEpochProp;
                nextCatalog.set(fullMethod, {
                  scope,
                  acceptsSessionId,
                  acceptsExpectedEpoch,
                });
              }
            }
            if (target.scope === "session" && target.sessionId) {
              const prefix = `session:${target.sessionId}\u0000`;
              for (const k of serviceCatalogs.keys()) {
                if (k.startsWith(prefix) && k !== target.key) {
                  serviceCatalogs.delete(k);
                }
              }
            }
            serviceCatalogs.set(target.key, nextCatalog);
          } catch {
            // Non-fatal on restricted peers or legacy hosts; hardcoded sets remain fallback.
          }
        } while (
          entry.queued &&
          inflightServicesByTarget.get(target.key)?.token === myToken &&
          myConnGen === connectionGeneration()
        );
      } finally {
        if (inflightServicesByTarget.get(target.key)?.token === myToken) {
          inflightServicesByTarget.delete(target.key);
        }
      }
    })();
    if (inflightServicesByTarget.get(target.key)?.token === myToken) {
      entry.promise = pending;
    }
    return pending;
  }

  function resolveSessionMethodRouting(
    method: string,
    catalogKey?: string,
  ): "session_and_epoch" | "session_id_only" | "strip_session" {
    const targetCatalog = catalogKey ? serviceCatalogs.get(catalogKey) : undefined;
    const meta = targetCatalog?.get(method);
    if (meta) {
      if (meta.acceptsSessionId && meta.acceptsExpectedEpoch) {
        return "session_and_epoch";
      }
      if (meta.acceptsSessionId) {
        return "session_id_only";
      }
      return "strip_session";
    }
    if (EPOCH_GUARDED_SESSION_METHODS.has(method)) {
      return "session_and_epoch";
    }
    if (SESSION_ID_ONLY_METHODS.has(method)) {
      return "session_id_only";
    }
    return "strip_session";
  }

  async function refreshPanels(): Promise<void> {
    const refreshServices = serverMethods().includes("services.list");
    const cur = activeSession();
    if (cur?.session_id && cur?.session_epoch) {
      await Promise.all([
        refreshWebAssets(),
        refreshSessionPanels(cur.session_id, cur.session_epoch),
        ...(refreshServices
          ? [
              refreshServiceCatalog({
                scope: "session",
                sessionId: cur.session_id,
                sessionEpoch: cur.session_epoch,
              }),
            ]
          : []),
      ]);
      return;
    }
    await Promise.all([
      refreshWebAssets(),
      refreshHostPanels(),
      ...(refreshServices ? [refreshServiceCatalog({ scope: "host" })] : []),
    ]);
  }

  function handleWebCatalogChanged(
    kind: "panels" | "assets",
    ev: WebCatalogChangedEvent | undefined,
  ): void {
    if (kind === "assets") {
      if (typeof ev?.revision === "number" && ev.revision < lastAssetsChangeRevision) {
        return;
      }
      if (typeof ev?.revision === "number") {
        lastAssetsChangeRevision = ev.revision;
      }
      void refreshWebAssets();
      if (!panelsSupported()) return;
      if (switchingSession) {
        deferredCatalogRefresh = true;
        return;
      }
      void refreshPanels();
      return;
    }

    if (typeof ev?.revision === "number" && ev.revision < lastPanelsChangeRevision) {
      return;
    }
    if (typeof ev?.revision === "number") {
      lastPanelsChangeRevision = ev.revision;
    }
    if (switchingSession) {
      deferredCatalogRefresh = true;
      return;
    }
    const cur = activeSession();
    if (serverMethods().includes("services.list")) {
      if (ev?.session_id) {
        if (cur && ev.session_id === cur.session_id) {
          void refreshServiceCatalog({
            scope: "session",
            sessionId: cur.session_id,
            sessionEpoch: cur.session_epoch,
          });
        } else {
          const prefix = `session:${ev.session_id}\u0000`;
          for (const k of serviceCatalogs.keys()) {
            if (k.startsWith(prefix)) serviceCatalogs.delete(k);
          }
          for (const [k, inflight] of inflightServicesByTarget) {
            if (k.startsWith(prefix)) {
              inflight.queued = true;
            }
          }
        }
      } else {
        void refreshServiceCatalog(
          cur?.session_id
            ? { scope: "session", sessionId: cur.session_id, sessionEpoch: cur.session_epoch }
            : { scope: "host" },
        );
      }
    }

    if (ev?.session_id) {
      if (cur && ev.session_id === cur.session_id) {
        void refreshSessionPanels(cur.session_id, cur.session_epoch);
      }
      return;
    }

    if (cur) {
      void refreshSessionPanels(cur.session_id, cur.session_epoch);
    } else {
      void refreshHostPanels();
    }
  }

  async function openPanel(panel: PanelView, signal?: AbortSignal): Promise<OpenPanelResult> {
    if (!panel.ready) {
      throw new PanelSdkError("panel_unavailable", "Panel is not ready");
    }
    const s = activeSession();
    if (panel.scope === "session" && (!s?.session_id || !s.session_epoch)) {
      throw new PanelSdkError("session_unavailable", "No active session for session-scoped panel");
    }
    const expectedMountGen = resolveMountGeneration(panel);
    const target =
      panel.scope === "host"
        ? ({ scope: "host" } as const)
        : ({ scope: "session", session_id: s!.session_id, expected_epoch: s!.session_epoch } as const);

    let opened: OpenPanelResult;
    if (serverMethods().includes("webserver.open_panel")) {
      try {
        opened = await rpc.call<OpenPanelResult>(
          "webserver.open_panel",
          {
            target,
            key: { plugin: panel.plugin, panel_id: panel.panel_id },
            mount_generation: expectedMountGen,
          },
          { signal },
        );
      } catch (err) {
        if (err instanceof RpcCallError) {
          throw new PanelSdkError(err.rpcCode ?? "open_failed", err.message, err.data);
        }
        throw err;
      }
    } else {
      const methods = resolvePanelAllowedMethods(panel);
      opened = {
        instance_id: `${panel.plugin}:${panel.panel_id}:${nextPanelInstanceSeq++}`,
        mount_generation: expectedMountGen,
        entry_url: panel.entry_url ?? "",
        dist_digest: panel.dist_digest,
        methods,
      };
    }

    activePanelInstances.set(opened.instance_id, {
      methods: new Set(opened.methods),
      scope: panel.scope,
      sessionId: panel.scope === "session" ? s?.session_id : undefined,
      sessionEpoch: panel.scope === "session" ? s?.session_epoch : undefined,
      mountGeneration: opened.mount_generation || expectedMountGen,
    });
    return opened;
  }

  async function callPanelMethod(
    instanceId: string,
    method: string,
    params: unknown,
    ctx: PanelCallContext,
    panel: PanelView,
  ): Promise<unknown> {
    if (ctx.signal.aborted) {
      throw new PanelSdkError("aborted", "Panel call was aborted");
    }
    const catalogList = ctx.binding.scope === "host" ? hostPanels() : sessionPanels();
    const livePanel = catalogList.find(
      (p) =>
        p.plugin === ctx.binding.plugin &&
        p.panel_id === ctx.binding.panel_id &&
        p.scope === ctx.binding.scope,
    );
    if (!livePanel && panelsSupported() && !panelsError()) {
      throw new PanelSdkError("panel_unavailable", "Panel is no longer registered");
    }
    const activeCatalogPanel = livePanel ?? panel;
    const expectedMountGen = resolveMountGeneration(activeCatalogPanel);
    if (!activeCatalogPanel.ready || expectedMountGen !== ctx.mountGeneration) {
      throw new PanelSdkError("stale_mount", "Panel instance is no longer active");
    }

    const instanceRec = activePanelInstances.get(instanceId);
    if (instanceRec) {
      if (instanceRec.mountGeneration !== ctx.mountGeneration || instanceRec.scope !== ctx.binding.scope) {
        throw new PanelSdkError("stale_mount", "Panel instance lease no longer matches");
      }
      if (
        ctx.binding.scope === "session" &&
        (instanceRec.sessionId !== ctx.binding.session_id ||
          instanceRec.sessionEpoch !== ctx.binding.session_epoch)
      ) {
        throw new PanelSdkError("stale_session", "Panel session lease is no longer active");
      }
    }

    const passedAllowed = new Set(resolvePanelAllowedMethods(panel));
    const catalogAllowed = new Set(resolvePanelAllowedMethods(activeCatalogPanel));
    const intersectedCatalog = new Set(
      [...passedAllowed].filter((m) => catalogAllowed.has(m)),
    );
    const allowedSet = instanceRec
      ? new Set([...instanceRec.methods].filter((m) => intersectedCatalog.has(m)))
      : intersectedCatalog;
    if (!allowedSet.has(method)) {
      throw new PanelSdkError("method_not_allowed", `Method '${method}' is not delegated to this panel`);
    }

    if (ctx.binding.scope === "session") {
      const cur = activeSession();
      if (
        !cur ||
        cur.session_id !== ctx.binding.session_id ||
        cur.session_epoch !== ctx.binding.session_epoch
      ) {
        throw new PanelSdkError("stale_session", "Panel session binding is no longer active");
      }
    }

    if (params !== undefined && !isPlainObject(params)) {
      throw new PanelSdkError("invalid_params", "Panel RPC params must be a JSON object");
    }
    const rawParams = isPlainObject(params) ? { ...params } : {};
    let scopedParams: Record<string, unknown>;
    if (ctx.binding.scope === "session") {
      if (
        (typeof rawParams.session_id === "string" && rawParams.session_id !== ctx.binding.session_id) ||
        (typeof rawParams.session_epoch === "string" &&
          rawParams.session_epoch !== ctx.binding.session_epoch) ||
        (typeof rawParams.expected_epoch === "string" &&
          rawParams.expected_epoch !== ctx.binding.session_epoch)
      ) {
        throw new PanelSdkError(
          "cross_session_denied",
          "Session panel cannot target a different session",
        );
      }
      const catalogKey = buildSessionCatalogKey(
        ctx.binding.session_id,
        ctx.binding.session_epoch,
      );
      const targetCatalog = serviceCatalogs.get(catalogKey);
      if (
        !targetCatalog?.has(method) &&
        !EPOCH_GUARDED_SESSION_METHODS.has(method) &&
        !SESSION_ID_ONLY_METHODS.has(method) &&
        serverMethods().includes("services.list")
      ) {
        await refreshServiceCatalog({
          scope: "session",
          sessionId: ctx.binding.session_id,
          sessionEpoch: ctx.binding.session_epoch,
        });
        if (ctx.signal.aborted) {
          throw new PanelSdkError("aborted", "Panel call was aborted");
        }
      }
      const mode = resolveSessionMethodRouting(method, catalogKey);
      if (mode === "session_and_epoch") {
        delete rawParams.session_epoch;
        scopedParams = {
          ...rawParams,
          session_id: ctx.binding.session_id,
          expected_epoch: ctx.binding.session_epoch,
        };
      } else if (mode === "session_id_only") {
        delete rawParams.session_epoch;
        delete rawParams.expected_epoch;
        scopedParams = {
          ...rawParams,
          session_id: ctx.binding.session_id,
        };
      } else {
        delete rawParams.session_id;
        delete rawParams.session_epoch;
        delete rawParams.expected_epoch;
        scopedParams = rawParams;
      }
    } else {
      if (
        rawParams.session_id !== undefined ||
        rawParams.session_epoch !== undefined ||
        rawParams.expected_epoch !== undefined
      ) {
        throw new PanelSdkError(
          "cross_session_denied",
          "Host-scoped panel cannot target session parameters",
        );
      }
      scopedParams = rawParams;
    }

    try {
      return await rpc.call(method, scopedParams, { signal: ctx.signal });
    } catch (err) {
      if (err instanceof RpcCallError) {
        throw new PanelSdkError(err.rpcCode ?? "call_failed", err.message, err.data);
      }
      throw err;
    }
  }

  async function closePanel(instanceId: string, _reason?: string): Promise<void> {
    activePanelInstances.delete(instanceId);
    if (!serverMethods().includes("webserver.close_panel") || connectionState() !== "connected") {
      return;
    }
    try {
      await rpc.call("webserver.close_panel", { instance_id: instanceId });
    } catch {
      // Idempotent close on disconnect/stale mount
    }
  }

  function openPanelInSlot(panel: PanelView): void {
    const key = { plugin: panel.plugin, panel_id: panel.panel_id };
    if (panel.slot === "main") {
      setActiveMainPanel(key);
    } else {
      setActiveInspectorPanel(key);
    }
  }

  function closePanelSlot(slot: "main" | "inspector"): void {
    if (slot === "main") {
      setActiveMainPanel(null);
    } else {
      setActiveInspectorPanel(null);
    }
  }

  async function refreshMotionPreference(
    sessionId: string,
    transGen = sessionTransitionGen,
  ): Promise<void> {
    try {
      const res = await rpc.call<Record<string, unknown>>("options.get", {
        session_id: sessionId,
        keys: ["reduce_motion"],
      });
      if (transGen !== sessionTransitionGen || activeSession()?.session_id !== sessionId) return;
      if (typeof res?.reduce_motion === "boolean") {
        applyReduceMotion(res.reduce_motion);
      }
    } catch {
      // Non-fatal on older hosts
    }
  }

  function resolvePersistedAppearanceOverride(snap: ThemeSnapshot): "dark" | "light" | undefined {
    try {
      if (typeof localStorage !== "undefined") {
        const raw = localStorage.getItem("mare:appearance-override");
        if (raw === "dark" || raw === "light") return raw;
      }
    } catch {
      // Ignore storage access failures
    }
    if (
      snap.preference === "auto" &&
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-color-scheme: light)").matches
    ) {
      return "light";
    }
    return undefined;
  }

  function applyThemeSnapshot(snap: ThemeSnapshot | null | undefined): void {
    if (!snap || typeof snap !== "object" || !snap.styles) return;
    applyThemeToDocument(snap, undefined, resolvePersistedAppearanceOverride(snap));
    setTheme(snap);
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

  function isSessionAlreadyLoadingError(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err);
    return /session is already loading/i.test(msg);
  }

  async function loadSessionWithRetry(sessionId: string, transGen: number): Promise<LiveSession> {
    const retryDelaysMs = [60, 150, 300];
    for (let attempt = 0; ; attempt++) {
      try {
        return await rpc.call<LiveSession>("session.load", { session_id: sessionId });
      } catch (err) {
        if (
          attempt >= retryDelaysMs.length ||
          !isSessionAlreadyLoadingError(err) ||
          transGen !== sessionTransitionGen ||
          connectionState() !== "connected"
        ) {
          throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, retryDelaysMs[attempt]!));
        if (transGen !== sessionTransitionGen || connectionState() !== "connected") {
          throw err;
        }
      }
    }
  }

  async function hydrateAfterConnect(init: InitializeResult): Promise<void> {
    const liveSid = activeSession()?.session_id;
    const persistedSid = liveSid ? null : readPersistedTabSessionId();
    const prevSid = liveSid ?? persistedSid ?? undefined;
    const myConnectGen = ++sessionTransitionGen;
    subscribeGeneration += 1;
    attachGeneration += 1;
    subagentsGeneration += 1;
    pendingSwitchSessionId = null;
    switchingSession = false;
    deferredCatalogRefresh = false;
    hydratingBaseline = false;
    hydratingSnapshot = false;
    const methods = Array.isArray(init.capabilities?.methods) ? init.capabilities.methods : [];
    const hasPanels = methods.includes("webserver.list_panels");
    const hasAssets = methods.includes("webserver.list_assets");
    const shouldLoadServicesCatalog = methods.includes("services.list");
    const initialCatalogOpts = prevSid
      ? init.session?.session_id === prevSid
        ? {
            scope: "session" as const,
            sessionId: init.session.session_id,
            sessionEpoch: init.session.session_epoch,
          }
        : { scope: "session" as const, sessionId: prevSid }
      : init.session?.session_id
        ? {
            scope: "session" as const,
            sessionId: init.session.session_id,
            sessionEpoch: init.session.session_epoch,
          }
        : { scope: "host" as const };
    try {
      await Promise.all([
        refreshSessions(),
        refreshModels(),
        refreshCommands(),
        refreshStatus(),
        refreshTheme(),
        refreshMarkdownPresenters(),
        ...(hasAssets ? [refreshWebAssets()] : []),
        ...(hasPanels ? [refreshHostPanels()] : []),
        ...(shouldLoadServicesCatalog ? [refreshServiceCatalog(initialCatalogOpts)] : []),
        rpc
          .call("events.subscribe", {
            scope: "all",
            include: ["theme/changed", "option/changed"],
          })
          .catch(() => undefined),
      ]);
      if (myConnectGen !== sessionTransitionGen) return;

      const list = sessions();
      let session: LiveSession | null = null;
      if (prevSid) {
        if (init.session?.session_id === prevSid) {
          session = init.session;
        } else {
          try {
            session = await loadSessionWithRetry(prevSid, myConnectGen);
          } catch {
            if (myConnectGen !== sessionTransitionGen) return;
            if (persistedSid && !liveSid) {
              persistTabSessionId(null);
            } else {
              pushToast("Previous thread is unavailable; switched to another session.", "warning");
            }
          }
        }
      }
      if (!session) {
        if (init.session) {
          session = init.session;
        } else {
          const target = list.find((s) => !prevSid || s.session_id !== prevSid) ?? list[0];
          if (target) {
            try {
              session = await loadSessionWithRetry(target.session_id, myConnectGen);
            } catch {
              const fallback = list.find((s) => s.session_id !== target.session_id);
              session = fallback
                ? await loadSessionWithRetry(fallback.session_id, myConnectGen)
                : await rpc.call<LiveSession>("session.create", {});
            }
          } else {
            session = await rpc.call<LiveSession>("session.create", {});
          }
        }
      }
      if (myConnectGen !== sessionTransitionGen) return;
      if (prevSid && (!session || session.session_id !== prevSid)) {
        failedPromptRetry = null;
        clearTransientSessionUi();
        if (!session) {
          setActiveSession(null);
        }
      }
      if (session) {
        await hydrateSessionState(session, true, myConnectGen);
      }
    } catch (err) {
      if (myConnectGen === sessionTransitionGen) {
        pushToast(err instanceof Error ? err.message : String(err), "error");
      }
    }
  }

  async function prefetchLoadedSessionPreviews(list: SessionSummary[]): Promise<void> {
    if (!hasMethod("session.list_items")) return;
    const previews = sessionPreviews();
    const candidates = list
      .filter(
        (s) =>
          s.loaded &&
          !s.name &&
          !previews[s.session_id] &&
          !fetchedPreviewSessionIds.has(s.session_id),
      )
      .slice(0, 4);
    if (candidates.length === 0) return;
    await Promise.all(
      candidates.map(async (s) => {
        fetchedPreviewSessionIds.add(s.session_id);
        try {
          const res = await rpc.call<{ data: SessionItem[] }>("session.list_items", {
            session_id: s.session_id,
            branch: "current",
            direction: "asc",
            limit: 4,
            types: ["user_message"],
          });
          const first = (res.data ?? []).find((it) => it.type === "user_message" && it.message);
          if (!first?.message) return;
          const entries = buildTimelineFromSessionItems([first]);
          extractPreviewFromTimeline(s.session_id, entries);
        } catch {
          // Non-fatal
        }
      }),
    );
  }

  async function fetchAndApplySessions(): Promise<SessionSummary[] | null> {
    const fetchGen = ++sessionsFetchGen;
    try {
      const res = await rpc.call<{ data: SessionSummary[]; next_cursor?: string | null }>(
        "session.list",
        { limit: 50 },
      );
      if (fetchGen !== sessionsFetchGen) return null;
      const list = (res.data ?? [])
        .map(normalizeSessionSummary)
        .filter((s) => !recentlyDeletedSessionIds.has(s.session_id));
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
      void prefetchLoadedSessionPreviews(list);
      return list;
    } catch {
      return null;
    }
  }

  async function refreshSessions(): Promise<void> {
    await fetchAndApplySessions();
  }

  let archivedFetchGen = 0;
  async function refreshArchivedSessions(): Promise<void> {
    const fetchGen = ++archivedFetchGen;
    try {
      const res = await rpc.call<{ data: SessionSummary[]; next_cursor?: string | null }>(
        "session.list",
        { archived: true, limit: 50 },
      );
      if (fetchGen !== archivedFetchGen) return;
      const list = (res.data ?? [])
        .map(normalizeSessionSummary)
        .filter((s) => s.archived !== false && !recentlyDeletedSessionIds.has(s.session_id));
      setArchivedSessionsCursor(res.next_cursor ?? null);
      setArchivedSessions(list);
    } catch {
      // Non-fatal
    }
  }

  async function loadMoreArchivedSessions(): Promise<void> {
    const cursor = archivedSessionsCursor();
    if (!cursor || loadingMoreArchivedSessions()) return;
    const fetchGen = archivedFetchGen;
    setLoadingMoreArchivedSessions(true);
    try {
      const res = await rpc.call<{ data: SessionSummary[]; next_cursor?: string | null }>(
        "session.list",
        { archived: true, limit: 50, cursor },
      );
      if (fetchGen !== archivedFetchGen) return;
      const more = (res.data ?? [])
        .map(normalizeSessionSummary)
        .filter((s) => s.archived !== false && !recentlyDeletedSessionIds.has(s.session_id));
      setArchivedSessionsCursor(res.next_cursor ?? null);
      setArchivedSessions((prev) => {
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
      if (fetchGen !== archivedFetchGen) return;
      pushToast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setLoadingMoreArchivedSessions(false);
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
      const more = (res.data ?? [])
        .map(normalizeSessionSummary)
        .filter((s) => !recentlyDeletedSessionIds.has(s.session_id));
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

  let lastModelUsageRefresh = { sid: "", ref: "", at: 0 };

  async function refreshModelAndUsage(
    sessionId: string,
    transGen = sessionTransitionGen,
    hintRef?: string,
  ): Promise<void> {
    const key = `${sessionId}\0${transGen}`;
    const existing = inflightModelUsage.get(key);
    if (existing) return existing;
    lastModelUsageRefresh = {
      sid: sessionId,
      ref: hintRef ?? currentModel()?.ref ?? "",
      at: Date.now(),
    };
    const req = Promise.all([
      rpc
        .call<ModelInfo>("llm.get_model", { session_id: sessionId })
        .then((m) => {
          if (transGen === sessionTransitionGen && activeSession()?.session_id === sessionId) {
            setCurrentModel(m);
            lastModelUsageRefresh = {
              sid: sessionId,
              ref: m?.ref ?? "",
              at: Date.now(),
            };
          }
        })
        .catch(() => {
          if (transGen === sessionTransitionGen && activeSession()?.session_id === sessionId) {
            setCurrentModel(null);
          }
        }),
      refreshUsage(sessionId, transGen),
    ])
      .then(() => undefined)
      .finally(() => {
        if (inflightModelUsage.get(key) === req) {
          inflightModelUsage.delete(key);
        }
      });
    inflightModelUsage.set(key, req);
    return req;
  }

  async function refreshUsage(
    sessionId: string,
    transGen = sessionTransitionGen,
  ): Promise<void> {
    try {
      const res = await rpc.call<UsageSnapshot>("usage.get", { session_id: sessionId });
      if (transGen !== sessionTransitionGen || activeSession()?.session_id !== sessionId) return;
      setUsage(res);
    } catch {
      // Non-fatal
    }
  }

  async function reconcileQueueMetadata(
    sessionId: string,
    transGen = sessionTransitionGen,
  ): Promise<void> {
    const myQueueGen = queueSyncGen;
    try {
      const qRes = await rpc.call<QueuedInput[] | { data?: QueuedInput[] }>(
        "agent.list_queue",
        { session_id: sessionId },
      );
      if (
        myQueueGen !== queueSyncGen ||
        transGen !== sessionTransitionGen ||
        activeSession()?.session_id !== sessionId
      ) {
        return;
      }
      const list = Array.isArray(qRes) ? qRes : Array.isArray(qRes?.data) ? qRes.data : [];
      setQueue(mergeQueueWithLocal(list, { pruneMissing: true, mode: "authoritative" }));
    } catch {
      // Non-fatal; attachmentsKnown === false keeps replacement editing safely blocked.
    }
  }

  async function refreshAgentState(
    sessionId: string,
    transGen = sessionTransitionGen,
  ): Promise<void> {
    const myTurnSeq = agentTurnSeq;
    const myEffortSeq = effortChangeSeq;
    const myQueueGen = queueSyncGen;
    try {
      const res = await rpc.call<{ busy: boolean; effort?: string; turn_id?: string; queued?: number }>(
        "agent.get",
        { session_id: sessionId },
      );
      if (transGen !== sessionTransitionGen || activeSession()?.session_id !== sessionId) return;
      if (myTurnSeq === agentTurnSeq) {
        setBusy(Boolean(res.busy));
        setActiveTurnId(res.turn_id ?? null);
      }
      if (myEffortSeq === effortChangeSeq) {
        setCurrentEffort(res.effort ?? null);
      }
      if (typeof res.queued === "number" && myQueueGen === queueSyncGen) {
        if (res.queued > 0 && !hydratingSnapshot) {
          const listQueueGen = queueSyncGen;
          try {
            const qRes = await rpc.call<QueuedInput[] | { data?: QueuedInput[] }>(
              "agent.list_queue",
              { session_id: sessionId },
            );
            if (
              listQueueGen !== queueSyncGen ||
              transGen !== sessionTransitionGen ||
              activeSession()?.session_id !== sessionId
            ) {
              return;
            }
            const list = Array.isArray(qRes) ? qRes : Array.isArray(qRes?.data) ? qRes.data : [];
            setQueue(mergeQueueWithLocal(list, { pruneMissing: true, mode: "authoritative" }));
          } catch {
            // Non-fatal if host doesn't expose list_queue
          }
        } else if (res.queued === 0 && !hydratingSnapshot && queue().length > 0) {
          queueSyncGen += 1;
          setQueue([]);
        }
      }
    } catch {
      // Non-fatal
    }
  }

  async function refreshSubagents(
    sessionId: string,
    transGen = sessionTransitionGen,
  ): Promise<void> {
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
        transGen !== sessionTransitionGen ||
        activeSession()?.session_id !== sessionId
      ) {
        return;
      }
      setSubagents(Array.isArray(res?.data) ? res.data : []);
    } catch {
      if (
        myGen === subagentsGeneration &&
        myAttachGen === attachGeneration &&
        transGen === sessionTransitionGen &&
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

  async function refreshPermissions(
    sessionId: string,
    expectedEpoch?: string,
    transGen = sessionTransitionGen,
  ): Promise<void> {
    const params = expectedEpoch
      ? { session_id: sessionId, expected_epoch: expectedEpoch }
      : { session_id: sessionId };
    const [getRes, listRes] = await Promise.allSettled([
      rpc.call<PermissionStateSnapshot>("permissions.get", params),
      rpc.call<{ data: PermissionPresetEntry[] }>("permissions.list", params),
    ]);
    if (transGen !== sessionTransitionGen || activeSession()?.session_id !== sessionId) return;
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
      if (
        hasLivePermission ||
        transGen !== sessionTransitionGen ||
        activeSession()?.session_id !== sessionId
      ) {
        return;
      }
      if (typeof opts["plugins.permissions.preset"] === "string") {
        setPermission((p) => ({ ...p, preset: opts["plugins.permissions.preset"] as string }));
        return;
      }
      const cfg = await rpc.call<{
        options?: Record<string, { effective?: unknown }>;
      }>("config.describe", { keys: ["plugins.permissions.preset"] });
      if (
        hasLivePermission ||
        transGen !== sessionTransitionGen ||
        activeSession()?.session_id !== sessionId
      ) {
        return;
      }
      const eff = cfg?.options?.["plugins.permissions.preset"]?.effective;
      if (typeof eff === "string") {
        setPermission((p) => ({ ...p, preset: eff }));
      }
    } catch {
      // Ignore if permissions plugin is disabled
    }
  }

  function clearTransientSessionUi(): void {
    subscribeGeneration += 1;
    attachGeneration += 1;
    subagentsGeneration += 1;
    queueSyncGen += 1;
    agentTurnSeq += 1;
    effortChangeSeq += 1;
    hydratingBaseline = false;
    hydratingSnapshot = false;
    bufferedEvents = [];
    lastSeq = null;
    subscribedEpoch = null;
    localQueueAttachments.clear();
    panelsFetchGenSession += 1;
    setSessionPanels([]);
    for (const [id, rec] of activePanelInstances) {
      if (rec.scope === "session") activePanelInstances.delete(id);
    }
    setTimeline([]);
    setQueue([]);
    setSubagents([]);
    setSyncState("idle");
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

  function clearSessionPanelsForTransition(): void {
    panelsFetchGenSession += 1;
    setSessionPanels([]);
    for (const [id, rec] of activePanelInstances) {
      if (rec.scope === "session") activePanelInstances.delete(id);
    }
  }

  function beginSessionTransition(): number {
    const gen = ++sessionTransitionGen;
    switchingSession = true;
    clearSessionPanelsForTransition();
    return gen;
  }

  function recoverFailedSessionTransition(
    prevActive: LiveSession | null,
    myTransGen: number,
  ): void {
    switchingSession = false;
    pendingSwitchSessionId = null;
    const stillOnPrev = Boolean(
      prevActive && activeSession()?.session_id === prevActive.session_id,
    );
    if (
      stillOnPrev &&
      prevActive &&
      (lastSeq === null || hydratingBaseline || hydratingSnapshot || syncState() !== "live")
    ) {
      void hydrateSessionState(prevActive, lastSeq === null, myTransGen);
    }
    if (!flushDeferredCatalogRefresh(stillOnPrev ? prevActive : activeSession()) && panelsSupported()) {
      const cur = activeSession();
      if (cur?.session_id && cur.session_epoch) {
        void refreshSessionPanels(cur.session_id, cur.session_epoch);
      } else {
        void refreshHostPanels();
      }
    }
  }

  function flushDeferredCatalogRefresh(session: LiveSession | null = activeSession()): boolean {
    if (!deferredCatalogRefresh) return false;
    deferredCatalogRefresh = false;
    void refreshWebAssets();
    if (panelsSupported()) {
      void refreshHostPanels();
      if (session?.session_id && session.session_epoch) {
        void refreshSessionPanels(session.session_id, session.session_epoch);
      }
    }
    if (serverMethods().includes("services.list")) {
      void refreshServiceCatalog(
        session?.session_id
          ? { scope: "session", sessionId: session.session_id, sessionEpoch: session.session_epoch }
          : { scope: "host" },
      );
    }
    return true;
  }

  async function releaseSessionAttachment(
    prevSessionId: string | null | undefined,
  ): Promise<void> {
    if (!prevSessionId) return;
    const ops: Promise<unknown>[] = [
      rpc
        .call("events.subscribe", {
          scope: "all",
          include: ["theme/changed", "option/changed"],
        })
        .catch(() => undefined),
    ];
    if (hasMethod("ui.detach")) {
      const detachPromise = rpc
        .call("ui.detach", { session_id: prevSessionId })
        .catch(() => undefined);
      if (
        (hasMethodsList() && allowedMethods().has("ui.detach")) ||
        serviceCatalogs.get(HOST_CATALOG_KEY)?.has("ui.detach") === true
      ) {
        ops.push(detachPromise);
      }
    }
    await Promise.all(ops);
  }

  async function finishSessionTransition(
    gen: number,
    session: LiveSession,
    clearUi = true,
    prevSessionId?: string | null,
  ): Promise<void> {
    if (gen !== sessionTransitionGen) return;
    switchingSession = false;
    if (clearUi) clearTransientSessionUi();
    if (prevSessionId && prevSessionId !== session.session_id) {
      await releaseSessionAttachment(prevSessionId);
      if (gen !== sessionTransitionGen) return;
    }
    await hydrateSessionState(session, true, gen);
    if (gen !== sessionTransitionGen) return;
    flushDeferredCatalogRefresh(activeSession());
    await refreshSessions();
  }

  // Public actions
  async function createSession(opts?: { cwd?: string; name?: string }): Promise<void> {
    if (inflightCreateSession) {
      return inflightCreateSession;
    }
    const prevActive = activeSession();
    const prevBusy = busy();
    const prevPending = prevActive ? hasPendingInteractiveForSession(prevActive.session_id) : false;
    const prevRunningSubagents = subagents().some((sa) => sa.status === "running");
    const myTransGen = beginSessionTransition();
    pendingSwitchSessionId = "__creating__";
    failedPromptRetry = null;
    clearTransientSessionUi();
    setCreatingSession(true);
    setSessionLoading(true);
    let run!: Promise<void>;
    run = (async () => {
      try {
        const s = await rpc.call<LiveSession>("session.create", opts ?? {});
        if (myTransGen !== sessionTransitionGen) return;
        pendingSwitchSessionId = s.session_id;
        await finishSessionTransition(myTransGen, s, false, prevActive?.session_id);
        if (myTransGen !== sessionTransitionGen) return;
        setSessionCreatedSeq((n) => n + 1);
        broadcastSessionSync("catalog-changed", s.session_id);
        closeSessionIfUnused(prevActive, prevBusy, prevPending, prevRunningSubagents);
      } catch (err) {
        if (myTransGen === sessionTransitionGen) {
          pushToast(err instanceof Error ? err.message : String(err), "error");
          recoverFailedSessionTransition(prevActive, myTransGen);
        }
      } finally {
        if (inflightCreateSession === run) {
          inflightCreateSession = null;
          setCreatingSession(false);
        }
        if (myTransGen === sessionTransitionGen) {
          switchingSession = false;
          pendingSwitchSessionId = null;
          setSessionLoading(false);
        }
      }
    })();
    inflightCreateSession = run;
    return run;
  }

  async function switchSession(sessionId: string): Promise<void> {
    if (inflightSwitch?.sessionId === sessionId) {
      return inflightSwitch.promise;
    }
    if (pendingSwitchSessionId === sessionId) {
      return;
    }
    const prevActive = activeSession();
    if (prevActive?.session_id === sessionId && !pendingSwitchSessionId && !switchingSession) return;
    const prevBusy = busy();
    const prevPending = prevActive ? hasPendingInteractiveForSession(prevActive.session_id) : false;
    const prevRunningSubagents = subagents().some((sa) => sa.status === "running");
    const myTransGen = beginSessionTransition();
    pendingSwitchSessionId = sessionId;
    setSessionLoading(true);
    let run!: Promise<void>;
    run = (async () => {
      try {
        await awaitInflightSessionClose(sessionId);
        if (myTransGen !== sessionTransitionGen) return;
        const s = await loadSessionWithRetry(sessionId, myTransGen);
        if (myTransGen !== sessionTransitionGen) return;
        failedPromptRetry = null;
        pendingSwitchSessionId = s.session_id;
        await finishSessionTransition(myTransGen, s, true, prevActive?.session_id);
        if (myTransGen !== sessionTransitionGen) return;
        closeSessionIfUnused(prevActive, prevBusy, prevPending, prevRunningSubagents);
      } catch (err) {
        if (myTransGen === sessionTransitionGen) {
          pushToast(err instanceof Error ? err.message : String(err), "error");
          recoverFailedSessionTransition(prevActive, myTransGen);
        }
      } finally {
        if (inflightSwitch?.promise === run) {
          inflightSwitch = null;
        }
        if (myTransGen === sessionTransitionGen) {
          switchingSession = false;
          pendingSwitchSessionId = null;
          setSessionLoading(false);
        }
      }
    })();
    inflightSwitch = { sessionId, promise: run };
    return run;
  }

  async function forkSession(sessionId: string, beforeItemId?: string): Promise<void> {
    const prevActive = activeSession();
    const prevBusy = busy();
    const prevPending = prevActive ? hasPendingInteractiveForSession(prevActive.session_id) : false;
    const prevRunningSubagents = subagents().some((sa) => sa.status === "running");
    const forkTargetEntry =
      beforeItemId && prevActive?.session_id === sessionId
        ? timeline().find(
            (entry): entry is Extract<TimelineEntry, { kind: "user" }> =>
              entry.kind === "user" && (entry.entryId === beforeItemId || entry.id === beforeItemId),
          )
        : undefined;
    const parsedForkDraft = forkTargetEntry
      ? forkTargetEntry.attachedFiles !== undefined
        ? forkTargetEntry.text
        : parseUserAttachedFiles(forkTargetEntry.text).displayText
      : "";
    const restoredForkDraft = parsedForkDraft.trim().length > 0 ? parsedForkDraft : "";
    const parentPreview = sessionPreviews()[sessionId];
    const myTransGen = beginSessionTransition();
    pendingSwitchSessionId = "__forking__";
    failedPromptRetry = null;
    clearTransientSessionUi();
    setSessionLoading(true);
    try {
      const s = await rpc.call<LiveSession>("session.fork", {
        session_id: sessionId,
        ...(beforeItemId ? { before_item_id: beforeItemId } : {}),
      });
      if (myTransGen !== sessionTransitionGen) return;
      setForkedSessionIds((prev) => {
        const next = new Set(prev);
        next.add(s.session_id);
        return next;
      });
      if (!s.name && !beforeItemId && parentPreview) {
        recordSessionPreview(s.session_id, parentPreview);
      }
      pendingSwitchSessionId = s.session_id;
      await finishSessionTransition(myTransGen, s, false, prevActive?.session_id);
      if (myTransGen !== sessionTransitionGen) return;
      if (restoredForkDraft) {
        setEditorState((prev) => {
          if ((prev?.text ?? "").length > 0) return prev;
          return {
            session_id: s.session_id,
            text: restoredForkDraft,
            cursor: Array.from(restoredForkDraft).length,
            shell_mode: prev?.shell_mode ?? false,
            image_markers: prev?.image_markers ?? [],
            attachments: prev?.attachments ?? [],
            external_editor_running: prev?.external_editor_running ?? false,
            revision: Math.max((prev?.revision ?? 0) + 1, 1),
          };
        });
      }
      setSessionCreatedSeq((n) => n + 1);
      broadcastSessionSync("catalog-changed", s.session_id);
      closeSessionIfUnused(prevActive, prevBusy, prevPending, prevRunningSubagents);
    } catch (err) {
      if (myTransGen === sessionTransitionGen) {
        pushToast(err instanceof Error ? err.message : String(err), "error");
        recoverFailedSessionTransition(prevActive, myTransGen);
      }
    } finally {
      if (myTransGen === sessionTransitionGen) {
        switchingSession = false;
        pendingSwitchSessionId = null;
        setSessionLoading(false);
      }
    }
  }

  async function renameSession(sessionId: string, name: string): Promise<void> {
    if (switchingSession || pendingSwitchSessionId !== null || sessionLoading()) {
      throw new Error("Please wait for the session transition to finish before renaming.");
    }
    const updated = await rpc.call<LiveSession>("session.update", { session_id: sessionId, name });
    if (activeSession()?.session_id === sessionId) {
      setActiveSession((prev) =>
        prev
          ? normalizeSessionSummary({
              ...prev,
              ...(updated && typeof updated === "object" && "session_id" in updated
                ? updated
                : { name }),
            })
          : prev,
      );
    }
    await refreshSessions();
    broadcastSessionSync("session-renamed", sessionId, { name });
  }

  async function closeSessionRuntimeForMutation(
    sessionId: string,
    wasActive: boolean,
    prevActive: LiveSession | null,
    targetSummary: SessionSummary | undefined,
  ): Promise<boolean> {
    await awaitInflightSessionClose(sessionId);
    const atomicClose = supportsAtomicSessionClose();
    if (
      !(atomicClose
        ? wasActive || Boolean(targetSummary?.loaded) || visitedSessionIds.has(sessionId)
        : supportsSessionClose() &&
          (wasActive || (visitedSessionIds.has(sessionId) && !isSessionHeldByOtherTab(sessionId))))
    ) {
      return false;
    }
    try {
      const closeParams: SessionCloseParams = {
        session_id: sessionId,
        ...(wasActive && prevActive?.session_epoch
          ? { expected_epoch: prevActive.session_epoch }
          : {}),
        ...(atomicClose ? { if_unused: true } : {}),
      };
      const closeRes = await rpc.call<SessionCloseResult>("session.close", closeParams);
      if (closeRes?.closed === false && closeRes.reason) {
        throw new Error(formatSessionInUseReason(closeRes.reason));
      }
      visitedSessionIds.delete(sessionId);
      return true;
    } catch (closeErr) {
      if (
        !(
          closeErr instanceof RpcCallError &&
          (closeErr.rpcCode === "unknown_session" || isMethodNotFoundError(closeErr))
        )
      ) {
        throw closeErr;
      }
      return false;
    }
  }

  function recoverFailedMutationTransition(
    wasActive: boolean,
    myTransGen: number,
    prevActive: LiveSession | null,
    closedBeforeError: boolean,
  ): void {
    if (!wasActive || myTransGen !== sessionTransitionGen) return;
    switchingSession = false;
    pendingSwitchSessionId = null;
    if (prevActive && activeSession()?.session_id === prevActive.session_id) {
      if (closedBeforeError) {
        void rpc
          .call<LiveSession>("session.load", { session_id: prevActive.session_id })
          .then((reloaded) => {
            if (myTransGen === sessionTransitionGen) {
              void hydrateSessionState(reloaded, true, myTransGen);
            }
          })
          .catch(() => {});
      } else {
        void hydrateSessionState(prevActive, lastSeq === null, myTransGen);
      }
    }
    if (!flushDeferredCatalogRefresh() && panelsSupported()) {
      const cur = activeSession();
      if (cur?.session_id && cur.session_epoch) {
        void refreshSessionPanels(cur.session_id, cur.session_epoch);
      }
    }
  }

  async function retireSessionAndSelectNext(
    sessionId: string,
    wasActive: boolean,
    myTransGen: number,
    refreshArchived = false,
  ): Promise<void> {
    visitedSessionIds.delete(sessionId);
    clearLocallyDismissedOverlays(sessionId);
    if (readPersistedTabSessionId() === sessionId) {
      persistTabSessionId(null);
    }
    setSessions((prev) => prev.filter((s) => s.session_id !== sessionId));
    let ownedGen = wasActive ? myTransGen : -1;
    if (wasActive) {
      if (myTransGen !== sessionTransitionGen) return;
      clearTransientSessionUi();
      setActiveSession(null);
      syncTabLease(null);
    } else if (activeSession()?.session_id === sessionId) {
      ownedGen = beginSessionTransition();
      clearTransientSessionUi();
      setActiveSession(null);
      syncTabLease(null);
    }
    await Promise.all([
      refreshSessions(),
      ...(refreshArchived ? [refreshArchivedSessions()] : []),
    ]);
    if (ownedGen !== -1) {
      if (ownedGen !== sessionTransitionGen) return;
      pendingSwitchSessionId = null;
      switchingSession = false;
      flushDeferredCatalogRefresh(null);
      const remaining = sessions().filter(
        (s) => s.session_id !== sessionId && !recentlyDeletedSessionIds.has(s.session_id) && !s.archived,
      );
      if (remaining.length > 0) {
        await switchSession(remaining[0]!.session_id);
        if (
          !activeSession() &&
          !isSessionTransitionInFlight() &&
          connectionState() === "connected"
        ) {
          await createSession();
        }
      } else {
        await createSession();
      }
    }
  }

  function isSessionTransitionInFlight(): boolean {
    return switchingSession || pendingSwitchSessionId !== null || sessionLoading();
  }

  function isSessionLikelyUnsaved(
    wasActive: boolean,
    targetSummary?: SessionSummary,
  ): boolean {
    if (wasActive) {
      return (
        timeline().every((e) => e.kind !== "user" && e.kind !== "assistant") &&
        !targetSummary?.leaf_entry_id &&
        !targetSummary?.leaf_id
      );
    }
    return Boolean(
      targetSummary &&
        !targetSummary.leaf_entry_id &&
        !targetSummary.leaf_id &&
        (!targetSummary.path || targetSummary.ephemeral),
    );
  }

  async function deleteSession(sessionId: string): Promise<void> {
    if (isSessionTransitionInFlight()) {
      pushToast("Please wait for the current session transition to finish before deleting.", "warning");
      return;
    }
    if (isSessionHeldByOtherTab(sessionId)) {
      pushToast("Cannot delete this thread while it is open in another tab or client.", "error");
      return;
    }
    const prevActive = activeSession();
    const wasActive = prevActive?.session_id === sessionId;
    const targetSummary =
      sessions().find((s) => s.session_id === sessionId) ??
      archivedSessions().find((s) => s.session_id === sessionId);
    const wasLikelyUnsaved = isSessionLikelyUnsaved(wasActive, targetSummary);
    const myTransGen = wasActive ? beginSessionTransition() : sessionTransitionGen;
    let deletingPending = false;
    let closedBeforeDelete = false;
    if (wasActive) {
      pendingSwitchSessionId = "__deleting__";
      deletingPending = true;
      failedPromptRetry = null;
      setSessionLoading(true);
    }
    try {
      closedBeforeDelete = await closeSessionRuntimeForMutation(
        sessionId,
        wasActive,
        prevActive,
        targetSummary,
      );
      try {
        await rpc.call("session.delete", { session_id: sessionId });
      } catch (delErr) {
        const isMissing =
          delErr instanceof RpcCallError &&
          (delErr.rpcCode === "unknown_session" || /no session matches/i.test(delErr.message));
        if (!(isMissing && (wasLikelyUnsaved || closedBeforeDelete))) {
          throw delErr;
        }
      }
      recentlyDeletedSessionIds.add(sessionId);
      composerDraftsMap.delete(sessionId);
      if (persistTabSession) {
        removePersistedComposerDraft(sessionId);
        removePersistedSessionPreview(sessionId);
      }
      setArchivedSessions((prev) => prev.filter((s) => s.session_id !== sessionId));
      broadcastSessionSync("session-deleted", sessionId);
      deletingPending = false;
      await retireSessionAndSelectNext(sessionId, wasActive, myTransGen);
    } catch (err) {
      deletingPending = false;
      recoverFailedMutationTransition(wasActive, myTransGen, prevActive, closedBeforeDelete);
      pushToast(formatSessionDeleteError(err), "error");
    } finally {
      if (wasActive && myTransGen === sessionTransitionGen) {
        switchingSession = false;
        if (deletingPending && pendingSwitchSessionId === "__deleting__") {
          pendingSwitchSessionId = null;
        }
        setSessionLoading(false);
      }
    }
  }

  async function archiveSession(sessionId: string): Promise<void> {
    if (isSessionTransitionInFlight()) {
      pushToast("Please wait for the current session transition to finish before archiving.", "warning");
      return;
    }
    if (isSessionHeldByOtherTab(sessionId)) {
      pushToast("Cannot archive this thread while it is open in another tab or client.", "error");
      return;
    }
    const prevActive = activeSession();
    const wasActive = prevActive?.session_id === sessionId;
    const targetSummary = sessions().find((s) => s.session_id === sessionId);
    const wasLikelyUnsaved = isSessionLikelyUnsaved(wasActive, targetSummary);
    if (wasLikelyUnsaved) {
      pushToast("Only saved threads with conversation history can be archived.", "warning");
      return;
    }
    const myTransGen = wasActive ? beginSessionTransition() : sessionTransitionGen;
    let archivingPending = false;
    let closedBeforeArchive = false;
    if (wasActive) {
      pendingSwitchSessionId = "__archiving__";
      archivingPending = true;
      failedPromptRetry = null;
      setSessionLoading(true);
    }
    try {
      closedBeforeArchive = await closeSessionRuntimeForMutation(
        sessionId,
        wasActive,
        prevActive,
        targetSummary,
      );
      await rpc.call("session.archive", { session_id: sessionId });
      broadcastSessionSync("session-archived", sessionId);
      pushToast("Session archived.", "info");
      archivingPending = false;
      await retireSessionAndSelectNext(sessionId, wasActive, myTransGen, true);
    } catch (err) {
      archivingPending = false;
      recoverFailedMutationTransition(wasActive, myTransGen, prevActive, closedBeforeArchive);
      pushToast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      if (wasActive && myTransGen === sessionTransitionGen) {
        switchingSession = false;
        if (archivingPending && pendingSwitchSessionId === "__archiving__") {
          pendingSwitchSessionId = null;
        }
        setSessionLoading(false);
      }
    }
  }

  async function unarchiveSession(sessionId: string): Promise<void> {
    try {
      await rpc.call("session.unarchive", { session_id: sessionId });
      setArchivedSessions((prev) => prev.filter((s) => s.session_id !== sessionId));
      await Promise.all([refreshSessions(), refreshArchivedSessions()]);
      broadcastSessionSync("catalog-changed", sessionId);
      pushToast("Session restored from archive.", "success");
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
      if (att.kind === "image" && hasImageBytes(att)) {
        parts.push({
          type: "image",
          mime: att.mime,
          data: att.data!,
          ...(att.path ? { path: att.path } : {}),
        });
      } else if (att.kind !== "image" && att.path) {
        parts.push({
          type: "file",
          path: att.path,
          name: att.name,
          ...(att.mime ? { mime: att.mime } : {}),
        });
      } else if (att.textContent !== undefined) {
        parts.push({
          type: "text",
          text: `\n${formatAttachedFileOpenTag(att.name)}\n${att.textContent}\n</attached_file>`,
        });
      }
    }
    return parts.length > 0 ? parts : text;
  }

  function isRetriableSendError(err: unknown): boolean {
    if (err instanceof RpcCallError) {
      if (
        err.rpcCode === "disconnected" ||
        err.rpcCode === "cancelled" ||
        err.rpcCode === "timeout" ||
        err.rpcCode === "transport"
      ) {
        return true;
      }
      if (!err.rpcCode && /closed|disconnect|timeout|network|reset|abort/i.test(err.message)) {
        return true;
      }
      return false;
    }
    return true;
  }

  function recordLocalQueueReceipt(
    sessionId: string,
    transGen: number,
    inputId: string,
    attachments: ComposerAttachment[],
    submittedText: string,
  ): void {
    const alreadyQueued = queue().some((q) => (q.input_id ?? q.id) === inputId);
    localQueueAttachments.set(inputId, {
      attachments,
      submittedText,
      pendingFirstEvent: !alreadyQueued,
    });
    setLocalQueueVersion((n) => n + 1);
    queueSyncGen += 1;
    let nextQueue: QueuedInput[] = [];
    setQueue((prev) => {
      nextQueue = mergeQueueWithLocal(prev, {
        pruneMissing: false,
        mode: "local_patch",
        targetIds: new Set([inputId]),
        knownIds: new Set([inputId]),
      });
      return nextQueue;
    });
    if (nextQueue.some((q) => q.attachmentsKnown === false) && hasMethod("agent.list_queue")) {
      void reconcileQueueMetadata(sessionId, transGen);
    }
  }

  async function sendPrompt(
    text: string,
    mode: "prompt" | "steer" = "prompt",
    attachments?: ComposerAttachment[],
  ): Promise<void> {
    if (switchingSession || pendingSwitchSessionId !== null || sessionLoading()) {
      const msg = "Please wait for the new session to finish loading before sending.";
      pushToast(msg, "warning");
      throw new Error(msg);
    }
    const s = activeSession();
    if (!s) throw new Error("No active session");
    const gen = sessionTransitionGen;
    const trimmed = text.trim();
    const hasAttachments = Boolean(attachments && attachments.length > 0);
    if (!trimmed && !hasAttachments) return;

    // #23 C-03: Never forward `!` / `!!` shell-mode submissions to agent.prompt, agent.steer, or ui.send_editor.
    if (trimmed.startsWith("!")) {
      failedPromptRetry = null;
      const msg =
        "Shell commands (! / !!) are not supported in Web and are blocked from being sent to the model.";
      pushToast(msg, "warning");
      throw new Error(msg);
    }

    const isSlash = trimmed.startsWith("/") && mode === "prompt" && !hasAttachments;
    const input = isSlash ? trimmed : buildPromptInput(trimmed, attachments);
    if (
      !isSlash &&
      ((typeof input === "string" && input.length === 0) ||
        (Array.isArray(input) && input.length === 0))
    ) {
      const msg = "Attachment payload is missing; please re-attach the file and try again.";
      pushToast(msg, "warning");
      throw new Error(msg);
    }
    const retryMethod = mode === "steer" && busy() ? "agent.steer" : "agent.prompt";
    const expectedTurnId =
      retryMethod === "agent.steer" ? (activeTurnId() ?? undefined) : undefined;
    const retryKey = isSlash
      ? ""
      : JSON.stringify([
          s.session_id,
          s.session_epoch ?? "",
          retryMethod,
          expectedTurnId ?? "",
          input,
        ]);
    const requestId =
      retryKey && failedPromptRetry?.key === retryKey
        ? failedPromptRetry.requestId
        : typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `web-${Date.now()}-${Math.random().toString(16).slice(2)}`;

    try {
      if (isSlash) {
        if (/^\/(?:new|clear)(?:\s|$)/.test(trimmed)) {
          failedPromptRetry = null;
          if (busy()) {
            const turnId = nonEmptyStr(activeTurnId());
            if (!turnId) {
              pushToast(
                "Wait for the current turn to finish before starting a new session.",
                "warning",
              );
              return;
            }
            const cancelRes = await rpc.call<{
              turn_id?: string;
              cancelled?: boolean;
              removed?: unknown[];
            }>("agent.cancel", {
              session_id: s.session_id,
              ...(s.session_epoch ? { expected_epoch: s.session_epoch } : {}),
              turn_id: turnId,
              clear_queue: true,
            });
            if (sessionTransitionGen !== gen || activeSession()?.session_id !== s.session_id) {
              return;
            }
            const acknowledged =
              cancelRes?.cancelled !== false && cancelRes?.turn_id === turnId;
            if (!acknowledged) {
              pushToast(
                "Current turn could not be cancelled yet; wait for it to finish before starting a new session.",
                "warning",
              );
              return;
            }
          }
          await createSession();
          return;
        }
        if (/^\/clone(?:\s|$)/.test(trimmed)) {
          failedPromptRetry = null;
          if (busy()) {
            pushToast("Wait for the current turn to finish before cloning.", "warning");
            return;
          }
          const hasAnyTurn =
            timeline().some((e) => e.kind === "user" || e.kind === "assistant") ||
            Boolean(s.leaf_entry_id || s.leaf_id);
          if (!hasAnyTurn) {
            pushToast("Cannot clone an empty thread yet; send a message first.", "warning");
            return;
          }
          await forkSession(s.session_id);
          return;
        }
        const forkMatch = /^\/fork(?:\s+(.*))?$/.exec(trimmed);
        if (forkMatch) {
          failedPromptRetry = null;
          if (busy()) {
            pushToast("Wait for the current turn to finish before forking.", "warning");
            return;
          }
          const forkArg = (forkMatch[1] ?? "").trim();
          if (!forkArg) {
            const target = findLastForkableUserEntry(timeline());
            if (!target?.entryId) {
              pushToast(
                "Fork is available after the first completed turn (or use /clone to duplicate the whole thread).",
                "warning",
              );
              return;
            }
            await forkSession(s.session_id, target.entryId);
            return;
          }
          pushToast("Use the Fork button on a message or in the sidebar to fork from a turn.", "info");
          return;
        }
        const resumeMatch = /^\/(?:resume|sessions)(?:\s+(.*))?$/.exec(trimmed);
        if (resumeMatch) {
          failedPromptRetry = null;
          if (busy()) {
            pushToast("Wait for the current turn to finish before switching sessions.", "warning");
            return;
          }
          const targetArg = (resumeMatch[1] ?? "").trim();
          if (targetArg && targetArg !== "all" && !targetArg.startsWith("search ")) {
            const startGen = sessionTransitionGen;
            const startSid = activeSession()?.session_id;
            const targetLower = targetArg.toLowerCase();
            let exactIdMatch = sessions().find((item) => item.session_id === targetArg);
            if (!exactIdMatch) {
              await refreshSessions();
              if (sessionTransitionGen !== startGen || activeSession()?.session_id !== startSid || busy()) {
                return;
              }
              exactIdMatch = sessions().find((item) => item.session_id === targetArg);
              let pageCount = 0;
              while (!exactIdMatch && hasMoreSessions() && pageCount < 20) {
                const prevCursor = sessionsCursor();
                await loadMoreSessions();
                if (sessionTransitionGen !== startGen || activeSession()?.session_id !== startSid || busy()) {
                  return;
                }
                pageCount += 1;
                exactIdMatch = sessions().find((item) => item.session_id === targetArg);
                if (sessionsCursor() === prevCursor) break;
              }
            }
            if (exactIdMatch) {
              await switchSession(exactIdMatch.session_id);
              return;
            }
            const candidates = sessions().filter(
              (item) =>
                item.session_id.startsWith(targetArg) ||
                Boolean(item.name && item.name.toLowerCase() === targetLower),
            );
            if (candidates.length === 1) {
              await switchSession(candidates[0]!.session_id);
              return;
            }
            if (candidates.length > 1) {
              pushToast(
                `Ambiguous session match for "${targetArg}" (${candidates.length} sessions match). Use the full session ID or the sidebar.`,
                "warning",
              );
              return;
            }
            pushToast(
              `No session matches "${targetArg}". Use the sidebar or Command Palette (Ctrl+K) to switch sessions.`,
              "warning",
            );
            return;
          }
          pushToast("Use the sidebar or Command Palette (Ctrl+K) to switch sessions in Web.", "info");
          return;
        }
        const prevSummary = sessions().find((item) => item.session_id === s.session_id);
        const wasLikelyUnsaved = isSessionLikelyUnsaved(true, prevSummary);
        const isArchiveCmd = /^\/archive(?:\s|$)/.test(trimmed);
        const isExitCmd = /^\/(?:exit|quit|q)(?:\s|$)/.test(trimmed);
        const isBareMermaidCmd = /^\/mermaid\s*$/.test(trimmed);
        if (isArchiveCmd) {
          pendingArchiveLabel = resolveSessionDisplayTitle(s, sessionPreviews());
        }
        const prevToastSeq = toastActivitySeq;
        const prevOverlaySeq = overlayActivitySeq;
        let res: { result?: unknown } | undefined;
        try {
          res = await rpc.call<{ result?: unknown }>("commands.run", {
            line: trimmed,
            session_id: s.session_id,
          });
        } finally {
          if (isArchiveCmd) {
            pendingArchiveLabel = null;
          }
        }
        if (overlayActivitySeq === prevOverlaySeq && toastActivitySeq === prevToastSeq) {
          const msg = extractSlashCommandMessage(res?.result);
          if (msg) {
            pushToast(msg.text, msg.level);
          } else if (isExitCmd) {
            pushToast(
              "Close this browser tab to leave the Web UI (the mare server stays running until stopped in the terminal).",
              "info",
            );
          } else if (isBareMermaidCmd) {
            pushToast(
              "Usage: /mermaid [view|on|off|toggle|prefs|copy [index]|zoom <50-200|in|out|reset|status>|status]",
              "info",
            );
          }
        }
        if (/^\/theme(?:\s|$)/.test(trimmed)) {
          void refreshTheme();
        } else if (/^\/name(?:\s|$)/.test(trimmed)) {
          await refreshSessions();
          broadcastSessionSync("catalog-changed", s.session_id);
        } else if (/^\/archive(?:\s|$)/.test(trimmed)) {
          const myTransGen = beginSessionTransition();
          pendingSwitchSessionId = "__archiving__";
          setSessionLoading(true);
          try {
            const [rawActiveList] = await Promise.all([
              fetchAndApplySessions(),
              refreshArchivedSessions(),
            ]);
            if (myTransGen !== sessionTransitionGen) return;
            const stillInServerActive = rawActiveList
              ? rawActiveList.some((item) => item.session_id === s.session_id && !item.archived)
              : sessions().some((item) => item.session_id === s.session_id && !item.archived);
            const inArchivedList = archivedSessions().some((item) => item.session_id === s.session_id);
            const didArchiveActive =
              inArchivedList ||
              (!stillInServerActive && !wasLikelyUnsaved && /^\/archive\s*$/.test(trimmed));
            if (didArchiveActive) {
              broadcastSessionSync("session-archived", s.session_id);
              await retireSessionAndSelectNext(s.session_id, true, myTransGen, true);
            } else {
              if (!wasLikelyUnsaved) {
                broadcastSessionSync("catalog-changed", s.session_id);
              }
              recoverFailedSessionTransition(s, myTransGen);
            }
          } finally {
            if (myTransGen === sessionTransitionGen) {
              switchingSession = false;
              if (pendingSwitchSessionId === "__archiving__") {
                pendingSwitchSessionId = null;
              }
              setSessionLoading(false);
            }
          }
        }
        return;
      }

      if (retryMethod === "agent.steer") {
        const res = await rpc.call<{ input_id?: string }>("agent.steer", {
          session_id: s.session_id,
          expected_epoch: s.session_epoch,
          ...(expectedTurnId ? { expected_turn_id: expectedTurnId } : {}),
          input,
          request_id: requestId,
          source: "web",
        });
        failedPromptRetry = null;
        if (res?.input_id && gen === sessionTransitionGen && activeSession()?.session_id === s.session_id) {
          recordLocalQueueReceipt(s.session_id, gen, res.input_id, attachments ?? [], trimmed);
        }
        return;
      }

      const res = await rpc.call<{ status?: string; input_id?: string }>("agent.prompt", {
        session_id: s.session_id,
        expected_epoch: s.session_epoch,
        input,
        request_id: requestId,
        source: "web",
      });
      failedPromptRetry = null;
      if (trimmed && !sessionPreviews()[s.session_id]) {
        recordSessionPreview(s.session_id, trimmed);
        broadcastSessionSync("preview-updated", s.session_id, { preview: trimmed });
      }
      if (res?.input_id && gen === sessionTransitionGen && activeSession()?.session_id === s.session_id) {
        recordLocalQueueReceipt(s.session_id, gen, res.input_id, attachments ?? [], trimmed);
      }
    } catch (err) {
      if (retryKey && isRetriableSendError(err)) {
        failedPromptRetry = { key: retryKey, requestId };
      } else {
        failedPromptRetry = null;
      }
      pushToast(err instanceof Error ? err.message : String(err), "error");
      throw err;
    }
  }

  async function cancelTurn(clearQueue = false): Promise<void> {
    failedPromptRetry = null;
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
    localQueueAttachments.delete(inputId);
    await rpc.call("agent.delete_queued", {
      session_id: s.session_id,
      expected_epoch: s.session_epoch,
      input_id: inputId,
    });
  }

  function buildUpdatedQueuedInput(
    inputId: string,
    nextText: string,
  ): string | Array<Record<string, unknown>> {
    const existing = queue().find((q) => (q.input_id ?? q.id) === inputId);
    if (existing?.attachmentsKnown === false) {
      throw new Error(
        "Queued attachment metadata is not confirmed yet; promote to steer or remove and resend.",
      );
    }
    const localEntry = localQueueAttachments.get(inputId);
    if (localEntry !== undefined) {
      const localAtts = localEntry.attachments;
      if (localAtts.length === 0) {
        return nextText;
      }
      if (localAtts.some((att) => att.kind === "image" && !hasImageBytes(att))) {
        throw new Error(
          "Queued image attachments cannot be preserved without image data; promote to steer or remove and resend.",
        );
      }
      const remainingAtts = filterConsumedInlineAttachments(localAtts, nextText);
      return buildPromptInput(nextText, remainingAtts);
    }
    const nonTextBlocks = (existing?.content ?? []).filter((b) => b.type !== "text");
    const hasImages = Boolean(existing?.images && existing.images.length > 0);
    if (!hasImages && nonTextBlocks.length === 0) {
      return nextText;
    }
    const parts: Array<Record<string, unknown>> = [];
    if (nextText) {
      parts.push({ type: "text", text: nextText });
    }
    if (nonTextBlocks.length > 0) {
      for (const blk of nonTextBlocks) {
        if ((blk.type === "file" || blk.type === "mention") && typeof blk.path === "string" && blk.path) {
          parts.push({
            type: "file",
            path: blk.path,
            ...(typeof blk.name === "string" ? { name: blk.name } : {}),
            ...(typeof blk.mime === "string" ? { mime: blk.mime } : {}),
          });
        } else if (blk.type === "image" && hasImageBytes(blk)) {
          parts.push({
            type: "image",
            mime: blk.mime,
            data: blk.data,
            ...(blk.path ? { path: blk.path } : {}),
          });
        } else {
          throw new Error(
            "Queued attachments cannot be preserved after reload when editing text; promote to steer or remove and resend.",
          );
        }
      }
    } else if (existing?.images) {
      for (const img of existing.images) {
        if (hasImageBytes(img)) {
          parts.push({
            type: "image",
            mime: img.mime,
            data: img.data,
            ...(img.path ? { path: img.path } : {}),
          });
        } else {
          throw new Error(
            "Queued image attachments cannot be preserved after reload when editing text; promote to steer or remove and resend.",
          );
        }
      }
    }
    return parts.length > 0 ? parts : nextText;
  }

  function canEditQueuedItem(item: QueuedInput | undefined): boolean {
    void localQueueVersion();
    if (!item) return true;
    if (item.attachmentsKnown === false) {
      return false;
    }
    const id = item.input_id ?? item.id;
    const localAtts = id ? localQueueAttachments.get(id)?.attachments : undefined;
    if (localAtts !== undefined) {
      return localAtts.every((att) =>
        att.kind === "image" ? hasImageBytes(att) : Boolean(att.path || att.textContent !== undefined),
      );
    }
    const nonTextBlocks = (item.content ?? []).filter((b) => b.type !== "text");
    if (nonTextBlocks.length > 0) {
      return nonTextBlocks.every(
        (blk) =>
          ((blk.type === "file" || blk.type === "mention") &&
            typeof blk.path === "string" &&
            blk.path.length > 0) ||
          (blk.type === "image" && hasImageBytes(blk)),
      );
    }
    if (item.images && item.images.length > 0) {
      return item.images.every((img) => hasImageBytes(img));
    }
    return true;
  }

  async function updateQueuedInput(
    inputId: string,
    opts: { text?: string; lane?: "steer" | "follow_up" },
  ): Promise<void> {
    const s = activeSession();
    if (!s) return;
    const gen = sessionTransitionGen;
    try {
      const nextInput =
        opts.text !== undefined ? buildUpdatedQueuedInput(inputId, opts.text) : undefined;
      const updated = await rpc.call<QueuedInput>("agent.update_queued", {
        session_id: s.session_id,
        expected_epoch: s.session_epoch,
        input_id: inputId,
        ...(nextInput !== undefined ? { input: nextInput } : {}),
        ...(opts.lane ? { lane: opts.lane } : {}),
      });
      if (sessionTransitionGen !== gen || activeSession()?.session_id !== s.session_id) return;
      if (updated?.input_id ?? updated?.id) {
        const localEntry = localQueueAttachments.get(inputId);
        if (opts.text !== undefined && localEntry) {
          localQueueAttachments.set(inputId, {
            attachments: filterConsumedInlineAttachments(localEntry.attachments, opts.text),
            submittedText: typeof updated.text === "string" ? updated.text : opts.text,
            pendingFirstEvent: false,
          });
          setLocalQueueVersion((n) => n + 1);
        }
        const updatedHasMeta =
          Array.isArray(updated.images) || Array.isArray(updated.content);
        const knownIds = opts.text !== undefined ? new Set([inputId]) : undefined;
        queueSyncGen += 1;
        let nextQueue: QueuedInput[] = [];
        setQueue((prev) => {
          nextQueue = mergeQueueWithLocal(
            prev.map((q) => {
              if ((q.input_id ?? q.id) !== inputId) return q;
              return q.id && !updated.id ? { ...updated, id: q.id } : updated;
            }),
            {
              pruneMissing: false,
              mode: "local_patch",
              targetIds: new Set([inputId]),
              authoritativeIds: updatedHasMeta ? new Set([inputId]) : undefined,
              knownIds,
            },
          );
          return nextQueue;
        });
        if (nextQueue.some((q) => q.attachmentsKnown === false) && hasMethod("agent.list_queue")) {
          void reconcileQueueMetadata(s.session_id, gen);
        }
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), "error");
      throw err;
    }
  }

  async function selectModel(ref: string, target: ModelTargetScope = "global"): Promise<void> {
    const s = activeSession();
    if (!s) return;
    const gen = sessionTransitionGen;
    try {
      const model = await rpc.call<ModelInfo>("llm.set_model", {
        session_id: s.session_id,
        expected_epoch: s.session_epoch,
        ref,
        target,
        save: target === "global",
      });
      if (sessionTransitionGen !== gen || activeSession()?.session_id !== s.session_id) return;
      setModelScope(target);
      setCurrentModel(model);
      await refreshAgentState(s.session_id, gen);
      await refreshUsage(s.session_id, gen);
    } catch (err) {
      if (sessionTransitionGen === gen) {
        pushToast(err instanceof Error ? err.message : String(err), "error");
      }
      throw err;
    }
  }

  async function selectEffort(effort: string, target: ModelTargetScope = "global"): Promise<void> {
    const s = activeSession();
    if (!s) return;
    const gen = sessionTransitionGen;
    try {
      await rpc.call("llm.set_effort", {
        session_id: s.session_id,
        expected_epoch: s.session_epoch,
        effort,
        target,
        save: target === "global",
      });
      if (sessionTransitionGen !== gen || activeSession()?.session_id !== s.session_id) return;
      effortChangeSeq += 1;
      setEffortScope(target);
      setCurrentEffort(effort);
    } catch (err) {
      if (sessionTransitionGen === gen) {
        pushToast(err instanceof Error ? err.message : String(err), "error");
      }
      throw err;
    }
  }

  async function selectPermissionPreset(preset: string): Promise<void> {
    const s = activeSession();
    if (!s) throw new Error("No active session");
    const gen = sessionTransitionGen;
    try {
      const res = await rpc.call<PermissionStateSnapshot>("permissions.set", {
        session_id: s.session_id,
        expected_epoch: s.session_epoch,
        name: preset,
        confirm: true,
      });
      if (sessionTransitionGen !== gen || activeSession()?.session_id !== s.session_id) return;
      if (res && typeof res.preset === "string") {
        hasLivePermission = true;
        applyPermissionSnapshot(res);
        if (panelsSupported() && !switchingSession) {
          void refreshHostPanels();
          if (s.session_epoch) {
            void refreshSessionPanels(s.session_id, s.session_epoch);
          }
        }
      }
    } catch (err) {
      if (err instanceof RpcCallError && err.rpcCode === "cancelled") {
        return;
      }
      if (sessionTransitionGen === gen) {
        pushToast(err instanceof Error ? err.message : String(err), "error");
      }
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
    sessionId?: string | null,
  ): Promise<WireNode | undefined> {
    const sid = sessionId ?? activeSession()?.session_id;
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

  function closeOverlay(target?: CloseOverlayTarget): void {
    const cur = overlay();
    const activeSid = nonEmptyStr(activeSession()?.session_id);
    if (target) {
      if (cur && !overlayMatchesTarget(cur, target, activeSid)) {
        return;
      }
      const targetSid = nonEmptyStr(target.session_id);
      if (!cur && targetSid && activeSid && targetSid !== activeSid) {
        return;
      }
    }
    const sid = nonEmptyStr(target?.session_id) ?? nonEmptyStr(cur?.session_id) ?? activeSid;
    const title = nonEmptyStr(target?.title) ?? nonEmptyStr(cur?.title);
    const openingId = nonEmptyStr(target?.opening_id) ?? nonEmptyStr(cur?.opening_id);
    markOverlayLocallyDismissed(sid, openingId);
    setOverlay(null);
    if (uiResponder() && sid && hasMethod("ui.close_overlay")) {
      const params: UiCloseOverlayParams = {
        session_id: sid,
        ...(title ? { title } : {}),
        ...(openingId ? { opening_id: openingId } : {}),
      };
      void rpc.call<UiCloseOverlayResult>("ui.close_overlay", params).catch(() => {});
    }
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
    if (connectionState() !== "connected") return false;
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

  function requestMarkdownPresentation(documentId: string, source: string): Promise<void> {
    const sid = activeSession()?.session_id;
    if (!sid || !source || !hasPresentableFence(source)) return Promise.resolve();
    const vp = viewport();
    const cacheKey = `${sid}\0${documentId}\0${vp.width ?? 0}x${vp.height ?? 0}\0${Boolean(vp.supports_artifact_images)}\0${source}`;
    const cached = presentationCache.get(documentId);
    if (cached && cached.key === cacheKey) {
      presentationCache.delete(documentId);
      presentationCache.set(documentId, cached);
      syncMarkdownPresentationsSignal();
      return Promise.resolve();
    }
    const existingInflight = inflightPresentations.get(cacheKey);
    if (existingInflight) {
      return existingInflight.promise;
    }
    const myClearGen = presentationClearGen;
    const token = {};
    let settled = false;
    const promise = (async () => {
      try {
        const snap = await rpc.call<MarkdownPresentationSnapshot>("ui.render_markdown", {
          session_id: sid,
          document_id: documentId,
          source,
          viewport: vp,
        });
        if (
          myClearGen === presentationClearGen &&
          snap &&
          snap.document_id &&
          activeSession()?.session_id === sid
        ) {
          setBoundedPresentation(snap, cacheKey);
        }
      } catch {
        // Fall back silently to client Markdown rendering; do not cache failures.
      } finally {
        settled = true;
        if (inflightPresentations.get(cacheKey)?.token === token) {
          inflightPresentations.delete(cacheKey);
        }
      }
    })();
    if (!settled) {
      inflightPresentations.set(cacheKey, { promise, token });
    }
    return promise;
  }

  // ---- Plugins, MCP Servers & Options/Settings ----

  async function listPlugins(): Promise<PluginsListResult> {
    return await rpc.call<PluginsListResult>("plugins.list", {});
  }

  async function checkPluginUpdates(names?: string[]): Promise<{ data: PluginUpdateCheck[] }> {
    return await rpc.call<{ data: PluginUpdateCheck[] }>(
      "plugins.check",
      names && names.length > 0 ? { names } : {},
    );
  }

  async function installPlugin(name: string, reload = true): Promise<PluginsActionResult> {
    return await rpc.call<PluginsActionResult>("plugins.install", { name, reload });
  }

  async function updatePlugin(
    name?: string,
    reload = true,
    stash = false,
  ): Promise<PluginsActionResult> {
    return await rpc.call<PluginsActionResult>("plugins.update", {
      ...(name ? { name } : {}),
      reload,
      ...(stash ? { stash } : {}),
    });
  }

  async function uninstallPlugin(name: string, reload = true): Promise<PluginsActionResult> {
    return await rpc.call<PluginsActionResult>("plugins.uninstall", { name, reload });
  }

  async function listMcpServers(): Promise<McpListServersResult> {
    return await rpc.call<McpListServersResult>("mcp.list_servers", {});
  }

  async function listMcpTools(server?: string): Promise<McpToolInfo[]> {
    const res = await rpc.call<{ data?: McpToolInfo[] } | McpToolInfo[]>(
      "mcp.list_tools",
      server ? { server } : {},
    );
    return Array.isArray(res) ? res : Array.isArray(res?.data) ? res.data : [];
  }

  async function listMcpResources(
    server?: string,
  ): Promise<{ data: McpResourceInfo[]; resource_templates: McpResourceInfo[] }> {
    const res = await rpc.call<{ data?: McpResourceInfo[]; resource_templates?: McpResourceInfo[] }>(
      "mcp.list_resources",
      server ? { server } : {},
    );
    return {
      data: Array.isArray(res?.data) ? res.data : [],
      resource_templates: Array.isArray(res?.resource_templates) ? res.resource_templates : [],
    };
  }

  async function readMcpResource(
    server: string,
    uri: string,
  ): Promise<{ contents: Array<{ text?: string; blob?: string; mimeType?: string; uri?: string }> }> {
    const res = await rpc.call<{
      contents?: Array<{ text?: string; blob?: string; mimeType?: string; uri?: string }>;
    }>("mcp.read_resource", { server, uri });
    return { contents: Array.isArray(res?.contents) ? res.contents : [] };
  }

  async function listMcpPrompts(server?: string): Promise<McpPromptInfo[]> {
    const res = await rpc.call<{ data?: McpPromptInfo[] } | McpPromptInfo[]>(
      "mcp.list_prompts",
      server ? { server } : {},
    );
    return Array.isArray(res) ? res : Array.isArray(res?.data) ? res.data : [];
  }

  async function getMcpPrompt(
    server: string,
    name: string,
    args?: Record<string, string>,
  ): Promise<{ description?: string; messages: unknown[] }> {
    const res = await rpc.call<{ description?: string; messages?: unknown[] }>("mcp.get_prompt", {
      server,
      name,
      ...(args && Object.keys(args).length > 0 ? { arguments: args } : {}),
    });
    return {
      description: res?.description,
      messages: Array.isArray(res?.messages) ? res.messages : [],
    };
  }

  async function connectMcpServer(server: string): Promise<McpServerStatus> {
    return await rpc.call<McpServerStatus>("mcp.connect", { server });
  }

  async function reconnectMcpServer(server: string): Promise<McpServerStatus> {
    return await rpc.call<McpServerStatus>("mcp.reconnect", { server });
  }

  async function describeConfig(keys?: string[]): Promise<ConfigDescribeResult> {
    return await rpc.call<ConfigDescribeResult>(
      "config.describe",
      keys && keys.length > 0 ? { keys } : {},
    );
  }

  async function getOptions(keys?: string[], describe = false): Promise<Record<string, unknown>> {
    const sid = activeSession()?.session_id;
    if (!sid) throw new Error("No active session");
    return await rpc.call<Record<string, unknown>>("options.get", {
      session_id: sid,
      ...(keys && keys.length > 0 ? { keys } : {}),
      ...(describe ? { describe: true } : {}),
    });
  }

  async function setOptions(
    values: Record<string, unknown>,
    descriptors?: Record<string, { redacted?: boolean; sensitive?: boolean; effective?: unknown }>,
  ): Promise<boolean> {
    const sid = activeSession()?.session_id;
    if (!sid) throw new Error("No active session");
    const safeValues: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(values)) {
      const desc = descriptors?.[k];
      if (
        desc?.redacted ||
        desc?.sensitive ||
        desc?.effective === "[REDACTED]" ||
        v === "[REDACTED]"
      ) {
        continue;
      }
      safeValues[k] = v;
    }
    if (Object.keys(safeValues).length === 0) return false;
    await rpc.call("options.set", { session_id: sid, values: safeValues });
    return true;
  }

  // ---- Subagent inspection & live control ----

  async function getSubagent(subagentId: string): Promise<SubagentSummary | null> {
    const sid = activeSession()?.session_id;
    if (!sid) return null;
    const gen = sessionTransitionGen;
    const res = await rpc.call<SubagentSummary>("subagent.get", {
      session_id: sid,
      subagent_id: subagentId,
    });
    if (gen !== sessionTransitionGen || activeSession()?.session_id !== sid) return null;
    if (res && res.subagent_id) {
      setSubagents((prev) => {
        const idx = prev.findIndex((x) => x.subagent_id === res.subagent_id);
        if (idx === -1) return [res, ...prev];
        const next = prev.slice();
        next[idx] = { ...next[idx], ...res };
        return next;
      });
    }
    return res ?? null;
  }

  async function fetchSubagentDetail(subagentId: string): Promise<{
    summary: SubagentSummary | null;
    wait: SubagentWaitResult | null;
    items: SessionItem[];
  }> {
    const sid = activeSession()?.session_id;
    if (!sid) return { summary: null, wait: null, items: [] };
    const gen = sessionTransitionGen;

    const [summaryRes, waitRes] = await Promise.allSettled([
      hasMethod("subagent.get")
        ? rpc.call<SubagentSummary>("subagent.get", { session_id: sid, subagent_id: subagentId })
        : Promise.resolve(null),
      hasMethod("subagent.wait")
        ? rpc.call<SubagentWaitResult>("subagent.wait", {
            session_id: sid,
            subagent_id: subagentId,
            timeout_ms: 0,
          })
        : Promise.resolve(null),
    ]);

    if (gen !== sessionTransitionGen || activeSession()?.session_id !== sid) {
      return { summary: null, wait: null, items: [] };
    }

    const summary = summaryRes.status === "fulfilled" ? summaryRes.value : null;
    const wait = waitRes.status === "fulfilled" ? waitRes.value : null;
    if (summary?.subagent_id) {
      setSubagents((prev) => {
        const idx = prev.findIndex((x) => x.subagent_id === summary.subagent_id);
        if (idx === -1) return [summary, ...prev];
        const cur = prev[idx]!;
        if (
          cur.status === summary.status &&
          cur.ended_at_ms === summary.ended_at_ms &&
          cur.label === summary.label &&
          cur.name === summary.name &&
          cur.task === summary.task &&
          cur.error === summary.error
        ) {
          return prev;
        }
        const next = prev.slice();
        next[idx] = { ...cur, ...summary };
        return next;
      });
    }

    const matchingChildSession = sessions().find(
      (s) =>
        s.parent_session_id === sid &&
        (s.session_id === subagentId ||
          (summary as (SubagentSummary & { child_session_id?: string }) | null)?.child_session_id ===
            s.session_id),
    );
    let items: SessionItem[] = [];
    if (matchingChildSession && hasMethod("session.list_items")) {
      try {
        const listRes = await rpc.call<{ data?: SessionItem[] }>("session.list_items", {
          session_id: matchingChildSession.session_id,
          ...(matchingChildSession.session_epoch
            ? { expected_epoch: matchingChildSession.session_epoch }
            : {}),
          branch: "current",
          direction: "desc",
          limit: 40,
        });
        if (gen !== sessionTransitionGen || activeSession()?.session_id !== sid) {
          return { summary: null, wait: null, items: [] };
        }
        items = Array.isArray(listRes?.data) ? [...listRes.data].reverse() : [];
      } catch {
        // Non-fatal; wait/summary text remains available
      }
    }

    return { summary, wait, items };
  }

  async function steerSubagent(subagentId: string, text: string): Promise<void> {
    const sid = activeSession()?.session_id;
    const trimmed = text.trim();
    if (!sid || !trimmed) return;
    const gen = sessionTransitionGen;
    try {
      await rpc.call("subagent.steer", {
        session_id: sid,
        subagent_id: subagentId,
        text: trimmed,
      });
      if (gen !== sessionTransitionGen || activeSession()?.session_id !== sid) return;
      await refreshSubagents(sid, gen);
    } catch (err) {
      if (gen === sessionTransitionGen) {
        pushToast(err instanceof Error ? err.message : String(err), "error");
      }
      throw err;
    }
  }

  async function cancelSubagent(subagentId: string): Promise<void> {
    const sid = activeSession()?.session_id;
    if (!sid) return;
    const gen = sessionTransitionGen;
    try {
      await rpc.call("subagent.cancel", {
        session_id: sid,
        subagent_id: subagentId,
      });
      if (gen !== sessionTransitionGen || activeSession()?.session_id !== sid) return;
      await refreshSubagents(sid, gen);
    } catch (err) {
      if (gen === sessionTransitionGen) {
        pushToast(err instanceof Error ? err.message : String(err), "error");
      }
      throw err;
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
    hasMoreArchivedSessions,
    loadingMoreArchivedSessions,
    uiResponder,
    viewport,
    markdownPresentations,
    connectionGeneration,
    panelsSupported,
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
    notify: pushToast,
    dismissToast,
    pauseToast,
    resumeToast,
    start: () => {
      startTabLeaseHeartbeat();
      rpc.start();
    },
    stop: () => {
      stopTabLeaseHeartbeat();
      sessionTransitionGen += 1;
      subscribeGeneration += 1;
      attachGeneration += 1;
      subagentsGeneration += 1;
      sessionsFetchGen += 1;
      archivedFetchGen += 1;
      queueSyncGen += 1;
      presentationClearGen += 1;
      presentationCache.clear();
      inflightPresentations.clear();
      pendingSwitchSessionId = null;
      inflightSwitch = null;
      hydratingBaseline = false;
      hydratingSnapshot = false;
      recoveryRetryCount = 0;
      recoveryRetrySid = null;
      failedPromptRetry = null;
      localQueueAttachments.clear();
      composerDraftsMap.clear();
      fetchedPreviewSessionIds.clear();
      setAllowedMethods(new Set<string>());
      setHasMethodsList(false);
      panelsFetchGenHost += 1;
      panelsFetchGenSession += 1;
      assetsFetchGen += 1;
      servicesFetchGen += 1;
      agentTurnSeq += 1;
      effortChangeSeq += 1;
      inflightServicesByTarget.clear();
      serviceCatalogs.clear();
      recentlyDeletedSessionIds.clear();
      switchingSession = false;
      deferredCatalogRefresh = false;
      inflightCreateSession = null;
      setCreatingSession(false);
      activePanelInstances.clear();
      clearAllToastTimers();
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
      clearUiSurfaces(false);
      clearPendingInteractiveCallbacks(false);
    },
    reconnect: () => rpc.reconnect(),
    probeOrReconnect: () => rpc.probeOrReconnect(),
    setNetworkAvailable: (ok: boolean) => rpc.setNetworkAvailable(ok),
    refreshSessions,
    refreshArchivedSessions,
    loadMoreArchivedSessions,
    refreshSubagents,
    refreshWebAssets,
    refreshHostPanels,
    refreshSessionPanels,
    refreshPanels,
    openPanel,
    callPanelMethod,
    closePanel,
    openPanelInSlot,
    closePanelSlot,
    listWorkspaceFiles,
    loadMoreSessions,
    createSession,
    switchSession,
    forkSession,
    renameSession,
    deleteSession,
    archiveSession,
    unarchiveSession,
    getComposerDraft,
    saveComposerDraft,
    sendPrompt,
    invalidatePromptRetry,
    cancelTurn,
    deleteQueuedInput,
    updateQueuedInput,
    canEditQueuedItem,
    selectModel,
    selectEffort,
    selectPermissionPreset,
    answerApproval,
    invalidateUi,
    reclaimUiResponder: async () => {
      const sid = activeSession()?.session_id;
      if (sid && connectionState() === "connected") {
        await attachSessionUi(sid);
      }
    },
    setViewportAndInvalidate,
    fetchSelectPreview,
    closeOverlay,
    getKeymap,
    callKeymap,
    requestMarkdownPresentation,
    applyShellSnapshot,
    syncDraftText,
    listPlugins,
    checkPluginUpdates,
    installPlugin,
    updatePlugin,
    uninstallPlugin,
    listMcpServers,
    listMcpTools,
    listMcpResources,
    readMcpResource,
    listMcpPrompts,
    getMcpPrompt,
    connectMcpServer,
    reconnectMcpServer,
    describeConfig,
    getOptions,
    setOptions,
    getSubagent,
    fetchSubagentDetail,
    steerSubagent,
    cancelSubagent,
  };
}

export type MareStore = ReturnType<typeof createMareStore>;
