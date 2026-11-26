import type { JSX } from "solid-js";
import type { ToolCallView } from "../state/timeline";
import type { DiffViewProps } from "./DiffView";
import {
  AskUserQuestionView,
  CodemodeToolView,
  FileToolView,
  GoalToolView,
  MermaidToolView,
  PeersToolView,
  PlanToolView,
  ScheduleToolView,
  SessionSearchToolView,
  SpillToolView,
  SubagentToolView,
  TerminalToolView,
  TodoToolView,
  WebToolView,
  WorktreeToolView,
} from "./tools/ToolRenderers";

export interface ToolPresenter {
  summarize: (tool: ToolCallView) => string;
  extractDiff?: (tool: ToolCallView) => DiffViewProps | null;
  renderBody?: (tool: ToolCallView) => JSX.Element | null;
}

function getPath(tool: ToolCallView): string | undefined {
  const d = tool.details;
  const args = tool.arguments;
  if (d && typeof d.path === "string") return d.path;
  if (args && typeof args.path === "string") return args.path;
  return undefined;
}

function extractStoredDiff(tool: ToolCallView): DiffViewProps | null {
  const d = tool.details;
  const path = getPath(tool);
  if (d && typeof d.diff === "string" && d.diff) {
    return { unified: d.diff, path };
  }
  if (d && (typeof d.old === "string" || typeof d.new === "string")) {
    return {
      oldText: typeof d.old === "string" ? d.old : "",
      newText: typeof d.new === "string" ? d.new : "",
      path,
    };
  }
  return null;
}

const DEFAULT_PRESENTER: ToolPresenter = {
  summarize: (tool) => {
    const path = getPath(tool);
    return path ? `${tool.name}(${path})` : tool.name;
  },
  extractDiff: extractStoredDiff,
};

const TERMINAL_PRESENTER: ToolPresenter = {
  summarize: (tool) => {
    const cmd =
      typeof tool.arguments?.command === "string"
        ? tool.arguments.command.split("\n")[0]
        : typeof tool.arguments?.text === "string"
          ? tool.arguments.text.split("\n")[0]
          : typeof tool.arguments?.name === "string"
            ? tool.arguments.name
            : typeof tool.arguments?.session_id === "string"
              ? tool.arguments.session_id.slice(0, 12)
              : undefined;
    const label = tool.name === "bash" ? "Bash" : tool.name === "powershell" ? "PowerShell" : tool.name;
    return cmd ? `${label}(${cmd})` : label;
  },
  renderBody: (tool) => <TerminalToolView tool={tool} />,
};

const GOAL_PRESENTER: ToolPresenter = {
  summarize: (tool) => {
    const obj = typeof tool.arguments?.objective === "string" ? tool.arguments.objective : undefined;
    return obj ? `${tool.name}(${obj})` : tool.name;
  },
  renderBody: (tool) => <GoalToolView tool={tool} />,
};

const SUBAGENT_PRESENTER: ToolPresenter = {
  summarize: (tool) => {
    const t =
      typeof tool.arguments?.type === "string"
        ? tool.arguments.type
        : typeof tool.arguments?.subagent_id === "string"
          ? tool.arguments.subagent_id.slice(0, 10)
          : undefined;
    return t ? `${tool.name}(${t})` : tool.name;
  },
  renderBody: (tool) => <SubagentToolView tool={tool} />,
};

const SESSION_SEARCH_PRESENTER: ToolPresenter = {
  summarize: (tool) => {
    const q =
      typeof tool.arguments?.query === "string"
        ? tool.arguments.query
        : typeof tool.arguments?.title_query === "string"
          ? tool.arguments.title_query
          : typeof tool.arguments?.seq === "number"
            ? `seq ${tool.arguments.seq}`
            : undefined;
    return q ? `${tool.name}(${q})` : tool.name;
  },
  renderBody: (tool) => <SessionSearchToolView tool={tool} />,
};

