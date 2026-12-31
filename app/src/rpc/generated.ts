// AUTO-GENERATED from app/src/rpc/schema.json (`mare rpc schema`).
// Do NOT edit manually — run `bun run gen:rpc-types` after updating schema.json.

export const GENERATED_PROTOCOL_VERSION = "3.3" as const;

export type RequestId = number | string;

export type RpcError = {
  code: number;
  message: string;
  data?: unknown;
};

export type ClientCapabilities = {
  callbacks?: boolean;
  ui?: boolean;
  approvals?: boolean;
  elicitation?: boolean;
};

export type InitializeParams = {
  protocol_version: string;
  client?: {
    name: string;
    version?: string | null;
  } | null;
  capabilities?: {
    callbacks?: boolean;
    ui?: boolean;
    approvals?: boolean;
    elicitation?: boolean;
  };
  callback_timeout_ms?: number | null;
  approval_timeout_ms?: number | null;
};

export type ServerInfo = {
  name: string;
  version: string;
  commit?: string | null;
  locked_commit?: string | null;
  branch?: string | null;
  local?: boolean | null;
  dirty?: boolean | null;
  dist_digest?: string | null;
};

export type SchemaInitializeResult = {
  protocol_version: string;
  server: {
    name: string;
    version: string;
    commit?: string | null;
    locked_commit?: string | null;
    branch?: string | null;
    local?: boolean | null;
    dirty?: boolean | null;
    dist_digest?: string | null;
  };
  capabilities: {
    methods: Array<string>;
    callbacks: {
      callbacks?: boolean;
      ui?: boolean;
      approvals?: boolean;
      elicitation?: boolean;
    };
  };
  session?: unknown;
};

export type SessionSummary = {
  archived?: boolean;
  created_at_ms: number;
  cwd: string;
  ephemeral?: boolean;
  leaf_entry_id?: string;
  loaded: boolean;
  name?: string;
  name_revision?: number;
  parent_session_id?: string;
  path?: string;
  session_epoch?: string;
  session_id: string;
  source_leaf_entry_id?: string;
  status?: "idle" | "busy";
  updated_at_ms: number;
};

export type SessionCloseParams = {
  expected_epoch?: string;
  if_unused?: boolean;
  session_id: string;
};

export type SessionCloseResult = {
  closed?: boolean;
  reason?: "in_use";
};

export type SubagentSummary = {
  ended_at_ms?: number;
  error?: {
    code: string;
    data?: unknown;
    message: string;
  };
  error_kind?: string;
  label?: string;
  name?: string;
  parent_session_id?: string;
  run_id?: string;
  seq?: number;
  started_at_ms: number;
  status: "running" | "completed" | "failed" | "cancelled" | "interrupted";
  subagent_id: string;
  task?: string;
  type?: string;
};

export type SubagentWaitResult = {
  error?: {
    code: string;
    data?: unknown;
    message: string;
  };
  error_kind?: string;
  final_status?: Record<string, unknown>;
  messages?: Array<Record<string, unknown>>;
  status: "running" | "completed" | "failed" | "cancelled" | "interrupted";
  stop_reason?: string;
  subagent_id: string;
  text?: string;
  timed_out: boolean;
  truncated?: boolean;
  usage?: Record<string, unknown>;
};

export type FsListEntry = {
  file_name: string;
  is_directory: boolean;
  is_file: boolean;
};

export type ModelParameterOption = {
  cost?: number | Record<string, unknown>;
  name?: string;
  tooltip?: string;
  value: unknown;
};

export type ModelInfo = {
  available: boolean;
  context_window?: number;
  context_window_measured?: boolean;
  cost?: {
    cache_read?: number;
    cache_write?: number;
    input?: number;
    output?: number;
  };
  default_effort?: string;
  edit_tool?: "apply_patch" | "replace";
  efforts: Array<string>;
  images: boolean;
  input?: Array<string>;
  max_output?: number;
  model_id: string;
  name?: string;
  parameters: Array<{
    cycleable?: boolean;
    default?: unknown;
    name?: string;
    options: Array<{
      cost?: number | Record<string, unknown>;
      name?: string;
      tooltip?: string;
      value: unknown;
    }>;
    parameter_id: string;
    statusline?: unknown;
    tooltip?: string;
    type?: string;
    values: unknown[];
    visible?: unknown;
  }>;
  provider: string;
  ready: boolean;
  ready_reason?: string;
  reasoning: boolean;
  ref: string;
  route?: string;
  route_error?: string;
  tool_update?: "addition_only";
  unavailable_reason?: string;
  wire_route?: string;
};

export type UsageTotals = {
  cache_read: number;
  cache_write: number;
  cache_write_1h?: number;
  cost: number;
  cost_unknown?: boolean;
  descendants?: {
    cache_read: number;
    cache_write: number;
    cache_write_1h?: number;
    cost: number;
    cost_unknown: boolean;
    input: number;
    output: number;
    reasoning?: number;
    requests: number;
    runs?: number;
    subscription_requests: number;
  };
  input: number;
  last_cache_read: number;
  last_context: number;
  output: number;
  reasoning?: number;
  requests: number;
  side_requests: number;
  subscription_requests: number;
};

export type RateLimitWindow = {
  reset_at_ms?: number;
  used_percent: number;
  window_minutes?: number;
  [key: string]: unknown;
};

