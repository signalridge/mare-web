import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { REPO_ROOT, scaleTimeout, startMareWebHarness } from "./mare-harness";

const screenshotDir = process.env.SCREENSHOT_DIR;
const pluginShotDir = screenshotDir ? join(screenshotDir, "plugins") : undefined;
if (screenshotDir) mkdirSync(screenshotDir, { recursive: true });
if (pluginShotDir) mkdirSync(pluginShotDir, { recursive: true });

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

const DARK_THEME = {
  appearance: "dark",
  revision: 1,
  styles: {
    Normal: { fg: "#e2e8f0", bg: "#0f111a" },
    MarePanel: { fg: "#e2e8f0", bg: "#141824" },
    MarePanelAlt: { fg: "#e2e8f0", bg: "#1a2030" },
    MareBorder: { fg: "#2a3347" },
    MareAccent: { fg: "#7aa2f7", bold: true },
    MareSuccess: { fg: "#4ade80" },
    MareWarning: { fg: "#fbbf24" },
    MareDanger: { fg: "#f87171" },
    MareMuted: { fg: "#8b98b1" },
  },
};

interface PluginScenario {
  filename: string;
  plugin: string;
  title: string;
  items: unknown[];
  widgets?: unknown[];
  statuses?: unknown[];
  overlays?: unknown[];
  working?: { label: string } | null;
  notify?: { level: string; text: string };
  dialogRequest?: { method: string; params: unknown };
  sessionChangedTitle?: string;
  expandAllTools?: boolean;
  verify: (page: Page) => Promise<void>;
}

