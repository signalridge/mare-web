// Mare RPC Protocol 3.0 wire types (snake_case).
// Aligned with `mare rpc schema` and `crates/mare-plugin/preset/types/mare/services/`.

export type RequestId = number | string;

export interface RpcErrorData {
  code?: string;
  data?: unknown;
}

export interface RpcError {
  code: number;
  message: string;
  data?: RpcErrorData;
}

export interface JsonRpcEnvelope {
  jsonrpc: "2.0";
  id?: RequestId | null;
  method?: string | null;
  params?: unknown;
  result?: unknown;
  error?: RpcError;
}

export interface ClientCapabilities {
  callbacks?: boolean;
  ui?: boolean;
  approvals?: boolean;
  elicitation?: boolean;
}

export interface InitializeParams {
  protocol_version: string;
  client?: { name: string; version?: string } | null;
  capabilities?: ClientCapabilities;
  callback_timeout_ms?: number | null;
  approval_timeout_ms?: number | null;
}

export interface SessionSummary {
  session_id: string;
  session_epoch?: string;
  name?: string;
  name_revision?: number;
  cwd: string;
  path?: string;
  parent_session_id?: string;
  source_leaf_entry_id?: string;
  leaf_entry_id?: string;
  loaded: boolean;
  status?: "idle" | "busy";
  ephemeral?: boolean;
  archived?: boolean;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface LiveSession extends SessionSummary {
  session_epoch: string;
}

export interface InitializeResult {
  protocol_version: string;
  server: { name: string; version: string };
  capabilities: {
    methods: string[];
    callbacks: Required<ClientCapabilities>;
  };
  session?: LiveSession | null;
}

export interface ContentBlock {
  type: string;
  text?: string;
  reasoning?: string;
  id?: string;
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
  usage?: UsageTotals;
  stop_reason?: string;
  error_kind?: string;
  error_code?: string;
  error?: string;
  tool_call_id?: string;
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
  input_id: string;
  lane: "steer" | "follow_up";
  text: string;
  images?: Array<{ data?: string; mime: string; path?: string; size?: number }>;
  content?: ContentBlock[];
}

export interface BaselineActiveBlock {
  kind: "text" | "reasoning" | "tool_call" | "tool_output" | string;
  offset: number;
  text?: string;
  id?: string;
  name?: string;
}

export interface BaselineActiveItem {
  item_id: string;
  item: SessionItem;
  content: BaselineActiveBlock[];
}

export interface SnapshotNotification {
  session_id?: string | null;
  session_epoch: string;
  seq: number;
  baseline_id?: string | null;
  retained: {
    state?: string;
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

export interface AgentEventEnvelope {
  type: string;
  session_id?: string | null;
  session_epoch?: string | null;
  seq: number;
  turn_id?: string | null;
  ignorable?: boolean | null;
  data: Record<string, unknown>;
}

export interface ModelParameterOption {
  value: unknown;
  name?: string;
  tooltip?: string;
}

export interface ModelInfo {
  ref: string;
  provider: string;
  model_id: string;
  name?: string;
  available: boolean;
  ready: boolean;
  ready_reason?: string;
  unavailable_reason?: string;
  reasoning: boolean;
  efforts: string[];
  default_effort?: string;
  context_window?: number;
  max_output?: number;
  images: boolean;
  edit_tool?: "apply_patch" | "replace";
  cost?: { input?: number; output?: number; cache_read?: number; cache_write?: number };
  route?: string;
  wire_route?: string;
  route_error?: string;
  defer_loading: boolean;
  parameters: Array<{
    parameter_id: string;
    name?: string;
    default?: unknown;
    values: unknown[];
    options: ModelParameterOption[];
  }>;
}

export interface UsageTotals {
  input?: number;
  output?: number;
  cache_read?: number;
  cache_write?: number;
  cache_write_1h?: number;
  reasoning?: number;
  cost?: number;
  cost_unknown?: boolean;
  requests?: number;
  side_requests?: number;
  subscription_requests?: number;
  last_cache_read?: number;
  last_context?: number;
}

export interface RateLimitWindow {
  used_percent: number;
  window_minutes?: number;
  reset_at_ms?: number;
}

export interface UsageSnapshot {
  context_tokens: number;
  totals: UsageTotals;
  rate_limits: Record<
    string,
    {
      credits?: string;
      limit_name?: string;
      primary?: RateLimitWindow;
      secondary?: RateLimitWindow;
      reached?: string;
      received_at_ms: number;
    }
  >;
}

export interface CommandInfo {
  name: string;
  alias_of?: string;
  args?: string;
  auto_execute?: boolean;
  availability?: string | string[];
  description?: string;
  local_only?: boolean;
}

export interface StatusSnapshot {
  state: "idle" | "working" | "blocked" | string;
  message: string;
  cwd: string;
  pid?: number;
  seq: number;
  model?: string;
  session?: {
    session_id?: string;
    path?: string;
    resume?: string[];
  };
}

export type ApprovalDecision = "allow" | "allow_session" | "allow_amend" | "deny" | "abort";

export interface PermissionProfile {
  read?: string[] | null;
  write?: string[] | null;
  network?: boolean | string[] | null;
}

export interface ApprovalRequestParams {
  kind: "tool" | "network" | string;
  approval_id?: string | null;
  tool_call_id?: string | null;
  tool?: string | null;
  arguments?: unknown;
  command?: string | null;
  diff?: string | null;
  host?: string | null;
  cwd: string;
  reason?: string | null;
  side_effect?: "read" | "write" | "external" | string | null;
  unconfined?: boolean;
  proposed_amendment?: unknown;
  requested_permissions?: PermissionProfile | null;
  scope?: "turn" | "session" | null;
}

export interface ApprovalRequestResult {
  decision: ApprovalDecision;
  permissions?: PermissionProfile | null;
  scope?: "turn" | "session" | null;
  amendment?: unknown;
  reason?: string | null;
}

export interface UiConfirmParams {
  session_id?: string | null;
  prompt: string;
  default?: boolean | null;
}

export interface UiInputParams {
  session_id?: string | null;
  title?: string;
  placeholder?: string;
  default?: string | null;
  secret?: boolean;
}

export interface UiEditorParams {
  session_id?: string | null;
  title?: string;
  prefill?: string;
}

export interface UiSelectItem {
  item_id?: string | null;
  label: string;
  detail?: string | null;
  header?: string | null;
  preview?: unknown;
  disabled?: boolean | null;
  checked?: boolean;
}

export interface UiSelectParams {
  session_id?: string | null;
  select_id?: string | null;
  title?: string;
  title_right?: unknown;
  body?: unknown[];
  items: UiSelectItem[];
  selected?: number;
  multi?: boolean;
  accept_label?: string | null;
  allow_search?: boolean | null;
  filter?: string | null;
  tabs?: Array<{ label: string }>;
  tab?: number;
  kind?: "list" | "confirm" | string | null;
}

export interface UiWidgetParams {
  session_id?: string | null;
  widget_id: string;
  slot: "above-editor" | "below-editor" | string;
  order?: number;
  node?: unknown;
}

export interface UiStatusParams {
  session_id?: string | null;
  status_id: string;
  align: "left" | "right" | string;
  order?: number;
  keep?: boolean;
  node?: unknown;
}

export interface UiOverlayParams {
  session_id?: string | null;
  title: string;
  node?: unknown;
  open: boolean;
  context?: string | null;
}

export interface UiComponentUpdateParams {
  session_id: string;
  component: string;
  payload?: unknown;
}

export interface UiShellSnapshot {
  widgets?: UiWidgetParams[];
  statuses?: UiStatusParams[];
  overlays?: UiOverlayParams[];
  working?: { label?: string | null; detail?: string | null; background?: boolean } | null;
  editor_hint?: string | null;
  flags?: Record<string, boolean>;
}

export interface UiViewport {
  width?: number;
  height?: number;
  supports_images?: boolean;
  supports_artifact_images?: boolean;
}

export interface UiAttachResult {
  session_id: string;
  session_epoch: string;
  responder: boolean;
  takeover: string[];
  snapshot: UiShellSnapshot;
}

export interface KeymapActionInfo {
  name: string;
  desc?: string;
  keys?: string[];
  contexts?: string[];
  core?: boolean;
  essential?: boolean;
}

export interface KeymapBindingInfo {
  context?: string;
  key?: string;
  action?: string;
  desc?: string;
}

export interface KeymapSnapshot {
  actions: KeymapActionInfo[];
  bindings: KeymapBindingInfo[];
  contexts?: Array<{ name: string; bindable: boolean; chain: string[]; core: boolean; parents: string[] }>;
}

export interface MarkdownPresenterInfo {
  language: string;
  preview: boolean;
  requires_artifact_images: boolean;
  timeout_ms: number;
}

export interface MarkdownPresentationSnapshot {
  document_id: string;
  source: string;
  revision: number;
  render_seq: number;
  session_id?: string | null;
  session_epoch?: string | null;
  pending: number;
  enhanced: boolean;
  supports_artifact_images?: boolean;
  diagnostic?: string | null;
  node: unknown;
  expanded_node?: unknown;
}

export interface UiQuestionItem {
  id?: string;
  header?: string;
  question: string;
  options?: Array<{ label: string; description?: string }>;
  multi_select?: boolean;
  multiple?: boolean;
  allow_other?: boolean;
  secret?: boolean;
}

export interface UiQuestionsParams {
  session_id?: string | null;
  title?: string | null;
  questions: UiQuestionItem[];
}

export interface McpElicitationParams {
  server: string;
  request_id?: unknown;
  mode?: string | null;
  message?: string;
  requested_schema?: Record<string, unknown>;
  url?: string | null;
  elicitation_id?: string | null;
}

export interface UiNotifyParams {
  session_id?: string | null;
  text: string;
  level?: "info" | "success" | "warning" | "error" | string | null;
}

export interface PermissionPresetEntry {
  name: string;
  label: string;
  desc: string;
  like: "read-only" | "auto" | "full-access" | string;
  level: string;
  current: boolean;
}

export interface PermissionStateSnapshot {
  preset: string;
  label: string;
  partial: boolean;
  level?: string;
  like?: "read-only" | "auto" | "full-access" | string;
  desc?: string;
  rules?: Array<Record<string, unknown>>;
  grants?: PermissionProfile;
  policy_revision?: number;
}