export type UsageSnapshot = {
  context_tokens: number;
  rate_limits: Record<string, {
    credits?: string;
    limit_name?: string;
    primary?: {
      reset_at_ms?: number;
      used_percent: number;
      window_minutes?: number;
      [key: string]: unknown;
    };
    reached?: string;
    received_at_ms: number;
    secondary?: {
      reset_at_ms?: number;
      used_percent: number;
      window_minutes?: number;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  }>;
  totals: {
    cache_read: number;
    cache_write: number;
    cache_write_1h?: number;
    cost: number;
    cost_unknown?: boolean;
    descendants?: {
      cache_read: number;
      cache_write: number;
      cache_write_1h?: number;
      cost: number;
      cost_unknown: boolean;
      input: number;
      output: number;
      reasoning?: number;
      requests: number;
      runs?: number;
      subscription_requests: number;
    };
    input: number;
    last_cache_read: number;
    last_context: number;
    output: number;
    reasoning?: number;
    requests: number;
    side_requests: number;
    subscription_requests: number;
  };
};

export type CommandInfo = {
  alias_of?: string;
  args?: string;
  auto_execute?: boolean;
  availability?: "always" | "idle" | "session" | "main" | "running" | "tui" | Array<"always" | "idle" | "session" | "main" | "running" | "tui">;
  description?: string;
  local_only?: boolean;
  name: string;
};

export type StatusSnapshot = {
  cwd: string;
  last_action?: string;
  message: string;
  model?: string;
  pid: number;
  seq: number;
  session: {
    path?: string;
    resume?: Array<string>;
    session_id?: string;
  };
  state: "idle" | "working" | "blocked";
  tokens?: number;
  tool_count?: number;
};

export type ApprovalDecision = "allow" | "allow_session" | "allow_amend" | "deny" | "abort";

export type PermissionProfile = {
  read?: Array<string> | null;
  write?: Array<string> | null;
  network?: boolean | Array<string> | null;
};

export type ApprovalOrigin = {
  subagent_id?: string | null;
  agent_id?: string | null;
  name?: string | null;
  label?: string | null;
  task?: string | null;
  run_id?: string | null;
  phase?: string | null;
  parent_session_id?: string | null;
  parent_session_epoch?: string | null;
};

export type ApprovalRequestParams = {
  session_id: string;
  turn_id?: string | null;
  kind: string;
  approval_id?: string | null;
  tool_call_id?: string | null;
  tool?: string | null;
  arguments?: unknown;
  command?: string | null;
  command_argv?: Array<string> | null;
  diff?: string | null;
  host?: string | null;
  cwd: string;
  environment?: string | null;
  reason?: string | null;
  side_effect?: string | null;
  unconfined?: boolean;
  proposed_amendment?: unknown;
  session_allowed?: boolean | null;
  requested_permissions?: {
    read?: Array<string> | null;
    write?: Array<string> | null;
    network?: boolean | Array<string> | null;
  } | null;
  scope?: "turn" | "session" | null;
  origin?: {
    subagent_id?: string | null;
    agent_id?: string | null;
    name?: string | null;
    label?: string | null;
    task?: string | null;
    run_id?: string | null;
    phase?: string | null;
    parent_session_id?: string | null;
    parent_session_epoch?: string | null;
  } | null;
};

export type ApprovalRequestResult = {
  decision: "allow" | "allow_session" | "allow_amend" | "deny" | "abort";
  permissions?: {
    read?: Array<string> | null;
    write?: Array<string> | null;
    network?: boolean | Array<string> | null;
  };
  scope?: "turn" | "session";
  amendment?: unknown;
  reason?: string | null;
};

export type McpElicitationParams = {
  session_id: string;
  turn_id?: string | null;
  server: string;
  request_id?: unknown;
  mode?: string | null;
  message?: string;
  requested_schema?: unknown;
  url?: string | null;
  elicitation_id?: string | null;
  _meta?: unknown;
};

export type UiConfirmParams = {
  session_id?: string | null;
  prompt: string;
  default?: boolean | null;
};

export type UiInputParams = {
  session_id?: string | null;
  title?: string;
  placeholder?: string;
  default?: string | null;
  secret?: boolean;
};

export type UiEditorParams = {
  session_id?: string | null;
  title?: string;
  prefill?: string;
};

export type UiSelectItem = {
  item_id?: string | null;
  label: string;
  detail?: string | null;
  preview?: unknown;
  header?: boolean | null;
  disabled?: boolean | null;
  checked?: boolean;
  lines?: unknown[];
};

export type UiSelectTab = {
  name: string;
  items: Array<{
    item_id?: string | null;
    label: string;
    detail?: string | null;
    preview?: unknown;
    header?: boolean | null;
    disabled?: boolean | null;
    checked?: boolean;
    lines?: unknown[];
  }>;
  selected?: number;
};

export type UiSelectKey = {
  key: string;
  label?: string | null;
};

export type UiSelectParams = {
  session_id?: string | null;
  select_id?: string | null;
  title?: string;
  title_right?: unknown;
  body?: unknown[];
  items: Array<{
    item_id?: string | null;
    label: string;
    detail?: string | null;
    preview?: unknown;
    header?: boolean | null;
    disabled?: boolean | null;
    checked?: boolean;
    lines?: unknown[];
  }>;
  selected?: number;
  multi?: boolean;
  accept_label?: string | null;
  allow_search?: boolean | null;
  filter?: string | null;
  tabs?: Array<{
    name: string;
    items: Array<{
      item_id?: string | null;
      label: string;
      detail?: string | null;
      preview?: unknown;
      header?: boolean | null;
      disabled?: boolean | null;
      checked?: boolean;
      lines?: unknown[];
    }>;
    selected?: number;
  }>;
  tab?: number;
  kind?: string | null;
  keys?: Array<{
    key: string;
    label?: string | null;
  }>;
  vim?: boolean | null;
  has_highlight?: boolean | null;
};

export type UiSelectResult = {
  index?: number | null;
  selected_indices?: Array<number> | null;
  tab?: number | null;
  key?: string | null;
  filter?: string | null;
  reason?: string | null;
  item_id?: string | null;
};

export type UiSelectUpdateParams = {
  select_id: string;
  items?: Array<{
    item_id?: string | null;
    label: string;
    detail?: string | null;
    preview?: unknown;
    header?: boolean | null;
    disabled?: boolean | null;
    checked?: boolean;
    lines?: unknown[];
  }>;
  tabs?: Array<{
    name: string;
    items: Array<{
      item_id?: string | null;
      label: string;
      detail?: string | null;
      preview?: unknown;
      header?: boolean | null;
      disabled?: boolean | null;
      checked?: boolean;
      lines?: unknown[];
    }>;
    selected?: number;
  }>;
};

export type UiSelectCloseParams = {
  select_id: string;
};

export type UiWidgetParams = {
  session_id?: string | null;
  widget_id: string;
  slot: string;
  order?: number;
  node?: unknown;
};

export type UiStatusParams = {
  session_id?: string | null;
  status_id: string;
  align: string;
  order?: number;
  keep?: boolean;
  node?: unknown;
};

export type UiOverlayParams = {
  session_id?: string | null;
  title: string;
  node?: unknown;
  open: boolean;
  context?: string | null;
  opening_id?: string | null;
};

export type UiCloseOverlayParams = {
  session_id: string;
  title?: string | null;
  opening_id?: string | null;
};

export type UiCloseOverlayResult = {
  session_id: string;
  closed: boolean;
  title?: string | null;
  opening_id?: string | null;
};

export type UiComponentUpdateParams = {
  session_id: string;
  component: string;
  payload?: unknown;
};

export type UiSetEditorParams = {
  session_id?: string | null;
  text: string;
  keep_draft?: boolean;
  prepend?: boolean;
};

export type UiEditorHintParams = {
  session_id?: string | null;
  text: string;
};

export type UiEditorConfigParams = {
  session_id?: string | null;
  prompt?: string | null;
  placeholder?: string | null;
  busy_placeholder?: string | null;
  border?: string | null;
  suggestion?: string | null;
};

export type UiEditorAttachment = {
  attachment_id: string;
  label?: string | null;
  mime_type?: string | null;
  width?: number | null;
  height?: number | null;
};

export type UiEditorStateParams = {
  session_id?: string | null;
  text: string;
  cursor: number;
  shell_mode?: boolean;
  image_markers?: Array<string>;
  attachments?: Array<{
    attachment_id: string;
    label?: string | null;
    mime_type?: string | null;
    width?: number | null;
    height?: number | null;
  }>;
  external_editor_running?: boolean;
  revision: number;
};

export type UiWorkingSnapshot = {
  label?: string | null;
  detail?: string | null;
  background?: boolean;
};

export type UiShellSnapshot = {
  widgets?: Array<{
    session_id?: string | null;
    widget_id: string;
    slot: string;
    order?: number;
    node?: unknown;
  }>;
  statuses?: Array<{
    session_id?: string | null;
    status_id: string;
    align: string;
    order?: number;
    keep?: boolean;
    node?: unknown;
  }>;
  working?: {
    label?: string | null;
    detail?: string | null;
    background?: boolean;
  } | null;
  editor_config?: {
    session_id?: string | null;
    prompt?: string | null;
    placeholder?: string | null;
    busy_placeholder?: string | null;
    border?: string | null;
    suggestion?: string | null;
  } | null;
  editor_hint?: string | null;
  editor_state: {
    session_id?: string | null;
    text: string;
    cursor: number;
    shell_mode?: boolean;
    image_markers?: Array<string>;
    attachments?: Array<{
      attachment_id: string;
      label?: string | null;
      mime_type?: string | null;
      width?: number | null;
      height?: number | null;
    }>;
    external_editor_running?: boolean;
    revision: number;
  };
  overlays?: Array<{
    session_id?: string | null;
    title: string;
    node?: unknown;
    open: boolean;
    context?: string | null;
    opening_id?: string | null;
  }>;
  flags?: Record<string, boolean>;
};

export type UiViewport = {
  width?: number | null;
  height?: number | null;
  supports_images?: boolean | null;
  supports_artifact_images?: boolean | null;
};

export type UiAttachResult = {
  session_id: string;
  session_epoch: string;
  responder: boolean;
  takeover: Array<string>;
  snapshot: {
    widgets?: Array<{
      session_id?: string | null;
      widget_id: string;
      slot: string;
      order?: number;
      node?: unknown;
    }>;
    statuses?: Array<{
      session_id?: string | null;
      status_id: string;
      align: string;
      order?: number;
      keep?: boolean;
      node?: unknown;
    }>;
    working?: {
      label?: string | null;
      detail?: string | null;
      background?: boolean;
    } | null;
    editor_config?: {
      session_id?: string | null;
      prompt?: string | null;
      placeholder?: string | null;
      busy_placeholder?: string | null;
      border?: string | null;
      suggestion?: string | null;
    } | null;
    editor_hint?: string | null;
    editor_state: {
      session_id?: string | null;
      text: string;
      cursor: number;
      shell_mode?: boolean;
      image_markers?: Array<string>;
      attachments?: Array<{
        attachment_id: string;
        label?: string | null;
        mime_type?: string | null;
        width?: number | null;
        height?: number | null;
      }>;
      external_editor_running?: boolean;
      revision: number;
    };
    overlays?: Array<{
      session_id?: string | null;
      title: string;
      node?: unknown;
      open: boolean;
      context?: string | null;
      opening_id?: string | null;
    }>;
    flags?: Record<string, boolean>;
  };
};

export type UiResponderChangedParams = {
  session_id: string;
  responder: boolean;
};

export type UiNotifyParams = {
  session_id?: string | null;
  text: string;
  level?: string | null;
  id?: string | null;
};

export type KeymapActionInfo = {
  contexts?: Array<string>;
  core?: boolean;
  desc?: string;
  essential?: boolean;
  keys?: Array<string>;
  name: string;
};

export type KeymapBindingInfo = {
  action: string | boolean;
  active: boolean;
  context: string;
  declines: boolean;
  desc?: string;
  key: string;
  key_label: string;
  rank: string;
  unbound: boolean;
  when: Array<string>;
};

export type KeymapSnapshot = {
  actions: Array<{
    contexts?: Array<string>;
    core?: boolean;
    desc?: string;
    essential?: boolean;
    keys?: Array<string>;
    name: string;
  }>;
  bindings: Array<{
    action: string | boolean;
    active: boolean;
    context: string;
    declines: boolean;
    desc?: string;
    key: string;
    key_label: string;
    rank: string;
    unbound: boolean;
    when: Array<string>;
  }>;
  conflicts: {
    missing_essential: Array<{
      action: string;
      context: string;
    }>;
    unbound_essential: Array<{
      action: string;
      context: string;
    }>;
  };
  contexts: Array<{
    bindable: boolean;
    chain: Array<string>;
    core: boolean;
    name: string;
    parents: Array<string>;
  }>;
};

export type MarkdownPresenterInfo = {
  language: string;
  preview: boolean;
  requires_artifact_images: boolean;
  timeout_ms: number;
};

export type MarkdownPresentationSnapshot = {
  diagnostic?: string;
  document_id: string;
  enhanced: boolean;
  expanded_node: Record<string, unknown>;
  node: Record<string, unknown>;
  pending: number;
  render_seq: number;
  revision: number;
  session_epoch?: string;
  session_id?: string;
  source: string;
  supports_artifact_images: boolean;
};

export type UiQuestionOption = {
  label: string;
  description?: string | null;
  recommended?: boolean | null;
};

export type UiQuestionItem = {
  question_id: string;
  header?: string | null;
  question: string;
  options: Array<{
    label: string;
    description?: string | null;
    recommended?: boolean | null;
  }>;
  multi_select?: boolean | null;
  allow_custom?: boolean | null;
  allow_skip?: boolean | null;
  preview?: unknown;
};

export type UiQuestionsParams = {
  session_id?: string | null;
  title?: string | null;
  questions: Array<{
    question_id: string;
    header?: string | null;
    question: string;
    options: Array<{
      label: string;
      description?: string | null;
      recommended?: boolean | null;
    }>;
    multi_select?: boolean | null;
    allow_custom?: boolean | null;
    allow_skip?: boolean | null;
    preview?: unknown;
  }>;
};

export type UiQuestionAnswer = {
  selected?: Array<string>;
  custom?: string | null;
  skipped?: boolean | null;
};

export type UiQuestionsResult = {
  answers?: Record<string, {
    selected?: Array<string>;
    custom?: string | null;
    skipped?: boolean | null;
  }>;
  dismissed?: boolean | null;
  reason?: string | null;
  note?: string | null;
};

export type PermissionPresetEntry = {
  above_trust: boolean;
  current: boolean;
  desc: string;
  label: string;
  level: string;
  like: "read-only" | "auto" | "full-access";
  name: string;
};

export type PermissionStateSnapshot = {
  desc?: string;
  grants?: {
    network?: boolean | Array<string>;
    read?: Array<string>;
    write?: Array<string>;
    [key: string]: unknown;
  };
  label: string;
  level?: string;
  like?: "read-only" | "auto" | "full-access";
  partial: boolean;
  policy_revision: number;
  preset: string;
  rules?: Array<Record<string, unknown>>;
};

export type PluginPackageProvides = {
  commands: Array<string>;
  flags: Array<string>;
  hooks: Array<string>;
  mcp: Array<string>;
  prompts: Array<string>;
  services: Array<string>;
  skills: Array<string>;
  themes: Array<string>;
  tools: Array<string>;
};

export type PluginPackageManifest = {
  category?: string;
  conflicts: Array<string>;
  dependencies: Array<string>;
  deps: {
    optional: Array<string>;
    required: Array<string>;
  };
  description?: string;
  homepage?: string;
  keywords: Array<string>;
  license?: string;
  name?: string;
  news: string;
  platforms: Array<"linux" | "macos" | "windows">;
  plugins: Array<string>;
  prompts: Array<string>;
  provides?: {
    commands: Array<string>;
    flags: Array<string>;
    hooks: Array<string>;
    mcp: Array<string>;
    prompts: Array<string>;
    services: Array<string>;
    skills: Array<string>;
    themes: Array<string>;
    tools: Array<string>;
  };
  requires?: string;
  skills: Array<string>;
  themes: Array<string>;
  version?: string;
  web?: {
    build_manifest?: string;
    dir: string;
    fallback?: string;
    index?: string;
    panels?: Array<{
      entry: string;
      icon?: string;
      order?: number;
      panel_id: string;
      requires_services?: Array<{
        capabilities?: Array<string>;
        methods?: Array<string>;
        optional_methods?: Array<string>;
        service: string;
      }>;
      scope?: "session" | "host";
      slot: string;
      title: string;
    }>;
    prefix?: string;
  };
};

export type PluginPackageStatus = {
  branch?: string;
  commit?: string;
  constraint?: string;
  dir: string;
  dirty: boolean;
  disabled: boolean;
  display: string;
  installed: boolean;
  local: boolean;
  locked?: string;
  manifest?: {
    category?: string;
    conflicts: Array<string>;
    dependencies: Array<string>;
    deps: {
      optional: Array<string>;
      required: Array<string>;
    };
    description?: string;
    homepage?: string;
    keywords: Array<string>;
    license?: string;
    name?: string;
    news: string;
    platforms: Array<"linux" | "macos" | "windows">;
    plugins: Array<string>;
    prompts: Array<string>;
    provides?: {
      commands: Array<string>;
      flags: Array<string>;
      hooks: Array<string>;
      mcp: Array<string>;
      prompts: Array<string>;
      services: Array<string>;
      skills: Array<string>;
      themes: Array<string>;
      tools: Array<string>;
    };
    requires?: string;
    skills: Array<string>;
    themes: Array<string>;
    version?: string;
    web?: {
      build_manifest?: string;
      dir: string;
      fallback?: string;
      index?: string;
      panels?: Array<{
        entry: string;
        icon?: string;
        order?: number;
        panel_id: string;
        requires_services?: Array<{
          capabilities?: Array<string>;
          methods?: Array<string>;
          optional_methods?: Array<string>;
          service: string;
        }>;
        scope?: "session" | "host";
        slot: string;
        title: string;
      }>;
      prefix?: string;
    };
  };
  name: string;
  problem?: string;
  scope: "user" | "project" | "init.lua";
  url: string;
};

export type PluginDirEntry = {
  dir: string;
  name: string;
};

export type PluginDiagnostic = {
  constraint?: string;
  message: string;
  path: string;
  plugin: string;
};

export type PluginsListResult = {
  data: Array<{
    branch?: string;
    commit?: string;
    constraint?: string;
    dir: string;
    dirty: boolean;
    disabled: boolean;
    display: string;
    installed: boolean;
    local: boolean;
    locked?: string;
    manifest?: {
      category?: string;
      conflicts: Array<string>;
      dependencies: Array<string>;
      deps: {
        optional: Array<string>;
        required: Array<string>;
      };
      description?: string;
      homepage?: string;
      keywords: Array<string>;
      license?: string;
      name?: string;
      news: string;
      platforms: Array<"linux" | "macos" | "windows">;
      plugins: Array<string>;
      prompts: Array<string>;
      provides?: {
        commands: Array<string>;
        flags: Array<string>;
        hooks: Array<string>;
        mcp: Array<string>;
        prompts: Array<string>;
        services: Array<string>;
        skills: Array<string>;
        themes: Array<string>;
        tools: Array<string>;
      };
      requires?: string;
      skills: Array<string>;
      themes: Array<string>;
      version?: string;
      web?: {
        build_manifest?: string;
        dir: string;
        fallback?: string;
        index?: string;
        panels?: Array<{
          entry: string;
          icon?: string;
          order?: number;
          panel_id: string;
          requires_services?: Array<{
            capabilities?: Array<string>;
            methods?: Array<string>;
            optional_methods?: Array<string>;
            service: string;
          }>;
          scope?: "session" | "host";
          slot: string;
          title: string;
        }>;
        prefix?: string;
      };
    };
    name: string;
    problem?: string;
    scope: "user" | "project" | "init.lua";
    url: string;
  }>;
  diagnostics: Array<{
    constraint?: string;
    message: string;
    path: string;
    plugin: string;
  }>;
  dirs: Array<{
    dir: string;
    name: string;
  }>;
};

export type PluginUpdateCheck = {
  auto_update?: boolean;
  behind_count: number;
  breaking: boolean;
  commits: Array<string>;
  current_commit?: string;
  error?: string;
  name: string;
  status: "up_to_date" | "outdated" | "pinned" | "local" | "unreachable";
  target_commit?: string;
};

export type PluginsActionResult = {
  log: Array<string>;
  reload?: {
    added: Array<string>;
    notices: Array<string>;
    reloaded: Array<string>;
    removed: Array<string>;
    replaced: Array<string>;
  };
};

export type McpServerStatus = {
  error?: string;
  missing?: Array<string>;
  name: string;
  package?: string;
  source?: string;
  state: string;
  target?: string;
  tier?: string;
  tools: number;
  transport?: string;
};

export type McpListServersResult = {
  data: Array<{
    error?: string;
    missing?: Array<string>;
    name: string;
    package?: string;
    source?: string;
    state: string;
    target?: string;
    tier?: string;
    tools: number;
    transport?: string;
  }>;
  errors: Array<string>;
};

export type McpToolInfo = {
  description?: string;
  input_schema?: unknown;
  name?: string;
  registered_name?: string;
  schema_error?: string;
  server: string;
  tier?: string;
};

export type OptionSource = {
  layer: string;
  where?: string | null;
};

export type OptionDescriptor = {
  effective?: unknown;
  default?: unknown;
  source?: {
    layer: string;
    where?: string | null;
  } | null;
  description?: string | null;
  type?: string | null;
  choices?: unknown[] | null;
  sensitive?: boolean;
  redacted?: boolean;
};

export type ConfigDescribeResult = {
  options: Record<string, {
    effective?: unknown;
    default?: unknown;
    source?: {
      layer: string;
      where?: string | null;
    } | null;
    description?: string | null;
    type?: string | null;
    choices?: unknown[] | null;
    sensitive?: boolean;
    redacted?: boolean;
  }>;
  warnings?: Array<string>;
};

export type ContentHashStatus = "matched" | "mismatch" | "skipped" | "absent";

export type ProvenanceStatus = "release_verified" | "commit_pin" | "local_dev" | "unverified" | "mismatch";

export type WebAssetInfo = {
  asset_epoch: string;
  asset_id: string;
  branch?: string;
  commit?: string;
  content_hash?: string;
  content_hash_status: "matched" | "mismatch" | "skipped" | "absent";
  dir: string;
  dirty?: boolean;
  dist_digest?: string;
  fallback?: string;
  index?: string;
  local?: boolean;
  locked_commit?: string;
  plugin?: string;
  prefix: string;
  provenance_status: "release_verified" | "commit_pin" | "local_dev" | "unverified" | "mismatch";
  release_tag?: string;
  source_commit?: string;
};

export type WebProvenanceInfo = {
  branch?: string;
  commit?: string;
  dirty?: boolean;
  local?: boolean;
  locked_commit?: string;
  release_tag?: string;
  source_commit?: string;
  status: string;
};

export type PanelServiceRequirement = {
  capabilities?: Array<string>;
  methods?: Array<string>;
  optional_methods?: Array<string>;
  service: string;
};

export type PanelScope = "session" | "host";

export type PanelView = {
  asset_epoch?: string;
  dist_digest?: string;
  entry: string;
  entry_url: string;
  icon?: string;
  methods: Array<string>;
  order: number;
  panel_id: string;
  plugin: string;
  provenance?: {
    branch?: string;
    commit?: string;
    dirty?: boolean;
    local?: boolean;
    locked_commit?: string;
    release_tag?: string;
    source_commit?: string;
    status: string;
  };
  ready: boolean;
  requires_services: Array<{
    capabilities?: Array<string>;
    methods?: Array<string>;
    optional_methods?: Array<string>;
    service: string;
  }>;
  scope: "session" | "host";
  slot: string;
  title: string;
  unavailable_reason?: string;
};

export type PanelSnapshot = {
  data: Array<{
    asset_epoch?: string;
    dist_digest?: string;
    entry: string;
    entry_url: string;
    icon?: string;
    methods: Array<string>;
    order: number;
    panel_id: string;
    plugin: string;
    provenance?: {
      branch?: string;
      commit?: string;
      dirty?: boolean;
      local?: boolean;
      locked_commit?: string;
      release_tag?: string;
      source_commit?: string;
      status: string;
    };
    ready: boolean;
    requires_services: Array<{
      capabilities?: Array<string>;
      methods?: Array<string>;
      optional_methods?: Array<string>;
      service: string;
    }>;
    scope: "session" | "host";
    slot: string;
    title: string;
    unavailable_reason?: string;
  }>;
};

export type ServiceMethodDescriptor = {
  doc: string;
  expose: "both" | "lua";
  access: "primary" | "peer" | "peer_default";
  scope: "host" | "workspace" | "session";
  parameters: unknown;
  order: Array<string>;
  result: unknown;
  registration: boolean;
  optional: boolean;
  unconfined: boolean;
};

export type ServiceCatalogEntry = {
  name: string;
  doc?: string | null;
  methods: Record<string, {
    doc: string;
    expose: "both" | "lua";
    access: "primary" | "peer" | "peer_default";
    scope: "host" | "workspace" | "session";
    parameters: unknown;
    order: Array<string>;
    result: unknown;
    registration: boolean;
    optional: boolean;
    unconfined: boolean;
  }>;
};

export type ServicesListResult = {
  data: Array<{
    name: string;
    doc?: string | null;
    methods: Record<string, {
      doc: string;
      expose: "both" | "lua";
      access: "primary" | "peer" | "peer_default";
      scope: "host" | "workspace" | "session";
      parameters: unknown;
      order: Array<string>;
      result: unknown;
      registration: boolean;
      optional: boolean;
      unconfined: boolean;
    }>;
  }>;
};

export type SnapshotNotification = {
  session_id?: string | null;
  session_epoch: string;
  seq: number;
  baseline_id?: string | null;
  retained?: Record<string, unknown>;
  parts?: Array<string>;
};

export type AgentEventEnvelope = ({
  type: "turn/started";
  data: {
    turn_id: string;
    trigger: string;
    input_item_ids?: Array<string> | null;
    text?: string | null;
    source?: string | null;
    truncated?: boolean | null;
    [key: string]: unknown;
  };
} | {
  type: "turn/completed";
  data: {
    turn_id: string;
    status: "completed" | "cancelled" | "failed";
    termination_reason?: "completed" | "usage_limit" | "interrupted" | "turn_limit" | "error" | null;
    cancellation_cause?: "user" | "parent" | "hook" | "disposed" | null;
    text?: string | null;
    structured?: unknown;
    usage?: Record<string, unknown> | null;
    error?: {
      code: string;
      message: string;
      data?: unknown;
    } | null;
    error_kind?: string | null;
    not_sent?: boolean | null;
    output_truncated?: boolean | null;
    stop_reason?: string | null;
    truncated?: boolean | null;
    [key: string]: unknown;
  };
} | {
  type: "step/started";
  data: {
    turn_id: string;
    step_id: string;
    turn?: number | null;
    model?: unknown;
    attempt?: number | null;
    truncated?: boolean | null;
    [key: string]: unknown;
  };
} | {
  type: "step/completed";
  data: {
    turn_id: string;
    step_id: string;
    status: "completed" | "cancelled" | "failed";
    stop_reason?: string | null;
    usage?: unknown;
    error?: {
      code: string;
      message: string;
      data?: unknown;
    } | null;
    error_kind?: string | null;
    will_retry?: boolean | null;
    attempt?: number | null;
    max_attempts?: number | null;
    delay_ms?: number | null;
    reset?: boolean | null;
    truncated?: boolean | null;
    [key: string]: unknown;
  };
} | {
  type: "item/started";
  data: {
    turn_id?: string | null;
    item_id: string;
    step_id?: string | null;
    item: {
      type: "user_message";
      entry_id?: string | null;
      message?: Record<string, unknown> | null;
      content?: unknown;
      truncated?: boolean | null;
      [key: string]: unknown;
    } | {
      type: "assistant_message";
      entry_id?: string | null;
      message?: Record<string, unknown> | null;
      truncated?: boolean | null;
      [key: string]: unknown;
    } | {
      type: "tool_call";
      tool_call_id: string;
      name: string;
      provider_call_id?: string | null;
      arguments?: unknown;
      status: "pending" | "running" | "completed" | "failed" | "denied" | "cancelled" | "persist_failed";
      entry_id?: string | null;
      result_entry_id?: string | null;
      result?: Record<string, unknown> | null;
      message?: {
        role: "tool_result";
        tool_call_id: string;
        content: Array<{
          type: "text";
          text: string;
          truncated?: boolean;
        } | {
          type: "image";
          mime: string;
          data: string;
          path?: string;
          bytes?: number;
          truncated?: false;
        } | {
          type: "image";
          mime: string;
          path?: string;
          bytes: number;
          truncated: true;
        } | {
          type: string;
        }>;
        [key: string]: unknown;
      } | null;
      result_status?: "success" | "error" | "denied" | "cancelled" | "persist_failed" | null;
      execution_status?: "unknown" | null;
      info?: Record<string, unknown> | null;
      truncated?: boolean | null;
      [key: string]: unknown;
    } | {
      type: "custom";
      entry_id?: string | null;
      kind?: string | null;
      message?: Record<string, unknown> | null;
      data?: unknown;
      entry?: Record<string, unknown> | null;
      truncated?: boolean | null;
      [key: string]: unknown;
    } | {
      type: "compaction";
      entry_id?: string | null;
      reason?: string | null;
      tokens_before?: number | null;
      tokens_after?: number | null;
      pruned_count?: number | null;
      offloaded_count?: number | null;
      changed?: boolean | null;
      summary?: unknown;
      precomputed?: boolean | null;
      stalled?: boolean | null;
      error?: {
        code: string;
        message: string;
        data?: unknown;
      } | null;
      cancelled?: boolean | null;
      truncated?: boolean | null;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
} | {
  type: "item/delta";
  data: {
    turn_id: string;
    item_id: string;
    kind: "text" | "reasoning" | "tool_arguments" | "tool_output" | "event";
    delta: string;
    offset: number;
    tool_call_id?: string | null;
    partial?: unknown;
    event?: unknown;
    truncated?: boolean | null;
    [key: string]: unknown;
  };
} | {
  type: "item/completed";
  data: {
    turn_id?: string | null;
    item_id: string;
    status: "pending" | "running" | "completed" | "failed" | "denied" | "cancelled" | "persist_failed";
    item?: {
      type: "user_message";
      entry_id?: string | null;
      message?: Record<string, unknown> | null;
      content?: unknown;
      truncated?: boolean | null;
      [key: string]: unknown;
    } | {
      type: "assistant_message";
      entry_id?: string | null;
      message?: Record<string, unknown> | null;
      truncated?: boolean | null;
      [key: string]: unknown;
    } | {
      type: "tool_call";
      tool_call_id: string;
      name: string;
      provider_call_id?: string | null;
      arguments?: unknown;
      status: "pending" | "running" | "completed" | "failed" | "denied" | "cancelled" | "persist_failed";
      entry_id?: string | null;
      result_entry_id?: string | null;
      result?: Record<string, unknown> | null;
      message?: {
        role: "tool_result";
        tool_call_id: string;
        content: Array<{
          type: "text";
          text: string;
          truncated?: boolean;
        } | {
          type: "image";
          mime: string;
          data: string;
          path?: string;
          bytes?: number;
          truncated?: false;
        } | {
          type: "image";
          mime: string;
          path?: string;
          bytes: number;
          truncated: true;
        } | {
          type: string;
        }>;
        [key: string]: unknown;
      } | null;
      result_status?: "success" | "error" | "denied" | "cancelled" | "persist_failed" | null;
      execution_status?: "unknown" | null;
      info?: Record<string, unknown> | null;
      truncated?: boolean | null;
      [key: string]: unknown;
    } | {
      type: "custom";
      entry_id?: string | null;
      kind?: string | null;
      message?: Record<string, unknown> | null;
      data?: unknown;
      entry?: Record<string, unknown> | null;
      truncated?: boolean | null;
      [key: string]: unknown;
    } | {
      type: "compaction";
      entry_id?: string | null;
      reason?: string | null;
      tokens_before?: number | null;
      tokens_after?: number | null;
      pruned_count?: number | null;
      offloaded_count?: number | null;
      changed?: boolean | null;
      summary?: unknown;
      precomputed?: boolean | null;
      stalled?: boolean | null;
      error?: {
        code: string;
        message: string;
        data?: unknown;
      } | null;
      cancelled?: boolean | null;
      truncated?: boolean | null;
      [key: string]: unknown;
    } | null;
    item_omitted?: boolean | null;
    [key: string]: unknown;
  };
} | {
  type: "queue/changed";
  data: {
    items: Array<{
      input_id?: string | null;
      lane: "steer" | "follow_up";
      text?: string | null;
      [key: string]: unknown;
    }>;
    action?: string | null;
    truncated?: boolean | null;
    [key: string]: unknown;
  };
} | {
  type: "host/notice";
  data: {
    level: string;
    text: string;
    truncated?: boolean | null;
    [key: string]: unknown;
  };
} | {
  type: "subagent/started";
  data: {
    subagent_id: string;
    agent_id?: string | null;
    name?: string | null;
    label?: string | null;
    run_id?: string | null;
    seq?: number | null;
    task?: string | null;
    parent_session_id?: string | null;
    parent_session_epoch?: string | null;
    truncated?: boolean | null;
    [key: string]: unknown;
  };
} | {
  type: "subagent/progress";
  data: {
    subagent_id: string;
    parent_session_id?: string | null;
    parent_session_epoch?: string | null;
    progress: Record<string, unknown>;
    truncated?: boolean | null;
    [key: string]: unknown;
  };
} | {
  type: "subagent/completed";
  data: {
    subagent_id: string;
    agent_id?: string | null;
    name?: string | null;
    label?: string | null;
    status: string;
    run_id?: string | null;
    seq?: number | null;
    parent_session_id?: string | null;
    parent_session_epoch?: string | null;
    text?: string | null;
    error?: {
      code: string;
      message: string;
      data?: unknown;
    } | null;
    error_kind?: string | null;
    usage?: unknown;
    spend?: unknown;
    output_truncated?: boolean | null;
    stop_reason?: string | null;
    truncated?: boolean | null;
    [key: string]: unknown;
  };
} | {
  type: "approval/requested";
  data: {
    approval_id: string;
    category: string;
    tool_call_id?: string | null;
    snapshot?: unknown;
    child_approval_id?: number | null;
    truncated?: boolean | null;
  };
} | {
  type: "approval/resolved";
  data: {
    approval_id: string;
    category: string;
    tool_call_id?: string | null;
    result: {
      call: {
        tool_call_id: string;
        name: string;
      };
      decision: "allow" | "allow_session" | "allow_amend" | "deny" | "abort" | "unavailable";
      source?: "user" | "policy" | "reviewer" | "rule" | "approval_policy" | "cancelled" | "error" | "none" | "hook" | "host" | null;
      outcome?: "timeout" | "cancelled" | null;
      child_approval_id?: number | null;
      scope?: "turn" | "session" | null;
    };
    truncated?: boolean | null;
  };
} | {
  type: "status/changed";
  data: {
    state: string;
    message: string;
    session: Record<string, unknown>;
    seq: number;
    truncated?: boolean | null;
    [key: string]: unknown;
  };
} | {
  type: "interaction/requested";
  data: {
    interaction_id: string;
    kind: "select" | "input" | "confirm" | "questions" | "editor";
    title?: string | null;
    session_id?: string | null;
    truncated?: boolean | null;
    [key: string]: unknown;
  };
} | {
  type: "interaction/resolved";
  data: {
    interaction_id: string;
    kind: "select" | "input" | "confirm" | "questions" | "editor";
    outcome: "answered" | "cancelled" | "unavailable";
    title?: string | null;
    session_id?: string | null;
    truncated?: boolean | null;
    [key: string]: unknown;
  };
} | {
  type: string;
  data: unknown;
});

export interface RpcMethods {
  "agent.cancel": {
    params: {
    clear_queue?: boolean;
    mode?: "cancel" | "halt";
    reason?: string;
    request_id?: string;
    turn_id?: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    duplicate?: boolean;
    removed: Array<{
      client_id?: string;
      content?: Array<Record<string, unknown>>;
      images: Array<{
        data?: string;
        mime: string;
        path?: string;
        size?: number;
      }>;
      input_context?: unknown;
      input_id: string;
      lane: "steer" | "follow_up";
      text: string;
    }>;
    turn_id?: string;
  };
  };
  "agent.continue": {
    params: {
    effort?: string;
    tools?: Array<string | Record<string, unknown>>;
    output_schema?: Record<string, unknown>;
    source?: string;
    system?: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    turn_id: string;
  };
  };
  "agent.delete_queued": {
    params: {
    input_id: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: Record<string, never>;
  };
  "agent.get": {
    params: {
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    activity?: {
      extra: Record<string, unknown>;
      extra_errors: Record<string, unknown>;
    };
    busy: boolean;
    effort?: string;
    interrupted?: boolean;
    message_count?: number;
    model?: string;
    queued: number;
    session_id?: string;
    turn_cancelled?: boolean;
    turn_id?: string;
    wake_pending?: boolean;
  };
  };
  "agent.list_messages": {
    params: {
    cursor?: string;
    limit?: number;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    data: Array<Record<string, unknown>>;
    next_cursor?: string;
  };
  };
  "agent.list_queue": {
    params: {
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    data: Array<{
      client_id?: string;
      content?: Array<Record<string, unknown>>;
      images: Array<{
        data?: string;
        mime: string;
        path?: string;
        size?: number;
      }>;
      input_context?: unknown;
      input_id: string;
      lane: "steer" | "follow_up";
      text: string;
    }>;
  };
  };
  "agent.prompt": {
    params: {
    effort?: string;
    when_busy?: "queue" | "reject";
    input: string | Array<{
      data?: string;
      duration_secs?: number;
      mime?: string;
      name?: string;
      path?: string;
      text?: string;
      transcription?: string;
      type: "text" | "image" | "file" | "audio" | "video";
    }>;
    output_schema?: Record<string, unknown>;
    request_id?: string;
    source?: string;
    system?: string;
    tools?: Array<string | Record<string, unknown>>;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    duplicate?: boolean;
    input_id?: string;
    status: "started" | "queued";
    turn_id?: string;
  };
  };
  "agent.steer": {
    params: {
    client_id?: string;
    expected_turn_id?: string;
    input: string | Array<{
      data?: string;
      duration_secs?: number;
      mime?: string;
      name?: string;
      path?: string;
      text?: string;
      transcription?: string;
      type: "text" | "image" | "file" | "audio" | "video";
    }>;
    request_id?: string;
    source?: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    client_id?: string;
    duplicate?: boolean;
    input_id: string;
  };
  };
  "agent.update_queued": {
    params: {
    input?: string | Array<{
      data?: string;
      duration_secs?: number;
      mime?: string;
      name?: string;
      path?: string;
      text?: string;
      transcription?: string;
      type: "text" | "image" | "file" | "audio" | "video";
    }>;
    input_id: string;
    lane?: "steer" | "follow_up";
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    client_id?: string;
    content?: Array<Record<string, unknown>>;
    images: Array<{
      data?: string;
      mime: string;
      path?: string;
      size?: number;
    }>;
    input_context?: unknown;
    input_id: string;
    lane: "steer" | "follow_up";
    text: string;
  };
  };
  "agent.wait": {
    params: {
    timeout_ms?: number;
    turn_id?: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    cancellation_cause?: "user" | "parent" | "hook" | "disposed";
    completed_at_ms?: number;
    error?: {
      code: string;
      data?: unknown;
      message: string;
    };
    error_kind?: string;
    messages?: Array<Record<string, unknown>>;
    not_sent?: boolean;
    save_warning?: string;
    started_at_ms: number;
    status: "completed" | "cancelled" | "failed" | "running";
    stop_reason?: string;
    structured?: unknown;
    termination_reason?: "completed" | "usage_limit" | "interrupted" | "aborted" | "turn_limit" | "error";
    text?: string;
    timed_out?: boolean;
    truncated?: boolean;
    turn_id: string;
    usage?: Record<string, unknown>;
  };
  };
  "baseline.read": {
    params: {
    baseline_id: string;
    part: string;
    cursor?: string | null;
    limit?: number | null;
  };
    result: {
    data: unknown[];
    next_cursor?: string | null;
  };
  };
  "cells.cancel": {
    params: {
    cell_id: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: Record<string, never>;
  };
  "cells.get": {
    params: {
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    retains_state: boolean;
    running: number;
    store_durable: boolean;
    stored_keys: number;
  };
  };
  "cells.list": {
    params: {
    cursor?: string;
    limit?: number;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    data: Array<{
      cell_id: string;
      status: "running" | "completed" | "failed" | "cancelled";
    }>;
    next_cursor?: string;
  };
  };
  "cells.list_tools": {
    params: {
    cursor?: string;
    limit?: number;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    data: Array<{
      declaration: string;
      description: string;
      name: string;
      output_schema: Record<string, unknown>;
      parameters: Record<string, unknown>;
    }>;
    next_cursor?: string;
  };
  };
  "cells.reset": {
    params: {
    session_id: string;
    expected_epoch?: string;
  };
    result: Record<string, never>;
  };
  "cells.start": {
    params: {
    capabilities?: Array<string>;
    cell_id?: string;
    code: string;
    max_output_tokens?: number;
    state_owner?: string;
    timeout_ms?: number | false;
    yield_time_ms?: number;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    cell_id: string;
    content: Array<unknown>;
    error?: string;
    result?: unknown;
    status: "running" | "completed" | "failed" | "cancelled";
    stop_unconfirmed?: boolean;
  };
  };
  "cells.wait": {
    params: {
    cell_id: string;
    max_output_tokens?: number;
    terminate?: boolean;
    yield_time_ms?: number;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    cell_id: string;
    content: Array<unknown>;
    error?: string;
    result?: unknown;
    status: "running" | "completed" | "failed" | "cancelled";
    stop_unconfirmed?: boolean;
  };
  };
  "commands.get": {
    params: {
    name: string;
  };
    result: {
    alias_of?: string;
    args?: string;
    auto_execute?: boolean;
    availability?: "always" | "idle" | "session" | "main" | "running" | "tui" | Array<"always" | "idle" | "session" | "main" | "running" | "tui">;
    description?: string;
    local_only?: boolean;
    name: string;
  } | null;
  };
  "commands.get_match": {
    params: {
    line: string;
  };
    result: {
    args: string;
    invoked: string;
    name: string;
    submits_prompt?: boolean;
  } | null;
  };
  "commands.list": {
    params: {
    available?: boolean;
  };
    result: {
    data: Array<{
      alias_of?: string;
      args?: string;
      auto_execute?: boolean;
      availability?: "always" | "idle" | "session" | "main" | "running" | "tui" | Array<"always" | "idle" | "session" | "main" | "running" | "tui">;
      description?: string;
      local_only?: boolean;
      name: string;
    }>;
  };
  };
  "commands.register": {
    params: {
    acp_args?: string | false;
    alias_of?: string;
    args?: string;
    auto_execute?: boolean;
    availability?: "always" | "idle" | "session" | "main" | "running" | "tui" | Array<"always" | "idle" | "session" | "main" | "running" | "tui">;
    description?: string;
    local_only?: boolean;
    name: string;
    replace?: boolean;
    submits_prompt?: boolean;
    callbacks?: Array<"complete" | "run">;
    scope?: "all" | "session";
    session_id?: string;
  };
    result: {
    registration_id: string;
  };
  };
  "commands.run": {
    params: {
    input?: {
      content?: Array<{
        data?: string;
        mime?: string;
        name?: string;
        path?: string;
        text?: string;
        type: string;
        url?: string;
        [key: string]: unknown;
      }>;
      delivery?: "auto" | "prompt" | "steer" | "follow_up";
      draft_id?: string;
      draft_text?: string;
      image_markers?: Array<{
        offset: number;
        text: string;
      }>;
      images?: Array<{
        data: string;
        mime: string;
        path?: string;
        type: "image";
      }>;
      input_context?: unknown;
    };
    line: string;
    session_id?: string;
  };
    result: {
    result?: unknown;
  };
  };
  "compact.run": {
    params: {
    instructions?: string;
    messages?: Array<Record<string, unknown>>;
    reason?: "manual";
    summarize_only?: boolean;
    when_busy?: "reject" | "queue";
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    dropped?: number;
    status: "compacted" | "nothing_to_compact" | "unchanged" | "summarized" | "queued";
    summary?: string;
    tokens_after: number;
    tokens_before: number;
  };
  };
  "config.describe": {
    params: {
    keys?: Array<string> | null;
  };
    result: {
    options: Record<string, {
      effective?: unknown;
      default?: unknown;
      source?: {
        layer: string;
        where?: string | null;
      } | null;
      description?: string | null;
      type?: string | null;
      choices?: unknown[] | null;
      sensitive?: boolean;
      redacted?: boolean;
    }>;
    warnings?: Array<string>;
  };
  };
  "connection.set_capabilities": {
    params: {
    capabilities: {
      callbacks: boolean;
      ui: boolean;
      approvals: boolean;
      elicitation: boolean;
    };
  };
    result: {
    capabilities: {
      callbacks?: boolean;
      ui?: boolean;
      approvals?: boolean;
      elicitation?: boolean;
    };
  };
  };
  "events.list": {
    params: Record<string, never>;
    result: {
    data: Array<{
      name: string;
      mode: "emit" | "parallel" | "serial" | "bail" | "waterfall" | "policy" | "rewrite";
      scope?: "host" | "session" | "turn";
      delivery: "required" | "lossy";
      ignorable: boolean;
      retain: boolean;
      on_error: "continue" | "abort";
      public?: boolean;
      doc: string;
      data_schema: unknown;
      result_schema?: unknown;
      example: unknown;
    }>;
  };
  };
  "events.subscribe": {
    params: {
    session_id?: string | null;
    session_epoch?: string | null;
    last_seq?: number | null;
    scope?: "session" | "all" | null;
    include?: Array<string> | null;
    exclude?: Array<string> | null;
  };
    result: {
    mode: "live" | "replay" | "baseline";
    session_epoch: string;
    seq: number;
  };
  };
  "file_ref.search": {
    params: {
    limit?: number;
    query: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    data: Array<{
      is_directory: boolean;
      path: string;
    }>;
    truncated?: boolean;
  };
  };
  "flags.get": {
    params: {
    name: string;
  };
    result: {
    name: string;
    registered: boolean;
    value?: unknown;
  };
  };
  "flags.list": {
    params: Record<string, never>;
    result: {
    data: Array<{
      name: string;
      type: string;
      description?: string | null;
      default?: unknown;
      value?: unknown;
      source?: string | null;
    }>;
  };
  };
  "fs.list": {
    params: {
    path: string;
  };
    result: {
    data: Array<{
      file_name: string;
      is_directory: boolean;
      is_file: boolean;
    }>;
  };
  };
  "fs.read": {
    params: {
    max_bytes?: number;
    path: string;
  };
    result: {
    data_base64: string;
  };
  };
  "fs.stat": {
    params: {
    path: string;
  };
    result: {
    created_at_ms: number;
    is_directory: boolean;
    is_file: boolean;
    mode?: number;
    modified_at_ms: number;
    nlink?: number;
    size: number;
  };
  };
  "fs.watch": {
    params: {
    path: string;
  };
    result: {
    registration_id: string;
  };
  };
  "fs.write": {
    params: {
    atomic?: boolean;
    create_new?: boolean;
    data_base64: string;
    path: string;
  };
    result: Record<string, never>;
  };
  "hooks.subscribe": {
    params: {
    event: string;
    prepend?: boolean;
    timeout_ms?: number;
    callbacks: Array<"handle">;
    scope?: "all" | "session";
    session_id?: string;
  };
    result: {
    registration_id: string;
  };
  };
  initialize: {
    params: {
    protocol_version: string;
    client?: {
      name: string;
      version?: string | null;
    } | null;
    capabilities?: {
      callbacks?: boolean;
      ui?: boolean;
      approvals?: boolean;
      elicitation?: boolean;
    };
    callback_timeout_ms?: number | null;
    approval_timeout_ms?: number | null;
  };
    result: {
    protocol_version: string;
    server: {
      name: string;
      version: string;
      commit?: string | null;
      locked_commit?: string | null;
      branch?: string | null;
      local?: boolean | null;
      dirty?: boolean | null;
      dist_digest?: string | null;
    };
    capabilities: {
      methods: Array<string>;
      callbacks: {
        callbacks?: boolean;
        ui?: boolean;
        approvals?: boolean;
        elicitation?: boolean;
      };
    };
    session?: unknown;
  };
  };
  "jobs.background": {
    params: {
    job_id: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: Record<string, never>;
  };
  "jobs.cancel": {
    params: {
    job_id: string;
    reason?: string;
    silent?: boolean;
    session_id: string;
    expected_epoch?: string;
  };
    result: Record<string, never>;
  };
  "jobs.list": {
    params: {
    cursor?: string;
    limit?: number;
    owner?: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    data: Array<{
      background?: boolean;
      description?: string;
      ended_at_ms?: number;
      exit_code?: number;
      exit_signal?: number;
      job_id: string;
      kill_reason?: string;
      kill_requested?: boolean;
      kind: string;
      label?: string;
      over_limit?: number;
      owner: string;
      started_at_ms: number;
      status: "running" | "completed" | "failed" | "cancelled" | "interrupted";
      stop_unconfirmed?: boolean;
      [key: string]: unknown;
    }>;
    next_cursor?: string;
  };
  };
  "jobs.read": {
    params: {
    job_id: string;
    max_bytes?: number;
    offset?: number;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    done?: boolean;
    dropped?: number;
    next_offset?: number;
    text: string;
  };
  };
  "llm.get_model": {
    params: {
    ref?: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    available: boolean;
    context_window?: number;
    context_window_measured?: boolean;
    cost?: {
      cache_read?: number;
      cache_write?: number;
      input?: number;
      output?: number;
    };
    default_effort?: string;
    edit_tool?: "apply_patch" | "replace";
    efforts: Array<string>;
    images: boolean;
    input?: Array<string>;
    max_output?: number;
    model_id: string;
    name?: string;
    parameters: Array<{
      cycleable?: boolean;
      default?: unknown;
      name?: string;
      options: Array<{
        cost?: number | Record<string, unknown>;
        name?: string;
        tooltip?: string;
        value: unknown;
      }>;
      parameter_id: string;
      statusline?: unknown;
      tooltip?: string;
      type?: string;
      values: unknown[];
      visible?: unknown;
    }>;
    provider: string;
    ready: boolean;
    ready_reason?: string;
    reasoning: boolean;
    ref: string;
    route?: string;
    route_error?: string;
    tool_update?: "addition_only";
    unavailable_reason?: string;
    wire_route?: string;
  };
  };
  "llm.list_auth_keys": {
    params: {
    prefix?: string;
  };
    result: {
    data: Array<string>;
  };
  };
  "llm.list_models": {
    params: Record<string, never>;
    result: {
    data: Array<{
      available: boolean;
      context_window?: number;
      context_window_measured?: boolean;
      cost?: {
        cache_read?: number;
        cache_write?: number;
        input?: number;
        output?: number;
      };
      default_effort?: string;
      edit_tool?: "apply_patch" | "replace";
      efforts: Array<string>;
      images: boolean;
      input?: Array<string>;
      max_output?: number;
      model_id: string;
      name?: string;
      parameters: Array<{
        cycleable?: boolean;
        default?: unknown;
        name?: string;
        options: Array<{
          cost?: number | Record<string, unknown>;
          name?: string;
          tooltip?: string;
          value: unknown;
        }>;
        parameter_id: string;
        statusline?: unknown;
        tooltip?: string;
        type?: string;
        values: unknown[];
        visible?: unknown;
      }>;
      provider: string;
      ready: boolean;
      ready_reason?: string;
      reasoning: boolean;
      ref: string;
      route?: string;
      route_error?: string;
      tool_update?: "addition_only";
      unavailable_reason?: string;
      wire_route?: string;
    }>;
  };
  };
  "llm.list_providers": {
    params: Record<string, never>;
    result: {
    data: Array<{
      account?: string;
      expires_at_ms?: number;
      hint?: string;
      label?: string;
      logged_in: boolean;
      method?: string;
      no_key?: boolean;
      origin?: "plugin" | "config" | "rpc";
      overridden: Array<string>;
      plugin?: string;
      provider: string;
      reason?: string;
      source?: string;
      state: "registered" | "disabled" | "failed" | "unresolved";
      wire?: string;
    }>;
  };
  };
  "llm.login": {
    params: {
    key?: string;
    method?: "oauth" | "device" | "api_key" | "auto";
    provider: string;
  };
    result: Record<string, never>;
  };
  "llm.logout": {
    params: {
    provider: string;
  };
    result: {
    kept: Array<string>;
    removed: Array<string>;
    warnings: Array<string>;
  };
  };
  "llm.register_provider": {
    params: {
    default_model?: string;
    models?: Array<{
      cache_retention?: "none" | "short" | "long";
      context_window?: number;
      context_window_measured?: boolean;
      cost?: {
        cache_read?: number;
        cache_write?: number;
        input?: number;
        output?: number;
      };
      default_effort?: string;
      edit_tool?: string;
      effort_map?: Record<string, unknown>;
      efforts?: Array<string>;
      hidden?: boolean;
      input?: Array<string>;
      max_output?: number;
      max_output_default?: boolean;
      max_request_body_bytes?: number;
      model_id: string;
      name?: string;
      params?: Record<string, unknown>;
      protocol?: string;
      reasoning?: boolean;
      route?: string;
      tool_update?: "addition_only" | false;
      truncation?: Record<string, unknown>;
      unavailable?: string | boolean;
    }>;
    provider: string;
    replace?: boolean;
    callbacks?: Array<"stream">;
    scope?: "all" | "session";
    session_id?: string;
  };
    result: {
    registration_id: string;
  };
  };
  "llm.set_effort": {
    params: {
    also_global?: boolean;
    correlation_id?: string;
    effort: string;
    save?: boolean;
    scope_name?: string;
    source?: string;
    target?: "session" | "global";
    session_id: string;
    expected_epoch?: string;
  };
    result: Record<string, never>;
  };
  "llm.set_model": {
    params: {
    correlation_id?: string;
    ref: string;
    save?: boolean;
    source?: string;
    target?: "session" | "global";
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    available: boolean;
    context_window?: number;
    context_window_measured?: boolean;
    cost?: {
      cache_read?: number;
      cache_write?: number;
      input?: number;
      output?: number;
    };
    default_effort?: string;
    edit_tool?: "apply_patch" | "replace";
    efforts: Array<string>;
    images: boolean;
    input?: Array<string>;
    max_output?: number;
    model_id: string;
    name?: string;
    parameters: Array<{
      cycleable?: boolean;
      default?: unknown;
      name?: string;
      options: Array<{
        cost?: number | Record<string, unknown>;
        name?: string;
        tooltip?: string;
        value: unknown;
      }>;
      parameter_id: string;
      statusline?: unknown;
      tooltip?: string;
      type?: string;
      values: unknown[];
      visible?: unknown;
    }>;
    provider: string;
    ready: boolean;
    ready_reason?: string;
    reasoning: boolean;
    ref: string;
    route?: string;
    route_error?: string;
    tool_update?: "addition_only";
    unavailable_reason?: string;
    wire_route?: string;
  };
  };
  "locale.get": {
    params: Record<string, never>;
    result: {
    locale: string;
    preference: string;
    source: "option" | "system" | "default";
  };
  };
  "locale.list": {
    params: Record<string, never>;
    result: {
    data: Array<{
      code: string;
      fallback?: string;
      label: string;
      origin: string;
    }>;
  };
  };
  "locale.select": {
    params: {
    locale: string;
    save?: boolean;
  };
    result: {
    locale: string;
    preference: string;
    source: "option" | "system" | "default";
  };
  };
  "mcp.connect": {
    params: {
    server: string;
  };
    result: {
    error?: string;
    missing?: Array<string>;
    name: string;
    package?: string;
    source?: string;
    state: string;
    target?: string;
    tier?: string;
    tools: number;
    transport?: string;
  };
  };
  "mcp.get_prompt": {
    params: {
    arguments?: Record<string, string>;
    name: string;
    server: string;
  };
    result: {
    description?: string;
    messages: Array<Record<string, unknown>>;
  };
  };
  "mcp.list_prompts": {
    params: {
    connect?: boolean;
    server?: string;
  };
    result: {
    data: Array<Record<string, unknown>>;
  };
  };
  "mcp.list_resources": {
    params: {
    connect?: boolean;
    server?: string;
  };
    result: {
    data: Array<Record<string, unknown>>;
    resource_templates: Array<Record<string, unknown>>;
  };
  };
  "mcp.list_servers": {
    params: Record<string, never>;
    result: {
    data: Array<{
      error?: string;
      missing?: Array<string>;
      name: string;
      package?: string;
      source?: string;
      state: string;
      target?: string;
      tier?: string;
      tools: number;
      transport?: string;
    }>;
    errors: Array<string>;
  };
  };
  "mcp.list_tools": {
    params: {
    connect?: boolean;
    server?: string;
  };
    result: {
    data: Array<{
      description?: string;
      input_schema?: unknown;
      name?: string;
      registered_name?: string;
      schema_error?: string;
      server: string;
      tier?: string;
    }>;
  };
  };
  "mcp.read_resource": {
    params: {
    server: string;
    uri: string;
  };
    result: {
    contents: Array<Record<string, unknown>>;
  };
  };
  "mcp.reconnect": {
    params: {
    server: string;
  };
    result: {
    error?: string;
    missing?: Array<string>;
    name: string;
    package?: string;
    source?: string;
    state: string;
    target?: string;
    tier?: string;
    tools: number;
    transport?: string;
  };
  };
  "message.append": {
    params: {
    content: string | unknown[];
    created_at_ms?: number;
    delivery?: {
      deliver_as?: "steer" | "follow_up" | "next_turn";
      trigger_turn?: boolean;
      wait?: boolean;
    };
    details?: unknown;
    display?: boolean;
    request_id?: string;
    type: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    duplicate?: boolean;
    message: Record<string, unknown>;
    result?: Record<string, unknown>;
    status: "appended" | "queued" | "deferred" | "triggered";
  };
  };
  "message.list_types": {
    params: Record<string, never>;
    result: {
    data: Array<{
      type: string;
    }>;
  };
  };
  "message.register_type": {
    params: {
    type: string;
    callbacks?: Array<"render" | "validate">;
    scope?: "all" | "session";
    session_id?: string;
  };
    result: {
    registration_id: string;
  };
  };
  "options.get": {
    params: {
    session_id: string;
    keys?: Array<string> | null;
    describe?: boolean;
  };
    result: Record<string, unknown>;
  };
  "options.set": {
    params: {
    session_id: string;
    values: Record<string, unknown>;
  };
    result: Record<string, unknown>;
  };
  "peer.info": {
    params: Record<string, never>;
    result: {
    name: string;
    pid: number;
    cwd: string;
    version: string;
    allowed: Array<string>;
    delivery_modes?: Array<string>;
  };
  };
  "peer.message": {
    params: {
    from?: {
      name?: string | null;
      pid?: number | null;
      cwd?: string | null;
      session_id?: string | null;
    };
    text: string;
    queue_only?: boolean;
    policy?: unknown;
  };
    result: {
    message_id: string;
    status: string;
  };
  };
  "permissions.get": {
    params: {
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    desc?: string;
    grants?: {
      network?: boolean | Array<string>;
      read?: Array<string>;
      write?: Array<string>;
      [key: string]: unknown;
    };
    label: string;
    level?: string;
    like?: "read-only" | "auto" | "full-access";
    partial: boolean;
    policy_revision: number;
    preset: string;
    rules?: Array<Record<string, unknown>>;
  };
  };
  "permissions.list": {
    params: {
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    data: Array<{
      above_trust: boolean;
      current: boolean;
      desc: string;
      label: string;
      level: string;
      like: "read-only" | "auto" | "full-access";
      name: string;
    }>;
  };
  };
  "permissions.set": {
    params: {
    confirm?: boolean;
    name: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    desc?: string;
    grants?: {
      network?: boolean | Array<string>;
      read?: Array<string>;
      write?: Array<string>;
      [key: string]: unknown;
    };
    label: string;
    level?: string;
    like?: "read-only" | "auto" | "full-access";
    partial: boolean;
    policy_revision: number;
    preset: string;
    rules?: Array<Record<string, unknown>>;
  };
  };
  "plugins.check": {
    params: {
    names?: Array<string>;
  };
    result: {
    data: Array<{
      auto_update?: boolean;
      behind_count: number;
      breaking: boolean;
      commits: Array<string>;
      current_commit?: string;
      error?: string;
      name: string;
      status: "up_to_date" | "outdated" | "pinned" | "local" | "unreachable";
      target_commit?: string;
    }>;
  };
  };
  "plugins.install": {
    params: {
    name?: string;
    reload?: boolean;
  };
    result: {
    log: Array<string>;
    reload?: {
      added: Array<string>;
      notices: Array<string>;
      reloaded: Array<string>;
      removed: Array<string>;
      replaced: Array<string>;
    };
  };
  };
  "plugins.list": {
    params: {
    kind?: "skills" | "prompts" | "themes" | "types";
  };
    result: {
    data: Array<{
      branch?: string;
      commit?: string;
      constraint?: string;
      dir: string;
      dirty: boolean;
      disabled: boolean;
      display: string;
      installed: boolean;
      local: boolean;
      locked?: string;
      manifest?: {
        category?: string;
        conflicts: Array<string>;
        dependencies: Array<string>;
        deps: {
          optional: Array<string>;
          required: Array<string>;
        };
        description?: string;
        homepage?: string;
        keywords: Array<string>;
        license?: string;
        name?: string;
        news: string;
        platforms: Array<"linux" | "macos" | "windows">;
        plugins: Array<string>;
        prompts: Array<string>;
        provides?: {
          commands: Array<string>;
          flags: Array<string>;
          hooks: Array<string>;
          mcp: Array<string>;
          prompts: Array<string>;
          services: Array<string>;
          skills: Array<string>;
          themes: Array<string>;
          tools: Array<string>;
        };
        requires?: string;
        skills: Array<string>;
        themes: Array<string>;
        version?: string;
        web?: {
          build_manifest?: string;
          dir: string;
          fallback?: string;
          index?: string;
          panels?: Array<{
            entry: string;
            icon?: string;
            order?: number;
            panel_id: string;
            requires_services?: Array<{
              capabilities?: Array<string>;
              methods?: Array<string>;
              optional_methods?: Array<string>;
              service: string;
            }>;
            scope?: "session" | "host";
            slot: string;
            title: string;
          }>;
          prefix?: string;
        };
      };
      name: string;
      problem?: string;
      scope: "user" | "project" | "init.lua";
      url: string;
    }>;
    diagnostics: Array<{
      constraint?: string;
      message: string;
      path: string;
      plugin: string;
    }>;
    dirs: Array<{
      dir: string;
      name: string;
    }>;
  };
  };
  "plugins.uninstall": {
    params: {
    name?: string;
    reload?: boolean;
  };
    result: {
    log: Array<string>;
    reload?: {
      added: Array<string>;
      notices: Array<string>;
      reloaded: Array<string>;
      removed: Array<string>;
      replaced: Array<string>;
    };
  };
  };
  "plugins.update": {
    params: {
    name?: string;
    reload?: boolean;
    stash?: boolean;
  };
    result: {
    log: Array<string>;
    reload?: {
      added: Array<string>;
      notices: Array<string>;
      reloaded: Array<string>;
      removed: Array<string>;
      replaced: Array<string>;
    };
  };
  };
  "query.call": {
    params: {
    arguments: Record<string, unknown>;
    operation: string;
    provider?: string;
  };
    result: {
    next_cursor?: string;
    provider?: string;
    [key: string]: unknown;
  };
  };
  "query.list_providers": {
    params: Record<string, never>;
    result: {
    data: Array<{
      name: string;
      operations: Array<string>;
      priority: number;
      revision: string;
      source: {
        capability: "in_process" | "opaque";
      };
    }>;
  };
  };
  "registrations.release": {
    params: {
    registration_id: string;
  };
    result: Record<string, never>;
  };
  "services.list": {
    params: {
    session_id?: string | null;
  };
    result: {
    data: Array<{
      name: string;
      doc?: string | null;
      methods: Record<string, {
        doc: string;
        expose: "both" | "lua";
        access: "primary" | "peer" | "peer_default";
        scope: "host" | "workspace" | "session";
        parameters: unknown;
        order: Array<string>;
        result: unknown;
        registration: boolean;
        optional: boolean;
        unconfined: boolean;
      }>;
    }>;
  };
  };
  "services.register": {
    params: {
    name: string;
    methods: Record<string, {
      parameters?: unknown;
      result?: unknown;
      order?: Array<string>;
      optional?: boolean;
      doc?: string;
      expose?: "both" | "lua" | null;
      access?: "primary" | "peer" | "peer_default" | null;
      scope?: "host" | "workspace" | "session" | null;
    }>;
    scope?: "session" | "all" | null;
    session_id?: string | null;
  };
    result: {
    registration_id: string;
    name: string;
  };
  };
  "session.add_record": {
    params: {
    data?: unknown;
    kind: string;
    persist?: boolean;
    sync?: boolean;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    durable: boolean;
    record_id: string;
  };
  };
  "session.archive": {
    params: {
    session_id: string;
  };
    result: Record<string, never>;
  };
  "session.close": {
    params: {
    expected_epoch?: string;
    if_unused?: boolean;
    session_id: string;
  };
    result: {
    closed?: boolean;
    reason?: "in_use";
  };
  };
  "session.create": {
    params: {
    cwd?: string;
    name?: string;
    request_id?: string;
    subscribe?: boolean;
  };
    result: {
    archived?: boolean;
    created_at_ms: number;
    cwd: string;
    ephemeral?: boolean;
    leaf_entry_id?: string;
    loaded: boolean;
    name?: string;
    name_revision?: number;
    parent_session_id?: string;
    path?: string;
    session_epoch: string;
    session_id: string;
    status?: "idle" | "busy";
    updated_at_ms: number;
  };
  };
  "session.delete": {
    params: {
    session_id: string;
  };
    result: Record<string, never>;
  };
  "session.fork": {
    params: {
    before_item_id?: string;
    expected_epoch?: string;
    name?: string;
    request_id?: string;
    session_id: string;
    subscribe?: boolean;
  };
    result: {
    archived?: boolean;
    created_at_ms: number;
    cwd: string;
    ephemeral?: boolean;
    leaf_entry_id?: string;
    loaded: boolean;
    name?: string;
    name_revision?: number;
    parent_session_id?: string;
    path?: string;
    session_epoch: string;
    session_id: string;
    status?: "idle" | "busy";
    updated_at_ms: number;
  };
  };
  "session.get": {
    params: {
    session_id: string;
  };
    result: {
    archived?: boolean;
    created_at_ms: number;
    cwd: string;
    ephemeral?: boolean;
    leaf_entry_id?: string;
    loaded: boolean;
    name?: string;
    name_revision?: number;
    parent_session_id?: string;
    path?: string;
    session_epoch?: string;
    session_id: string;
    source_leaf_entry_id?: string;
    status?: "idle" | "busy";
    updated_at_ms: number;
  };
  };
  "session.get_item": {
    params: {
    after?: number;
    before?: number;
    item_id: string;
    max_bytes?: number;
    offset?: number;
    session_id: string;
  };
    result: {
    chunk?: string;
    chunk_offset?: number;
    corpus_revision: string;
    item?: {
      archived?: boolean;
      arguments?: unknown;
      at_entry_id?: string;
      availability?: string;
      data?: unknown;
      entry_id: string;
      item_id: string;
      kind?: string;
      matched_at_ms?: number;
      message?: Record<string, unknown>;
      name?: string;
      parent_entry_id?: string;
      position?: {
        seq: number;
        text_offset: number;
      };
      provider_call_id?: string;
      rank?: {
        document_length: number;
        match_count: number;
      };
      result_entry_id?: string;
      session_created_at_ms?: number;
      session_id?: string;
      snippet?: string;
      summary?: string;
      surface?: string;
      title?: string;
      tokens_after?: number;
      tokens_before?: number;
      tool_call_id?: string;
      type: "user_message" | "assistant_message" | "tool_call" | "custom" | "compaction" | "record";
      updated_at_ms?: number;
    };
    item_id: string;
    neighbors: Array<{
      item_id: string;
      type: string;
    }>;
    next_offset?: number;
    seq: number;
    session_id: string;
    total_bytes?: number;
  };
  };
  "session.label_item": {
    params: {
    item_id?: string;
    label: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    item_id: string;
    label?: string;
  };
  };
  "session.list": {
    params: {
    all?: boolean;
    archived?: boolean;
    cursor?: string;
    cwd?: string;
    limit?: number;
    loaded?: boolean;
    parent_session_id?: string;
  };
    result: {
    data: Array<{
      archived?: boolean;
      created_at_ms: number;
      cwd: string;
      ephemeral?: boolean;
      leaf_entry_id?: string;
      loaded: boolean;
      name?: string;
      name_revision?: number;
      parent_session_id?: string;
      path?: string;
      session_epoch?: string;
      session_id: string;
      source_leaf_entry_id?: string;
      status?: "idle" | "busy";
      updated_at_ms: number;
    }>;
    next_cursor?: string;
  };
  };
  "session.list_items": {
    params: {
    branch?: "current" | "all";
    cursor?: string;
    direction?: "asc" | "desc";
    limit?: number;
    record_kinds?: Array<string>;
    types?: Array<"user_message" | "assistant_message" | "tool_call" | "custom" | "compaction" | "record">;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    data: Array<{
      archived?: boolean;
      arguments?: unknown;
      at_entry_id?: string;
      availability?: string;
      data?: unknown;
      entry_id: string;
      item_id: string;
      kind?: string;
      matched_at_ms?: number;
      message?: Record<string, unknown>;
      name?: string;
      parent_entry_id?: string;
      position?: {
        seq: number;
        text_offset: number;
      };
      provider_call_id?: string;
      rank?: {
        document_length: number;
        match_count: number;
      };
      result_entry_id?: string;
      session_created_at_ms?: number;
      session_id?: string;
      snippet?: string;
      summary?: string;
      surface?: string;
      title?: string;
      tokens_after?: number;
      tokens_before?: number;
      tool_call_id?: string;
      type: "user_message" | "assistant_message" | "tool_call" | "custom" | "compaction" | "record";
      updated_at_ms?: number;
    }>;
    leaf_entry_id?: string;
    next_cursor?: string;
  };
  };
  "session.list_records": {
    params: {
    branch?: "current" | "all";
    cursor?: string;
    kind: string;
    limit?: number;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    data: Array<unknown>;
    next_cursor?: string;
  };
  };
  "session.load": {
    params: {
    path?: string;
    session_id?: string;
    subscribe?: boolean;
  };
    result: {
    archived?: boolean;
    created_at_ms: number;
    cwd: string;
    ephemeral?: boolean;
    leaf_entry_id?: string;
    loaded: boolean;
    name?: string;
    name_revision?: number;
    parent_session_id?: string;
    path?: string;
    session_epoch: string;
    session_id: string;
    status?: "idle" | "busy";
    updated_at_ms: number;
  };
  };
  "session.rewind": {
    params: {
    before_item_id?: string;
    expected_epoch?: string;
    restore_files?: boolean;
    session_id: string;
    summarize?: boolean;
  };
    result: {
    archived?: boolean;
    created_at_ms: number;
    cwd: string;
    ephemeral?: boolean;
    leaf_entry_id?: string;
    loaded: boolean;
    name?: string;
    name_revision?: number;
    parent_session_id?: string;
    path?: string;
    session_epoch: string;
    session_id: string;
    status?: "idle" | "busy";
    updated_at_ms: number;
  };
  };
  "session.search": {
    params: {
    cursor?: string;
    event_filters?: {
      event_types?: Array<string>;
      from_ms?: number;
      seq_from?: number;
      seq_to?: number;
      surfaces?: Array<"current" | "shadowed" | "log_only">;
      to_ms?: number;
    };
    filters?: {
      archived?: boolean;
      availability?: Array<"live" | "persisted">;
      created_from_ms?: number;
      created_to_ms?: number;
      exclude_session_id?: string;
      exclude_session_ids?: Array<string>;
      include_root_sessions?: boolean;
      parent_session_ids?: Array<string>;
      session_ids?: Array<string>;
    };
    limit?: number;
    query?: string;
    sort_direction?: "asc" | "desc";
    sort_key?: "relevance" | "created_at_ms" | "updated_at_ms";
    step_bound?: boolean;
    title_query?: string;
  };
    result: {
    corpus_revision: string;
    data: Array<{
      archived?: boolean;
      availability?: string;
      item_id?: string;
      matched_at_ms?: number;
      position: {
        seq: number;
        text_offset: number;
      };
      rank?: {
        document_length: number;
        match_count: number;
      };
      session_created_at_ms?: number;
      session_id: string;
      snippet: string;
      surface?: string;
      title: string;
      type?: string;
      updated_at_ms?: number;
    }>;
    incomplete: boolean;
    next_cursor?: string;
  };
  };
  "session.search_items": {
    params: {
    cursor?: string;
    event_filters?: {
      event_types?: Array<string>;
      from_ms?: number;
      seq_from?: number;
      seq_to?: number;
      surfaces?: Array<"current" | "shadowed" | "log_only">;
      to_ms?: number;
    };
    filters?: {
      archived?: boolean;
      availability?: Array<"live" | "persisted">;
      created_from_ms?: number;
      created_to_ms?: number;
      exclude_session_id?: string;
      exclude_session_ids?: Array<string>;
      include_root_sessions?: boolean;
      parent_session_ids?: Array<string>;
      session_ids?: Array<string>;
    };
    limit?: number;
    query?: string;
    session_id: string;
    sort_direction?: "asc" | "desc";
    sort_key?: "relevance" | "created_at_ms" | "updated_at_ms";
    step_bound?: boolean;
    title_query?: string;
  };
    result: {
    corpus_revision: string;
    data: Array<{
      archived?: boolean;
      arguments?: unknown;
      at_entry_id?: string;
      availability?: string;
      data?: unknown;
      entry_id: string;
      item_id: string;
      kind?: string;
      matched_at_ms?: number;
      message?: Record<string, unknown>;
      name?: string;
      parent_entry_id?: string;
      position?: {
        seq: number;
        text_offset: number;
      };
      provider_call_id?: string;
      rank?: {
        document_length: number;
        match_count: number;
      };
      result_entry_id?: string;
      session_created_at_ms?: number;
      session_id?: string;
      snippet?: string;
      summary?: string;
      surface?: string;
      title?: string;
      tokens_after?: number;
      tokens_before?: number;
      tool_call_id?: string;
      type: "user_message" | "assistant_message" | "tool_call" | "custom" | "compaction" | "record";
      updated_at_ms?: number;
    }>;
    incomplete: boolean;
    next_cursor?: string;
  };
  };
  "session.snapshot": {
    params: {
    before_item_id?: string;
    effort?: string;
    expected_epoch?: string;
    initiating_tool_call_id?: string;
    last_completed_turns?: number;
    model?: string;
    name?: string;
    request_id?: string;
    session_id: string;
  };
    result: {
    archived?: boolean;
    created_at_ms: number;
    cwd: string;
    ephemeral?: boolean;
    leaf_entry_id?: string;
    loaded: boolean;
    name?: string;
    name_revision?: number;
    parent_session_id?: string;
    path?: string;
    session_epoch?: string;
    session_id: string;
    source_leaf_entry_id?: string;
    status?: "idle" | "busy";
    updated_at_ms: number;
  };
  };
  "session.trace": {
    params: {
    session_id: string;
  };
    result: {
    ancestors: Array<{
      created_at_ms?: number;
      session_id: string;
      title_available: boolean;
    }>;
    complete: boolean;
    descendants: Array<Record<string, unknown>>;
    incomplete: boolean;
    metadata_only: boolean;
    parent_boundary: boolean;
    root?: {
      created_at_ms?: number;
      session_id: string;
      title_available: boolean;
    };
    scope: string;
    target: {
      created_at_ms?: number;
      session_id: string;
      title_available: boolean;
    };
  };
  };
  "session.trace_item": {
    params: {
    item_id: string;
    session_id: string;
  };
    result: {
    availability: string;
    created_at_ms?: number;
    derived_event_seqs: Array<number>;
    entry_id?: string;
    incomplete: boolean;
    item_id: string;
    replaced_by?: number;
    replaced_event_seqs: Array<number>;
    replacement_chain: Array<number>;
    result_entry_id?: string;
    role?: string;
    seq: number;
    session_id: string;
    source_event_seqs: Array<number>;
    summary: string;
    surface: string;
    type: string;
  };
  };
  "session.unarchive": {
    params: {
    session_id: string;
  };
    result: Record<string, never>;
  };
  "session.update": {
    params: {
    expected_revision?: number;
    name: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    archived?: boolean;
    created_at_ms: number;
    cwd: string;
    ephemeral?: boolean;
    leaf_entry_id?: string;
    loaded: boolean;
    name?: string;
    name_revision?: number;
    parent_session_id?: string;
    path?: string;
    session_epoch: string;
    session_id: string;
    status?: "idle" | "busy";
    updated_at_ms: number;
  };
  };
  shutdown: {
    params: Record<string, never>;
    result: Record<string, unknown>;
  };
  "spill.delete": {
    params: {
    spill_id: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: Record<string, never>;
  };
  "spill.read": {
    params: {
    encoding?: "text" | "base64";
    limit?: number;
    offset?: number;
    spill_id: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    content?: string;
    data_base64?: string;
    next_offset?: number;
    size?: number;
  };
  };
  "spill.save": {
    params: {
    content?: string;
    data_base64?: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    size: number;
    spill_id: string;
  };
  };
  "state.compare_exchange": {
    params: {
    namespace: string;
    expected_revision: number;
    value: unknown;
    delete?: boolean;
  };
    result: {
    status: "ok";
    snapshot: {
      namespace: string;
      revision: number;
      exists: boolean;
      value: unknown;
    };
  } | {
    status: "conflict";
    snapshot: {
      namespace: string;
      revision: number;
      exists: boolean;
      value: unknown;
    };
  } | {
    status: "rejected";
    error: {
      code: "invalid_request" | "invalid_namespace" | "invalid_value" | "read_only" | "denied" | "cancelled" | "lock_timeout" | "corrupt" | "unsupported_version" | "revision_exhausted" | "io" | "unknown_state";
      message: string;
    };
  };
  };
  "state.snapshot": {
    params: {
    namespace: string;
  };
    result: {
    status: "ok";
    snapshot: {
      namespace: string;
      revision: number;
      exists: boolean;
      value: unknown;
    };
  } | {
    status: "rejected";
    error: {
      code: "invalid_request" | "invalid_namespace" | "invalid_value" | "read_only" | "denied" | "cancelled" | "lock_timeout" | "corrupt" | "unsupported_version" | "revision_exhausted" | "io" | "unknown_state";
      message: string;
    };
  };
  };
  "status.get": {
    params: Record<string, never>;
    result: {
    cwd: string;
    last_action?: string;
    message: string;
    model?: string;
    pid: number;
    seq: number;
    session: {
      path?: string;
      resume?: Array<string>;
      session_id?: string;
    };
    state: "idle" | "working" | "blocked";
    tokens?: number;
    tool_count?: number;
  };
  };
  "subagent.cancel": {
    params: {
    subagent_id: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: Record<string, never>;
  };
  "subagent.get": {
    params: {
    subagent_id: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    ended_at_ms?: number;
    error?: {
      code: string;
      data?: unknown;
      message: string;
    };
    error_kind?: string;
    label?: string;
    name?: string;
    parent_session_id?: string;
    run_id?: string;
    seq?: number;
    started_at_ms: number;
    status: "running" | "completed" | "failed" | "cancelled" | "interrupted";
    subagent_id: string;
    task?: string;
    type?: string;
  };
  };
  "subagent.get_transcript": {
    params: {
    subagent_id: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    active_items?: Array<Record<string, unknown>>;
    active_turn?: Record<string, unknown>;
    error?: {
      code: string;
      data?: unknown;
      message: string;
    };
    has_session_file: boolean;
    live: boolean;
    messages?: Array<Record<string, unknown>>;
    queue?: Record<string, unknown>;
    seq?: number;
    session_epoch?: string;
    state?: string;
    status: "running" | "completed" | "failed" | "cancelled" | "interrupted";
    status_info?: Record<string, unknown>;
    subagent_id: string;
  };
  };
  "subagent.list": {
    params: {
    cursor?: string;
    limit?: number;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    data: Array<{
      ended_at_ms?: number;
      error?: {
        code: string;
        data?: unknown;
        message: string;
      };
      error_kind?: string;
      label?: string;
      name?: string;
      parent_session_id?: string;
      run_id?: string;
      seq?: number;
      started_at_ms: number;
      status: "running" | "completed" | "failed" | "cancelled" | "interrupted";
      subagent_id: string;
      task?: string;
      type?: string;
    }>;
    next_cursor?: string;
  };
  };
  "subagent.list_types": {
    params: {
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    data: Array<{
      description: string;
      disallowed_tools?: Array<string>;
      effort?: string;
      model?: string;
      name: string;
      skills?: Array<string>;
      system?: string;
      tools?: Array<string>;
      when_to_use?: string;
    }>;
  };
  };
  "subagent.register_type": {
    params: {
    definition: {
      description: string;
      disallowed_tools?: Array<string>;
      effort?: string;
      model?: string;
      name: string;
      skills?: Array<string>;
      system?: string;
      tools?: Array<string>;
      when_to_use?: string;
    };
    replace?: boolean;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    registration_id: string;
  };
  };
  "subagent.resume": {
    params: {
    prompt: string;
    subagent_id: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    ended_at_ms?: number;
    error?: {
      code: string;
      data?: unknown;
      message: string;
    };
    error_kind?: string;
    label?: string;
    name?: string;
    parent_session_id?: string;
    run_id?: string;
    seq?: number;
    started_at_ms: number;
    status: "running" | "completed" | "failed" | "cancelled" | "interrupted";
    subagent_id: string;
    task?: string;
    type?: string;
  };
  };
  "subagent.start": {
    params: {
    config?: Record<string, unknown>;
    cwd?: string;
    effort?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
    fork?: "none" | "all" | number;
    label?: string;
    messages?: Array<Record<string, unknown>>;
    model?: string;
    name?: string;
    output_schema?: Record<string, unknown>;
    params?: Record<string, unknown>;
    persona?: string;
    phase?: string;
    prompt: string;
    run_id?: string;
    sections?: Array<Record<string, unknown>>;
    seq?: number;
    skills?: Array<string>;
    system?: string;
    task?: string;
    tools?: Array<string>;
    type?: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    ended_at_ms?: number;
    error?: {
      code: string;
      data?: unknown;
      message: string;
    };
    error_kind?: string;
    label?: string;
    name?: string;
    parent_session_id?: string;
    run_id?: string;
    seq?: number;
    started_at_ms: number;
    status: "running" | "completed" | "failed" | "cancelled" | "interrupted";
    subagent_id: string;
    task?: string;
    type?: string;
  };
  };
  "subagent.steer": {
    params: {
    subagent_id: string;
    text: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: Record<string, never>;
  };
  "subagent.wait": {
    params: {
    subagent_id: string;
    timeout_ms?: number;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    error?: {
      code: string;
      data?: unknown;
      message: string;
    };
    error_kind?: string;
    final_status?: Record<string, unknown>;
    messages?: Array<Record<string, unknown>>;
    status: "running" | "completed" | "failed" | "cancelled" | "interrupted";
    stop_reason?: string;
    subagent_id: string;
    text?: string;
    timed_out: boolean;
    truncated?: boolean;
    usage?: Record<string, unknown>;
  };
  };
  "tasks.get": {
    params: {
    task_id: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    description?: string;
    ended_at_ms?: number;
    error?: string;
    kind: "subagent" | "workflow";
    label: string;
    last_action?: string;
    meta?: Record<string, unknown>;
    metrics?: Record<string, unknown>;
    parent_id?: string;
    phase?: string;
    run_id?: string;
    seq?: number;
    session_id?: string;
    started_at_ms: number;
    status: "running" | "completed" | "failed" | "cancelled" | "interrupted";
    subagent_id?: string;
    summary?: string;
    task_id: string;
    tokens?: number;
    tool_count?: number;
    type?: string;
    waiting?: boolean;
    waiting_reason?: string;
  };
  };
  "tasks.list": {
    params: {
    include_finished?: boolean;
    kind?: "subagent" | "workflow";
    parent_id?: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    data: Array<{
      description?: string;
      ended_at_ms?: number;
      error?: string;
      kind: "subagent" | "workflow";
      label: string;
      last_action?: string;
      meta?: Record<string, unknown>;
      metrics?: Record<string, unknown>;
      parent_id?: string;
      phase?: string;
      run_id?: string;
      seq?: number;
      session_id?: string;
      started_at_ms: number;
      status: "running" | "completed" | "failed" | "cancelled" | "interrupted";
      subagent_id?: string;
      summary?: string;
      task_id: string;
      tokens?: number;
      tool_count?: number;
      type?: string;
      waiting?: boolean;
      waiting_reason?: string;
    }>;
  };
  };
  "terminal.close": {
    params: {
    grace_ms?: number;
    terminal_id: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    alternate_screen?: boolean;
    cols: number;
    command_exit_code?: number;
    exit_code?: number;
    exit_signal?: number;
    name?: string;
    output_offset: number;
    pid?: number;
    prompt_seq?: number;
    rows: number;
    screen?: string;
    status: "running" | "completed" | "failed" | "cancelled";
    terminal_id: string;
    truncated: boolean;
    view_truncated?: boolean;
  };
  };
  "terminal.create": {
    params: {
    args?: Array<string>;
    buffer_bytes?: number;
    cmd?: string;
    cols?: number;
    cwd?: string;
    emulate?: boolean;
    env?: Record<string, string>;
    name?: string;
    rows?: number;
    scrollback_lines?: number;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    alternate_screen?: boolean;
    cols: number;
    command_exit_code?: number;
    exit_code?: number;
    exit_signal?: number;
    name?: string;
    output_offset: number;
    pid?: number;
    prompt_seq?: number;
    rows: number;
    screen?: string;
    status: "running" | "completed" | "failed" | "cancelled";
    terminal_id: string;
    truncated: boolean;
    view_truncated?: boolean;
  };
  };
  "terminal.list": {
    params: {
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    data: Array<{
      alternate_screen?: boolean;
      cols: number;
      command_exit_code?: number;
      exit_code?: number;
      exit_signal?: number;
      name?: string;
      output_offset: number;
      pid?: number;
      prompt_seq?: number;
      rows: number;
      screen?: string;
      status: "running" | "completed" | "failed" | "cancelled";
      terminal_id: string;
      truncated: boolean;
      view_truncated?: boolean;
    }>;
  };
  };
  "terminal.read": {
    params: {
    count?: number;
    max_bytes?: number;
    offset?: number;
    output_offset?: number;
    screen?: boolean;
    terminal_id: string;
    wait_ms?: number;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    alternate_screen?: boolean;
    cols: number;
    command_exit_code?: number;
    exit_code?: number;
    exit_signal?: number;
    line_begin: number;
    line_end: number;
    name?: string;
    next_output_offset: number;
    output_offset: number;
    pid?: number;
    prompt_seq?: number;
    rows: number;
    screen?: string;
    status: "running" | "completed" | "failed" | "cancelled";
    terminal_id: string;
    text: string;
    total_lines: number;
    truncated: boolean;
    view_truncated?: boolean;
  };
  };
  "terminal.resize": {
    params: {
    cols: number;
    rows: number;
    terminal_id: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: Record<string, never>;
  };
  "terminal.send": {
    params: {
    max_bytes?: number;
    screen?: boolean;
    submit?: boolean;
    terminal_id: string;
    text?: string;
    wait_ms?: number;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    alternate_screen?: boolean;
    cols: number;
    command_exit_code?: number;
    exit_code?: number;
    exit_signal?: number;
    name?: string;
    next_output_offset: number;
    output: string;
    output_offset: number;
    pid?: number;
    prompt_seq?: number;
    rows: number;
    screen?: string;
    status: "running" | "completed" | "failed" | "cancelled";
    terminal_id: string;
    timed_out: boolean;
    truncated: boolean;
    view_truncated?: boolean;
  };
  };
  "terminal.signal": {
    params: {
    signal: "SIGINT" | "SIGTERM" | "SIGKILL" | "SIGTSTP" | "SIGHUP";
    terminal_id: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: Record<string, never>;
  };
  "theme.cancel_preview": {
    params: Record<string, never>;
    result: {
    active: string;
    appearance: "dark" | "light";
    component: unknown;
    dark: string;
    icons: Record<string, string>;
    light: string;
    preference: string;
    preview?: string;
    revision: number;
    styles: Record<string, Record<string, unknown>>;
    syntax?: string;
  };
  };
  "theme.get": {
    params: Record<string, never>;
    result: {
    active: string;
    appearance: "dark" | "light";
    component: unknown;
    dark: string;
    icons: Record<string, string>;
    light: string;
    preference: string;
    preview?: string;
    revision: number;
    styles: Record<string, Record<string, unknown>>;
    syntax?: string;
  };
  };
  "theme.list": {
    params: Record<string, never>;
    result: {
    data: Array<{
      label: string;
      name: string;
      origin: string;
      variants: Array<"dark" | "light">;
    }>;
  };
  };
  "theme.preview": {
    params: {
    theme: string;
  };
    result: {
    active: string;
    appearance: "dark" | "light";
    component: unknown;
    dark: string;
    icons: Record<string, string>;
    light: string;
    preference: string;
    preview?: string;
    revision: number;
    styles: Record<string, Record<string, unknown>>;
    syntax?: string;
  };
  };
  "theme.register": {
    params: {
    definition: {
      base?: "dark" | "light";
      icons?: Record<string, string>;
      label?: string;
      name: string;
      palette?: Record<string, string>;
      styles?: Record<string, {
        bg?: string;
        bold?: boolean;
        dim?: boolean;
        fg?: string;
        italic?: boolean;
        reverse?: boolean;
        strike?: boolean;
        underline?: boolean;
      }>;
      syntax?: string;
      variants?: {
        dark: {
          base?: "dark" | "light";
          palette?: Record<string, string>;
          styles?: Record<string, {
            bg?: string;
            bold?: boolean;
            dim?: boolean;
            fg?: string;
            italic?: boolean;
            reverse?: boolean;
            strike?: boolean;
            underline?: boolean;
          }>;
          syntax?: string;
        };
        light: {
          base?: "dark" | "light";
          palette?: Record<string, string>;
          styles?: Record<string, {
            bg?: string;
            bold?: boolean;
            dim?: boolean;
            fg?: string;
            italic?: boolean;
            reverse?: boolean;
            strike?: boolean;
            underline?: boolean;
          }>;
          syntax?: string;
        };
      };
    };
    scope?: "all" | "session";
    session_id?: string;
  };
    result: {
    registration_id: string;
  };
  };
  "theme.register_override": {
    params: {
    layer_id: string;
    styles: Record<string, {
      bg?: string;
      bold?: boolean;
      dim?: boolean;
      fg?: string;
      italic?: boolean;
      reverse?: boolean;
      strike?: boolean;
      underline?: boolean;
    }>;
    scope?: "all" | "session";
    session_id?: string;
  };
    result: {
    registration_id: string;
  };
  };
  "theme.select": {
    params: {
    save?: boolean;
    theme: string;
  };
    result: {
    active: string;
    appearance: "dark" | "light";
    component: unknown;
    dark: string;
    icons: Record<string, string>;
    light: string;
    preference: string;
    preview?: string;
    revision: number;
    styles: Record<string, Record<string, unknown>>;
    syntax?: string;
  };
  };
  "tools.register": {
    params: {
    access?: Array<{
      kind: "file";
      op: "read" | "write" | "create" | "delete";
      path_arg: string;
      recursive: boolean;
    }>;
    concurrency_safe?: boolean;
    description: string;
    exposure?: "direct" | "deferred" | "nested";
    guidelines?: Array<string>;
    idempotent?: boolean;
    name: string;
    parameters: Record<string, unknown>;
    replace?: boolean;
    side_effect?: "read" | "write" | "external";
    snippet?: string;
    target?: "local" | Array<"fs" | "proc" | "pty">;
    timeout_ms?: number;
    callbacks: Array<"execute">;
    scope?: "all" | "session";
    session_id?: string;
  };
    result: {
    registration_id: string;
  };
  };
  "ui.attach": {
    params: {
    session_id: string;
    responder?: boolean | null;
    takeover?: Array<string>;
    viewport?: {
      width?: number | null;
      height?: number | null;
      supports_images?: boolean | null;
      supports_artifact_images?: boolean | null;
    } | null;
  };
    result: {
    session_id: string;
    session_epoch: string;
    responder: boolean;
    takeover: Array<string>;
    snapshot: {
      widgets?: Array<{
        session_id?: string | null;
        widget_id: string;
        slot: string;
        order?: number;
        node?: unknown;
      }>;
      statuses?: Array<{
        session_id?: string | null;
        status_id: string;
        align: string;
        order?: number;
        keep?: boolean;
        node?: unknown;
      }>;
      working?: {
        label?: string | null;
        detail?: string | null;
        background?: boolean;
      } | null;
      editor_config?: {
        session_id?: string | null;
        prompt?: string | null;
        placeholder?: string | null;
        busy_placeholder?: string | null;
        border?: string | null;
        suggestion?: string | null;
      } | null;
      editor_hint?: string | null;
      editor_state: {
        session_id?: string | null;
        text: string;
        cursor: number;
        shell_mode?: boolean;
        image_markers?: Array<string>;
        attachments?: Array<{
          attachment_id: string;
          label?: string | null;
          mime_type?: string | null;
          width?: number | null;
          height?: number | null;
        }>;
        external_editor_running?: boolean;
        revision: number;
      };
      overlays?: Array<{
        session_id?: string | null;
        title: string;
        node?: unknown;
        open: boolean;
        context?: string | null;
        opening_id?: string | null;
      }>;
      flags?: Record<string, boolean>;
    };
  };
  };
  "ui.call_keymap": {
    params: {
    action?: string;
    context?: string;
    key?: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    action?: string;
    context?: string;
    declined: boolean;
    handled: boolean;
    masked: boolean;
    reason?: string;
  };
  };
  "ui.cancel_markdown": {
    params: {
    document_id: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: Record<string, never>;
  };
  "ui.claim_draft": {
    params: {
    draft_id: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    claimed: boolean;
  };
  };
  "ui.close_overlay": {
    params: {
    session_id: string;
    title?: string | null;
    opening_id?: string | null;
  };
    result: {
    session_id: string;
    closed: boolean;
    title?: string | null;
    opening_id?: string | null;
  };
  };
  "ui.delete_keymap": {
    params: {
    context: string;
    key: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    context: string;
    key: string;
  };
  };
  "ui.delete_markdown": {
    params: {
    document_id: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: Record<string, never>;
  };
  "ui.detach": {
    params: {
    session_id: string;
  };
    result: {
    session_id: string;
  };
  };
  "ui.get_keymap": {
    params: {
    context?: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    actions: Array<{
      contexts?: Array<string>;
      core?: boolean;
      desc?: string;
      essential?: boolean;
      keys?: Array<string>;
      name: string;
    }>;
    bindings: Array<{
      action: string | boolean;
      active: boolean;
      context: string;
      declines: boolean;
      desc?: string;
      key: string;
      key_label: string;
      rank: string;
      unbound: boolean;
      when: Array<string>;
    }>;
    conflicts: {
      missing_essential: Array<{
        action: string;
        context: string;
      }>;
      unbound_essential: Array<{
        action: string;
        context: string;
      }>;
    };
    contexts: Array<{
      bindable: boolean;
      chain: Array<string>;
      core: boolean;
      name: string;
      parents: Array<string>;
    }>;
  };
  };
  "ui.get_markdown": {
    params: {
    document_id: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    diagnostic?: string;
    document_id: string;
    enhanced: boolean;
    expanded_node: Record<string, unknown>;
    node: Record<string, unknown>;
    pending: number;
    render_seq: number;
    revision: number;
    session_epoch?: string;
    session_id?: string;
    source: string;
    supports_artifact_images: boolean;
  };
  };
  "ui.get_select_preview": {
    params: {
    index: number;
    select_id: string;
    tab?: number;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    preview?: string | Record<string, unknown>;
  };
  };
  "ui.invalidate": {
    params: {
    component?: string;
    viewport?: {
      height?: number;
      supports_artifact_images?: boolean;
      supports_images?: boolean;
      width?: number;
    };
    session_id: string;
    expected_epoch?: string;
  };
    result: Record<string, never>;
  };
  "ui.invalidate_presentations": {
    params: {
    session_id: string;
    expected_epoch?: string;
  };
    result: Record<string, never>;
  };
  "ui.list_markdown_presenters": {
    params: Record<string, never>;
    result: {
    data: Array<{
      language: string;
      preview: boolean;
      requires_artifact_images: boolean;
      timeout_ms: number;
    }>;
  };
  };
  "ui.register_entry_renderer": {
    params: {
    kind: string;
    callbacks: Array<"render">;
    scope?: "all" | "session";
    session_id?: string;
  };
    result: {
    registration_id: string;
  };
  };
  "ui.register_markdown_transform": {
    params: {
    message_types?: Array<"user" | "assistant" | "assistant-reasoning" | "custom" | "summary" | "changelog">;
    callbacks: Array<"transform">;
    scope?: "all" | "session";
    session_id?: string;
  };
    result: {
    registration_id: string;
  };
  };
  "ui.render_markdown": {
    params: {
    base_node?: Record<string, unknown>;
    document_id: string;
    replay?: boolean;
    source: string;
    viewport?: {
      height?: number;
      supports_artifact_images?: boolean;
      supports_images?: boolean;
      width?: number;
    };
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    diagnostic?: string;
    document_id: string;
    enhanced: boolean;
    expanded_node: Record<string, unknown>;
    node: Record<string, unknown>;
    pending: number;
    render_seq: number;
    revision: number;
    session_epoch?: string;
    session_id?: string;
    source: string;
    supports_artifact_images: boolean;
  };
  };
  "ui.send_editor": {
    params: {
    attachments?: Array<Record<string, unknown>>;
    mode?: "prompt" | "steer" | "follow_up";
    text?: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    handled: boolean;
    result?: Record<string, unknown>;
    revision: number;
  };
  };
  "ui.set_external_editor": {
    params: {
    action: "start" | "commit" | "cancel";
    text?: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    program?: string;
    revision: number;
    running: boolean;
    text: string;
  };
  };
  "ui.set_keymap": {
    params: {
    action: string | boolean;
    context: string;
    desc?: string;
    key: string;
    priority?: number;
    unique?: boolean;
    when?: Array<string>;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    registration_id: string;
  };
  };
  "ui.settle_draft": {
    params: {
    action: "restore" | "discard";
    draft_id: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    settled: boolean;
  };
  };
  "ui.transform_markdown": {
    params: {
    available_width?: number;
    created_at_ms?: number;
    is_streaming?: boolean;
    message_id?: string;
    message_type?: "user" | "assistant" | "assistant-reasoning" | "custom" | "summary" | "changelog";
    text: string;
  };
    result: {
    text: string;
  };
  };
  "ui.update_editor": {
    params: {
    attachments?: Array<{
      attachment_id: string;
      height?: number;
      label?: string;
      mime_type?: string;
      width?: number;
    }>;
    image_markers?: Array<string>;
    offset?: number;
    shell_mode?: boolean;
    text: string;
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    attachments?: Array<{
      attachment_id: string;
      height?: number;
      label?: string;
      mime_type?: string;
      width?: number;
    }>;
    external_editor_running: boolean;
    image_markers?: Array<string>;
    offset: number;
    revision: number;
    shell_mode: boolean;
    text: string;
  };
  };
  "usage.get": {
    params: {
    session_id: string;
    expected_epoch?: string;
  };
    result: {
    context_tokens: number;
    rate_limits: Record<string, {
      credits?: string;
      limit_name?: string;
      primary?: {
        reset_at_ms?: number;
        used_percent: number;
        window_minutes?: number;
        [key: string]: unknown;
      };
      reached?: string;
      received_at_ms: number;
      secondary?: {
        reset_at_ms?: number;
        used_percent: number;
        window_minutes?: number;
        [key: string]: unknown;
      };
      [key: string]: unknown;
    }>;
    totals: {
      cache_read: number;
      cache_write: number;
      cache_write_1h?: number;
      cost: number;
      cost_unknown?: boolean;
      descendants?: {
        cache_read: number;
        cache_write: number;
        cache_write_1h?: number;
        cost: number;
        cost_unknown: boolean;
        input: number;
        output: number;
        reasoning?: number;
        requests: number;
        runs?: number;
        subscription_requests: number;
      };
      input: number;
      last_cache_read: number;
      last_context: number;
      output: number;
      reasoning?: number;
      requests: number;
      side_requests: number;
      subscription_requests: number;
    };
  };
  };
  "web.fetch": {
    params: {
    timeout_ms?: number;
    url: string;
  };
    result: {
    content: string;
    content_type?: string;
    requested_url: string;
    status?: number;
    truncated?: boolean;
    url?: string;
  };
  };
  "web.list_providers": {
    params: {
    kind: "search" | "fetch";
  };
    result: {
    data: Array<{
      available: boolean;
      provider_id: string;
      selected: boolean;
      unconfined: boolean;
    }>;
    reason?: string;
  };
  };
  "web.register_fetch": {
    params: {
    provider_id: string;
    unconfined?: boolean;
    callbacks: Array<"fetch">;
    scope?: "all" | "session";
    session_id?: string;
  };
    result: {
    registration_id: string;
  };
  };
  "web.register_search": {
    params: {
    provider_id: string;
    unconfined?: boolean;
    callbacks: Array<"search">;
    scope?: "all" | "session";
    session_id?: string;
  };
    result: {
    registration_id: string;
  };
  };
  "web.search": {
    params: {
    queries: Array<string>;
    timeout_ms?: number;
  };
    result: {
    content?: string;
    data: Array<{
      published_at_ms?: number;
      snippet?: string;
      summary?: string;
      title?: string;
      url: string;
    }>;
    truncated?: boolean;
  };
  };
  "webserver.get": {
    params: Record<string, never>;
    result: {
    host?: string;
    port?: number;
    running: boolean;
    tls?: boolean;
    trusted_hosts?: Array<string>;
    url?: string;
    ws_url?: string;
  };
  };
  "webserver.list_assets": {
    params: Record<string, never>;
    result: {
    data: Array<{
      asset_epoch: string;
      asset_id: string;
      branch?: string;
      commit?: string;
      content_hash?: string;
      content_hash_status: "matched" | "mismatch" | "skipped" | "absent";
      dir: string;
      dirty?: boolean;
      dist_digest?: string;
      fallback?: string;
      index?: string;
      local?: boolean;
      locked_commit?: string;
      plugin?: string;
      prefix: string;
      provenance_status: "release_verified" | "commit_pin" | "local_dev" | "unverified" | "mismatch";
      release_tag?: string;
      source_commit?: string;
    }>;
  };
  };
  "webserver.list_panels": {
    params: {
    session_id?: string;
  };
    result: {
    data: Array<{
      asset_epoch?: string;
      dist_digest?: string;
      entry: string;
      entry_url: string;
      icon?: string;
      methods: Array<string>;
      order: number;
      panel_id: string;
      plugin: string;
      provenance?: {
        branch?: string;
        commit?: string;
        dirty?: boolean;
        local?: boolean;
        locked_commit?: string;
        release_tag?: string;
        source_commit?: string;
        status: string;
      };
      ready: boolean;
      requires_services: Array<{
        capabilities?: Array<string>;
        methods?: Array<string>;
        optional_methods?: Array<string>;
        service: string;
      }>;
      scope: "session" | "host";
      slot: string;
      title: string;
      unavailable_reason?: string;
    }>;
  };
  };
  "webserver.list_routes": {
    params: Record<string, never>;
    result: {
    data: Array<{
      method: string;
      owner_session_id?: string;
      path: string;
      plugin?: string;
      route_id: string;
    }>;
  };
  };
  "webserver.register_assets": {
    params: {
    dir: string;
    fallback?: string;
    index?: string;
    prefix?: string;
  };
    result: {
    registration_id: string;
  };
  };
  "webserver.register_panel": {
    params: {
    entry: string;
    icon?: string;
    order?: number;
    panel_id: string;
    requires_services?: Array<{
      capabilities?: Array<string>;
      methods?: Array<string>;
      optional_methods?: Array<string>;
      service: string;
    }>;
    scope?: "session" | "host";
    slot: string;
    title: string;
  };
    result: {
    registration_id: string;
  };
  };
  "webserver.register_route": {
    params: {
    method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "ANY";
    path: string;
    callbacks: Array<"handle">;
  };
    result: {
    registration_id: string;
  };
  };
  "workspace.get": {
    params: {
    cwd: string;
  };
    result: {
    dirs: Array<string>;
    root: string;
    trusted: boolean;
  };
  };
  "workspace.set_trust": {
    params: {
    save?: boolean;
    trusted: boolean;
    cwd: string;
  };
    result: Record<string, never>;
  };
}

export interface RpcCallbacks {
  "approval.request": {
    params: {
    session_id: string;
    turn_id?: string | null;
    kind: string;
    approval_id?: string | null;
    tool_call_id?: string | null;
    tool?: string | null;
    arguments?: unknown;
    command?: string | null;
    command_argv?: Array<string> | null;
    diff?: string | null;
    host?: string | null;
    cwd: string;
    environment?: string | null;
    reason?: string | null;
    side_effect?: string | null;
    unconfined?: boolean;
    proposed_amendment?: unknown;
    session_allowed?: boolean | null;
    requested_permissions?: {
      read?: Array<string> | null;
      write?: Array<string> | null;
      network?: boolean | Array<string> | null;
    } | null;
    scope?: "turn" | "session" | null;
    origin?: {
      subagent_id?: string | null;
      agent_id?: string | null;
      name?: string | null;
      label?: string | null;
      task?: string | null;
      run_id?: string | null;
      phase?: string | null;
      parent_session_id?: string | null;
      parent_session_epoch?: string | null;
    } | null;
  };
    result: {
    decision: "allow" | "allow_session" | "allow_amend" | "deny" | "abort";
    permissions?: {
      read?: Array<string> | null;
      write?: Array<string> | null;
      network?: boolean | Array<string> | null;
    };
    scope?: "turn" | "session";
    amendment?: unknown;
    reason?: string | null;
  };
  };
  "callback.call": {
    params: {
    registration_id: string;
    callback: string;
    session_id?: string | null;
    turn_id?: string | null;
    tool_call_id?: string | null;
    caller_id?: string | null;
    arguments: unknown;
  };
    result: unknown;
  };
  "mcp.elicitation": {
    params: {
    session_id: string;
    turn_id?: string | null;
    server: string;
    request_id?: unknown;
    mode?: string | null;
    message?: string;
    requested_schema?: unknown;
    url?: string | null;
    elicitation_id?: string | null;
    _meta?: unknown;
  };
    result: {
    action: "accept" | "decline" | "cancel";
    content?: unknown;
  };
  };
  "ui.confirm": {
    params: {
    session_id?: string | null;
    prompt: string;
    default?: boolean | null;
  };
    result: {
    confirmed?: boolean | null;
    reason?: string | null;
  };
  };
  "ui.editor": {
    params: {
    session_id?: string | null;
    title?: string;
    prefill?: string;
  };
    result: {
    text?: string | null;
    reason?: string | null;
  };
  };
  "ui.input": {
    params: {
    session_id?: string | null;
    title?: string;
    placeholder?: string;
    default?: string | null;
    secret?: boolean;
  };
    result: {
    text?: string | null;
    reason?: string | null;
  };
  };
  "ui.questions": {
    params: {
    session_id?: string | null;
    title?: string | null;
    questions: Array<{
      question_id: string;
      header?: string | null;
      question: string;
      options: Array<{
        label: string;
        description?: string | null;
        recommended?: boolean | null;
      }>;
      multi_select?: boolean | null;
      allow_custom?: boolean | null;
      allow_skip?: boolean | null;
      preview?: unknown;
    }>;
  };
    result: {
    answers?: Record<string, {
      selected?: Array<string>;
      custom?: string | null;
      skipped?: boolean | null;
    }>;
    dismissed?: boolean | null;
    reason?: string | null;
    note?: string | null;
  };
  };
  "ui.select": {
    params: {
    session_id?: string | null;
    select_id?: string | null;
    title?: string;
    title_right?: unknown;
    body?: unknown[];
    items: Array<{
      item_id?: string | null;
      label: string;
      detail?: string | null;
      preview?: unknown;
      header?: boolean | null;
      disabled?: boolean | null;
      checked?: boolean;
      lines?: unknown[];
    }>;
    selected?: number;
    multi?: boolean;
    accept_label?: string | null;
    allow_search?: boolean | null;
    filter?: string | null;
    tabs?: Array<{
      name: string;
      items: Array<{
        item_id?: string | null;
        label: string;
        detail?: string | null;
        preview?: unknown;
        header?: boolean | null;
        disabled?: boolean | null;
        checked?: boolean;
        lines?: unknown[];
      }>;
      selected?: number;
    }>;
    tab?: number;
    kind?: string | null;
    keys?: Array<{
      key: string;
      label?: string | null;
    }>;
    vim?: boolean | null;
    has_highlight?: boolean | null;
  };
    result: {
    index?: number | null;
    selected_indices?: Array<number> | null;
    tab?: number | null;
    key?: string | null;
    filter?: string | null;
    reason?: string | null;
    item_id?: string | null;
  };
  };
}

export interface RpcNotifications {
  "$/cancel_request": {
    id: number | string;
  };
  dropped: {
    session_id?: string | null;
    session_epoch?: string | null;
    count: number;
  };
  event: ({
    type: "turn/started";
    data: {
      turn_id: string;
      trigger: string;
      input_item_ids?: Array<string> | null;
      text?: string | null;
      source?: string | null;
      truncated?: boolean | null;
      [key: string]: unknown;
    };
  } | {
    type: "turn/completed";
    data: {
      turn_id: string;
      status: "completed" | "cancelled" | "failed";
      termination_reason?: "completed" | "usage_limit" | "interrupted" | "turn_limit" | "error" | null;
      cancellation_cause?: "user" | "parent" | "hook" | "disposed" | null;
      text?: string | null;
      structured?: unknown;
      usage?: Record<string, unknown> | null;
      error?: {
        code: string;
        message: string;
        data?: unknown;
      } | null;
      error_kind?: string | null;
      not_sent?: boolean | null;
      output_truncated?: boolean | null;
      stop_reason?: string | null;
      truncated?: boolean | null;
      [key: string]: unknown;
    };
  } | {
    type: "step/started";
    data: {
      turn_id: string;
      step_id: string;
      turn?: number | null;
      model?: unknown;
      attempt?: number | null;
      truncated?: boolean | null;
      [key: string]: unknown;
    };
  } | {
    type: "step/completed";
    data: {
      turn_id: string;
      step_id: string;
      status: "completed" | "cancelled" | "failed";
      stop_reason?: string | null;
      usage?: unknown;
      error?: {
        code: string;
        message: string;
        data?: unknown;
      } | null;
      error_kind?: string | null;
      will_retry?: boolean | null;
      attempt?: number | null;
      max_attempts?: number | null;
      delay_ms?: number | null;
      reset?: boolean | null;
      truncated?: boolean | null;
      [key: string]: unknown;
    };
  } | {
    type: "item/started";
    data: {
      turn_id?: string | null;
      item_id: string;
      step_id?: string | null;
      item: {
        type: "user_message";
        entry_id?: string | null;
        message?: Record<string, unknown> | null;
        content?: unknown;
        truncated?: boolean | null;
        [key: string]: unknown;
      } | {
        type: "assistant_message";
        entry_id?: string | null;
        message?: Record<string, unknown> | null;
        truncated?: boolean | null;
        [key: string]: unknown;
      } | {
        type: "tool_call";
        tool_call_id: string;
        name: string;
        provider_call_id?: string | null;
        arguments?: unknown;
        status: "pending" | "running" | "completed" | "failed" | "denied" | "cancelled" | "persist_failed";
        entry_id?: string | null;
        result_entry_id?: string | null;
        result?: Record<string, unknown> | null;
        message?: {
          role: "tool_result";
          tool_call_id: string;
          content: Array<{
            type: "text";
            text: string;
            truncated?: boolean;
          } | {
            type: "image";
            mime: string;
            data: string;
            path?: string;
            bytes?: number;
            truncated?: false;
          } | {
            type: "image";
            mime: string;
            path?: string;
            bytes: number;
            truncated: true;
          } | {
            type: string;
          }>;
          [key: string]: unknown;
        } | null;
        result_status?: "success" | "error" | "denied" | "cancelled" | "persist_failed" | null;
        execution_status?: "unknown" | null;
        info?: Record<string, unknown> | null;
        truncated?: boolean | null;
        [key: string]: unknown;
      } | {
        type: "custom";
        entry_id?: string | null;
        kind?: string | null;
        message?: Record<string, unknown> | null;
        data?: unknown;
        entry?: Record<string, unknown> | null;
        truncated?: boolean | null;
        [key: string]: unknown;
      } | {
        type: "compaction";
        entry_id?: string | null;
        reason?: string | null;
        tokens_before?: number | null;
        tokens_after?: number | null;
        pruned_count?: number | null;
        offloaded_count?: number | null;
        changed?: boolean | null;
        summary?: unknown;
        precomputed?: boolean | null;
        stalled?: boolean | null;
        error?: {
          code: string;
          message: string;
          data?: unknown;
        } | null;
        cancelled?: boolean | null;
        truncated?: boolean | null;
        [key: string]: unknown;
      };
      [key: string]: unknown;
    };
  } | {
    type: "item/delta";
    data: {
      turn_id: string;
      item_id: string;
      kind: "text" | "reasoning" | "tool_arguments" | "tool_output" | "event";
      delta: string;
      offset: number;
      tool_call_id?: string | null;
      partial?: unknown;
      event?: unknown;
      truncated?: boolean | null;
      [key: string]: unknown;
    };
  } | {
    type: "item/completed";
    data: {
      turn_id?: string | null;
      item_id: string;
      status: "pending" | "running" | "completed" | "failed" | "denied" | "cancelled" | "persist_failed";
      item?: {
        type: "user_message";
        entry_id?: string | null;
        message?: Record<string, unknown> | null;
        content?: unknown;
        truncated?: boolean | null;
        [key: string]: unknown;
      } | {
        type: "assistant_message";
        entry_id?: string | null;
        message?: Record<string, unknown> | null;
        truncated?: boolean | null;
        [key: string]: unknown;
      } | {
        type: "tool_call";
        tool_call_id: string;
        name: string;
        provider_call_id?: string | null;
        arguments?: unknown;
        status: "pending" | "running" | "completed" | "failed" | "denied" | "cancelled" | "persist_failed";
        entry_id?: string | null;
        result_entry_id?: string | null;
        result?: Record<string, unknown> | null;
        message?: {
          role: "tool_result";
          tool_call_id: string;
          content: Array<{
            type: "text";
            text: string;
            truncated?: boolean;
          } | {
            type: "image";
            mime: string;
            data: string;
            path?: string;
            bytes?: number;
            truncated?: false;
          } | {
            type: "image";
            mime: string;
            path?: string;
            bytes: number;
            truncated: true;
          } | {
            type: string;
          }>;
          [key: string]: unknown;
        } | null;
        result_status?: "success" | "error" | "denied" | "cancelled" | "persist_failed" | null;
        execution_status?: "unknown" | null;
        info?: Record<string, unknown> | null;
        truncated?: boolean | null;
        [key: string]: unknown;
      } | {
        type: "custom";
        entry_id?: string | null;
        kind?: string | null;
        message?: Record<string, unknown> | null;
        data?: unknown;
        entry?: Record<string, unknown> | null;
        truncated?: boolean | null;
        [key: string]: unknown;
      } | {
        type: "compaction";
        entry_id?: string | null;
        reason?: string | null;
        tokens_before?: number | null;
        tokens_after?: number | null;
        pruned_count?: number | null;
        offloaded_count?: number | null;
        changed?: boolean | null;
        summary?: unknown;
        precomputed?: boolean | null;
        stalled?: boolean | null;
        error?: {
          code: string;
          message: string;
          data?: unknown;
        } | null;
        cancelled?: boolean | null;
        truncated?: boolean | null;
        [key: string]: unknown;
      } | null;
      item_omitted?: boolean | null;
      [key: string]: unknown;
    };
  } | {
    type: "queue/changed";
    data: {
      items: Array<{
        input_id?: string | null;
        lane: "steer" | "follow_up";
        text?: string | null;
        [key: string]: unknown;
      }>;
      action?: string | null;
      truncated?: boolean | null;
      [key: string]: unknown;
    };
  } | {
    type: "host/notice";
    data: {
      level: string;
      text: string;
      truncated?: boolean | null;
      [key: string]: unknown;
    };
  } | {
    type: "subagent/started";
    data: {
      subagent_id: string;
      agent_id?: string | null;
      name?: string | null;
      label?: string | null;
      run_id?: string | null;
      seq?: number | null;
      task?: string | null;
      parent_session_id?: string | null;
      parent_session_epoch?: string | null;
      truncated?: boolean | null;
      [key: string]: unknown;
    };
  } | {
    type: "subagent/progress";
    data: {
      subagent_id: string;
      parent_session_id?: string | null;
      parent_session_epoch?: string | null;
      progress: Record<string, unknown>;
      truncated?: boolean | null;
      [key: string]: unknown;
    };
  } | {
    type: "subagent/completed";
    data: {
      subagent_id: string;
      agent_id?: string | null;
      name?: string | null;
      label?: string | null;
      status: string;
      run_id?: string | null;
      seq?: number | null;
      parent_session_id?: string | null;
      parent_session_epoch?: string | null;
      text?: string | null;
      error?: {
        code: string;
        message: string;
        data?: unknown;
      } | null;
      error_kind?: string | null;
      usage?: unknown;
      spend?: unknown;
      output_truncated?: boolean | null;
      stop_reason?: string | null;
      truncated?: boolean | null;
      [key: string]: unknown;
    };
  } | {
    type: "approval/requested";
    data: {
      approval_id: string;
      category: string;
      tool_call_id?: string | null;
      snapshot?: unknown;
      child_approval_id?: number | null;
      truncated?: boolean | null;
    };
  } | {
    type: "approval/resolved";
    data: {
      approval_id: string;
      category: string;
      tool_call_id?: string | null;
      result: {
        call: {
          tool_call_id: string;
          name: string;
        };
        decision: "allow" | "allow_session" | "allow_amend" | "deny" | "abort" | "unavailable";
        source?: "user" | "policy" | "reviewer" | "rule" | "approval_policy" | "cancelled" | "error" | "none" | "hook" | "host" | null;
        outcome?: "timeout" | "cancelled" | null;
        child_approval_id?: number | null;
        scope?: "turn" | "session" | null;
      };
      truncated?: boolean | null;
    };
  } | {
    type: "status/changed";
    data: {
      state: string;
      message: string;
      session: Record<string, unknown>;
      seq: number;
      truncated?: boolean | null;
      [key: string]: unknown;
    };
  } | {
    type: "interaction/requested";
    data: {
      interaction_id: string;
      kind: "select" | "input" | "confirm" | "questions" | "editor";
      title?: string | null;
      session_id?: string | null;
      truncated?: boolean | null;
      [key: string]: unknown;
    };
  } | {
    type: "interaction/resolved";
    data: {
      interaction_id: string;
      kind: "select" | "input" | "confirm" | "questions" | "editor";
      outcome: "answered" | "cancelled" | "unavailable";
      title?: string | null;
      session_id?: string | null;
      truncated?: boolean | null;
      [key: string]: unknown;
    };
  } | {
    type: string;
    data: unknown;
  });
  "fs/changed": {
    watch_id: string;
    changed_paths: Array<string>;
    truncated?: boolean;
  };
  lagged: {
    session_id?: string | null;
    session_epoch?: string | null;
    from_seq: number;
    to_seq: number;
  };
  "peer.message_status": {
    message_id: string;
    status: string;
    reason?: string | null;
  };
  snapshot: {
    session_id?: string | null;
    session_epoch: string;
    seq: number;
    baseline_id?: string | null;
    retained?: Record<string, unknown>;
    parts?: Array<string>;
  };
  "stream.failed": {
    error: string;
  };
  "ui.editor_config": {
    session_id?: string | null;
    prompt?: string | null;
    placeholder?: string | null;
    busy_placeholder?: string | null;
    border?: string | null;
    suggestion?: string | null;
  };
  "ui.editor_hint": {
    session_id?: string | null;
    text: string;
  };
  "ui.editor_state": {
    session_id?: string | null;
    text: string;
    cursor: number;
    shell_mode?: boolean;
    image_markers?: Array<string>;
    attachments?: Array<{
      attachment_id: string;
      label?: string | null;
      mime_type?: string | null;
      width?: number | null;
      height?: number | null;
    }>;
    external_editor_running?: boolean;
    revision: number;
  };
  "ui.markdown_changed": {
    document_id: string;
    source: string;
    revision: number;
    render_seq: number;
    session_id?: string | null;
    session_epoch?: string | null;
    pending: number;
    enhanced: boolean;
    supports_artifact_images: boolean;
    diagnostic?: string | null;
    node: unknown;
    expanded_node: unknown;
  };
  "ui.notify": {
    session_id?: string | null;
    text: string;
    level?: string | null;
    id?: string | null;
  };
  "ui.overlay": {
    session_id?: string | null;
    title: string;
    node?: unknown;
    open: boolean;
    context?: string | null;
    opening_id?: string | null;
  };
  "ui.responder_changed": {
    session_id: string;
    responder: boolean;
  };
  "ui.set_editor": {
    session_id?: string | null;
    text: string;
    keep_draft?: boolean;
    prepend?: boolean;
  };
  "ui.status": {
    session_id?: string | null;
    status_id: string;
    align: string;
    order?: number;
    keep?: boolean;
    node?: unknown;
  };
  "ui.widget": {
    session_id?: string | null;
    widget_id: string;
    slot: string;
    order?: number;
    node?: unknown;
  };
  "ui/component-updated": {
    session_id: string;
    component: string;
    payload?: unknown;
  };
  "ui/select-closed": {
    select_id: string;
  };
  "ui/select-updated": {
    select_id: string;
    items?: Array<{
      item_id?: string | null;
      label: string;
      detail?: string | null;
      preview?: unknown;
      header?: boolean | null;
      disabled?: boolean | null;
      checked?: boolean;
      lines?: unknown[];
    }>;
    tabs?: Array<{
      name: string;
      items: Array<{
        item_id?: string | null;
        label: string;
        detail?: string | null;
        preview?: unknown;
        header?: boolean | null;
        disabled?: boolean | null;
        checked?: boolean;
        lines?: unknown[];
      }>;
      selected?: number;
    }>;
  };
  "webserver/assets-changed": {
    revision: number;
    asset_epoch?: string | null;
    plugin?: string | null;
    prefix?: string | null;
    dist_digest?: string | null;
    reason?: string | null;
  };
  "webserver/panels-changed": {
    revision: number;
    session_id?: string | null;
    reason?: string | null;
    asset_epoch?: string | null;
  };
}