const WORKTREE_PRESENTER: ToolPresenter = {
  summarize: (tool) => {
    const action = typeof tool.arguments?.action === "string" ? tool.arguments.action : undefined;
    return action ? `${tool.name}(${action})` : tool.name;
  },
  renderBody: (tool) => <WorktreeToolView tool={tool} />,
};

const SCHEDULE_PRESENTER: ToolPresenter = {
  summarize: (tool) => {
    const t =
      typeof tool.arguments?.title === "string"
        ? tool.arguments.title
        : typeof tool.arguments?.id === "string"
          ? tool.arguments.id.slice(0, 10)
          : undefined;
    return t ? `${tool.name}(${t})` : tool.name;
  },
  renderBody: (tool) => <ScheduleToolView tool={tool} />,
};

const PEERS_PRESENTER: ToolPresenter = {
  summarize: (tool) => {
    const target = typeof tool.arguments?.target === "string" ? tool.arguments.target : undefined;
    return target ? `${tool.name}(${target})` : tool.name;
  },
  renderBody: (tool) => <PeersToolView tool={tool} />,
};

const TOOL_PRESENTERS: Record<string, ToolPresenter> = {
  read: {
    summarize: (tool) => (getPath(tool) ? `Read(${getPath(tool)})` : "Read"),
    renderBody: (tool) => <FileToolView tool={tool} />,
  },
  write: {
    summarize: (tool) => (getPath(tool) ? `Write(${getPath(tool)})` : "Write"),
    extractDiff: extractStoredDiff,
    renderBody: (tool) => <FileToolView tool={tool} diff={extractStoredDiff(tool)} />,
  },
  edit: {
    summarize: (tool) => (getPath(tool) ? `Edit(${getPath(tool)})` : "Edit"),
    extractDiff: (tool) => {
      const stored = extractStoredDiff(tool);
      if (stored) return stored;
      const args = tool.arguments;
      if (args && typeof args.old_string === "string" && typeof args.new_string === "string") {
        return { oldText: args.old_string, newText: args.new_string, path: getPath(tool) };
      }
      return null;
    },
    renderBody: (tool) => {
      const stored = extractStoredDiff(tool);
      const args = tool.arguments;
      const diff =
        stored ??
        (args && typeof args.old_string === "string" && typeof args.new_string === "string"
          ? { oldText: args.old_string, newText: args.new_string, path: getPath(tool) }
          : null);
      return <FileToolView tool={tool} diff={diff} />;
    },
  },
  apply_patch: {
    summarize: () => "ApplyPatch",
    extractDiff: (tool) => {
      const stored = extractStoredDiff(tool);
      if (stored) return stored;
      const input = tool.arguments?.input;
      if (typeof input === "string" && input) {
        return { unified: input, path: "apply_patch" };
      }
      return null;
    },
    renderBody: (tool) => {
      const stored = extractStoredDiff(tool);
      const input = tool.arguments?.input;
      const diff =
        stored ?? (typeof input === "string" && input ? { unified: input, path: "apply_patch" } : null);
      return <FileToolView tool={tool} diff={diff} />;
    },
  },
  bash: TERMINAL_PRESENTER,
  powershell: TERMINAL_PRESENTER,
  terminal_open: TERMINAL_PRESENTER,
  terminal_send: TERMINAL_PRESENTER,
  terminal_read: TERMINAL_PRESENTER,
  terminal_list: TERMINAL_PRESENTER,
  terminal_signal: TERMINAL_PRESENTER,
  terminal_close: TERMINAL_PRESENTER,
  job_output: TERMINAL_PRESENTER,
  job_list: TERMINAL_PRESENTER,
  job_write: TERMINAL_PRESENTER,
  job_kill: TERMINAL_PRESENTER,
  grep: {
    summarize: (tool) => {
      const p = typeof tool.arguments?.pattern === "string" ? tool.arguments.pattern : undefined;
      return p ? `Grep(${p})` : "Grep";
    },
  },
  glob: {
    summarize: (tool) => {
      const p = typeof tool.arguments?.pattern === "string" ? tool.arguments.pattern : undefined;
      return p ? `Glob(${p})` : "Glob";
    },
  },
  ls: {
    summarize: (tool) => (getPath(tool) ? `List(${getPath(tool)})` : "List"),
  },
  todo_write: {
    summarize: (tool) => {
      const n = Array.isArray(tool.arguments?.todos) ? tool.arguments.todos.length : 0;
      return `Todo(${n} ${n === 1 ? "item" : "items"})`;
    },
    renderBody: (tool) => <TodoToolView tool={tool} />,
  },
  exit_plan_mode: {
    summarize: () => "Plan review",
    renderBody: (tool) => <PlanToolView tool={tool} />,
  },
  get_goal: GOAL_PRESENTER,
  create_goal: GOAL_PRESENTER,
  update_goal: GOAL_PRESENTER,
  ask_user_question: {
    summarize: (tool) => {
      const n = Array.isArray(tool.arguments?.questions) ? tool.arguments.questions.length : 0;
      return n > 0 ? `AskUserQuestion(${n})` : "AskUserQuestion";
    },
    renderBody: (tool) => <AskUserQuestionView tool={tool} />,
  },
  mermaid: {
    summarize: () => "Mermaid diagram",
    renderBody: (tool) => <MermaidToolView tool={tool} />,
  },
  codemode: {
    summarize: () => "Codemode (Lua)",
    renderBody: (tool) => <CodemodeToolView tool={tool} />,
  },
  codemode_wait: {
    summarize: (tool) =>
      typeof tool.arguments?.cell_id === "string"
        ? `codemode_wait(${tool.arguments.cell_id})`
        : "codemode_wait",
    renderBody: (tool) => <CodemodeToolView tool={tool} />,
  },
  subagent: SUBAGENT_PRESENTER,
  subagent_wait: SUBAGENT_PRESENTER,
  subagent_steer: SUBAGENT_PRESENTER,
  subagent_cancel: SUBAGENT_PRESENTER,
  subagent_list: SUBAGENT_PRESENTER,
  web_search: {
    summarize: (tool) => {
      const q = Array.isArray(tool.arguments?.queries) ? tool.arguments.queries[0] : undefined;
      return typeof q === "string" ? `WebSearch(${q})` : "WebSearch";
    },
    renderBody: (tool) => <WebToolView tool={tool} />,
  },
  web_fetch: {
    summarize: (tool) =>
      typeof tool.arguments?.url === "string" ? `WebFetch(${tool.arguments.url})` : "WebFetch",
    renderBody: (tool) => <WebToolView tool={tool} />,
  },
  session_search: SESSION_SEARCH_PRESENTER,
  session_event_search: SESSION_SEARCH_PRESENTER,
  session_trace: SESSION_SEARCH_PRESENTER,
  session_event_trace: SESSION_SEARCH_PRESENTER,
  session_event_read: SESSION_SEARCH_PRESENTER,
  worktree_inspect: WORKTREE_PRESENTER,
  worktree_manage: WORKTREE_PRESENTER,
  peer_list: PEERS_PRESENTER,
  peer_send: PEERS_PRESENTER,
  peer_status: PEERS_PRESENTER,
  schedule_create: SCHEDULE_PRESENTER,
  schedule_list: SCHEDULE_PRESENTER,
  schedule_view: SCHEDULE_PRESENTER,
  schedule_edit: SCHEDULE_PRESENTER,
  schedule_set_next_delay: SCHEDULE_PRESENTER,
  read_spill: {
    summarize: (tool) =>
      typeof tool.arguments?.handle === "string"
        ? `read_spill(${tool.arguments.handle})`
        : "read_spill",
    renderBody: (tool) => <SpillToolView tool={tool} />,
  },
};

export function resolveToolPresenter(name: string): ToolPresenter {
  return TOOL_PRESENTERS[name] ?? DEFAULT_PRESENTER;
}