const PLUGIN_SCENARIOS: PluginScenario[] = [
  {
    filename: "01-ask_user_question.png",
    plugin: "ask_user_question",
    title: "Interactive Question Form",
    items: [
      {
        type: "user_message",
        item_id: "u1",
        message: { role: "user", content: [{ type: "text", text: "Configure the project scaffolding options." }] },
      },
      {
        type: "assistant_message",
        item_id: "a1",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "Collected preferences via `ask_user_question`:" },
            {
              type: "tool_call",
              id: "tc-ask-1",
              name: "ask_user_question",
              arguments: {
                questions: [
                  { id: "stack", header: "Runtime", question: "Preferred runtime?" },
                  { id: "ui", header: "UI Kit", question: "Select UI layers" },
                ],
              },
            },
          ],
        },
      },
      {
        type: "tool_call",
        item_id: "tr-ask-1",
        tool_call_id: "tc-ask-1",
        name: "ask_user_question",
        status: "completed",
        result_status: "completed",
        message: {
          role: "tool_result",
          tool_call_id: "tc-ask-1",
          tool_name: "ask_user_question",
          content: [{ type: "text", text: "ok" }],
          details: { answers: { stack: "Bun + SolidJS", ui: "Tailwind v4 + Kobalte" } },
        },
      },
    ],
    expandAllTools: true,
    dialogRequest: {
      method: "ui.questions",
      params: {
        title: "Clarifying questions · ask_user_question",
        questions: [
          {
            id: "features",
            header: "Capabilities",
            question: "Which web renderers should be enabled?",
            multi_select: true,
            allow_other: true,
            options: [
              { label: "Mermaid SVG diagrams", description: "Client-side interactive flowchart rendering" },
              { label: "Rich tool cards", description: "Domain cards for todo, plan, goal, and terminals" },
            ],
          },
        ],
      },
    },
    verify: async (page) => {
      await page.waitForSelector('[data-rich-tool="ask-user-question"]', { timeout: scaleTimeout(8_000) });
      await page.waitForSelector("text=Mermaid SVG diagrams", { timeout: scaleTimeout(8_000) });
    },
  },
  {
    filename: "02-btw.png",
    plugin: "btw",
    title: "Side Conversation (BTW)",
    items: [
      {
        type: "user_message",
        item_id: "u2",
        message: { role: "user", content: [{ type: "text", text: "Keep working on main; /btw check token budget." }] },
      },
      {
        type: "assistant_message",
        item_id: "a2",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Main branch task active while side question sits in the BTW drawer." }],
        },
      },
    ],
    widgets: [
      {
        widget_id: "btw:parked",
        slot: "above-editor",
        order: 5,
        node: {
          type: "line",
          spans: [
            { type: "span", text: "btw parked · ", style: "MareAccent" },
            "Token budget check ready (press Alt+B or click to inspect)",
          ],
        },
      },
    ],
    statuses: [
      {
        status_id: "btw",
        align: "right",
        order: 20,
        node: { type: "span", text: "btw: 1 parked", style: "MareAccent" },
      },
    ],
    overlays: [
      {
        title: "Side Thread (/btw)",
        open: true,
        context: "btw",
        node: {
          type: "markdown",
          text: "### Side answer\n- Remaining budget: **42,800 tokens**\n- Main timeline stayed untouched.",
        },
      },
    ],
    verify: async (page) => {
      await page.waitForSelector('[data-component="overlay-surface"]', { timeout: scaleTimeout(8_000) });
      await page.waitForSelector('[data-status-id="btw"]', { timeout: scaleTimeout(8_000) });
      await page.waitForSelector("text=42,800 tokens", { timeout: scaleTimeout(8_000) });
    },
  },
  {
    filename: "03-codemode.png",
    plugin: "codemode",
    title: "Codemode Lua Sandbox",
    items: [
      {
        type: "assistant_message",
        item_id: "a3",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "Running multi-step inspection inside a `codemode` Lua cell:" },
            {
              type: "tool_call",
              id: "tc-cm-1",
              name: "codemode",
              arguments: {
                input: 'local files = fs.glob("app/src/**/*.tsx")\nreturn { count = #files, status = "clean" }',
              },
            },
          ],
        },
      },
      {
        type: "tool_call",
        item_id: "tr-cm-1",
        tool_call_id: "tc-cm-1",
        name: "codemode",
        status: "completed",
        result_status: "completed",
        message: {
          role: "tool_result",
          tool_call_id: "tc-cm-1",
          tool_name: "codemode",
          content: [{ type: "text", text: '{\n  "count": 24,\n  "status": "clean"\n}' }],
        },
      },
    ],
    expandAllTools: true,
    verify: async (page) => {
      await page.waitForSelector('[data-rich-tool="codemode"]', { timeout: scaleTimeout(8_000) });
      await page.waitForSelector("text=Cell output", { timeout: scaleTimeout(8_000) });
    },
  },
  {
    filename: "04-goal.png",
    plugin: "goal",
    title: "Goal Execution & Budget",
    items: [
      {
        type: "assistant_message",
        item_id: "a4",
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_call",
              id: "tc-goal-1",
              name: "create_goal",
              arguments: { objective: "Finish plugin web renderers", token_budget: 50000 },
            },
          ],
        },
      },
      {
        type: "tool_call",
        item_id: "tr-goal-1",
        tool_call_id: "tc-goal-1",
        name: "create_goal",
        status: "completed",
        result_status: "completed",
        message: {
          role: "tool_result",
          tool_call_id: "tc-goal-1",
          tool_name: "create_goal",
          content: [{ type: "text", text: "goal updated" }],
          details: {
            goal: {
              objective: "Finish plugin web renderers",
              status: "active",
              tokens_used: 18400,
              token_budget: 50000,
              rounds: 4,
              max_rounds: 12,
              time_used_seconds: 19.4,
            },
          },
        },
      },
    ],
    statuses: [
      {
        status_id: "goal",
        align: "left",
        order: 10,
        node: { type: "span", text: "goal: 4/12 · 18.4k tok", style: "MareWarning" },
      },
    ],
    expandAllTools: true,
    verify: async (page) => {
      await page.waitForSelector('[data-rich-tool="goal"]', { timeout: scaleTimeout(8_000) });
      await page.waitForSelector("text=Tokens: 18400 / 50000", { timeout: scaleTimeout(8_000) });
    },
  },
  {
    filename: "05-hooks.png",
    plugin: "hooks",
    title: "Lifecycle Hooks & Working State",
    items: [
      {
        type: "assistant_message",
        item_id: "a5",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Executing configured `/hooks` lifecycle pipeline." }],
        },
      },
    ],
    working: { label: "Running post_edit hook (typecheck)" },
    dialogRequest: {
      method: "ui.select",
      params: {
        title: "Hooks manager (/hooks)",
        items: [
          {
            id: "pre_commit",
            label: "pre_commit · bun run check",
            detail: "Enabled · priority 10",
            preview: { type: "markdown", text: "### Hook `pre_commit`\n- Command: `bun run check`\n- Last exit: `0` (820ms)" },
          },
          {
            id: "post_edit",
            label: "post_edit · format changed tsx",
            detail: "Enabled · priority 20",
            preview: { type: "markdown", text: "### Hook `post_edit`\n- Runs after `write` / `edit` tool calls." },
          },
        ],
      },
    },
    verify: async (page) => {
      await page.waitForSelector("text=Running post_edit hook (typecheck)", { timeout: scaleTimeout(8_000) });
      await page.waitForSelector("text=Hooks manager (/hooks)", { timeout: scaleTimeout(8_000) });
    },
  },
  {
    filename: "06-mermaid.png",
    plugin: "mermaid",
    title: "Mermaid Diagram Rendering",
    items: [
      {
        type: "assistant_message",
        item_id: "a6",
        message: {
          role: "assistant",
          content: [
            {
              type: "text",
              text: "Architecture diagram rendered inline and in tool card:\n\n```mermaid\nflowchart LR\n  Core[mare Core RPC] --> Bridge[WebSocket Client]\n  Bridge --> Node[NodeRenderer]\n  Bridge --> Rich[Rich Plugin Views]\n```",
            },
            {
              type: "tool_call",
              id: "tc-mmd-1",
              name: "mermaid",
              arguments: {
                source: "sequenceDiagram\n  User->>WebUI: Open /mermaid\n  WebUI->>MermaidJS: Render SVG\n  MermaidJS-->>WebUI: Inline vector",
              },
            },
          ],
        },
      },
      {
        type: "tool_call",
        item_id: "tr-mmd-1",
        tool_call_id: "tc-mmd-1",
        name: "mermaid",
        status: "completed",
        result_status: "completed",
        message: {
          role: "tool_result",
          tool_call_id: "tc-mmd-1",
          tool_name: "mermaid",
          content: [{ type: "text", text: "Rendered SVG cleanly" }],
        },
      },
    ],
    expandAllTools: true,
    verify: async (page) => {
      await page.waitForFunction(
        () => document.querySelectorAll(".mermaid-svg-stage svg").length >= 2,
        null,
        { timeout: scaleTimeout(15_000) },
      );
      const svgCount = await page.locator(".mermaid-svg-stage svg").count();
      assert(svgCount >= 2, `Expected >=2 rendered Mermaid SVGs, got ${svgCount}`);
    },
  },
  {
    filename: "07-peers.png",
    plugin: "peers",
    title: "Peer Agents Messaging",
    items: [
      {
        type: "assistant_message",
        item_id: "a7",
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_call",
              id: "tc-peer-1",
              name: "peer_list",
              arguments: {},
            },
          ],
        },
      },
      {
        type: "tool_call",
        item_id: "tr-peer-1",
        tool_call_id: "tc-peer-1",
        name: "peer_list",
        status: "completed",
        result_status: "completed",
        message: {
          role: "tool_result",
          tool_call_id: "tc-peer-1",
          tool_name: "peer_list",
          content: [{ type: "text", text: "2 online peers" }],
          details: {
            peers: [
              { name: "coord", cwd: "/workspace/mare", status: "online" },
              { name: "renderer-worker", cwd: "/workspace/mare-web", status: "busy" },
            ],
          },
        },
      },
    ],
    expandAllTools: true,
    verify: async (page) => {
      await page.waitForSelector('[data-rich-tool="peers"]', { timeout: scaleTimeout(8_000) });
      await page.waitForSelector("text=renderer-worker", { timeout: scaleTimeout(8_000) });
    },
  },
  {
    filename: "08-plan-mode.png",
    plugin: "plan-mode",
    title: "Plan Mode Widget & Approval Preview",
    items: [
      {
        type: "assistant_message",
        item_id: "a8",
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_call",
              id: "tc-plan-1",
              name: "exit_plan_mode",
              arguments: {
                plan: "## Rollout Plan\n1. Apply high-craft OKLCH glass surfaces\n2. Render all 18 domain plugins cleanly\n3. Verify light/dark desktop and mobile screenshots",
              },
            },
          ],
        },
      },
      {
        type: "tool_call",
        item_id: "tr-plan-1",
        tool_call_id: "tc-plan-1",
        name: "exit_plan_mode",
        status: "completed",
        result_status: "completed",
        message: {
          role: "tool_result",
          tool_call_id: "tc-plan-1",
          tool_name: "exit_plan_mode",
          content: [{ type: "text", text: "Plan approved" }],
        },
      },
    ],
    widgets: [
      {
        widget_id: "plan-mode",
        slot: "above-editor",
        order: 3,
        node: {
          type: "row",
          items: [
            { type: "span", text: " PLAN MODE ", style: "MareWarning" },
            { type: "span", text: "Read-only planning active · use /plan off when done", style: "MareMuted" },
          ],
        },
      },
    ],
    expandAllTools: true,
    verify: async (page) => {
      await page.waitForSelector('[data-rich-tool="plan"]', { timeout: scaleTimeout(8_000) });
      await page.waitForSelector("text=PLAN MODE", { timeout: scaleTimeout(8_000) });
    },
  },
  {
    filename: "09-presets.png",
    plugin: "presets",
    title: "Presets Split Preview Select",
    items: [
      {
        type: "assistant_message",
        item_id: "a9",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Opened `/preset` selector with live static preview lines." }],
        },
      },
    ],
    dialogRequest: {
      method: "ui.select",
      params: {
        title: "Switch preset (/preset)",
        items: [
          {
            id: "deep-work",
            label: "deep-work · high reasoning",
            detail: "Active workspace profile",
            preview: {
              type: "lines",
              items: [
                { type: "line", spans: [{ type: "span", text: "model: ", style: "MareMuted" }, "claude-4.5-sonnet"] },
                { type: "line", spans: [{ type: "span", text: "effort: ", style: "MareMuted" }, "high"] },
                { type: "line", spans: [{ type: "span", text: "permissions: ", style: "MareMuted" }, "workspace-write"] },
              ],
            },
          },
          {
            id: "quick-fix",
            label: "quick-fix · fast triage",
            detail: "Low latency profile",
          },
        ],
      },
    },
    verify: async (page) => {
      await page.waitForSelector('[data-component="select-preview"]', { timeout: scaleTimeout(8_000) });
      await page.waitForSelector("text=workspace-write", { timeout: scaleTimeout(8_000) });
    },
  },
  {
    filename: "10-schedule.png",
    plugin: "schedule",
    title: "Scheduled Tasks & Loops",
    items: [
      {
        type: "assistant_message",
        item_id: "a10",
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_call",
              id: "tc-sched-1",
              name: "schedule_create",
              arguments: { title: "Nightly test sweep", rrule: "FREQ=DAILY;BYHOUR=2;BYMINUTE=0" },
            },
          ],
        },
      },
      {
        type: "tool_call",
        item_id: "tr-sched-1",
        tool_call_id: "tc-sched-1",
        name: "schedule_create",
        status: "completed",
        result_status: "completed",
        message: {
          role: "tool_result",
          tool_call_id: "tc-sched-1",
          tool_name: "schedule_create",
          content: [{ type: "text", text: "Scheduled" }],
          details: {
            task: {
              id: "sched-nightly",
              title: "Nightly test sweep",
              active: true,
              timing: { rrule: "FREQ=DAILY;BYHOUR=2;BYMINUTE=0" },
            },
          },
        },
      },
    ],
    expandAllTools: true,
    verify: async (page) => {
      await page.waitForSelector('[data-rich-tool="schedule"]', { timeout: scaleTimeout(8_000) });
      await page.waitForSelector("text=Nightly test sweep", { timeout: scaleTimeout(8_000) });
    },
  },
  {
    filename: "11-secrets.png",
    plugin: "secrets",
    title: "Masked Secret Prompt",
    items: [
      {
        type: "assistant_message",
        item_id: "a11",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Entered `/secrets` vault configuration." }],
        },
      },
    ],
    notify: { level: "info", text: "Secrets vault locked — enter passphrase to unlock" },
    dialogRequest: {
      method: "ui.input",
      params: {
        title: "Unlock secret key · OPENAI_API_KEY",
        placeholder: "Paste API key (masked input)…",
        secret: true,
      },
    },
    verify: async (page) => {
      const secretInput = page.locator('input[type="password"]');
      await secretInput.waitFor({ state: "visible", timeout: scaleTimeout(8_000) });
      await secretInput.fill("sk-demo-masked-1234");
    },
  },
  {
    filename: "12-session-search.png",
    plugin: "session-search",
    title: "Session & Event Trace Search",
    items: [
      {
        type: "assistant_message",
        item_id: "a12",
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_call",
              id: "tc-ss-1",
              name: "session_search",
              arguments: { query: "backdrop-filter" },
            },
          ],
        },
      },
      {
        type: "tool_call",
        item_id: "tr-ss-1",
        tool_call_id: "tc-ss-1",
        name: "session_search",
        status: "completed",
        result_status: "completed",
        message: {
          role: "tool_result",
          tool_call_id: "tc-ss-1",
          tool_name: "session_search",
          content: [{ type: "text", text: "2 matches" }],
          details: {
            hits: [
              { session_id: "sess-a19f08c1", seq: 14, role: "assistant", snippet: "Applied OKLCH glass backdrop-filter on sidebar & dialog." },
              { session_id: "sess-b402de92", seq: 7, role: "user", snippet: "Preserve contrast in light and dark modes." },
            ],
          },
        },
      },
    ],
    expandAllTools: true,
    verify: async (page) => {
      await page.waitForSelector('[data-rich-tool="session-search"]', { timeout: scaleTimeout(8_000) });
      await page.waitForSelector("text=2 matches", { timeout: scaleTimeout(8_000) });
    },
  },
  {
    filename: "13-session-title.png",
    plugin: "session-title",
    title: "Initial Session",
    sessionChangedTitle: "OKLCH Glass Redesign & Plugins",
    notify: { level: "success", text: "Session renamed by session-title plugin" },
    items: [
      {
        type: "assistant_message",
        item_id: "a13",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Automatic session title synchronized across topbar and sidebar via `session/changed`." }],
        },
      },
    ],
    verify: async (page) => {
      await page.waitForSelector("text=OKLCH Glass Redesign & Plugins", { timeout: scaleTimeout(8_000) });
    },
  },
  {
    filename: "14-terminals.png",
    plugin: "terminals",
    title: "Managed Terminals & ANSI Output",
    items: [
      {
        type: "assistant_message",
        item_id: "a14",
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_call",
              id: "tc-term-1",
              name: "terminal_send",
              arguments: { session_id: "dev-server", text: "bun run check" },
            },
          ],
        },
      },
      {
        type: "tool_call",
        item_id: "tr-term-1",
        tool_call_id: "tc-term-1",
        name: "terminal_send",
        status: "completed",
        result_status: "completed",
        message: {
          role: "tool_result",
          tool_call_id: "tc-term-1",
          tool_name: "terminal_send",
          content: [{ type: "text", text: "done" }],
          details: {
            session_id: "dev-server",
            command_exit_code: 0,
            output: "\u001b[32m✓\u001b[0m tsc --noEmit passed in 812ms\n\u001b[36mready\u001b[0m listening on :5173",
          },
        },
      },
    ],
    expandAllTools: true,
    verify: async (page) => {
      await page.waitForSelector('[data-rich-tool="terminal"]', { timeout: scaleTimeout(8_000) });
      await page.waitForSelector("text=exit 0", { timeout: scaleTimeout(8_000) });
    },
  },
  {
    filename: "15-time-context.png",
    plugin: "time-context",
    title: "Hidden Context Disclosure",
    items: [
      {
        type: "user_message",
        item_id: "u15-hidden",
        message: {
          role: "user",
          context_disclosure: true,
          content: [{ type: "text", text: "<system-reminder>Current time: 2026-11-27T01:30+09:00</system-reminder>" }],
        },
      },
      {
        type: "user_message",
        item_id: "u15-real",
        message: { role: "user", content: [{ type: "text", text: "Confirm injected time-context messages remain hidden." }] },
      },
      {
        type: "assistant_message",
        item_id: "a15",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Verified: `context_disclosure: true` entries from `time-context` are suppressed from the timeline while user messages stay visible." }],
        },
      },
    ],
    verify: async (page) => {
      await page.waitForSelector("text=Confirm injected time-context messages", { timeout: scaleTimeout(8_000) });
      const text = await page.evaluate(() => document.body.innerText);
      assert(!text.includes("<system-reminder>"), "context_disclosure text must stay hidden from timeline");
    },
  },
  {
    filename: "16-todo.png",
    plugin: "todo",
    title: "Todo Widget & Checklist Tool",
    items: [
      {
        type: "assistant_message",
        item_id: "a16",
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_call",
              id: "tc-todo-1",
              name: "todo_write",
              arguments: {
                explanation: "Updated workspace checklist",
                todos: [
                  { content: "Implement OKLCH token palette", status: "completed" },
                  { content: "Render Mermaid diagrams in client", status: "completed" },
                  { content: "Verify mobile 390x844 layout", activeForm: "Verifying mobile layout", status: "in_progress" },
                ],
              },
            },
          ],
        },
      },
      {
        type: "tool_call",
        item_id: "tr-todo-1",
        tool_call_id: "tc-todo-1",
        name: "todo_write",
        status: "completed",
        result_status: "completed",
        message: {
          role: "tool_result",
          tool_call_id: "tc-todo-1",
          tool_name: "todo_write",
          content: [{ type: "text", text: "3 tasks synced" }],
        },
      },
    ],
    widgets: [
      {
        widget_id: "todo",
        slot: "above-editor",
        order: 2,
        node: {
          type: "checklist",
          items: [
            { text: "Implement OKLCH token palette", done: true },
            { text: "Verify mobile 390x844 layout", active: true },
          ],
        },
      },
    ],
    expandAllTools: true,
    verify: async (page) => {
      await page.waitForSelector('[data-rich-tool="todo"]', { timeout: scaleTimeout(8_000) });
      await page.waitForSelector("text=Tasks · 2/3 completed (67%)", { timeout: scaleTimeout(8_000) });
    },
  },
  {
    filename: "17-tool-spill.png",
    plugin: "tool-spill",
    title: "Tool Spill Paginated Output",
    items: [
      {
        type: "assistant_message",
        item_id: "a17",
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_call",
              id: "tc-spill-1",
              name: "read_spill",
              arguments: { handle: "spill-7782-log", offset: 1024, limit: 2048 },
            },
          ],
        },
      },
      {
        type: "tool_call",
        item_id: "tr-spill-1",
        tool_call_id: "tc-spill-1",
        name: "read_spill",
        status: "completed",
        result_status: "completed",
        message: {
          role: "tool_result",
          tool_call_id: "tc-spill-1",
          tool_name: "read_spill",
          content: [{ type: "text", text: "[chunk offset=1024]\nLine 42: All 18 plugin manifests validated." }],
        },
      },
    ],
    expandAllTools: true,
    verify: async (page) => {
      await page.waitForSelector('[data-rich-tool="tool-spill"]', { timeout: scaleTimeout(8_000) });
      await page.waitForSelector("text=spill-7782-log", { timeout: scaleTimeout(8_000) });
    },
  },
  {
    filename: "18-worktree.png",
    plugin: "worktree",
    title: "Git Worktree Management",
    items: [
      {
        type: "assistant_message",
        item_id: "a18",
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_call",
              id: "tc-wt-1",
              name: "worktree_inspect",
              arguments: { action: "list" },
            },
          ],
        },
      },
      {
        type: "tool_call",
        item_id: "tr-wt-1",
        tool_call_id: "tc-wt-1",
        name: "worktree_inspect",
        status: "completed",
        result_status: "completed",
        message: {
          role: "tool_result",
          tool_call_id: "tc-wt-1",
          tool_name: "worktree_inspect",
          content: [{ type: "text", text: "2 worktrees" }],
          details: {
            worktrees: [
              { branch: "main", path: "/workspace/repo", dirty: false },
              { branch: "feat/plugin-views", path: "/workspace/repo-wt", dirty: true },
            ],
          },
        },
      },
    ],
    expandAllTools: true,
    verify: async (page) => {
      await page.waitForSelector('[data-rich-tool="worktree"]', { timeout: scaleTimeout(8_000) });
      await page.waitForSelector("text=feat/plugin-views", { timeout: scaleTimeout(8_000) });
    },
  },
  {
    filename: "19-builtin-subagent-web-compact.png",
    plugin: "builtin",
    title: "Built-in Plugins Showcase",
    items: [
      {
        type: "compaction",
        item_id: "cmp-1",
        summary: "Earlier context compacted (retained 12 key decisions).",
      },
      {
        type: "assistant_message",
        item_id: "a19",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "Built-in `subagent`, `web_search`, `edit` diff, and `statusline` telemetry active:" },
            {
              type: "tool_call",
              id: "tc-sa-1",
              name: "subagent",
              arguments: { role: "Visual QA Reviewer", model: "flash" },
            },
            {
              type: "tool_call",
              id: "tc-web-1",
              name: "web_search",
              arguments: { queries: ["kobalte dialog accessibility"] },
            },
            {
              type: "tool_call",
              id: "tc-edit-1",
              name: "edit",
              arguments: { path: "app/src/styles/theme.css" },
            },
          ],
        },
      },
      {
        type: "tool_call",
        item_id: "tr-sa-1",
        tool_call_id: "tc-sa-1",
        name: "subagent",
        status: "completed",
        result_status: "completed",
        message: {
          role: "tool_result",
          tool_call_id: "tc-sa-1",
          tool_name: "subagent",
          content: [{ type: "text", text: "Verified" }],
          details: { id: "sub-09", status: "completed", summary: "Checked desktop & mobile contrast ratios." },
        },
      },
      {
        type: "tool_call",
        item_id: "tr-web-1",
        tool_call_id: "tc-web-1",
        name: "web_search",
        status: "completed",
        result_status: "completed",
        message: {
          role: "tool_result",
          tool_call_id: "tc-web-1",
          tool_name: "web_search",
          content: [{ type: "text", text: "ok" }],
          details: {
            data: [
              { title: "Kobalte Dialog Docs", url: "https://kobalte.dev/docs/core/components/dialog", snippet: "Accessible modal primitive with Escape & focus restoration." },
            ],
          },
        },
      },
      {
        type: "tool_call",
        item_id: "tr-edit-1",
        tool_call_id: "tc-edit-1",
        name: "edit",
        status: "completed",
        result_status: "completed",
        message: {
          role: "tool_result",
          tool_call_id: "tc-edit-1",
          tool_name: "edit",
          content: [{ type: "text", text: "Applied patch" }],
          details: {
            path: "app/src/styles/theme.css",
            diff: "--- a/app/src/styles/theme.css\n+++ b/app/src/styles/theme.css\n@@ -1,2 +1,2 @@\n-  backdrop-filter: blur(8px);\n+  backdrop-filter: blur(16px) saturate(1.15);",
          },
        },
      },
    ],
    statuses: [
      { status_id: "statusline", align: "left", order: 1, node: { type: "span", text: "branch: main · clean", style: "MareSuccess" } },
      { status_id: "context", align: "right", order: 2, node: { type: "span", text: "ctx: 38%", style: "MareMuted" } },
    ],
    expandAllTools: true,
    verify: async (page) => {
      await page.waitForSelector('[data-rich-tool="subagent"]', { timeout: scaleTimeout(8_000) });
      await page.waitForSelector('[data-rich-tool="web"]', { timeout: scaleTimeout(8_000) });
      await page.waitForSelector("text=Context compacted", { timeout: scaleTimeout(8_000) });
    },
  },
];

