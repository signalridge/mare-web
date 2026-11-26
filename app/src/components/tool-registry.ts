import type { ToolCallView } from "../state/timeline";
import type { DiffViewProps } from "./DiffView";

export interface ToolPresenter {
  summarize: (tool: ToolCallView) => string;
  extractDiff?: (tool: ToolCallView) => DiffViewProps | null;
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

const TOOL_PRESENTERS: Record<string, ToolPresenter> = {
  read: {
    summarize: (tool) => (getPath(tool) ? `Read(${getPath(tool)})` : "Read"),
  },
  write: {
    summarize: (tool) => (getPath(tool) ? `Write(${getPath(tool)})` : "Write"),
    extractDiff: extractStoredDiff,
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
  },
  bash: {
    summarize: (tool) => {
      const cmd = typeof tool.arguments?.command === "string"
        ? tool.arguments.command.split("\n")[0]
        : undefined;
      return cmd ? `Bash(${cmd})` : "Bash";
    },
  },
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
};

export function resolveToolPresenter(name: string): ToolPresenter {
  return TOOL_PRESENTERS[name] ?? DEFAULT_PRESENTER;
}
