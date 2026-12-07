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
  source_leaf_id?: string;
  leaf_entry_id?: string;
  leaf_id?: string;
  loaded: boolean;
  status?: "idle" | "busy";
  ephemeral?: boolean;
  archived?: boolean;
  created_at_ms?: number;
  updated_at_ms?: number;
  created_at?: number;
  updated_at?: number;
}

export interface LiveSession extends SessionSummary {
  session_epoch: string;
}

export interface SessionCloseParams {
  session_id: string;
  expected_epoch?: string;
  if_unused?: boolean;
}

export interface SessionCloseResult {
  session_id?: string;
  closed?: boolean;
  reason?: string;
}

export interface ServerInfo {
  name: string;
  version: string;
  commit?: string;
  locked_commit?: string;
  branch?: string;
  dist_digest?: string;
  local?: boolean;
  dirty?: boolean;
}

export interface InitializeResult {
  protocol_version: string;
  server: ServerInfo;
  capabilities: {
    methods: string[];
    callbacks: Required<ClientCapabilities>;
  };
  session?: LiveSession | null;
}

export interface SubagentSummary {
  subagent_id: string;
  parent_session_id?: string;
  run_id?: string;
  seq?: number;
  type?: string;
  name?: string;
  label?: string;
  task?: string;
  status: "running" | "completed" | "failed" | "cancelled" | "interrupted" | string;
  started_at_ms: number;
  ended_at_ms?: number;
  error?: string | { code?: string; message?: string; data?: unknown };
  error_kind?: string;
}

export interface SubagentWaitResult {
  subagent_id: string;
  status: "running" | "completed" | "failed" | "cancelled" | "interrupted" | string;
  timed_out: boolean;
  text?: string;
  messages?: WireMessage[];
  usage?: UsageTotals;
  error?: string | { code?: string; message?: string; data?: unknown };
  error_kind?: string;
  truncated?: boolean;
  stop_reason?: string;
}

export interface FsListEntry {
  file_name: string;
  is_file: boolean;
  is_directory: boolean;
}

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
  usage?: UsageTotals;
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