async function runBeforeAfterCheck(browser: Browser, harness: Awaited<ReturnType<typeof startMareWebHarness>>, pageErrors: string[]) {
  console.log("[e2e:plugins] A. capturing premium-after-{dark,light}-{desktop,mobile}.png...");
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: "dark" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(e.message));

  await page.goto(`${harness.baseUrl}/ui/?token=${encodeURIComponent(harness.token)}`);
  const textarea = page.locator("textarea.composer-textarea:not([disabled])");
  await textarea.waitFor({ state: "visible", timeout: scaleTimeout(10_000) });
  await page.waitForFunction(
    () =>
      document.querySelector('[data-component="mare-app"]')?.getAttribute("data-connection-state") ===
        "connected" &&
      document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy") === "false",
    null,
    { timeout: scaleTimeout(10_000) },
  );
  await page.locator('[data-component="empty-hero"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
  if (screenshotDir) {
    await page.screenshot({ path: join(screenshotDir, "premium-after-empty-hero.png") });
  }

  await textarea.fill("Please update demo.ts cleanly");
  await textarea.press("Enter");
  const approvalCard = page.locator('[data-component="approval-card"]');
  await approvalCard.waitFor({ state: "visible", timeout: scaleTimeout(10_000) });
  await approvalCard.getByRole("button", { name: "Allow once" }).click();
  await page.waitForFunction(
    () =>
      document.body.innerText.includes("Updated") &&
      document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy") === "false",
    null,
    { timeout: scaleTimeout(10_000) },
  );
  await page.locator('[data-component="tool-card"] button').first().click();
  await page.waitForTimeout(220);

  const darkTokens = await page.evaluate(() => ({
    shellTheme: document.documentElement.dataset.mareShellTheme,
    bodyBg: getComputedStyle(document.body).backgroundColor,
    accent: getComputedStyle(document.documentElement).getPropertyValue("--accent").trim(),
  }));
  assert(darkTokens.shellTheme === "studio", `Expected studio shell theme by default, got: ${darkTokens.shellTheme}`);
  assert(darkTokens.bodyBg === "rgb(11, 11, 13)", `Expected rgb(11, 11, 13) dark body bg, got: ${darkTokens.bodyBg}`);
  assert(darkTokens.accent === "#3b82f6", `Expected #3b82f6 dark --accent, got: ${darkTokens.accent}`);
  if (screenshotDir) {
    await page.screenshot({ path: join(screenshotDir, "premium-after-dark-desktop.png") });
  }

  await textarea.fill("/theme light");
  await textarea.press("Enter");
  await page.waitForFunction(() => document.documentElement.dataset.mareAppearance === "light", null, { timeout: scaleTimeout(10_000) });
  await page.waitForTimeout(220);
  const lightTokens = await page.evaluate(() => ({
    bodyBg: getComputedStyle(document.body).backgroundColor,
    accent: getComputedStyle(document.documentElement).getPropertyValue("--accent").trim(),
  }));
  assert(lightTokens.bodyBg === "rgb(255, 255, 255)", `Expected rgb(255, 255, 255) light body bg, got: ${lightTokens.bodyBg}`);
  assert(lightTokens.accent === "#2563eb", `Expected #2563eb light --accent, got: ${lightTokens.accent}`);
  if (screenshotDir) {
    await page.screenshot({ path: join(screenshotDir, "premium-after-light-desktop.png") });
  }
  await ctx.close();

  const mob = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const mobPage = await mob.newPage();
  mobPage.on("pageerror", (e) => pageErrors.push(e.message));
  await mobPage.goto(`${harness.baseUrl}/ui/?token=${encodeURIComponent(harness.token)}`);
  await mobPage.waitForFunction(
    () =>
      document.querySelector('[data-component="mare-app"]')?.getAttribute("data-connection-state") ===
        "connected" &&
      document.body.innerText.includes("Updated") &&
      document.documentElement.dataset.mareAppearance === "light",
    null,
    { timeout: scaleTimeout(10_000) },
  );
  await mobPage.waitForTimeout(220);
  const overflowLight = await mobPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  assert(!overflowLight, "Mobile light layout exceeded 390px viewport width");
  if (screenshotDir) {
    await mobPage.screenshot({ path: join(screenshotDir, "premium-after-light-mobile.png") });
  }

  const mobTextarea = mobPage.locator("textarea.composer-textarea:not([disabled])");
  await mobTextarea.waitFor({ state: "visible", timeout: scaleTimeout(10_000) });
  await mobTextarea.fill("/theme dark");
  await mobTextarea.press("Enter");
  await mobPage.waitForFunction(() => document.documentElement.dataset.mareAppearance === "dark", null, { timeout: scaleTimeout(10_000) });
  await mobPage.waitForTimeout(220);
  const overflowDark = await mobPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  assert(!overflowDark, "Mobile dark layout exceeded 390px viewport width");
  if (screenshotDir) {
    await mobPage.screenshot({ path: join(screenshotDir, "premium-after-dark-mobile.png") });
  }
  await mob.close();
}

