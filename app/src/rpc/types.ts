// Mare RPC Protocol 3.2 wire types (snake_case).
// Core wire contracts are derived directly from `./generated` (`mare rpc schema` -> `app/src/rpc/schema.json`).

import type {
  AgentEventEnvelope as GeneratedAgentEventEnvelope,
  ClientCapabilities,
  InitializeParams,
  PanelServiceRequirement,
  PanelView as GeneratedPanelView,
  RequestId,
  RpcError as GeneratedRpcError,
  SchemaInitializeResult,
  SessionSummary,
  SnapshotNotification as GeneratedSnapshotNotification,
  SubagentWaitResult as GeneratedSubagentWaitResult,
  WebProvenanceInfo,
} from "./generated";

export {
  GENERATED_PROTOCOL_VERSION,
  type ApprovalDecision,
  type ApprovalOrigin,
  type ApprovalRequestParams,
  type ApprovalRequestResult,
  type ClientCapabilities,
  type CommandInfo,
  type ConfigDescribeResult,
  type ContentHashStatus,
  type FsListEntry,
  type InitializeParams,
  type KeymapActionInfo,
  type KeymapBindingInfo,
  type KeymapSnapshot,
  type MarkdownPresentationSnapshot,
  type MarkdownPresenterInfo,
  type McpElicitationParams,
  type McpListServersResult,
  type McpServerStatus,
  type McpToolInfo,
  type ModelInfo,
  type ModelParameterOption,
  type OptionDescriptor,
  type OptionSource,
  type PanelScope,
  type PanelServiceRequirement,
  type PanelSnapshot,
  type PermissionPresetEntry,
  type PermissionProfile,
  type PermissionStateSnapshot,
  type PluginDiagnostic,
  type PluginDirEntry,
  type PluginPackageManifest,
  type PluginPackageProvides,
  type PluginPackageStatus,
  type PluginsActionResult,
  type PluginsListResult,
  type PluginUpdateCheck,
  type ProvenanceStatus,
  type RateLimitWindow,
  type RequestId,
  type RpcCallbacks,
  type RpcMethods,
  type RpcNotifications,
  type ServiceCatalogEntry,
  type ServiceMethodDescriptor,
  type ServicesListResult,
  type SessionCloseParams,
  type SessionCloseResult,
  type SessionSummary,
  type StatusSnapshot,
  type SubagentSummary,
  type UiAttachResult,
  type UiCloseOverlayParams,
  type UiCloseOverlayResult,
  type UiComponentUpdateParams,
  type UiConfirmParams,
  type UiEditorAttachment,
  type UiEditorConfigParams,
  type UiEditorHintParams,
  type UiEditorParams,
  type UiEditorStateParams,
  type UiInputParams,
  type UiNotifyParams,
  type UiOverlayParams,
  type UiQuestionAnswer,
  type UiQuestionItem,
  type UiQuestionOption,
  type UiQuestionsParams,
  type UiQuestionsResult,
  type UiResponderChangedParams,
  type UiSelectCloseParams,
  type UiSelectItem,
  type UiSelectKey,
  type UiSelectParams,
  type UiSelectResult,
  type UiSelectTab,
  type UiSelectUpdateParams,
  type UiSetEditorParams,
  type UiShellSnapshot,
  type UiStatusParams,
  type UiViewport,
  type UiWidgetParams,
  type UiWorkingSnapshot,
  type UsageSnapshot,
  type UsageTotals,
  type WebAssetInfo,
  type WebProvenanceInfo,
} from "./generated";

export interface RpcErrorData {
  code?: string;
  data?: unknown;
}

export type RpcError = Omit<GeneratedRpcError, "data"> & {
  data?: RpcErrorData;
};

export interface JsonRpcEnvelope {
  jsonrpc: "2.0";
  id?: RequestId | null;
  method?: string | null;
  params?: unknown;
  result?: unknown;
  error?: RpcError;
}

export type LiveSession = SessionSummary & {
  session_epoch: string;
};

export type ServerInfo = NonNullable<SchemaInitializeResult["server"]>;

export type InitializeResult = Omit<SchemaInitializeResult, "session" | "capabilities"> & {
  capabilities: {
    methods: string[];
    callbacks: Required<ClientCapabilities>;
  };
  session?: LiveSession | null;
};

export type { InitializeParams as RpcInitializeParams };

export type SubagentWaitResult = Omit<GeneratedSubagentWaitResult, "messages"> & {
  messages?: WireMessage[];
};

export interface ContentBlock {
  type: string;
  text?: string;
  reasoning?: string;
  id?: string;
  call_id?: string;
  name?: string;
  arguments?: Record<string, unknown>;
  hosted?: boolean;
  result?: unknown;
  mime?: string;
  data?: string;
  path?: string;
  bytes?: number;
  truncated?: boolean;
  citations?: Array<{ url?: string; title?: string; start_index?: number; end_index?: number }>;
  [key: string]: unknown;
}