export interface SnapshotNotification {
  session_id?: string | null;
  session_epoch: string;
  seq: number;
  baseline_id?: string | null;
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
  reset_at?: number;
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
      received_at_ms?: number;
      at?: number;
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

export interface ApprovalOrigin {
  subagent_id?: string | null;
  agent_id?: string | null;
  name?: string | null;
  label?: string | null;
  task?: string | null;
  run_id?: string | null;
  phase?: string | null;
  parent_session_id?: string | null;
  parent_session_epoch?: string | null;
}

export interface ApprovalRequestParams {
  session_id?: string | null;
  turn_id?: string | null;
  kind: "tool" | "network" | string;
  approval_id?: string | null;
  call_id?: string | null;
  tool_call_id?: string | null;
  tool?: string | null;
  arguments?: unknown;
  command?: string | null;
  command_argv?: string[] | null;
  diff?: string | null;
  host?: string | null;
  cwd: string;
  reason?: string | null;
  side_effect?: "read" | "write" | "external" | string | null;
  unconfined?: boolean;
  proposed_amendment?: unknown;
  requested_permissions?: PermissionProfile | null;
  scope?: "turn" | "session" | null;
  origin?: ApprovalOrigin | null;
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
  id?: string | null;
  item_id?: string | null;
  value?: unknown;
  label: string;
  detail?: string | null;
  header?: boolean | string | null;
  preview?: unknown;
  disabled?: boolean | null;
  checked?: boolean;
  lines?: unknown[];
}

export interface UiSelectResult {
  index: number | null;
  selected_indices?: number[];
  item_id?: string | null;
  value?: unknown;
  tab?: number;
  key?: string;
  filter?: string;
  reason?: string;
}

export interface UiSelectTab {
  name: string;
  items: UiSelectItem[];
  selected?: number | boolean;
}

export interface UiSelectKey {
  key: string;
  label?: string | null;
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
  tabs?: UiSelectTab[];
  tab?: number;
  kind?: "list" | "confirm" | string | null;
  keys?: UiSelectKey[];
  vim?: boolean | null;
  has_highlight?: boolean | null;
}

export interface UiSelectUpdateParams {
  select_id: string;
  items?: UiSelectItem[];
  tabs?: UiSelectTab[];
}

export interface UiSelectCloseParams {
  select_id: string;
}

export interface UiWidgetParams {
  session_id?: string | null;
  id?: string;
  widget_id?: string;
  slot: "above-editor" | "below-editor" | string;
  order?: number;
  node?: unknown;
}

export interface UiStatusParams {
  session_id?: string | null;
  id?: string;
  status_id?: string;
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
  opening_id?: string | null;
}

export interface UiCloseOverlayParams {
  session_id: string;
  title?: string;
  opening_id?: string;
}

export interface UiCloseOverlayResult {
  session_id: string;
  closed: boolean;
  title?: string | null;
  opening_id?: string | null;
}

export interface UiComponentUpdateParams {
  session_id: string;
  component: string;
  payload?: unknown;
}

export interface UiSetEditorParams {
  session_id?: string | null;
  text: string;
  keep_draft?: boolean;
  prepend?: boolean;
}

export interface UiEditorHintParams {
  session_id?: string | null;
  text: string;
}

export interface UiEditorConfigParams {
  session_id?: string | null;
  prompt?: string | null;
  placeholder?: string | null;
  busy_placeholder?: string | null;
  border?: string | null;
}

export interface UiEditorAttachment {
  id?: string;
  attachment_id?: string;
  label?: string | null;
  mime_type?: string | null;
  width?: number | null;
  height?: number | null;
}

export interface UiEditorStateParams {
  session_id?: string | null;
  text: string;
  cursor: number;
  shell_mode?: boolean;
  image_markers?: string[];
  attachments?: UiEditorAttachment[];
  external_editor_running?: boolean;
  revision: number;
}

export interface UiWorkingSnapshot {
  label?: string | null;
  detail?: string | null;
  background?: boolean;
}

export interface UiShellSnapshot {
  widgets?: UiWidgetParams[];
  statuses?: UiStatusParams[];
  overlays?: UiOverlayParams[];
  working?: UiWorkingSnapshot | null;
  editor_config?: UiEditorConfigParams | null;
  editor_hint?: string | null;
  editor_state?: UiEditorStateParams | null;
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

export interface UiResponderChangedParams {
  session_id?: string | null;
  responder?: boolean;
  reason?: string | null;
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

export interface UiQuestionOption {
  label: string;
  description?: string | null;
  recommended?: boolean | null;
}

export interface UiQuestionItem {
  id?: string;
  question_id?: string;
  header?: string | null;
  question: string;
  options?: UiQuestionOption[];
  multi_select?: boolean | null;
  multiple?: boolean;
  allow_custom?: boolean | null;
  allow_other?: boolean;
  allow_skip?: boolean | null;
  preview?: unknown;
  secret?: boolean;
}

export interface UiQuestionsParams {
  session_id?: string | null;
  title?: string | null;
  questions: UiQuestionItem[];
}

export interface UiQuestionAnswer {
  selected: string[];
  custom?: string;
  skipped?: boolean;
}

export interface UiQuestionsResult {
  answers: Record<string, UiQuestionAnswer>;
  dismissed?: boolean;
  reason?: "cancelled" | "interrupted" | string;
  note?: string;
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
  id?: string | null;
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

export interface PluginPackageProvides {
  tools?: string[];
  commands?: string[];
  hooks?: string[];
  skills?: string[];
  prompts?: string[];
  themes?: string[];
  services?: string[];
  flags?: string[];
  mcp?: string[];
}

export interface PluginPackageManifest {
  name?: string;
  description?: string;
  version?: string;
  requires?: string;
  provides?: PluginPackageProvides;
  category?: string;
  plugins?: string[];
}

export interface PluginPackageStatus {
  name: string;
  scope: "user" | "project" | "init.lua" | string;
  display: string;
  url: string;
  dir: string;
  local: boolean;
  installed: boolean;
  disabled: boolean;
  commit?: string;
  locked?: string;
  dirty: boolean;
  problem?: string;
  constraint?: string;
  branch?: string;
  manifest?: PluginPackageManifest;
}

export interface PluginDirEntry {
  name: string;
  dir: string;
}

export interface PluginDiagnostic {
  plugin: string;
  path: string;
  constraint?: string;
  message: string;
}

export interface PluginsListResult {
  data: PluginPackageStatus[];
  dirs: PluginDirEntry[];
  diagnostics: PluginDiagnostic[];
}

export interface PluginUpdateCheck {
  name: string;
  status: "up_to_date" | "outdated" | "pinned" | "local" | "unreachable" | string;
  behind_count: number;
  commits: string[];
  breaking: boolean;
  current_commit?: string;
  target_commit?: string;
  auto_update?: boolean;
  error?: string;
}

export interface PluginsActionResult {
  log: string[];
  reload?: {
    added: string[];
    removed: string[];
    replaced: string[];
    reloaded: string[];
    notices: string[];
  };
}

export interface McpServerStatus {
  name: string;
  state: string;
  source?: string;
  tier?: string;
  transport?: string;
  target?: string;
  tools: number;
  error?: string;
  missing?: string[];
}

export interface McpListServersResult {
  data: McpServerStatus[];
  errors: string[];
}

export interface McpToolInfo {
  server: string;
  name?: string;
  registered_name?: string;
  description?: string;
  tier?: string;
  schema_error?: string;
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

export interface OptionSource {
  layer: string;
  where?: string;
}

export interface OptionDescriptor {
  effective: unknown;
  default?: unknown;
  source?: OptionSource;
  description?: string;
  type?: string;
  sensitive?: boolean;
  redacted?: boolean;
}

export interface ConfigDescribeResult {
  options: Record<string, OptionDescriptor>;
  warnings?: string[];
}

export type ContentHashStatus = "matched" | "mismatch" | "skipped" | "absent";
export type ProvenanceStatus =
  | "release_verified"
  | "commit_pin"
  | "local_dev"
  | "unverified"
  | "mismatch";

export interface WebProvenanceInfo {
  status: ProvenanceStatus;
  commit?: string;
  locked_commit?: string;
  branch?: string;
  local?: boolean;
  dirty?: boolean;
  source_commit?: string;
  release_tag?: string;
}

export interface WebAssetInfo {
  asset_id: string;
  asset_epoch?: string;
  prefix: string;
  dir?: string;
  plugin?: string;
  index?: string;
  fallback?: string;
  dist_digest?: string;
  content_hash?: string;
  content_hash_status?: ContentHashStatus;
  commit?: string;
  locked_commit?: string;
  branch?: string;
  local?: boolean;
  dirty?: boolean;
  source_commit?: string;
  release_tag?: string;
  provenance_status?: ProvenanceStatus;
  assets_missing?: boolean;
}

export type PanelSlot = "main" | "inspector" | string;
export type PanelScope = "session" | "host";

export type PanelTarget =
  | { scope: "host" }
  | { scope: "session"; session_id: string; expected_epoch: string };

export interface PanelServiceRequirement {
  service: string;
  methods?: string[];
  optional_methods?: string[];
  capabilities?: string[];
}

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

export interface PanelView {
  plugin: string;
  panel_id: string;
  title: string;
  icon?: string;
  slot: PanelSlot;
  entry?: string;
  entry_url?: string;
  scope: PanelScope;
  requires_services?: PanelServiceRequirement[];
  requires_remote_admin?: boolean;
  order?: number;
  asset_epoch?: string;
  mount_generation?: string;
  asset_id?: string;
  dist_digest?: string;
  provenance?: WebProvenanceInfo;
  methods?: string[];
  ready: boolean;
  unavailable_reason?: string | PanelUnavailableReason;
  provenance_status?: ProvenanceStatus;
  release_tag?: string;
  source_commit?: string;
  commit?: string;
  locked_commit?: string;
  branch?: string;
  local?: boolean;
  dirty?: boolean;
  content_hash?: string;
  content_hash_status?: ContentHashStatus;
  assets_missing?: boolean;
}

export interface PanelSnapshot {
  data: PanelView[];
}

export interface OpenPanelParams {
  target: PanelTarget;
  key: { plugin: string; panel_id: string };
  mount_generation: string;
}

export interface OpenPanelResult {
  instance_id: string;
  mount_generation: string;
  entry_url: string;
  dist_digest?: string;
  methods: string[];
}

export interface CallPanelParams {
  instance_id: string;
  method: string;
  params?: unknown;
}

export interface ClosePanelParams {
  instance_id: string;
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

export interface ServiceMethodDescriptor {
  doc?: string;
  expose?: string;
  access?: string;
  scope?: "host" | "workspace" | "session" | string;
  parameters?: {
    properties?: Record<string, unknown>;
    required?: string[];
  };
}

export interface ServiceCatalogEntry {
  name: string;
  doc?: string;
  methods?: Record<string, ServiceMethodDescriptor>;
}

export interface ServicesListResult {
  data: ServiceCatalogEntry[];
}