async function runPluginScenario(
  browser: Browser,
  baseUrl: string,
  token: string,
  scenario: PluginScenario,
  pageErrors: string[],
) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: "dark" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(`[${scenario.plugin}] ${e.message}`));

  const sid = `sess-${scenario.plugin}`;
  const now = Date.now();
  let currentTitle = scenario.title;
  let triggerPostDialog: (() => void) | null = null;
  let attachCompleted = false;

  await page.routeWebSocket("**/rpc", (ws) => {
    const sendJson = (obj: unknown) => ws.send(JSON.stringify(obj));
    ws.onMessage((raw) => {
      const msg = JSON.parse(String(raw));
      if (!msg.method) return;
      const reply = (result: unknown) => sendJson({ jsonrpc: "2.0", id: msg.id, result });

      switch (msg.method) {
        case "initialize":
          reply({
            protocol_version: "3.0",
            server: { name: "mare", version: "1.0.0" },
            capabilities: {
              methods: ["permissions.get", "permissions.list", "permissions.set", "commands.run"],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: {
              session_id: sid,
              session_epoch: "ep-plugin",
              name: scenario.title,
              cwd: "/workspace/mare-web",
              loaded: true,
              created_at_ms: now,
              updated_at_ms: now,
            },
          });
          break;
        case "session.list":
          reply({
            data: [
              {
                session_id: sid,
                name: currentTitle,
                cwd: "/workspace/mare-web",
                loaded: true,
                created_at_ms: now,
                updated_at_ms: now,
              },
            ],
          });
          break;
        case "llm.list_models":
          reply({
            data: [
              {
                ref: "faux/echo",
                provider: "faux",
                model_id: "echo",
                name: "faux/echo",
                available: true,
                ready: true,
                reasoning: true,
                efforts: ["low", "medium", "high"],
                images: false,
                defer_loading: false,
                parameters: [],
              },
            ],
          });
          break;
        case "commands.list":
          reply({
            data: [
              { name: "todos", description: "Manage todo list" },
              { name: "plan", description: "Toggle plan mode" },
              { name: "btw", description: "Open side thread" },
              { name: "preset", description: "Select preset" },
              { name: "hooks", description: "Manage hooks" },
              { name: "secrets", description: "Configure secrets" },
            ],
          });
          break;
        case "status.get":
          reply({ state: "idle", message: "", cwd: "/workspace/mare-web", seq: 1 });
          break;
        case "theme.get":
          reply(DARK_THEME);
          break;
        case "permissions.list":
          reply({ data: [{ preset: "auto", label: "AUTO" }, { preset: "read", label: "READ" }] });
          break;
        case "permissions.get":
          reply({ preset: "auto", label: "AUTO", mode: "auto" });
          break;
        case "ui.list_markdown_presenters":
          reply({ data: [] });
          break;
        case "events.subscribe":
          if (msg.params?.scope === "all") {
            reply({ mode: "live", seq: 1 });
          } else {
            reply({ mode: "live", session_id: sid, session_epoch: "ep-plugin", seq: 1 });
          }
          break;
        case "session.list_items":
          reply({ data: scenario.items });
          break;
        case "ui.attach":
          reply({
            session_id: sid,
            session_epoch: "ep-plugin",
            responder: true,
            takeover: [],
            snapshot: {
              widgets: scenario.widgets ?? [],
              statuses: scenario.statuses ?? [],
              overlays: scenario.overlays ?? [],
              working: scenario.working ?? null,
            },
          });
          queueMicrotask(() => {
            attachCompleted = true;
            if (scenario.notify) {
              sendJson({ jsonrpc: "2.0", method: "ui.notify", params: scenario.notify });
            }
            if (scenario.sessionChangedTitle) {
              currentTitle = scenario.sessionChangedTitle;
              sendJson({
                jsonrpc: "2.0",
                method: "event",
                params: {
                  type: "session/changed",
                  seq: 2,
                  session_id: sid,
                  data: { session_id: sid, name: scenario.sessionChangedTitle },
                },
              });
            }
            if (scenario.dialogRequest) {
              const fireDialog = () =>
                sendJson({
                  jsonrpc: "2.0",
                  id: 9001,
                  method: scenario.dialogRequest!.method,
                  params: scenario.dialogRequest!.params,
                });
              if (scenario.expandAllTools) {
                triggerPostDialog = fireDialog;
              } else {
                fireDialog();
              }
            }
          });
          break;
        case "llm.get_model":
          reply({
            ref: "faux/echo",
            provider: "faux",
            model_id: "echo",
            available: true,
            ready: true,
            reasoning: true,
            efforts: ["low", "medium", "high"],
            images: false,
            defer_loading: false,
            parameters: [],
          });
          break;
        case "usage.get":
          reply({
            context_tokens: 3800,
            totals: { input: 1420, output: 380, requests: 1 },
            rate_limits: {},
          });
          break;
        case "agent.get":
          reply({ busy: false, effort: "high" });
          break;
        case "options.get":
          reply({ reduce_motion: false });
          break;
        case "ui.set_viewport":
        case "ui.get_keymap":
          reply({ actions: [] });
          break;
        default:
          reply({});
          break;
      }
    });
  });

  await page.goto(`${baseUrl}/ui/?token=${encodeURIComponent(token)}`);
  await page.waitForFunction(
    () =>
      document.querySelector('[data-component="mare-app"]')?.getAttribute("data-connection-state") ===
      "connected",
    null,
    { timeout: scaleTimeout(10_000) },
  );
  const deadline = Date.now() + 8_000;
  while (!attachCompleted && Date.now() < deadline) {
    await page.waitForTimeout(25);
  }

  if (scenario.expandAllTools) {
    const triggers = page.locator('[data-component="tool-card"] button.collapsible-trigger');
    await triggers.first().waitFor({ state: "visible", timeout: scaleTimeout(10_000) });
    const count = await triggers.count();
    for (let i = 0; i < count; i++) {
      const expanded = await triggers.nth(i).getAttribute("aria-expanded");
      if (expanded !== "true") {
        await triggers.nth(i).click();
      }
    }
    triggerPostDialog?.();
  }

  await scenario.verify(page);
  await page.waitForTimeout(180);

  if (pluginShotDir) {
    await page.screenshot({ path: join(pluginShotDir, scenario.filename) });
  }
  await ctx.close();
}