export interface WireMessage {
  role: "user" | "assistant" | "tool_result" | string;
  content: ContentBlock[];
  usage?: import("./generated").UsageTotals;
  stop_reason?: string;
  error_kind?: string;
  error_code?: string;
  error?: string;
  tool_call_id?: string;
  call_id?: string;
  tool_name?: string;
  is_error?: boolean;
  details?: Record<string, unknown>;
  provider_id?: string;
  model_id?: string;
  timestamp?: number;
  compaction?: unknown;
  notification?: unknown;
  turn_aborted?: unknown;
  context_disclosure?: unknown;
}

export interface SessionItem {
  item_id: string;
  entry_id?: string;
  parent_entry_id?: string;
  result_entry_id?: string;
  type: "user_message" | "assistant_message" | "tool_call" | "custom" | "compaction" | string;
  tool_call_id?: string;
  call_id?: string;
  name?: string;
  arguments?: Record<string, unknown>;
  status?: string;
  result_status?: string;
  execution_status?: string;
  message?: WireMessage;
  title?: string;
  snippet?: string;
  summary?: string;
  surface?: string;
  updated_at_ms?: number;
  [key: string]: unknown;
}

export interface QueuedInput {
  input_id?: string;
  id?: string;
  client_id?: string;
  lane: "steer" | "follow_up";
  text: string;
  images?: Array<{ data?: string; mime: string; path?: string; size?: number }>;
  content?: ContentBlock[];
  input_context?: unknown;
  attachmentsKnown?: boolean;
}

export interface BaselineActiveBlock {
  kind: "text" | "reasoning" | "thinking" | "tool_call" | "tool_output" | string;
  offset?: number;
  byte_offset?: number;
  text?: string;
  id?: string;
  call_id?: string;
  tool_call_id?: string;
  name?: string;
}

export interface BaselineActiveItem {
  item_id: string;
  item: SessionItem;
  content: BaselineActiveBlock[];
}

export interface SnapshotNotification extends Omit<GeneratedSnapshotNotification, "retained" | "parts"> {
  retained: {
    state?: string;
    leaf_entry_id?: string | null;
    queue?: { steer?: QueuedInput[]; follow_up?: QueuedInput[] };
    active_turn?: { turn_id?: string } | null;
    active_items?: BaselineActiveItem[];
    events?: Record<string, unknown>;
    pending_approvals?: unknown[];
    pending_interactions?: unknown[];
    [key: string]: unknown;
  };
  parts: string[];
}

export type KnownAgentEventEnvelope = GeneratedAgentEventEnvelope;

export interface AgentEventEnvelope {
  type: string;
  session_id?: string | null;
  session_epoch?: string | null;
  seq: number;
  turn_id?: string | null;
  ignorable?: boolean | null;
  data: Record<string, unknown>;
}

export interface McpResourceInfo {
  server?: string;
  uri?: string;
  uriTemplate?: string;
  name?: string;
  title?: string;
  description?: string;
  mimeType?: string;
}

export interface McpPromptInfo {
  server?: string;
  name?: string;
  title?: string;
  description?: string;
  arguments?: Array<{ name?: string; title?: string; description?: string; required?: boolean }>;
}

export type PanelSlot = "main" | "inspector" | string;

export type PanelTarget =
  | { scope: "host" }
  | { scope: "session"; session_id: string; expected_epoch: string };

export type PanelUnavailableCode =
  | "service_missing"
  | "method_unavailable"
  | "capability_missing"
  | "remote_admin_required"
  | "permission_denied"
  | "assets_missing"
  | "integrity_failed"
  | "reloading"
  | string;

export interface PanelUnavailableReason {
  code: PanelUnavailableCode;
  message?: string;
  service?: string;
  method?: string;
  capability?: string;
}

export type PanelView = Omit<
  GeneratedPanelView,
  "entry" | "entry_url" | "requires_services" | "requires_remote_admin" | "order" | "unavailable_reason"
> & {
  entry?: string;
  entry_url?: string;
  requires_services?: PanelServiceRequirement[];
  requires_remote_admin?: boolean;
  order?: number;
  unavailable_reason?: string | PanelUnavailableReason;
  provenance?: WebProvenanceInfo;
};

export interface OpenPanelResult {
  instance_id: string;
  mount_generation: string;
  entry_url: string;
  dist_digest?: string;
  methods: string[];
}

export interface WebCatalogChangedEvent {
  revision?: number;
  session_id?: string;
  reason?: string;
  asset_epoch?: string;
  plugin?: string;
  prefix?: string;
  dist_digest?: string;
}