const localPluginsDir = resolve(REPO_ROOT, "..", "mare-plugins", "plugins");
if (existsSync(localPluginsDir)) {
  const onDisk = readdirSync(localPluginsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
  const covered = new Set(PLUGIN_SCENARIOS.map((s) => s.plugin));
  for (const name of onDisk) {
    assert(covered.has(name), `Missing plugin coverage in e2e-plugins.ts for '${name}'`);
  }
  console.log(`[e2e:plugins] verified coverage for all ${onDisk.length} external plugins + built-in showcase.`);
}

const harness = await startMareWebHarness({
  preset: "auto",
  fauxScript: [
    {
      reasoning: "Analyzing files and preparing a clean edit.",
      text: "Inspecting `demo.ts` and preparing update.",
      tool_calls: [{ name: "write", arguments: { path: "demo.ts", content: "export const ok = true;\n" } }],
    },
    {
      text: "Updated `demo.ts`.\n\n```typescript\nexport function greet(name: string): string {\n  return `hello ${name}`;\n}\n```",
    },
  ],
});

const browser = await chromium.launch({ headless: true });
const pageErrors: string[] = [];

try {
  await runBeforeAfterCheck(browser, harness, pageErrors);
  for (let i = 0; i < PLUGIN_SCENARIOS.length; i++) {
    const sc = PLUGIN_SCENARIOS[i]!;
    console.log(`[e2e:plugins] (${i + 1}/${PLUGIN_SCENARIOS.length}) verifying ${sc.plugin}...`);
    await runPluginScenario(browser, harness.baseUrl, harness.token, sc, pageErrors);
  }
  assert(pageErrors.length === 0, `Unexpected page errors: ${pageErrors.join("; ")}`);
  console.log(`[e2e:plugins] PASSED all ${PLUGIN_SCENARIOS.length} plugin scenarios + before/after checks!`);
} finally {
  await browser.close();
  harness.cleanup();
}
