import { afterEach, describe, expect, test } from "bun:test";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { App } from "../src/App";
import { ApprovalCard } from "../src/components/ApprovalCard";
import { AppDialog, AppDialogBody, AppDialogFooter, AppDialogHeader, AppDialogTitle } from "../src/components/ui/dialog";
import { Composer } from "../src/components/Composer";
import { DiffView } from "../src/components/DiffView";
import { InspectorPane, type InspectorTab } from "../src/components/InspectorPane";
import { InteractionDialog } from "../src/components/InteractionDialog";
import { Markdown } from "../src/components/Markdown";
import { Sidebar } from "../src/components/Sidebar";
import { StatusBar } from "../src/components/StatusBar";
import { ReasoningBlock, serializeEntryToMarkdown, Timeline, TimelineEntryView } from "../src/components/Timeline";
import { MareThemeProvider } from "@mare-web/node-renderer";
import { ToolCard } from "../src/components/ToolCard";
import { keyboardEventToMareKey } from "../src/surfaces/keymap";
import { CommandPalette } from "../src/surfaces/CommandPalette";
import { OverlaySurface } from "../src/surfaces/OverlaySurface";
import { WidgetArea } from "../src/surfaces/WidgetArea";
import type { WebSocketLike } from "../src/rpc/client";
import { createMareStore } from "../src/state/store";
import { addMockListener, removeMockListener, type MockListenerMap } from "./mock-listeners";

let cleanupFns: Array<() => void> = [];

afterEach(() => {
  for (const fn of cleanupFns.splice(0)) fn();
  document.body.innerHTML = "";
});

function mount(ui: () => any): HTMLDivElement {
  const root = document.createElement("div");
  document.body.appendChild(root);
  cleanupFns.push(render(ui, root));
  return root;
}

describe("Markdown & DiffView & ToolCard", () => {
  test("renders safe links and blocks javascript: URLs", async () => {
    const root = mount(() => (
      <Markdown text={"Hello [safe](https://example.com) and [xss](javascript:alert(1))"} />
    ));
    await Bun.sleep(10);
    const links = Array.from(root.querySelectorAll("a"));
    expect(links.length).toBe(1);
    expect(links[0]!.getAttribute("href")).toBe("https://example.com");
    expect(root.textContent).toContain("xss");
  });

  test("renders unified diff additions and deletions", () => {
    const root = mount(() => (
      <DiffView
        path="src/main.rs"
        unified={"--- a/src/main.rs\n+++ b/src/main.rs\n@@ -1,2 +1,2 @@\n-old line\n+new line\n ctx"}
      />
    ));
    expect(root.textContent).toContain("+1 / -1");
    expect(root.querySelectorAll(".diff-line.add").length).toBe(1);
    expect(root.querySelectorAll(".diff-line.del").length).toBe(1);
  });

  test("ToolCard displays summary and expands diff on click", async () => {
    const root = mount(() => (
      <ToolCard
        tool={{
          type: "tool_call",
          toolCallId: "c1",
          name: "edit",
          argumentsText: '{"path":"a.ts"}',
          arguments: { path: "a.ts" },
          status: "completed",
          output: "",
          outputByteOffset: 0,
          resultText: "Edited a.ts",
          details: { version: 2, path: "a.ts", diff: "@@ -1 +1 @@\n-a\n+b" },
        }}
      />
    ));
    const trigger = root.querySelector("button")!;
    expect(trigger.textContent).toContain("Edit(a.ts)");
    trigger.click();
    await Bun.sleep(10);
    expect(root.textContent).toContain("Edited a.ts");
    expect(root.querySelector("[data-component='diff-view']")).not.toBeNull();
  });
});

describe("ApprovalCard", () => {
  test("submits all five mare approval decisions, denial reason, and guards IME composition", () => {
    const calls: Array<{ d: string; r?: string }> = [];
    const root = mount(() => (
      <ApprovalCard
        approval={{
          rpcId: 1,
          params: {
            kind: "tool",
            tool: "bash",
            command: "rm -rf tmp",
            cwd: "/repo",
            reason: "needs approval",
            side_effect: "write",
            proposed_amendment: { argv: ["rm"] },
          },
          resolve: () => {},
        }}
        onAnswer={(d, _a, r) => calls.push({ d, r })}
      />
    ));

    const card = root.querySelector("[data-component='approval-card']") as HTMLElement;
    // IME composition Enter must NOT approve
    card.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
    expect(calls.length).toBe(0);

    // Enter denial reason and click Deny
    const reasonInput = root.querySelector("input[type='text']") as HTMLInputElement;
    reasonInput.value = "too risky";
    reasonInput.dispatchEvent(new Event("input", { bubbles: true }));

    const denyBtn = Array.from(root.querySelectorAll("button")).find((b) =>
      b.textContent?.trim() === "Deny",
    )!;
    denyBtn.click();
    expect(calls).toEqual([{ d: "deny", r: "too risky" }]);
  });

  test("gates approval on large unreviewed diff until Mark reviewed is clicked", async () => {
    const calls: string[] = [];
    const longDiff = [
      "--- a/big.ts",
      "+++ b/big.ts",
      "@@ -1,20 +1,20 @@",
      ...Array.from({ length: 20 }, (_, i) => `+line ${i}`),
    ].join("\n");

    const root = mount(() => (
      <ApprovalCard
        approval={{
          rpcId: 2,
          params: {
            kind: "tool",
            tool: "edit",
            diff: longDiff,
            cwd: "/repo",
          },
          resolve: () => {},
        }}
        onAnswer={(d) => calls.push(d)}
      />
    ));
    await Bun.sleep(10);

    const allowBtn = Array.from(root.querySelectorAll("button")).find((b) =>
      b.textContent?.trim() === "Allow once",
    ) as HTMLButtonElement;
    expect(allowBtn.disabled).toBe(true);
    allowBtn.click();
    expect(calls.length).toBe(0);

    const markBtn = Array.from(root.querySelectorAll("button")).find((b) =>
      b.textContent?.trim() === "Mark reviewed",
    ) as HTMLButtonElement;
    markBtn.click();
    await Bun.sleep(10);
    expect(allowBtn.disabled).toBe(false);
    allowBtn.click();
    expect(calls).toEqual(["allow"]);
  });
});

describe("Composer", () => {
  test("shows slash command autocomplete and submits prompt on Enter", async () => {
    const sent: Array<{ text: string; mode: string }> = [];
    const root = mount(() => (
      <Composer
        disabled={false}
        busy={false}
        queue={[]}
        commands={[
          { name: "permission", description: "Switch permission preset", args: "[preset]" },
          { name: "compact", description: "Compact conversation" },
        ]}
        onSend={async (text, mode) => {
          sent.push({ text, mode });
        }}
        onCancel={() => {}}
        onDeleteQueued={() => {}}
      />
    ));

    const ta = root.querySelector("textarea")!;
    ta.value = "/per";
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);
    expect(root.querySelector(".slash-popup")?.textContent).toContain("/permission");

    // Click autocomplete item
    (root.querySelector(".slash-item") as HTMLButtonElement).click();
    await Bun.sleep(10);
    expect(ta.value).toBe("/permission ");

    // Send via Enter
    ta.value = "/permission auto";
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Bun.sleep(10);
    expect(sent).toEqual([{ text: "/permission auto", mode: "prompt" }]);
  });
});

describe("App shell integration", () => {
  test("displays mare --web and ?token= hint when auth_required", async () => {
    class ClosedAuthWs implements WebSocketLike {
      readyState = 0;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      send() {}
      close() {
        this.readyState = 3;
      }
      triggerAuthClose() {
        this.listeners.get("close")?.forEach((fn) => fn({ code: 1006, reason: "" }));
      }
    }

    let ws!: ClosedAuthWs;
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => (ws = new ClosedAuthWs()),
      probeAuth: async () => false,
    });

    const root = mount(() => <App store={store} />);
    await Bun.sleep(0);
    ws.triggerAuthClose();
    await Bun.sleep(20);

    expect(root.textContent).toContain("mare --web");
    expect(root.textContent).toContain("mare web url");
    expect(root.textContent).toContain("?token=");
    expect(root.textContent).toContain("Login required");
    store.stop();
  });
});

describe("ReasoningBlock labels", () => {
  test("formats singular/plural line counts on replay and TUI wording when live/expanded", async () => {
    const root = mount(() => (
      <div>
        <ReasoningBlock text="single line" streaming={false} />
        <ReasoningBlock text={"line one\nline two"} streaming={false} />
        <ReasoningBlock text="timed" streaming={false} durationMs={1200} />
      </div>
    ));
    const triggers = Array.from(root.querySelectorAll('[data-component="reasoning-block"] button'));
    expect(triggers.length).toBe(3);
    expect(triggers[0]!.textContent).toContain("Thought (1 line)");
    expect(triggers[0]!.textContent).not.toContain("1 lines");
    expect(triggers[1]!.textContent).toContain("Thought (2 lines)");
    expect(triggers[2]!.textContent).toContain("Thought for 1.2s");

    (triggers[0] as HTMLButtonElement).click();
    await Bun.sleep(10);
    expect(triggers[0]!.textContent).toContain("Thinking");
  });
});

describe("Plugin UI surfaces", () => {
  test("renders WidgetArea above/below slots, extra StatusBar segments, OverlaySurface, and InteractionDialog select body/preview", async () => {
    const root = mount(() => (
      <div>
        <WidgetArea
          slot="above-editor"
          widgets={[
            {
              widget_id: "todo",
              slot: "above-editor",
              order: 1,
              node: { type: "line", spans: [{ type: "span", text: "1/2 done", style: "MareSuccess" }] },
            },
            {
              widget_id: "footer",
              slot: "below-editor",
              order: 1,
              node: "below widget",
            },
          ]}
        />
        <StatusBar
          model={null}
          models={[]}
          effort={null}
          usage={null}
          permission={{ preset: "auto" }}
          statusSegments={[
            { status_id: "btw", align: "right", node: { type: "span", text: "side open", style: "MareAccent" } },
          ]}
          hostStatus={null}
          busy={false}
          canAnswerApprovals={true}
          onSelectModel={async () => {}}
          onSelectEffort={async () => {}}
          onSelectPermission={async () => {}}
        />
        <OverlaySurface
          overlay={{ title: "Workflow Run", open: true, node: { type: "line", spans: ["Step 1"] } }}
          onClose={() => {}}
        />
        <InteractionDialog
          dialog={{
            kind: "select",
            rpcId: 10,
            params: {
              select_id: "sel-1",
              title: "Pick item",
              body: [{ type: "line", spans: ["Choose a target below"] }],
              items: [{ label: "First" }, { label: "Second" }],
              selected: 1,
            },
            resolve: () => {},
          }}
          onFetchSelectPreview={async (_id, idx) => `Preview for item #${idx}`}
        />
      </div>
    ));

    await Bun.sleep(20);
    expect(root.querySelector('[data-component="widget-area-above-editor"]')?.textContent).toContain("1/2 done");
    expect(root.querySelector('[data-component="widget-area-above-editor"]')?.textContent).not.toContain("below widget");
    expect(root.querySelector('[data-status-id="btw"]')?.textContent).toContain("side open");
    expect(root.querySelector('[data-component="overlay-surface"]')?.textContent).toContain("Workflow Run");
    expect(document.body.querySelector('[data-component="select-body"]')?.textContent).toContain("Choose a target below");
    expect(document.body.querySelector('[data-component="select-preview"]')?.textContent).toContain("Preview for item #1");
  });

  test("renders read-only UI banner when ui.attach returns responder: false", async () => {
    class ReadOnlyWs implements WebSocketLike {
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        const emit = (res: unknown) =>
          queueMicrotask(() => {
            this.listeners
              .get("message")
              ?.forEach((fn) => fn({ data: JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: res }) }));
          });
        if (msg.method === "initialize") {
          emit({
            protocol_version: "3.0",
            server: { name: "mare", version: "1.0.0" },
            capabilities: { methods: [], callbacks: { callbacks: false, ui: true, approvals: true, elicitation: true } },
            session: { session_id: "s1", session_epoch: "ep1", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 },
          });
        } else if (msg.method === "ui.attach") {
          emit({ session_id: "s1", session_epoch: "ep1", responder: false, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } });
        } else if (msg.method === "events.subscribe") {
          emit({ mode: "live", session_epoch: "ep1", seq: 1 });
        } else if (msg.method === "status.get") {
          emit({ state: "idle", message: "", cwd: "/repo", seq: 1 });
        } else if (msg.method === "theme.get") {
          emit({ appearance: "dark", revision: 1, styles: {} });
        } else {
          emit({ data: [] });
        }
      }
      close() {
        this.readyState = 3;
      }
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
    }

    let ws!: ReadOnlyWs;
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => (ws = new ReadOnlyWs()),
    });
    const root = mount(() => <App store={store} />);
    await Bun.sleep(0);
    ws.open();
    await Bun.sleep(50);

    expect(store.connectionState()).toBe("connected");
    expect(store.uiResponder()).toBe(false);
    expect(root.querySelector('[data-component="readonly-banner"]')?.textContent).toContain("Read-only UI session");
    store.stop();
  });

  test("forwards focused overlay keys and context action buttons via ui.get_keymap/ui.call_keymap", async () => {
    expect(keyboardEventToMareKey(new KeyboardEvent("keydown", { key: "ArrowDown" }))).toBe("down");
    expect(keyboardEventToMareKey(new KeyboardEvent("keydown", { key: "Escape" }))).toBe("esc");
    expect(keyboardEventToMareKey(new KeyboardEvent("keydown", { key: "c", ctrlKey: true }))).toBe("ctrl+c");

    const invoked: Array<{ context?: string; key?: string; action?: string }> = [];
    const root = mount(() => (
      <OverlaySurface
        overlay={{
          title: "Workflow Overlay",
          open: true,
          context: "workflow",
          node: { type: "list", items: ["Step 1", "Step 2"], selected: 1, focused: true },
        }}
        uiResponder={true}
        onClose={() => {}}
        onGetKeymap={async (context) => ({
          actions: [
            { name: "workflow.next", desc: "Next step", keys: ["down"], contexts: [context!] },
            { name: "workflow.close", desc: "Close panel", keys: ["esc"], contexts: [context!] },
          ],
          bindings: [],
        })}
        onCallKeymap={async (opts) => {
          invoked.push(opts);
          return true;
        }}
      />
    ));

    await Bun.sleep(20);
    const actionBar = root.querySelector('[data-component="overlay-actions"]');
    expect(actionBar?.textContent).toContain("Next step");
    expect(actionBar?.textContent).toContain("down");

    const surface = root.querySelector('[data-component="overlay-surface"]') as HTMLElement;
    surface.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    (actionBar?.querySelector("button") as HTMLButtonElement).click();
    await Bun.sleep(10);

    expect(invoked).toEqual([
      { context: "workflow", key: "down" },
      { context: "workflow", action: "workflow.next" },
    ]);
  });

  test("renders presented_markdown fenced diagram image via @mare-web/node-renderer", () => {
    const source = "Intro\n\n```mermaid\ngraph LR\nA-->B\n```";
    const root = mount(() => (
      <Markdown
        text={source}
        presentedBlocks={[
          {
            start: 7,
            end: source.length,
            node: {
              type: "image",
              data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
              image_id: 99,
            },
          },
        ]}
        renderNode={(n) =>
          typeof n === "object" && n && "data" in n ? (
            <img src={`data:image/png;base64,${(n as any).data}`} />
          ) : null
        }
      />
    ));
    expect(root.querySelector('[data-component="presented-block"] img')).not.toBeNull();
  });

  test("renders generic fallback cards for unknown tools and custom entries", () => {
    const toolRoot = mount(() => (
      <ToolCard
        tool={{
          type: "tool_call",
          toolCallId: "tc-unknown",
          name: "mcp_custom_lookup",
          argumentsText: "{}",
          status: "completed",
          output: "",
          outputByteOffset: 0,
          details: { matched: 3, source: "index" },
        }}
      />
    ));
    expect(toolRoot.textContent).toContain("mcp_custom_lookup");
    (toolRoot.querySelector("button.collapsible-trigger") as HTMLButtonElement).click();
    expect(toolRoot.textContent).toContain("Details");
    expect(toolRoot.textContent).toContain("matched");

    const customRoot = mount(() => (
      <TimelineEntryView
        entry={{
          kind: "custom",
          id: "c1",
          customType: "plugin/report",
          title: "Audit summary",
          text: "2 checks passed",
          data: { passed: 2 },
        }}
      />
    ));
    const card = customRoot.querySelector('[data-component="custom-entry-card"]');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain("Audit summary");
    expect(card?.textContent).toContain("plugin/report");
    expect(card?.textContent).toContain("2 checks passed");
    (card?.querySelector("button") as HTMLButtonElement).click();
    expect(card?.textContent).toContain('"passed": 2');
  });

  test("shows protocol version banner when initialize fails with unsupported_version", async () => {
    const listeners: MockListenerMap = new Map();
    const ws: WebSocketLike = {
      readyState: 1,
      addEventListener: (t, fn) => addMockListener(listeners, t, fn),
      removeEventListener: (t, fn) => removeMockListener(listeners, t, fn),
      send: (raw) => {
        const msg = JSON.parse(raw);
        if (msg.method === "initialize") {
          setTimeout(() => {
            listeners.get("message")?.forEach((fn) =>
              fn({
                data: JSON.stringify({
                  jsonrpc: "2.0",
                  id: msg.id,
                  error: {
                    code: -32600,
                    message: "Unsupported version 2.0",
                    data: { code: "unsupported_version" },
                  },
                }),
              }),
            );
          }, 0);
        }
      },
      close: () => {},
    };
    const store = createMareStore({ socketFactory: () => ws });
    const root = mount(() => <App store={store} />);
    await Bun.sleep(10);
    listeners.get("open")?.forEach((fn) => fn({}));
    await Bun.sleep(30);

    const banner = root.querySelector('[data-component="version-banner"]');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain("Incompatible mare RPC protocol version");
    store.stop();
  });

  test("omits empty WireNodes in WidgetArea and StatusBar", () => {
    const emptyLines = { type: "lines", items: [] };
    const wRoot = mount(() => (
      <WidgetArea
        slot="above-editor"
        widgets={[{ widget_id: "empty-w", slot: "above-editor", order: 1, node: emptyLines }]}
      />
    ));
    expect(wRoot.querySelector('[data-component="widget-area-above-editor"]')).toBeNull();

    const sRoot = mount(() => (
      <StatusBar
        model={null}
        models={[]}
        effort={null}
        usage={null}
        permission={{ preset: "auto" }}
        statusSegments={[{ status_id: "empty-s", align: "right", order: 1, node: emptyLines }]}
        hostStatus={null}
        busy={false}
        canAnswerApprovals={true}
        onSelectModel={async () => {}}
        onSelectEffort={async () => {}}
        onSelectPermission={async () => {}}
      />
    ));
    expect(sRoot.querySelector(".plugin-status-seg")).toBeNull();
  });

  test("CommandPalette filters, navigates with keyboard, executes, and restores focus", async () => {
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    trigger.focus();

    let open = true;
    const ran: string[] = [];
    const root = mount(() => (
      <CommandPalette
        open={open}
        onClose={() => {
          open = false;
        }}
        items={[
          { id: "1", category: "Action", title: "New session", shortcut: "Ctrl+Shift+O", run: () => { ran.push("new"); } },
          { id: "2", category: "Action", title: "Select model", shortcut: "Alt+P", run: () => { ran.push("model"); } },
        ]}
      />
    ));

    await Bun.sleep(20);
    const palette = document.querySelector('[data-component="command-palette"]') as HTMLElement;
    expect(palette).not.toBeNull();
    expect(palette.getAttribute("role")).toBe("dialog");
    expect(palette.getAttribute("aria-modal")).toBe("true");
    const input = palette.querySelector("input") as HTMLInputElement;
    input.focus();
    expect(document.activeElement).toBe(input);

    palette.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    palette.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(ran).toEqual(["model"]);
  });

  test("Composer opens help on '?' when empty and ToolCard/ReasoningBlock respect expandSignal (Ctrl+O)", async () => {
    let helpOpened = 0;
    const compRoot = mount(() => (
      <Composer
        disabled={false}
        busy={false}
        queue={[]}
        commands={[{ name: "help", description: "Help" }]}
        onSend={async () => {}}
        onCancel={() => {}}
        onDeleteQueued={() => {}}
        onOpenHelp={() => {
          helpOpened += 1;
        }}
      />
    ));
    const ta = compRoot.querySelector("textarea") as HTMLTextAreaElement;
    expect(ta.getAttribute("aria-label")).toBe("Message input");
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true }));
    expect(helpOpened).toBe(1);

    const cardRoot = mount(() => (
      <TimelineEntryView
        expandSignal={{ seq: 1, expanded: true }}
        entry={{
          kind: "assistant",
          id: "a-exp",
          streaming: false,
          blocks: [
            { type: "reasoning", text: "Step 1", byteOffset: 6 },
            { type: "tool_call", toolCallId: "t1", name: "read", argumentsText: "{}", status: "completed", output: "ok", outputByteOffset: 2 },
          ],
        }}
      />
    ));
    await Bun.sleep(10);
    const triggers = Array.from(cardRoot.querySelectorAll("button.collapsible-trigger"));
    expect(triggers.length).toBe(2);
    expect(triggers.every((b) => b.getAttribute("aria-expanded") === "true")).toBe(true);
  });
});

describe("Rich plugin tool renderers & interactive upgrades", () => {
  test("renders rich views for domain plugin tools and toggles raw payload", async () => {
    const cases = [
      {
        name: "todo_write",
        argumentsText: JSON.stringify({
          explanation: "Sync checklist",
          todos: [
            { content: "Wire tokens", status: "completed" },
            { content: "Render plugins", activeForm: "Rendering plugins", status: "in_progress" },
          ],
        }),
        expectedSelector: '[data-rich-tool="todo"]',
        expectedText: "Tasks · 1/2 completed (50%)",
      },
      {
        name: "exit_plan_mode",
        argumentsText: JSON.stringify({ plan: "1. Build tokens\n2. Verify screenshots" }),
        expectedSelector: '[data-rich-tool="plan"]',
        expectedText: "Implementation plan",
      },
      {
        name: "create_goal",
        argumentsText: JSON.stringify({ objective: "Ship premium web UI", token_budget: 8000 }),
        details: { goal: { objective: "Ship premium web UI", status: "active", tokens_used: 1200, token_budget: 8000, rounds: 2 } },
        expectedSelector: '[data-rich-tool="goal"]',
        expectedText: "Tokens: 1200 / 8000",
      },
      {
        name: "ask_user_question",
        argumentsText: JSON.stringify({
          questions: [{ id: "scope", header: "Scope", question: "Pick target package" }],
        }),
        details: { answers: { scope: "mare-web" } },
        expectedSelector: '[data-rich-tool="ask-user-question"]',
        expectedText: "Answer: mare-web",
      },
      {
        name: "mermaid",
        argumentsText: JSON.stringify({ source: "flowchart LR\n  A-->B" }),
        status: "running" as const,
        expectedSelector: '[data-rich-tool="mermaid"]',
        expectedText: "mermaid",
      },
      {
        name: "codemode",
        argumentsText: JSON.stringify({ input: "return 1 + 1" }),
        resultText: "2",
        expectedSelector: '[data-rich-tool="codemode"]',
        expectedText: "Cell output",
      },
      {
        name: "terminal_send",
        argumentsText: JSON.stringify({ session_id: "term-1", text: "ls -la" }),
        details: { session_id: "term-1", command_exit_code: 0, output: "\x1b[32mhello.txt\x1b[0m" },
        expectedSelector: '[data-rich-tool="terminal"]',
        expectedText: "hello.txt",
      },
      {
        name: "subagent",
        argumentsText: JSON.stringify({ role: "Renderer inspector", model: "flash" }),
        details: { id: "sa-42", status: "completed", summary: "Checked all 18 plugins" },
        expectedSelector: '[data-rich-tool="subagent"]',
        expectedText: "Renderer inspector",
      },
      {
        name: "web_search",
        argumentsText: JSON.stringify({ queries: ["solidjs mermaid"] }),
        details: { data: [{ title: "SolidJS Docs", url: "https://docs.solidjs.com", snippet: "Reactive primitives" }] },
        expectedSelector: '[data-rich-tool="web"]',
        expectedText: "SolidJS Docs",
      },
      {
        name: "session_search",
        argumentsText: JSON.stringify({ query: "oklch" }),
        details: { hits: [{ session_id: "sess-123456", seq: 4, role: "assistant", snippet: "Added oklch ramps" }] },
        expectedSelector: '[data-rich-tool="session-search"]',
        expectedText: "1 match",
      },
      {
        name: "worktree_inspect",
        argumentsText: JSON.stringify({ action: "list" }),
        details: { worktrees: [{ branch: "main", path: "/repo/wt", dirty: true }] },
        expectedSelector: '[data-rich-tool="worktree"]',
        expectedText: "dirty",
      },
      {
        name: "peer_list",
        argumentsText: JSON.stringify({}),
        details: { peers: [{ name: "coord", status: "online", cwd: "/repo" }] },
        expectedSelector: '[data-rich-tool="peers"]',
        expectedText: "coord",
      },
      {
        name: "schedule_list",
        argumentsText: JSON.stringify({}),
        details: { tasks: [{ id: "sched-1", active: true, title: "Check build" }] },
        expectedSelector: '[data-rich-tool="schedule"]',
        expectedText: "Check build",
      },
      {
        name: "read_spill",
        argumentsText: JSON.stringify({ handle: "spill-abc", offset: 0, limit: 120 }),
        resultText: "spilled chunk line 1",
        expectedSelector: '[data-rich-tool="tool-spill"]',
        expectedText: "spill-abc",
      },
      {
        name: "read",
        argumentsText: JSON.stringify({ path: "app/src/App.tsx", offset: 1, limit: 10 }),
        resultText: "1: export function App() {}",
        expectedSelector: "pre",
        expectedText: "export function App",
      },
    ];

    for (const tc of cases) {
      const root = mount(() => (
        <ToolCard
          defaultExpanded
          tool={{
            type: "tool_call",
            toolCallId: `tc-${tc.name}`,
            name: tc.name,
            arguments: JSON.parse(tc.argumentsText),
            argumentsText: tc.argumentsText,
            status: tc.status ?? "completed",
            output: tc.resultText ?? "",
            outputByteOffset: 0,
            resultText: tc.resultText,
            details: tc.details,
          }}
        />
      ));
      await Bun.sleep(5);
      expect(root.querySelector(tc.expectedSelector)).not.toBeNull();
      expect(root.textContent).toContain(tc.expectedText);
      cleanupFns.pop()?.();
      root.remove();
    }

    // Verify Rich view <-> Raw payload toggle on a rich card
    const toggleRoot = mount(() => (
      <ToolCard
        defaultExpanded
        tool={{
          type: "tool_call",
          toolCallId: "tc-toggle",
          name: "todo_write",
          arguments: { todos: [{ content: "Inspect diff", status: "completed" }] },
          argumentsText: '{"todos":[{"content":"Inspect diff","status":"completed"}]}',
          status: "completed",
          output: "",
          outputByteOffset: 0,
          resultText: '{"ok":true}',
        }}
      />
    ));
    await Bun.sleep(5);
    expect(toggleRoot.querySelector('[data-rich-tool="todo"]')).not.toBeNull();
    const rawBtn = Array.from(toggleRoot.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Raw payload"),
    ) as HTMLButtonElement;
    expect(rawBtn).toBeDefined();
    rawBtn.click();
    await Bun.sleep(5);
    expect(toggleRoot.querySelector('[data-rich-tool="todo"]')).toBeNull();
    expect(toggleRoot.textContent).toContain("Arguments");
    expect(toggleRoot.textContent).toContain("Inspect diff");
  }, 15_000);

  test("InteractionDialog renders static item.preview and multi-select ui.questions", async () => {
    let fetchCalls = 0;
    let selectResult: unknown = null;
    mount(() => (
      <InteractionDialog
        dialog={{
          kind: "select",
          rpcId: 101,
          params: {
            title: "Choose preset",
            items: [
              { id: "fast", label: "Fast", preview: { type: "lines", items: [{ type: "line", spans: ["speed=high"] }, { type: "line", spans: ["cost=low"] }] } },
              { id: "deep", label: "Deep", preview: { type: "markdown", text: "**Thorough** review" } },
            ],
          },
          resolve: (res) => {
            selectResult = res;
          },
        }}
        onFetchSelectPreview={async () => {
          fetchCalls += 1;
          return null;
        }}
      />
    ));
    await Bun.sleep(10);
    expect(fetchCalls).toBe(0);
    expect(document.body.querySelector('[data-component="select-preview"]')?.textContent).toContain("speed=high");
    const items = Array.from(document.body.querySelectorAll("button.session-item")) as HTMLButtonElement[];
    items[1]!.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
    await Bun.sleep(10);
    expect(document.body.querySelector('[data-component="select-preview"]')?.textContent).toContain("Thorough");
    expect(fetchCalls).toBe(0);
    items[1]!.click();
    expect(selectResult).toEqual({ index: 1, item_id: "deep", filter: "" });

    for (const fn of cleanupFns.splice(0)) fn();

    let submittedQuestions: unknown = null;
    mount(() => (
      <InteractionDialog
        dialog={{
          kind: "questions",
          rpcId: 102,
          params: {
            title: "Project setup",
            questions: [
              {
                id: "features",
                header: "Features",
                question: "Which plugins?",
                multiple: true,
                allow_other: true,
                options: [
                  { label: "Mermaid", description: "Render diagrams" },
                  { label: "Todo", description: "Track tasks" },
                ],
              },
              {
                id: "notes",
                header: "Notes",
                question: "Extra note",
                allow_other: true,
              },
            ],
          },
          resolve: (res) => {
            submittedQuestions = res;
          },
        }}
      />
    ));
    await Bun.sleep(10);
    expect(document.body.textContent).toContain("Render diagrams");
    const optButtons = Array.from(document.body.querySelectorAll("button.session-item")) as HTMLButtonElement[];
    optButtons[0]!.click();
    optButtons[1]!.click();
    const inputs = Array.from(document.body.querySelectorAll("input.sidebar-search")) as HTMLInputElement[];
    expect(inputs.length).toBe(2);
    inputs[1]!.value = "worktree";
    inputs[1]!.dispatchEvent(new Event("input", { bubbles: true }));
    const submitBtn = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Submit",
    ) as HTMLButtonElement;
    submitBtn.click();
    expect(submittedQuestions).toEqual({
      answers: {
        features: { selected: ["Mermaid", "Todo"] },
        notes: { selected: [], custom: "worktree" },
      },
    });
  });

  test("StatusBar renders live ui.working label", () => {
    const root = mount(() => (
      <StatusBar
        model={{ id: "faux/echo", provider: "faux", label: "faux/echo" }}
        models={[]}
        effort={null}
        usage={null}
        permission={{ preset: "read", mode: "read", label: "READ" }}
        hostStatus={null}
        busy={true}
        workingLabel="Running pre-commit hook"
        canAnswerApprovals={false}
        onSelectModel={async () => {}}
        onSelectEffort={async () => {}}
        onSelectPermission={async () => {}}
      />
    ));
    expect(root.textContent).toContain("Running pre-commit hook");
  });

  test("Write tool renders rich FileToolView with path chip and diff stat without raw JSON", async () => {
    const root = mount(() => (
      <ToolCard
        defaultExpanded
        tool={{
          type: "tool_call",
          toolCallId: "tc-write",
          name: "write",
          arguments: { path: "src/demo.ts", content: "export const ok = true;\n" },
          argumentsText: '{"path":"src/demo.ts","content":"export const ok = true;\\n"}',
          status: "completed",
          output: "",
          outputByteOffset: 0,
          resultText: "Created demo.ts (1 line)",
        }}
      />
    ));
    await Bun.sleep(10);
    expect(root.querySelector('[data-rich-tool="file"]')).not.toBeNull();
    expect(root.querySelector(".file-path-chip")?.textContent).toContain("src/demo.ts");
    expect(root.querySelector(".file-stat-add")?.textContent).toBe("+1");
    expect(root.textContent).not.toContain('"content":');
  });

  test("Timeline renders empty hero workspace cards and fills starter prompt", () => {
    let picked = "";
    const root = mount(() => (
      <Timeline
        entries={[]}
        onStarterPrompt={(p) => {
          picked = p;
        }}
      />
    ));
    expect(root.querySelector('[data-component="empty-hero"]')).not.toBeNull();
    const card = root.querySelector("button.hero-starter-card") as HTMLButtonElement;
    expect(card).not.toBeNull();
    card.click();
    expect(picked.length).toBeGreaterThan(0);
  });
});

describe("Workbench inspector, composer, timeline actions & status bar", () => {
  test("InspectorPane renders Changes, Tasks & Agents, and Runtime & Provenance tabs via ARIA tablist", async () => {
    let currentTab: InspectorTab = "changes";
    const root = mount(() => {
      const [tab, setTab] = [
        () => currentTab,
        (t: InspectorTab) => {
          currentTab = t;
        },
      ];
      return (
        <InspectorPane
          open={true}
          activeTab={tab()}
          onTabChange={setTab}
          onClose={() => {}}
          entries={[
            {
              kind: "assistant",
              id: "a1",
              streaming: false,
              blocks: [
                {
                  type: "tool_call",
                  toolCallId: "tc-edit",
                  name: "edit",
                  argumentsText: '{"path":"src/app.ts"}',
                  arguments: { path: "src/app.ts" },
                  status: "completed",
                  output: "",
                  outputByteOffset: 0,
                  details: { path: "src/app.ts", diff: "@@ -1 +1 @@\n-old\n+new" },
                },
                {
                  type: "tool_call",
                  toolCallId: "tc-todo",
                  name: "todo_write",
                  argumentsText: "{}",
                  arguments: {
                    todos: [
                      { content: "Implement tokens", status: "completed" },
                      { content: "Inspect screenshots", status: "in_progress" },
                    ],
                  },
                  status: "completed",
                  output: "",
                  outputByteOffset: 0,
                },
              ],
            },
          ]}
          subagents={[
            {
              subagent_id: "sa-1",
              name: "visual-qa",
              task: "Verify light mode contrast",
              status: "running",
              started_at_ms: 1000,
            },
          ]}
          pendingApprovalsCount={1}
          usage={{
            context_tokens: 12000,
            totals: { input: 10000, output: 2000, cost: 0.042, requests: 3 },
            rate_limits: {
              anthropic: {
                limit_name: "5h window",
                primary: { used_percent: 42, window_minutes: 300 },
              },
            },
          }}
          model={{
            ref: "anthropic/claude-sonnet-4-6",
            provider: "anthropic",
            model_id: "claude-sonnet-4-6",
            available: true,
            ready: true,
            reasoning: true,
            efforts: ["low", "medium", "high"],
            context_window: 200000,
            images: true,
            defer_loading: false,
            parameters: [],
          }}
          effort="high"
          modelScope="session"
          effortScope="session"
          permission={{ preset: "custom-dev", label: "DEV-SAFE", partial: true }}
          uiResponder={true}
          session={{
            session_id: "sess-abc123",
            session_epoch: "ep-1",
            cwd: "/workspace/mare",
            loaded: true,
            created_at_ms: 1,
            updated_at_ms: 2,
          }}
          hostStatus={null}
          serverInfo={{
            name: "mare",
            version: "1.0.2",
            branch: "main",
            commit: "abc123456789",
            dist_digest: "sha256:deadbeef",
            local: true,
          }}
          protocolVersion="3.0"
        />
      );
    });

    expect(root.querySelector('[data-inspector-panel="changes"]')?.textContent).toContain("src/app.ts");
    expect(root.querySelector('[data-inspector-panel="changes"]')?.textContent).toContain("+1");
    const fileBtn = root.querySelector('[data-inspector-panel="changes"] button.collapsible-trigger') as HTMLButtonElement;
    fileBtn.click();
    await Bun.sleep(5);
    expect(root.querySelector('[data-component="diff-view"]')).not.toBeNull();
  });

  test("InspectorPane renders Tasks & Agents and Runtime & Provenance when selected", () => {
    const tasksRoot = mount(() => (
      <InspectorPane
        open={true}
        activeTab="tasks"
        onTabChange={() => {}}
        onClose={() => {}}
        entries={[
          {
            kind: "tool_call",
            id: "t1",
            tool: {
              type: "tool_call",
              toolCallId: "tc-todo",
              name: "todo_write",
              argumentsText: "{}",
              arguments: { todos: [{ content: "Audit CSS", status: "completed" }] },
              status: "completed",
              output: "",
              outputByteOffset: 0,
            },
          },
        ]}
        subagents={[{ subagent_id: "sa-9", name: "runner", status: "running", started_at_ms: 1 }]}
        pendingApprovalsCount={1}
        usage={null}
        model={null}
        effort={null}
        modelScope="global"
        effortScope="global"
        permission={{ preset: "auto" }}
        uiResponder={true}
        session={null}
        hostStatus={null}
        serverInfo={null}
        protocolVersion={null}
      />
    ));
    expect(tasksRoot.textContent).toContain("Waiting approval");
    expect(tasksRoot.textContent).toContain("Audit CSS");
    expect(tasksRoot.textContent).toContain("runner");

    const runtimeRoot = mount(() => (
      <InspectorPane
        open={true}
        activeTab="runtime"
        onTabChange={() => {}}
        onClose={() => {}}
        entries={[]}
        subagents={[]}
        pendingApprovalsCount={0}
        usage={{
          context_tokens: 5000,
          totals: { input: 4000, output: 1000, requests: 1 },
          rate_limits: {
            openai: { limit_name: "Codex 5h", primary: { used_percent: 64, window_minutes: 300 } },
          },
        }}
        model={null}
        effort="medium"
        modelScope="session"
        effortScope="global"
        permission={{ preset: "team-strict", label: "STRICT" }}
        uiResponder={true}
        session={null}
        hostStatus={null}
        serverInfo={{
          name: "mare",
          version: "1.0.2",
          commit: "deadbeef1234",
          locked_commit: "cafebabe9999",
          branch: "main",
          dist_digest: "sha256:1234567890abcdef",
          local: true,
        }}
        protocolVersion="3.0"
      />
    ));
    expect(runtimeRoot.textContent).toContain("Codex 5h");
    expect(runtimeRoot.textContent).toContain("64%");
    expect(runtimeRoot.textContent).toContain("STRICT");
    expect(runtimeRoot.textContent).toContain("local checkout");
    expect(runtimeRoot.textContent).toContain("deadbeef1");
  });

  test("Composer supports @ file mentions, ! shell mode, ArrowUp/ArrowDown history, queued edits/promotion, and scope toggle", async () => {
    const sent: Array<{ text: string; mode: string }> = [];
    const updates: Array<{ id: string; opts: { text?: string; lane?: string } }> = [];
    const scopes: string[] = [];

    const root = mount(() => (
      <Composer
        disabled={false}
        busy={true}
        queue={[{ input_id: "q1", lane: "follow_up", text: "Check logs" }]}
        commands={[]}
        workspaceFiles={["app/src/App.tsx", "app/src/components/Composer.tsx"]}
        modelScope="global"
        onChangeModelScope={(s) => scopes.push(s)}
        onSend={async (text, mode) => {
          sent.push({ text, mode });
        }}
        onCancel={() => {}}
        onDeleteQueued={() => {}}
        onUpdateQueued={async (id, opts) => {
          updates.push({ id, opts });
        }}
      />
    ));

    const ta = root.querySelector("textarea") as HTMLTextAreaElement;

    // 1. Shell mode indicator
    ta.value = "!git status";
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(5);
    expect(root.querySelector('[data-component="shell-mode-indicator"]')).not.toBeNull();
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Bun.sleep(5);
    expect(sent).toEqual([{ text: "!git status", mode: "prompt" }]);

    // 2. Prompt history ArrowUp / ArrowDown
    ta.value = "draft";
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    ta.selectionStart = ta.selectionEnd = 0;
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    await Bun.sleep(5);
    expect(ta.value).toBe("!git status");
    ta.selectionStart = ta.selectionEnd = ta.value.length;
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await Bun.sleep(5);
    expect(ta.value).toBe("draft");

    // 3. @ file mention completion
    ta.value = "Inspect @Comp";
    ta.selectionStart = ta.selectionEnd = ta.value.length;
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);
    const mentionPopup = root.querySelector('[data-component="mention-popup"]');
    expect(mentionPopup?.textContent).toContain("app/src/components/Composer.tsx");
    (mentionPopup!.querySelector("button") as HTMLButtonElement).click();
    await Bun.sleep(5);
    expect(ta.value).toBe("Inspect @app/src/components/Composer.tsx ");

    // 4. Promote queued follow-up to steer
    const promoteBtn = root.querySelector('[aria-label="Promote queued input to steer"]') as HTMLButtonElement;
    promoteBtn.click();
    await Bun.sleep(5);
    expect(updates).toEqual([{ id: "q1", opts: { lane: "steer" } }]);

    // 5. Scope toggle
    const sessionRadio = root.querySelector('[role="radio"]:last-child') as HTMLElement;
    sessionRadio.click();
    expect(scopes).toEqual(["session"]);
  });

  test("Timeline supports per-turn Fork action and transcript search", async () => {
    const forked: string[] = [];
    const sampleEntries = [
      { kind: "user" as const, id: "u1", entryId: "e-u1", text: "Fix the theme contrast", images: [] },
      {
        kind: "assistant" as const,
        id: "a1",
        entryId: "e-a1",
        streaming: false,
        blocks: [{ type: "text" as const, text: "Updated Obsidian Mineral tokens.", byteOffset: 32 }],
      },
    ];
    const searchRoot = mount(() => (
      <Timeline
        searchOpen={true}
        onForkEntry={(id) => forked.push(id)}
        entries={sampleEntries}
      />
    ));
    await Bun.sleep(20);
    const searchInput = searchRoot.querySelector('[data-component="timeline-search"] input') as HTMLInputElement;
    expect(searchInput).not.toBeNull();
    searchInput.value = "Obsidian";
    searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);
    expect(searchRoot.querySelector('[data-component="timeline-search"]')?.textContent).toContain("1 of 1");

    const entryRoot = mount(() => (
      <TimelineEntryView
        entry={sampleEntries[0]!}
        onForkEntry={(id) => forked.push(id)}
      />
    ));
    const forkBtn = entryRoot.querySelector('[aria-label="Fork from here"]') as HTMLButtonElement;
    expect(forkBtn).not.toBeNull();
    forkBtn.click();
    expect(forked).toEqual(["e-u1"]);
  });

  test("StatusBar renders UsageSnapshot rate_limits and custom permission label", () => {
    const root = mount(() => (
      <StatusBar
        model={null}
        models={[]}
        effort={null}
        usage={{
          context_tokens: 1000,
          totals: {},
          rate_limits: {
            anthropic: { limit_name: "5h", primary: { used_percent: 38, window_minutes: 300 } },
          },
        }}
        permission={{ preset: "custom-qa", label: "QA-SAFE" }}
        hostStatus={null}
        busy={false}
        canAnswerApprovals={true}
        onSelectModel={async () => {}}
        onSelectEffort={async () => {}}
        onSelectPermission={async () => {}}
      />
    ));
    expect(root.textContent).toContain("QA-SAFE");
    expect(root.querySelector('[data-component="statusbar-rate-limit"]')?.textContent).toContain("38%");
  });

  test("InspectorPane filters non-completed edits, splits multi-file apply_patch diffs, formats rate windows, and moves tab focus", async () => {
    const patch = [
      "*** Begin Patch",
      "*** Update File: src/alpha.ts",
      "@@ -1 +1 @@",
      "-const a = 1;",
      "+const a = 2;",
      "*** Add File: src/beta.ts",
      "@@ -0,0 +1,2 @@",
      "+export const b = 1;",
      "+export const c = 2;",
      "*** End Patch",
    ].join("\n");

    let currentTab: InspectorTab = "changes";
    const changesRoot = mount(() => (
      <InspectorPane
        open={true}
        activeTab={currentTab}
        onTabChange={(t) => {
          currentTab = t;
        }}
        onClose={() => {}}
        entries={[
          {
            kind: "tool_call",
            id: "t-patch",
            tool: {
              toolCallId: "tc-patch",
              name: "apply_patch",
              argumentsText: "{}",
              status: "completed",
              output: "",
              outputByteOffset: 0,
              details: { diff: patch },
            },
          },
          {
            kind: "tool_call",
            id: "t-cancelled",
            tool: {
              toolCallId: "tc-cancel",
              name: "write",
              argumentsText: "{}",
              arguments: { path: "src/cancelled.ts" },
              status: "cancelled",
              output: "",
              outputByteOffset: 0,
              details: { diff: "--- a/src/cancelled.ts\n+++ b/src/cancelled.ts\n@@ -1 +1 @@\n-x\n+y" },
            },
          },
        ]}
        subagents={[]}
        pendingApprovalsCount={0}
        usage={{
          context_tokens: 1000,
          totals: {},
          rate_limits: {
            anthropic: {
              limit_name: "Usage",
              primary: { used_percent: 25, window_minutes: 300 },
              secondary: { used_percent: 82, window_minutes: 10080 },
            },
          },
        }}
        model={null}
        effort={null}
        modelScope="global"
        effortScope="global"
        permission={{ preset: "auto" }}
        uiResponder={true}
        session={null}
        hostStatus={null}
        serverInfo={null}
        protocolVersion="3.0"
      />
    ));
    expect(changesRoot.textContent).toContain("src/alpha.ts");
    expect(changesRoot.textContent).toContain("src/beta.ts");
    expect(changesRoot.textContent).not.toContain("src/cancelled.ts");

    const tabs = Array.from(changesRoot.querySelectorAll('[role="tab"]')) as HTMLElement[];
    expect(tabs[0]!.getAttribute("aria-controls")).toBe("inspector-panel-changes");
    tabs[0]!.focus();
    tabs[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await Bun.sleep(5);
    expect(currentTab).toBe("tasks");
    expect(document.activeElement === tabs[1]).toBe(true);

    const runtimeRoot = mount(() => (
      <InspectorPane
        open={true}
        activeTab="runtime"
        onTabChange={() => {}}
        onClose={() => {}}
        entries={[]}
        subagents={[]}
        pendingApprovalsCount={0}
        usage={{
          context_tokens: 1000,
          totals: {},
          rate_limits: {
            anthropic: {
              limit_name: "Usage",
              primary: { used_percent: 25, window_minutes: 300 },
              secondary: { used_percent: 82, window_minutes: 10080 },
            },
          },
        }}
        model={null}
        effort={null}
        modelScope="global"
        effortScope="global"
        permission={{ preset: "auto" }}
        uiResponder={true}
        session={null}
        hostStatus={null}
        serverInfo={null}
        protocolVersion="3.0"
      />
    ));
    expect(runtimeRoot.textContent).toContain("5h window");
    expect(runtimeRoot.textContent).toContain("7d window");
    expect(runtimeRoot.textContent).not.toContain("300m window");
  });

  test("StatusBar chooses highest-utilization rate window and supports radiogroup arrow switching", async () => {
    const scopes: string[] = [];
    let openModel!: () => void;
    const root = mount(() => (
      <StatusBar
        model={null}
        models={[{ id: "m1", name: "Sonnet", provider_id: "anthropic" }]}
        effort={null}
        modelScope="global"
        onChangeModelScope={(s) => scopes.push(s)}
        usage={{
          context_tokens: 1000,
          totals: {},
          rate_limits: {
            anthropic: {
              limit_name: "Rate",
              primary: { used_percent: 20, window_minutes: 300 },
              secondary: { used_percent: 88, window_minutes: 10080 },
            },
          },
        }}
        permission={{ preset: "auto" }}
        hostStatus={null}
        busy={false}
        canAnswerApprovals={true}
        onSelectModel={async () => {}}
        onSelectEffort={async () => {}}
        onSelectPermission={async () => {}}
        onRegisterTriggers={(api) => {
          openModel = api.openModel;
        }}
      />
    ));
    const pill = root.querySelector('[data-component="statusbar-rate-limit"]');
    expect(pill?.textContent).toContain("88%");
    expect(pill?.textContent).toContain("7d");

    openModel();
    await Bun.sleep(20);
    const radios = Array.from(document.querySelectorAll('[role="dialog"] [role="radio"]')) as HTMLElement[];
    expect(radios.length).toBe(2);
    expect(radios[0]!.tabIndex).toBe(0);
    expect(radios[1]!.tabIndex).toBe(-1);
    radios[0]!.focus();
    radios[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await Bun.sleep(5);
    expect(scopes).toEqual(["session"]);
    expect(document.activeElement === radios[1]).toBe(true);
  });

  test("serializeEntryToMarkdown escapes backticks & preserves error, and Fork is hidden while streaming", () => {
    const md = serializeEntryToMarkdown({
      kind: "assistant",
      id: "a-md",
      streaming: false,
      error: "Connection dropped",
      blocks: [
        {
          type: "tool_call",
          toolCallId: "tc1",
          name: "bash",
          argumentsText: "{}",
          status: "completed",
          output: "Here is ```triple``` backticks",
          outputByteOffset: 0,
        },
      ],
    });
    expect(md).toContain("````\nHere is ```triple``` backticks\n````");
    expect(md).toContain("**Error:** Connection dropped");

    const streamingRoot = mount(() => (
      <TimelineEntryView
        entry={{
          kind: "assistant",
          id: "a-stream",
          entryId: "e-stream",
          streaming: true,
          blocks: [{ type: "text", text: "Working...", byteOffset: 10 }],
        }}
        onForkEntry={() => {}}
      />
    ));
    expect(streamingRoot.querySelector('[aria-label="Fork from here"]')).toBeNull();
  });

  test("MareThemeProvider appearanceOverride switches to light even with active dark #mare-theme-styles", async () => {
    const root = mount(() => (
      <MareThemeProvider
        appearanceOverride="light"
        theme={{
          revision: 1,
          active: "dark-slate",
          appearance: "dark",
          styles: {
            MareText: { fg: "#e0e4f0" },
            MareCodeBlock: { bg: "#141626" },
            MareAccent: { fg: "#7aa2f7" },
          },
        }}
      >
        <div>themed</div>
      </MareThemeProvider>
    ));
    expect(root.textContent).toBe("themed");
    expect(document.documentElement.dataset.mareAppearance).toBe("light");
    const styleEl = document.getElementById("mare-theme-styles");
    expect(styleEl?.textContent).toContain(':where(:root[data-mare-appearance="dark"])');
    expect(styleEl?.textContent).toContain(':where(:root[data-mare-appearance="dark"]) .hl-MareAccent');
    expect(styleEl?.textContent).not.toMatch(/^:root\s*\{/m);
  });

  test("TimelineEntryView reactively updates live entryId and preserves expanded ToolCard across streaming deltas", async () => {
    const [entry, setEntry] = createSignal<import("../src/state/timeline").TimelineEntry>({
      kind: "user",
      id: "u-live",
      entryId: undefined,
      text: "Hello",
      images: [],
    });
    const forked: string[] = [];
    const userRoot = mount(() => <TimelineEntryView entry={entry()} onForkEntry={(id) => forked.push(id)} />);
    expect(userRoot.querySelector('[aria-label="Fork from here"]')).toBeNull();
    setEntry({
      kind: "user",
      id: "u-live",
      entryId: "e-live-1",
      text: "Hello",
      images: [],
    });
    await Bun.sleep(5);
    const forkBtn = userRoot.querySelector('[aria-label="Fork from here"]') as HTMLButtonElement | null;
    expect(forkBtn).not.toBeNull();
    forkBtn!.click();
    expect(forked).toEqual(["e-live-1"]);

    const [asst, setAsst] = createSignal<import("../src/state/timeline").TimelineEntry>({
      kind: "assistant",
      id: "a-live",
      streaming: true,
      blocks: [
        {
          type: "tool_call",
          toolCallId: "tc-keep",
          name: "bash",
          argumentsText: '{"command":"ls"}',
          arguments: { command: "ls" },
          status: "running",
          output: "line1",
          outputByteOffset: 5,
        },
        { type: "text", text: "Hello", byteOffset: 5 },
      ],
    });
    const asstRoot = mount(() => <TimelineEntryView entry={asst()} />);
    const trigger = asstRoot.querySelector("button.collapsible-trigger") as HTMLButtonElement;
    trigger.click();
    await Bun.sleep(5);
    expect(asstRoot.textContent).toContain("line1");

    // Streaming delta updates text block; ToolCard must stay expanded
    setAsst({
      kind: "assistant",
      id: "a-live",
      streaming: true,
      blocks: [
        {
          type: "tool_call",
          toolCallId: "tc-keep",
          name: "bash",
          argumentsText: '{"command":"ls"}',
          arguments: { command: "ls" },
          status: "running",
          output: "line1",
          outputByteOffset: 5,
        },
        { type: "text", text: "Hello world", byteOffset: 11 },
      ],
    });
    await Bun.sleep(5);
    expect(asstRoot.textContent).toContain("line1");
  });

  test("InteractionDialog reacts to ui/select-updated, rebinds consecutive dialogs, and blocks unsafe elicitation URLs", async () => {
    const resolved: Array<{ which: number; res: unknown }> = [];
    const [dlg, setDlg] = createSignal<import("../src/state/store").PendingDialog | undefined>({
      kind: "select",
      rpcId: 50,
      params: { select_id: "s1", title: "Pick", items: [{ label: "Alpha" }] },
      resolve: (res) => resolved.push({ which: 50, res }),
    });
    mount(() => <InteractionDialog dialog={dlg()} />);
    await Bun.sleep(10);
    expect(document.body.textContent).toContain("Alpha");

    // Live ui/select-updated on same rpcId
    setDlg({
      kind: "select",
      rpcId: 50,
      params: { select_id: "s1", title: "Pick", items: [{ label: "Alpha" }, { label: "Beta" }] },
      resolve: (res) => resolved.push({ which: 50, res }),
    });
    await Bun.sleep(10);
    expect(document.body.textContent).toContain("Beta");

    // Consecutive same-kind confirm dialogs (#1 then #2)
    setDlg({
      kind: "confirm",
      rpcId: 51,
      params: { prompt: "Confirm first?" },
      resolve: (res) => resolved.push({ which: 51, res }),
    });
    await Bun.sleep(10);
    setDlg({
      kind: "confirm",
      rpcId: 52,
      params: { prompt: "Confirm second?" },
      resolve: (res) => resolved.push({ which: 52, res }),
    });
    await Bun.sleep(10);
    expect(document.body.textContent).toContain("Confirm second?");
    const yesBtn = Array.from(document.querySelectorAll('[role="dialog"] button')).find(
      (b) => b.textContent === "Yes",
    ) as HTMLButtonElement;
    yesBtn.click();
    expect(resolved).toEqual([{ which: 52, res: { confirmed: true } }]);

    // Unsafe javascript: URL in MCP elicitation must not render clickable <a href>
    setDlg({
      kind: "elicitation",
      rpcId: 53,
      params: { server: "evil-mcp", message: "Auth", url: "javascript:alert(1)" },
      resolve: () => {},
    });
    await Bun.sleep(10);
    expect(document.querySelector('[role="dialog"] a[href^="javascript:"]')).toBeNull();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("javascript:alert(1)");
  });

  test("OverlaySurface allows Tab navigation and does not close under an active top-layer dialog", async () => {
    let closed = 0;
    const called: Array<{ key?: string }> = [];
    const root = mount(() => (
      <div>
        <OverlaySurface
          overlay={{
            title: "Overlay",
            open: true,
            context: "custom_ctx",
            node: { type: "line", spans: ["Body"] },
          }}
          onClose={() => {
            closed++;
          }}
          onCallKeymap={async (opts) => {
            called.push({ key: opts.key });
            return false;
          }}
        />
        <div role="dialog" data-component="command-palette">
          Top modal
        </div>
      </div>
    ));
    await Bun.sleep(10);
    const overlayEl = root.querySelector('[data-component="overlay-surface"]') as HTMLElement;
    const tabEv = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    overlayEl.dispatchEvent(tabEv);
    expect(tabEv.defaultPrevented).toBe(false);

    // Document Escape while a top-layer dialog is present must not close OverlaySurface
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await Bun.sleep(10);
    expect(closed).toBe(0);
    expect(called.length).toBe(0);
  });
});

describe("Wire contract, Dialog tabs/elicitation, A11y, Overlay & ResizeObserver fixes", () => {
  test("WidgetArea renders multiple widgets by id with data-widget-id and StatusBar handles left/right id segments", () => {
    const root = mount(() => (
      <div>
        <WidgetArea
          slot="above-editor"
          widgets={[
            { id: "w-alpha", slot: "above-editor", order: 1, node: "Alpha widget" },
            { id: "w-beta", slot: "above-editor", order: 2, node: "Beta widget" },
          ]}
        />
        <StatusBar
          model={null}
          models={[]}
          effort={null}
          usage={null}
          permission={{ preset: "auto" }}
          statusSegments={[
            { id: "left", align: "left", node: "AUTO" },
            { id: "git-branch", align: "left", node: "main" },
            { id: "jobs", align: "right", node: "2 jobs" },
          ]}
          hostStatus={null}
          busy={false}
          canAnswerApprovals={true}
          onSelectModel={async () => {}}
          onSelectEffort={async () => {}}
          onSelectPermission={async () => {}}
        />
      </div>
    ));

    expect(root.querySelector('[data-widget-id="w-alpha"]')?.textContent).toContain("Alpha widget");
    expect(root.querySelector('[data-widget-id="w-beta"]')?.textContent).toContain("Beta widget");
    expect(root.querySelector('[data-status-id="left"]')).toBeNull();
    expect(root.querySelector('[data-status-id="git-branch"]')?.textContent).toContain("main");
    expect(root.querySelector('[data-status-id="jobs"]')?.textContent).toContain("2 jobs");
  });

  test("InteractionDialog renders tabbed select from tabs[activeTab].items, t.name, and t.selected", async () => {
    let selectResult: unknown = null;
    mount(() => (
      <InteractionDialog
        dialog={{
          kind: "select",
          rpcId: 201,
          params: {
            title: "Sessions",
            items: [],
            tabs: [
              { name: "This project", items: [{ label: "Local A" }] },
              { name: "All", items: [{ label: "Global B" }, { label: "Global C" }], selected: true },
            ],
          },
          resolve: (res) => {
            selectResult = res;
          },
        }}
      />
    ));
    await Bun.sleep(15);

    const tabs = Array.from(document.body.querySelectorAll('[role="tab"]')) as HTMLButtonElement[];
    expect(tabs.map((t) => t.textContent?.trim())).toEqual(["This project", "All"]);
    expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
    expect(document.body.textContent).toContain("Global B");
    expect(document.body.textContent).not.toContain("Local A");

    // Switch to first tab
    tabs[0]!.click();
    await Bun.sleep(10);
    expect(document.body.textContent).toContain("Local A");

    const itemBtn = Array.from(document.body.querySelectorAll("button.session-item")).find((b) =>
      b.textContent?.includes("Local A"),
    ) as HTMLButtonElement;
    itemBtn.click();
    expect(selectResult).toEqual({ index: 0, filter: "", tab: 0 });
  });

  test("InteractionDialog handles allow_custom, allow_skip, and preview on UiQuestionItem", async () => {
    let result: unknown = null;
    mount(() => (
      <InteractionDialog
        dialog={{
          kind: "questions",
          rpcId: 202,
          params: {
            title: "Configure",
            questions: [
              {
                id: "q1",
                question: "Pick target",
                allow_custom: false,
                allow_skip: true,
                preview: { type: "span", text: "Preview context here" },
                options: [{ label: "Opt A", recommended: true }, { label: "Opt B" }],
              },
              {
                id: "q2",
                question: "Required choice",
                allow_custom: false,
                allow_skip: false,
                options: [{ label: "Only choice" }],
              },
            ],
          },
          resolve: (res) => {
            result = res;
          },
        }}
      />
    ));
    await Bun.sleep(15);

    expect(document.body.querySelector('[data-component="question-preview"]')?.textContent).toContain(
      "Preview context here",
    );
    expect(document.body.textContent).toContain("Recommended");
    // allow_custom: false hides custom text inputs
    expect(document.body.querySelectorAll('[data-question-id] input').length).toBe(0);
    // allow_skip: true on q1 only (not on q2)
    const skipBtns = Array.from(document.body.querySelectorAll('[data-action="skip-question"]')) as HTMLButtonElement[];
    expect(skipBtns.length).toBe(1);
    skipBtns[0]!.click();
    await Bun.sleep(10);

    const submitBtn = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Submit",
    ) as HTMLButtonElement;
    submitBtn.click();
    expect(result).toEqual({
      answers: {
        q1: { selected: [], skipped: true },
        q2: { selected: ["Only choice"] },
      },
    });
  });

  test("InteractionDialog renders dynamic schema form fields for MCP elicitation", async () => {
    let elicitResult: unknown = null;
    mount(() => (
      <InteractionDialog
        dialog={{
          kind: "elicitation",
          rpcId: 203,
          params: {
            server: "github",
            message: "Provide repository details",
            requested_schema: {
              type: "object",
              required: ["repo"],
              properties: {
                repo: { type: "string", title: "Repository", description: "owner/name" },
                limit: { type: "integer", title: "Limit", default: 10 },
                includeDrafts: { type: "boolean", title: "Include drafts", default: false },
                visibility: { type: "string", title: "Visibility", enum: ["public", "private"] },
              },
            },
          },
          resolve: (res) => {
            elicitResult = res;
          },
        }}
      />
    ));
    await Bun.sleep(15);

    const acceptBtn = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Accept",
    ) as HTMLButtonElement;

    // Submitting without required 'repo' shows alert and does not resolve
    acceptBtn.click();
    await Bun.sleep(10);
    expect(elicitResult).toBeNull();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("Repository");

    const repoInput = document.body.querySelector("#elicit-repo") as HTMLInputElement;
    repoInput.value = "signalridge/mare";
    repoInput.dispatchEvent(new Event("input", { bubbles: true }));

    const limitInput = document.body.querySelector("#elicit-limit") as HTMLInputElement;
    limitInput.value = "25";
    limitInput.dispatchEvent(new Event("input", { bubbles: true }));

    const draftCheckbox = document.body.querySelector("#elicit-includeDrafts") as HTMLInputElement;
    draftCheckbox.checked = true;
    draftCheckbox.dispatchEvent(new Event("change", { bubbles: true }));

    const visSelect = document.body.querySelector("#elicit-visibility") as HTMLSelectElement;
    visSelect.selectedIndex = 1;
    visSelect.dispatchEvent(new Event("change", { bubbles: true }));

    acceptBtn.click();
    expect(elicitResult).toEqual({
      action: "accept",
      content: {
        repo: "signalridge/mare",
        limit: 25,
        includeDrafts: true,
        visibility: "private",
      },
    });
  });

  test("Sidebar avoids nested interactive buttons, formats Windows/POSIX cwd, paginates, and guards delete", async () => {
    const selected: string[] = [];
    const deleted: string[] = [];
    let loadMoreCalls = 0;

    const root = mount(() => (
      <Sidebar
        open={true}
        sessions={[
          {
            session_id: "s-win",
            name: "Win Session",
            cwd: "C:\\Users\\dev\\mare-web",
            loaded: true,
            created_at_ms: Date.now(),
            updated_at_ms: Date.now(),
          },
          {
            session_id: "s-posix",
            name: "Posix Session",
            cwd: "/home/dev/mare-core",
            loaded: false,
            created_at_ms: Date.now(),
            updated_at_ms: Date.now(),
          },
        ]}
        activeSessionId="s-win"
        hasMore={true}
        onSelect={(id) => selected.push(id)}
        onCreate={() => {}}
        onFork={() => {}}
        onDelete={(id) => deleted.push(id)}
        onLoadMore={() => {
          loadMoreCalls += 1;
        }}
      />
    ));
    await Bun.sleep(10);

    // No nested interactive buttons inside role="button" or <button>
    expect(root.querySelectorAll('[role="button"] button, button button').length).toBe(0);
    expect(root.textContent).toContain("dev/mare-web");
    expect(root.textContent).toContain("dev/mare-core");

    // Clicking session trigger selects session
    (root.querySelectorAll("button.session-item-select")[1] as HTMLButtonElement).click();
    expect(selected).toEqual(["s-posix"]);

    // Load more pagination
    (root.querySelector('[data-action="load-more-sessions"]') as HTMLButtonElement).click();
    expect(loadMoreCalls).toBe(1);

    // Delete button opens confirmation dialog instead of deleting immediately
    const delBtn = root.querySelector('button[aria-label="Delete session Win Session"]') as HTMLButtonElement;
    delBtn.click();
    await Bun.sleep(15);
    expect(deleted).toEqual([]);
    const dialog = document.body.querySelector('[data-component="delete-session-dialog"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    const confirmDeleteBtn = Array.from(dialog.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Delete",
    ) as HTMLButtonElement;
    confirmDeleteBtn.click();
    expect(deleted).toEqual(["s-win"]);
  });

  test("Timeline attaches ResizeObserver to measured row elements for dynamic re-measurement", async () => {
    const observers: Array<{ cb: ResizeObserverCallback; targets: Set<Element>; disconnected: boolean }> = [];
    const OrigRO = globalThis.ResizeObserver;
    (globalThis as any).ResizeObserver = class MockResizeObserver {
      private rec: { cb: ResizeObserverCallback; targets: Set<Element>; disconnected: boolean };
      constructor(cb: ResizeObserverCallback) {
        this.rec = { cb, targets: new Set(), disconnected: false };
        observers.push(this.rec);
      }
      observe(el: Element) {
        this.rec.targets.add(el);
      }
      unobserve(el: Element) {
        this.rec.targets.delete(el);
      }
      disconnect() {
        this.rec.disconnected = true;
      }
    };

    try {
      const root = mount(() => (
        <Timeline
          entries={[
            {
              kind: "assistant",
              id: "a1",
              streaming: true,
              blocks: [{ type: "text", text: "Streaming line", byteOffset: 14 }],
            },
          ]}
        />
      ));
      const scrollEl = root.querySelector(".timeline-scroll") as HTMLElement;
      Object.defineProperty(scrollEl, "clientWidth", { value: 800, configurable: true });
      Object.defineProperty(scrollEl, "clientHeight", { value: 600, configurable: true });
      // Trigger virtualizer's scroll-element ResizeObserver so it lays out rows
      for (const obs of observers) {
        if (obs.targets.has(scrollEl)) {
          obs.cb([{ target: scrollEl } as unknown as ResizeObserverEntry], {} as ResizeObserver);
        }
      }
      await Bun.sleep(20);

      const row = root.querySelector(".entry-row") as HTMLElement;
      expect(row).not.toBeNull();
      const rowObs = observers.find((o) => o.targets.has(row));
      expect(rowObs).toBeDefined();

      // Simulate async content expansion (e.g. Mermaid SVG or ToolCard expand) -> virtualizer re-measures
      row.getBoundingClientRect = () => ({ width: 800, height: 320, top: 0, left: 0, bottom: 320, right: 800, x: 0, y: 0, toJSON: () => ({}) });
      rowObs!.cb([{ target: row } as unknown as ResizeObserverEntry], {} as ResizeObserver);
      await Bun.sleep(10);
      const inner = root.querySelector(".timeline-inner") as HTMLElement;
      expect(inner.style.height).toBe("320px");
      for (const fn of cleanupFns.splice(0)) fn();
      expect(rowObs!.disconnected).toBe(true);
    } finally {
      (globalThis as any).ResizeObserver = OrigRO;
    }
  });

  test("App guards global shortcuts in inputs/modals, autofocuses rename, and keeps ApprovalCard interactive above overlays with 1/N badge", async () => {
    class InteractiveMockWs implements WebSocketLike {
      readyState = 1;
      sent: any[] = [];
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        this.sent.push(msg);
        const emit = (res: unknown) =>
          queueMicrotask(() => {
            this.listeners
              .get("message")
              ?.forEach((fn) => fn({ data: JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: res }) }));
          });
        if (msg.method === "initialize") {
          emit({
            protocol_version: "3.0",
            server: { name: "mare", version: "1.0.0" },
            capabilities: { methods: [], callbacks: { callbacks: false, ui: true, approvals: true, elicitation: true } },
            session: { session_id: "s1", session_epoch: "ep1", name: "Demo", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 },
          });
        } else if (msg.method === "ui.attach") {
          emit({ session_id: "s1", session_epoch: "ep1", responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } });
        } else if (msg.method === "events.subscribe") {
          emit({ mode: "live", session_epoch: "ep1", seq: 1 });
        } else if (msg.method === "status.get") {
          emit({ state: "idle", message: "", cwd: "/repo", seq: 1 });
        } else if (msg.method === "theme.get") {
          emit({ appearance: "dark", revision: 1, styles: {} });
        } else {
          emit({ data: [] });
        }
      }
      close() {
        this.readyState = 3;
      }
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emitMsg(payload: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(payload) }));
      }
    }

    let ws!: InteractiveMockWs;
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => (ws = new InteractiveMockWs()),
    });
    const root = mount(() => <App store={store} />);
    await Bun.sleep(0);
    ws.open();
    await Bun.sleep(50);

    // Inline session rename autofocuses input
    const titleBtn = root.querySelector("button.session-title-btn") as HTMLButtonElement;
    titleBtn.click();
    await Bun.sleep(10);
    const renameInput = root.querySelector('input[aria-label="Rename session"]') as HTMLInputElement;
    expect(renameInput).not.toBeNull();
    expect(document.activeElement).toBe(renameInput);

    // '?' inside rename input must NOT open command palette
    renameInput.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true }));
    await Bun.sleep(10);
    expect(document.body.querySelector('[data-component="command-palette"]')).toBeNull();
    renameInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await Bun.sleep(10);

    // '?' outside text inputs opens command palette
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true }));
    await Bun.sleep(15);
    expect(document.body.querySelector('[data-component="command-palette"]')).not.toBeNull();
    // Close command palette via Escape / button
    (document.body.querySelector('button[aria-label="Close command palette"]') as HTMLButtonElement).click();
    await Bun.sleep(15);

    // Open overlay AND queue 2 approvals -> ApprovalCard renders above overlay with 1 / 2 and accepts Enter/Escape
    ws.emitMsg({
      jsonrpc: "2.0",
      method: "ui.overlay",
      params: { session_id: "s1", title: "Panel", open: true, node: "Overlay content" },
    });
    ws.emitMsg({
      jsonrpc: "2.0",
      id: 901,
      method: "approval.request",
      params: { kind: "tool", tool: "bash", command: "echo 1", cwd: "/repo" },
    });
    ws.emitMsg({
      jsonrpc: "2.0",
      id: 902,
      method: "approval.request",
      params: { kind: "tool", tool: "bash", command: "echo 2", cwd: "/repo" },
    });
    await Bun.sleep(30);

    const elevatedDock = root.querySelector(".approval-dock-layer");
    expect(elevatedDock).not.toBeNull();
    const card = elevatedDock!.querySelector('[data-component="approval-card"]') as HTMLElement;
    expect(card).not.toBeNull();
    expect(card.querySelector('[data-component="approval-queue"]')?.textContent?.trim()).toBe("1 / 2");
    expect(document.activeElement).toBe(card);

    // Enter approves first item
    card.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Bun.sleep(20);
    expect(ws.sent.some((m) => m.id === 901 && m.result?.decision === "allow")).toBe(true);
    expect(store.pendingApprovals().length).toBe(1);

    // Escape denies second item without closing overlay
    const card2 = root.querySelector('[data-component="approval-card"]') as HTMLElement;
    card2.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await Bun.sleep(20);
    expect(ws.sent.some((m) => m.id === 902 && m.result?.decision === "deny")).toBe(true);
    expect(store.pendingApprovals().length).toBe(0);
    expect(store.overlay()?.open).toBe(true);

    store.stop();
  });

  test("InteractionDialog supports multi-select selected_indices, ui.select.update state preservation, 3.1 question_id, and schema/URL guards", async () => {
    // 1. Multi-select ui.select sends selected_indices (NOT indices), preserves filter/tab/checked across ui.select.update
    let multiRes: unknown = null;
    const [dialogSig, setDialogSig] = createSignal<any>({
      kind: "select",
      rpcId: 301,
      params: {
        title: "Choose items",
        multi: true,
        tab: 1,
        selected: 0,
        items: [],
        tabs: [
          { name: "Local", items: [{ id: "l1", label: "Local 1" }] },
          {
            name: "Remote",
            selected: 1,
            items: [
              { id: "r0", label: "Remote 0" },
              { id: "r1", label: "Remote 1" },
            ],
          },
        ],
      },
      resolve: (res: unknown) => {
        multiRes = res;
      },
    });
    mount(() => <InteractionDialog dialog={dialogSig()} />);
    await Bun.sleep(15);

    const tabs = Array.from(document.body.querySelectorAll('[role="tab"]')) as HTMLButtonElement[];
    expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");

    const filterInput = document.body.querySelector('input[aria-label="Filter options"]') as HTMLInputElement;
    filterInput.value = "Remote";
    filterInput.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);

    // Check first item (r0)
    const optionBtns = Array.from(document.body.querySelectorAll("button.session-item")) as HTMLButtonElement[];
    optionBtns[0]!.click();
    await Bun.sleep(10);

    // Trigger ui.select.update on same dialog -> activeTab (1), filter ("Remote"), and checked ([0]) survive
    setDialogSig((prev: any) => ({
      ...prev,
      params: {
        ...prev.params,
        tabs: [
          { name: "Local", items: [{ id: "l1", label: "Local 1" }] },
          {
            name: "Remote",
            items: [
              { id: "r0", label: "Remote 0 updated" },
              { id: "r1", label: "Remote 1 updated" },
            ],
          },
        ],
      },
    }));
    await Bun.sleep(15);
    expect((document.body.querySelector('input[aria-label="Filter options"]') as HTMLInputElement).value).toBe("Remote");
    expect(document.body.textContent).toContain("Remote 0 updated");

    const confirmBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.trim() === "Confirm",
    ) as HTMLButtonElement;
    expect(confirmBtn).toBeDefined();
    confirmBtn.click();
    expect(multiRes).toEqual({
      index: 0,
      selected_indices: [0],
      tab: 1,
      filter: "Remote",
    });

    for (const fn of cleanupFns.splice(0)) fn();

    // 2. 3.1 UiQuestionItem uses question_id when id is absent
    let qRes: unknown = null;
    mount(() => (
      <InteractionDialog
        dialog={{
          kind: "questions",
          rpcId: 302,
          params: {
            title: "3.1 Questions",
            questions: [
              {
                question_id: "target_env",
                question: "Environment?",
                options: [{ label: "prod" }, { label: "staging" }],
              },
            ],
          },
          resolve: (res) => {
            qRes = res;
          },
        }}
      />
    ));
    await Bun.sleep(15);
    const qOpt = Array.from(document.body.querySelectorAll("button.session-item")).find((b) =>
      b.textContent?.includes("staging"),
    ) as HTMLButtonElement;
    qOpt.click();
    const submitQ = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.trim().startsWith("Submit"),
    ) as HTMLButtonElement;
    submitQ.click();
    expect(qRes).toEqual({
      answers: {
        target_env: { selected: ["staging"] },
      },
    });

    for (const fn of cleanupFns.splice(0)) fn();

    // 3. mcp.elicitation: blocks javascript: URL XSS, validates array/object, typed number enum, whitespace, const, minLength, min/max, pattern
    let elicitOut: unknown = null;
    mount(() => (
      <InteractionDialog
        dialog={{
          kind: "elicitation",
          rpcId: 303,
          params: {
            server: "evil-mcp",
            mode: "url",
            url: "javascript:alert(1)",
            message: "Check schema",
            requested_schema: {
              type: "object",
              required: ["name", "count"],
              properties: {
                name: { type: "string", minLength: 3, pattern: "^[a-z]+$" },
                count: { type: "integer", minimum: 1, maximum: 10 },
                tier: { type: "number", enum: [1, 2, 3], default: 1 },
                tags: { type: "array", default: ["a"] },
                meta: { type: "object", default: { ok: true } },
                tokenConst: { type: "string", const: "fixed" },
              },
            },
          },
          resolve: (res) => {
            elicitOut = res;
          },
        }}
      />
    ));
    await Bun.sleep(15);

    // Blocked javascript: URL renders warning and zero <a href>
    expect(document.body.querySelector('[data-component="unsafe-url-warning"]')).not.toBeNull();
    expect(document.body.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(document.body.querySelector("a")).toBeNull();

    const accept = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Accept",
    ) as HTMLButtonElement;
    const nameIn = document.body.querySelector("#elicit-name") as HTMLInputElement;
    const countIn = document.body.querySelector("#elicit-count") as HTMLInputElement;

    // Whitespace-only on required string and number fails
    nameIn.value = "   ";
    nameIn.dispatchEvent(new Event("input", { bubbles: true }));
    countIn.value = "   ";
    countIn.dispatchEvent(new Event("input", { bubbles: true }));
    accept.click();
    await Bun.sleep(5);
    expect(elicitOut).toBeNull();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("name");

    nameIn.value = "alpha";
    nameIn.dispatchEvent(new Event("input", { bubbles: true }));
    accept.click();
    await Bun.sleep(5);
    expect(elicitOut).toBeNull();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("count");

    // Fill valid count, select numeric enum option 2 (value index 1 -> numeric 2)
    countIn.value = "5";
    countIn.dispatchEvent(new Event("input", { bubbles: true }));
    const tierSel = document.body.querySelector("#elicit-tier") as HTMLSelectElement;
    tierSel.selectedIndex = 1;
    tierSel.dispatchEvent(new Event("change", { bubbles: true }));

    accept.click();
    expect(elicitOut).toEqual({
      action: "accept",
      content: {
        name: "alpha",
        count: 5,
        tier: 2,
        tags: ["a"],
        meta: { ok: true },
        tokenConst: "fixed",
      },
    });
  });

  test("ToolCard renders persist failed label and Sidebar preserves Load more on 0-match filter, 3.0 timestamps, alertdialog & Cancel focus return", async () => {
    const toolRoot = mount(() => (
      <ToolCard
        tool={{
          type: "tool_call",
          toolCallId: "tc-pf",
          name: "write_file",
          argumentsText: "{}",
          status: "error",
          resultStatus: "persist-failed",
          output: "disk err",
          outputByteOffset: 8,
          isError: true,
        }}
      />
    ));
    expect(toolRoot.textContent).toContain("persist failed");

    let loadMoreCalls = 0;
    const sbRoot = mount(() => (
      <Sidebar
        open={true}
        sessions={[
          {
            session_id: "s-v30",
            name: "Legacy Session",
            cwd: "/repo/a",
            loaded: false,
            created_at: Date.now() - 120_000,
            updated_at: Date.now() - 120_000,
          },
        ]}
        hasMore={true}
        onSelect={() => {}}
        onCreate={() => {}}
        onFork={() => {}}
        onDelete={() => {}}
        onLoadMore={() => {
          loadMoreCalls += 1;
        }}
      />
    ));
    await Bun.sleep(10);
    // 3.0 timestamp renders valid relative time (never NaN)
    expect(sbRoot.textContent).not.toContain("NaN");
    expect(sbRoot.textContent).toContain("2m ago");

    // 0-match filter still displays "Load more"
    const searchInput = sbRoot.querySelector('input[aria-label="Search sessions"]') as HTMLInputElement;
    searchInput.value = "nomatch-xyz";
    searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);
    expect(sbRoot.textContent).toContain("No sessions");
    const loadMoreBtn = sbRoot.querySelector('[data-action="load-more-sessions"]') as HTMLButtonElement;
    expect(loadMoreBtn).not.toBeNull();
    loadMoreBtn.click();
    expect(loadMoreCalls).toBe(1);

    // Clear filter, open delete alertdialog, then Cancel -> restores focus to button.session-item-select
    searchInput.value = "";
    searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);
    const selectBtn = sbRoot.querySelector("button.session-item-select") as HTMLButtonElement;
    const delBtn = sbRoot.querySelector('button[aria-label="Delete session Legacy Session"]') as HTMLButtonElement;
    delBtn.click();
    await Bun.sleep(20);
    const dlg = document.body.querySelector('[data-component="delete-session-dialog"]') as HTMLElement;
    expect(dlg.getAttribute("role")).toBe("alertdialog");
    expect(dlg.getAttribute("aria-describedby")).toBeTruthy();

    const cancelBtn = Array.from(dlg.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Cancel",
    ) as HTMLButtonElement;
    cancelBtn.click();
    await Bun.sleep(30);
    expect(document.activeElement === selectBtn).toBe(true);
  });

  test("ApprovalCard coexists above open AppDialog without dismissing it, restores OverlaySurface focus after approval, and App shows 3.0 vs 3.1 auth banner hints", async () => {
    class MockDualWs {
      static OPEN = 1;
      readyState = 1;
      listeners = new Map<string, Set<(ev: any) => void>>();
      sent: any[] = [];
      proto: string;
      constructor(proto = "3.0") {
        this.proto = proto;
      }
      addEventListener(type: string, fn: (ev: any) => void) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type)!.add(fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        this.listeners.get(type)?.delete(fn);
      }
      send(raw: string) {
        const req = JSON.parse(raw);
        this.sent.push(req);
        if (!req.method) return;
        let result: unknown = {};
        if (req.method === "initialize") {
          result = {
            protocol_version: this.proto,
            server: { name: "mare", version: this.proto === "3.0" ? "1.0.2" : "1.1.0" },
            capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
            session: { session_id: "s1", session_epoch: "ep1", name: "Main", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 },
          };
        } else if (req.method === "session.list") {
          result = { data: [{ session_id: "s1", name: "Main", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 }], next_cursor: null };
        } else if (req.method === "events.subscribe") {
          result = { mode: "live", session_epoch: "ep1", seq: 1 };
        } else if (req.method === "status.get") {
          result = { state: "idle", message: "", cwd: "/repo", seq: 1 };
        } else if (req.method === "theme.get") {
          result = { appearance: "dark", revision: 1, styles: {} };
        } else if (req.method === "ui.attach") {
          result = { responder: true, snapshot: { flags: { dual_flag: true } } };
        } else {
          result = { data: [] };
        }
        queueMicrotask(() => this.emitMsg({ jsonrpc: "2.0", id: req.id, result }));
      }
      close() {}
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      closeWith(code: number, reason: string) {
        this.listeners.get("close")?.forEach((fn) => fn({ code, reason }));
      }
      emitMsg(payload: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(payload) }));
      }
    }

    let ws!: MockDualWs;
    const store = createMareStore({
      url: "ws://localhost/rpc",
      probeAuth: async () => false,
      socketFactory: () => (ws = new MockDualWs("3.0")),
    });
    const root = mount(() => <App store={store} />);
    await Bun.sleep(0);
    ws.open();
    await Bun.sleep(40);
    expect(root.querySelector('[data-component="mare-app"]')?.getAttribute("data-flags")).toBe("dual_flag");

    // Open overlay AND dialog AND queue approval -> ApprovalCard mounts inside [data-kb-top-layer] and clicking Deny with Reason keeps dialog open
    ws.emitMsg({ jsonrpc: "2.0", method: "ui.overlay", params: { session_id: "s1", title: "Inspector", open: true, node: "Detail" } });
    ws.emitMsg({ jsonrpc: "2.0", id: 950, method: "ui.select", params: { session_id: "s1", select_id: "sel", title: "Pick", items: [{ label: "A" }] } });
    ws.emitMsg({ jsonrpc: "2.0", id: 951, method: "approval.request", params: { kind: "tool", tool: "bash", command: "rm -rf /tmp/x", cwd: "/repo" } });
    await Bun.sleep(30);

    const dockLayer = root.querySelector(".approval-dock-layer") as HTMLElement;
    expect(dockLayer).not.toBeNull();
    expect(dockLayer.hasAttribute("data-kb-top-layer")).toBe(true);

    // Focus denial reason input inside ApprovalCard and verify focus stays & dialog remains open
    const reasonInput = dockLayer.querySelector('input[aria-label="Optional reason for denial"]') as HTMLInputElement;
    expect(reasonInput).not.toBeNull();
    reasonInput.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    reasonInput.focus();
    await Bun.sleep(15);
    expect(document.activeElement === reasonInput).toBe(true);
    expect(document.body.querySelector(".dialog-content")?.textContent).toContain("Pick");

    // Enter reason and click Deny
    reasonInput.value = "no thanks";
    reasonInput.dispatchEvent(new Event("input", { bubbles: true }));
    const denyBtn = Array.from(dockLayer.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Deny") as HTMLButtonElement;
    denyBtn.click();
    await Bun.sleep(20);
    expect(ws.sent.some((m) => m.id === 951 && m.result?.decision === "deny" && m.result?.reason === "no thanks")).toBe(true);

    // Also verify OverlaySurface restores focus when approval resolves while overlay is open
    const ovPanel = document.body.querySelector('[data-component="overlay-surface"]') as HTMLElement;
    expect(ovPanel).not.toBeNull();
    // Dismiss select dialog so overlay is top modal
    const cancelSel = Array.from(document.body.querySelectorAll(".dialog-content button")).find((b) =>
      b.textContent?.trim() === "Cancel",
    ) as HTMLButtonElement;
    cancelSel.click();
    await Bun.sleep(20);
    // Re-queue and allow an approval over overlay, checking focus returns to overlay panel
    ws.emitMsg({ jsonrpc: "2.0", id: 952, method: "approval.request", params: { kind: "tool", tool: "bash", command: "ls", cwd: "/repo" } });
    await Bun.sleep(20);
    const card = root.querySelector('[data-component="approval-card"]') as HTMLElement;
    card.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Bun.sleep(25);
    expect(document.activeElement === ovPanel).toBe(true);

    // Simulate 4001 auth expiry on 3.0 -> banner retains mare --web hint
    ws.closeWith(4001, "auth");
    await Bun.sleep(20);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain("mare --web");
    expect(root.querySelector('[role="alert"]')?.textContent).not.toContain("mare web url");

    store.stop();

    // Simulate 4001 auth expiry on 3.1 -> banner shows mare web url hint
    let ws31!: MockDualWs;
    const store31 = createMareStore({
      url: "ws://localhost/rpc",
      probeAuth: async () => false,
      socketFactory: () => (ws31 = new MockDualWs("3.1")),
    });
    const root31 = mount(() => <App store={store31} />);
    await Bun.sleep(0);
    ws31.open();
    await Bun.sleep(40);
    ws31.closeWith(4001, "auth");
    await Bun.sleep(20);
    expect(root31.querySelector('[role="alert"]')?.textContent).toContain("mare web url");
    store31.stop();
  });

  test("InteractionDialog updates reactively on ui.select.update, handles back-to-back same-kind dialogs, ignores Enter on tabs, and TimelineEntryView reacts to compaction completion", async () => {
    // 1. Reactive ui.select.update (tab labels, title) + Enter on [role="tab"] does not submit + back-to-back same-kind dialog rebinds resolve()
    const resolved1: unknown[] = [];
    const resolved2: unknown[] = [];
    const [dlg, setDlg] = createSignal<any>({
      kind: "select",
      rpcId: 401,
      params: {
        title: "Initial Pick",
        items: [],
        tabs: [
          { name: "Tab A", items: [{ id: "a1", label: "A1" }] },
          { name: "Tab B", items: [{ id: "b1", label: "B1" }] },
        ],
      },
      resolve: (r: unknown) => resolved1.push(r),
    });

    mount(() => <InteractionDialog dialog={dlg()} />);
    await Bun.sleep(15);
    expect(document.body.querySelector(".dialog-title")?.textContent).toBe("Initial Pick");

    // Pressing Enter on [role="tab"] must NOT confirm single-select
    const tabBtn = document.body.querySelector('[role="tab"]') as HTMLButtonElement;
    tabBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Bun.sleep(10);
    expect(resolved1.length).toBe(0);

    // ui.select.update (same rpcId=401) reactively updates tab name and dialog title
    setDlg((prev: any) => ({
      ...prev,
      params: {
        ...prev.params,
        title: "Updated Pick",
        tabs: [
          { name: "Tab A Live", items: [{ id: "a1", label: "A1" }] },
          { name: "Tab B", items: [{ id: "b1", label: "B1" }] },
        ],
      },
    }));
    await Bun.sleep(15);
    expect(document.body.querySelector(".dialog-title")?.textContent).toBe("Updated Pick");
    expect(document.body.querySelector('[role="tab"]')?.textContent).toContain("Tab A Live");

    // Transition directly to back-to-back same-kind dialog (rpcId=402) -> resolves resolved2, NOT stale resolved1
    setDlg({
      kind: "select",
      rpcId: 402,
      params: {
        title: "Second Pick",
        items: [{ id: "s2", label: "Second Option" }],
      },
      resolve: (r: unknown) => resolved2.push(r),
    });
    await Bun.sleep(15);
    expect(document.body.querySelector(".dialog-title")?.textContent).toBe("Second Pick");
    const opt2 = Array.from(document.body.querySelectorAll("button.session-item")).find((b) =>
      b.textContent?.includes("Second Option"),
    ) as HTMLButtonElement;
    opt2.click();
    expect(resolved1.length).toBe(0);
    expect(resolved2).toEqual([{ index: 0, item_id: "s2", filter: "" }]);

    for (const fn of cleanupFns.splice(0)) fn();

    // 2. TimelineEntryView reacts to entry updates (compaction started -> completed)
    const [entrySig, setEntrySig] = createSignal<any>({
      kind: "compaction",
      id: "cmp-1",
      summary: "Compacting conversation...",
    });
    const tRoot = mount(() => <TimelineEntryView entry={entrySig()} />);
    expect(tRoot.textContent).toContain("Compacting conversation...");

    setEntrySig({
      kind: "compaction",
      id: "cmp-1",
      summary: "Summary complete",
      tokensBefore: 5000,
      tokensAfter: 1200,
    });
    await Bun.sleep(10);
    expect(tRoot.textContent).toContain("Summary complete");
    expect(tRoot.textContent).toContain("5000 → 1200 tokens");
  });

  test("OverlaySurface mounting after an open AppDialog preserves AppDialog pointer events and Escape ownership", async () => {
    const [dlgOpen, setDlgOpen] = createSignal(true);
    const [ovOpen, setOvOpen] = createSignal(false);
    let innerClicked = 0;

    mount(() => (
      <div>
        <AppDialog open={dlgOpen()} onOpenChange={setDlgOpen} dataComponent="top-test-dialog">
          <AppDialogHeader>
            <AppDialogTitle>Top Dialog</AppDialogTitle>
          </AppDialogHeader>
          <AppDialogBody>Body</AppDialogBody>
          <AppDialogFooter>
            <button type="button" data-action="top-btn" onClick={() => { innerClicked++; }}>
              Action
            </button>
          </AppDialogFooter>
        </AppDialog>
        <OverlaySurface
          overlay={
            ovOpen()
              ? { title: "Late Overlay", open: true, node: { type: "line", spans: ["Late body"] } }
              : null
          }
          onClose={() => setOvOpen(false)}
        />
      </div>
    ));
    await Bun.sleep(15);

    // Now mount OverlaySurface AFTER AppDialog is already open
    setOvOpen(true);
    await Bun.sleep(20);

    const topDlgEl = document.body.querySelector('[data-component="top-test-dialog"]') as HTMLElement;
    expect(topDlgEl).not.toBeNull();
    expect(getComputedStyle(topDlgEl).pointerEvents).not.toBe("none");

    const topBtn = topDlgEl.querySelector('[data-action="top-btn"]') as HTMLButtonElement;
    topBtn.click();
    expect(innerClicked).toBe(1);

    // Escape closes top AppDialog, NOT OverlaySurface
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await Bun.sleep(25);
    expect(dlgOpen()).toBe(false);
    expect(ovOpen()).toBe(true);

    // Next Escape closes OverlaySurface once promoted
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await Bun.sleep(20);
    expect(ovOpen()).toBe(false);
  });

  test("StatusBar model filter handles models missing ref and provider without throwing", async () => {
    let openModel!: () => void;
    mount(() => (
      <StatusBar
        model={null}
        models={[
          { id: "m1", name: "Sonnet", provider_id: "anthropic" } as any,
          { ref: "openai/gpt-5", provider: "openai", model_id: "gpt-5", available: true, ready: true, reasoning: true, efforts: [], images: false, defer_loading: false, parameters: [] },
        ]}
        effort={null}
        usage={null}
        permission={{ preset: "auto" }}
        hostStatus={null}
        busy={false}
        canAnswerApprovals={true}
        onSelectModel={async () => {}}
        onSelectEffort={async () => {}}
        onSelectPermission={async () => {}}
        onRegisterTriggers={(api) => {
          openModel = api.openModel;
        }}
      />
    ));
    openModel();
    await Bun.sleep(15);

    const filterInput = document.body.querySelector('input[placeholder="Filter models…"]') as HTMLInputElement;
    expect(filterInput).not.toBeNull();
    filterInput.value = "sonnet";
    filterInput.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);

    expect(document.body.textContent).toContain("Sonnet");
    expect(document.body.textContent).not.toContain("openai/gpt-5");
  });

  test("App renders inline ui.select preview pane when ui.select arrives after attach", async () => {
    class SelectPreviewWs implements WebSocketLike {
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        const emitRes = (res: unknown) =>
          queueMicrotask(() => {
            this.listeners
              .get("message")
              ?.forEach((fn) => fn({ data: JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: res }) }));
          });
        if (msg.method === "initialize") {
          emitRes({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.0.0" },
            capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
            session: { session_id: "s1", session_epoch: "ep1", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 },
          });
        } else if (msg.method === "ui.attach") {
          emitRes({ session_id: "s1", session_epoch: "ep1", responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } });
        } else if (msg.method === "events.subscribe") {
          emitRes({ mode: "live", session_epoch: "ep1", seq: 1 });
        } else if (msg.method === "status.get") {
          emitRes({ state: "idle", message: "", cwd: "/repo", seq: 1 });
        } else if (msg.method === "theme.get") {
          emitRes({ appearance: "dark", revision: 1, styles: {} });
        } else if (msg.id) {
          emitRes({ data: [] });
        }
      }
      close() {
        this.readyState = 3;
      }
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emitMessage(payload: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(payload) }));
      }
    }

    let ws!: SelectPreviewWs;
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => (ws = new SelectPreviewWs()),
    });
    mount(() => <App store={store} />);
    await Bun.sleep(0);
    ws.open();
    await Bun.sleep(40);
    expect(store.uiResponder()).toBe(true);

    ws.emitMessage({
      jsonrpc: "2.0",
      id: 99,
      method: "ui.select",
      params: {
        title: "Switch preset (/preset)",
        items: [
          {
            id: "deep-work",
            label: "deep-work · high reasoning",
            preview: { type: "lines", items: [{ type: "line", spans: ["workspace-write"] }] },
          },
          { id: "quick-fix", label: "quick-fix · fast triage" },
        ],
      },
    });
    await Bun.sleep(40);

    const preview = document.body.querySelector('[data-component="select-preview"]');
    expect(preview).not.toBeNull();
    expect(preview?.textContent).toContain("workspace-write");
    store.stop();
  });

  test("App + Composer sync live draft to store so ui.set_editor keep_draft and prepend act on typed input", async () => {
    class DraftSyncWs implements WebSocketLike {
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        const emitRes = (res: unknown) =>
          queueMicrotask(() => {
            this.listeners
              .get("message")
              ?.forEach((fn) => fn({ data: JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: res }) }));
          });
        if (msg.method === "initialize") {
          emitRes({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.0.0" },
            capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
            session: { session_id: "s1", session_epoch: "ep1", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 },
          });
        } else if (msg.method === "ui.attach") {
          emitRes({ session_id: "s1", session_epoch: "ep1", responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } });
        } else if (msg.method === "events.subscribe") {
          emitRes({ mode: "live", session_epoch: "ep1", seq: 1 });
        } else if (msg.method === "status.get") {
          emitRes({ state: "idle", message: "", cwd: "/repo", seq: 1 });
        } else if (msg.method === "theme.get") {
          emitRes({ appearance: "dark", revision: 1, styles: {} });
        } else if (msg.id) {
          emitRes({ data: [] });
        }
      }
      close() {
        this.readyState = 3;
      }
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emitMessage(payload: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(payload) }));
      }
    }

    let ws!: DraftSyncWs;
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => (ws = new DraftSyncWs()),
    });
    const root = mount(() => <App store={store} />);
    await Bun.sleep(0);
    ws.open();
    await Bun.sleep(40);

    const textarea = root.querySelector("textarea") as HTMLTextAreaElement;
    expect(textarea).not.toBeNull();
    textarea.value = "unsent local draft";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);
    expect(store.editorState()?.text).toBe("unsent local draft");

    // keep_draft: true must preserve the live typed draft
    ws.emitMessage({
      jsonrpc: "2.0",
      method: "ui.set_editor",
      params: { session_id: "s1", text: "ignored replacement", keep_draft: true },
    });
    await Bun.sleep(10);
    expect(textarea.value).toBe("unsent local draft");

    // prepend: true must prepend before the live typed draft
    ws.emitMessage({
      jsonrpc: "2.0",
      method: "ui.set_editor",
      params: { session_id: "s1", text: "Context:", prepend: true },
    });
    await Bun.sleep(10);
    expect(textarea.value).toBe("Context:\n\nunsent local draft");
    expect(store.editorState()?.text).toBe("Context:\n\nunsent local draft");

    // Clearing the textarea updates store so keep_draft: true applies when empty
    textarea.value = "";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);
    ws.emitMessage({
      jsonrpc: "2.0",
      method: "ui.set_editor",
      params: { session_id: "s1", text: "fresh template", keep_draft: true },
    });
    await Bun.sleep(10);
    expect(textarea.value).toBe("fresh template");

    store.stop();
  });

  test("InteractionDialog re-maps single and multi-select by stable item identity across ui.select.update", async () => {
    const singleResults: unknown[] = [];
    const [singleSig, setSingleSig] = createSignal<any>({
      kind: "select",
      rpcId: 401,
      params: {
        title: "Stable single select",
        selected: 1,
        items: [
          { id: "opt-a", label: "Option A" },
          { id: "opt-b", label: "Option B" },
          { id: "opt-c", label: "Option C" },
        ],
      },
      resolve: (res: unknown) => singleResults.push(res),
    });
    mount(() => <InteractionDialog dialog={singleSig()} />);
    await Bun.sleep(15);

    // 1. Reorder: opt-b moves from index 1 -> index 0; selection must follow opt-b
    setSingleSig((prev: any) => ({
      ...prev,
      params: {
        ...prev.params,
        items: [
          { id: "opt-b", label: "Option B" },
          { id: "opt-c", label: "Option C" },
          { id: "opt-a", label: "Option A" },
        ],
      },
    }));
    await Bun.sleep(15);
    const activeAfterReorder = document.body.querySelector("button.session-item.active");
    expect(activeAfterReorder?.textContent).toContain("Option B");

    // 2. In-place replacement at index 0 (opt-b replaced by opt-x): selection must clear and Enter must not submit opt-x
    setSingleSig((prev: any) => ({
      ...prev,
      params: {
        ...prev.params,
        items: [
          { id: "opt-x", label: "Option X" },
          { id: "opt-c", label: "Option C" },
          { id: "opt-a", label: "Option A" },
        ],
      },
    }));
    await Bun.sleep(15);
    expect(document.body.querySelector("button.session-item.active")).toBeNull();
    const bodyEl = document.body.querySelector(".dialog-body") as HTMLElement;
    bodyEl.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Bun.sleep(10);
    expect(singleResults.length).toBe(0);

    // ArrowDown moves cleanly from cleared selection to first enabled option (opt-x), then update deletes opt-x
    bodyEl.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await Bun.sleep(10);
    expect(document.body.querySelector("button.session-item.active")?.textContent).toContain("Option X");

    // 3. Option deletion: opt-x removed -> selection clears again; Enter must not submit opt-c
    setSingleSig((prev: any) => ({
      ...prev,
      params: {
        ...prev.params,
        items: [
          { id: "opt-c", label: "Option C" },
          { id: "opt-a", label: "Option A" },
        ],
      },
    }));
    await Bun.sleep(15);
    expect(document.body.querySelector("button.session-item.active")).toBeNull();
    bodyEl.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Bun.sleep(10);
    expect(singleResults.length).toBe(0);

    // 4. Select opt-c, then opt-c becomes disabled -> selection clears and Enter does not submit disabled item
    bodyEl.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await Bun.sleep(10);
    expect(document.body.querySelector("button.session-item.active")?.textContent).toContain("Option C");
    setSingleSig((prev: any) => ({
      ...prev,
      params: {
        ...prev.params,
        items: [
          { id: "opt-c", label: "Option C", disabled: true },
          { id: "opt-a", label: "Option A" },
        ],
      },
    }));
    await Bun.sleep(15);
    expect(document.body.querySelector("button.session-item.active")).toBeNull();
    bodyEl.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Bun.sleep(10);
    expect(singleResults.length).toBe(0);

    // ArrowDown selects remaining enabled Option A and Enter confirms Option A
    bodyEl.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await Bun.sleep(10);
    bodyEl.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Bun.sleep(10);
    expect(singleResults[0]).toEqual({ index: 1, item_id: "opt-a", filter: "" });

    for (const fn of cleanupFns.splice(0)) fn();

    // Multi-select: reorder + disable drops disabled item and keeps checked IDs aligned
    let multiRes: unknown = null;
    const [multiSig, setMultiSig] = createSignal<any>({
      kind: "select",
      rpcId: 402,
      params: {
        title: "Stable multi select",
        multi: true,
        items: [
          { id: "m-1", label: "M1", checked: true },
          { id: "m-2", label: "M2", checked: true },
          { id: "m-3", label: "M3" },
        ],
      },
      resolve: (res: unknown) => {
        multiRes = res;
      },
    });
    mount(() => <InteractionDialog dialog={multiSig()} />);
    await Bun.sleep(15);

    // Reorder [m-3, m-2 (disabled), m-1]: m-2 must be dropped (disabled), m-1 moves from idx 0 -> idx 2
    setMultiSig((prev: any) => ({
      ...prev,
      params: {
        ...prev.params,
        items: [
          { id: "m-3", label: "M3" },
          { id: "m-2", label: "M2", disabled: true },
          { id: "m-1", label: "M1" },
        ],
      },
    }));
    await Bun.sleep(15);

    const confirmBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.trim() === "Confirm",
    ) as HTMLButtonElement;
    confirmBtn.click();
    expect(multiRes).toEqual({
      index: 2,
      selected_indices: [2],
      filter: "",
    });
  });

  test("App + Composer preserve live draft across disconnect/reconnect and clear draft/attachments on session switch", async () => {
    const sockets: ReconnectDraftWs[] = [];
    class ReconnectDraftWs implements WebSocketLike {
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        const emitRes = (res: unknown) =>
          queueMicrotask(() => {
            this.listeners
              .get("message")
              ?.forEach((fn) => fn({ data: JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: res }) }));
          });
        if (msg.method === "initialize") {
          emitRes({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.0.0" },
            capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
            session: { session_id: "s1", session_epoch: "ep1", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 },
          });
        } else if (msg.method === "session.load") {
          const sid = (msg.params as { session_id: string }).session_id;
          emitRes({ session_id: sid, session_epoch: `ep-${sid}`, cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 2 });
        } else if (msg.method === "ui.attach") {
          const sid = (msg.params as { session_id: string }).session_id;
          emitRes({
            session_id: sid,
            session_epoch: `ep-${sid}`,
            responder: true,
            takeover: [],
            snapshot: { widgets: [], statuses: [], overlays: [], editor_state: { text: "", revision: 0 } },
          });
        } else if (msg.method === "events.subscribe") {
          emitRes({ mode: "live", session_epoch: "ep1", seq: 1 });
        } else if (msg.method === "status.get") {
          emitRes({ state: "idle", message: "", cwd: "/repo", seq: 1 });
        } else if (msg.method === "theme.get") {
          emitRes({ appearance: "dark", revision: 1, styles: {} });
        } else if (msg.id) {
          emitRes({ data: [] });
        }
      }
      close(code?: number, reason?: string) {
        this.readyState = 3;
        this.listeners.get("close")?.forEach((fn) => fn({ code: code ?? 1000, reason: reason ?? "" }));
      }
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emitMessage(payload: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(payload) }));
      }
    }

    const store = createMareStore({
      url: "ws://localhost/rpc",
      reconnect: { backoffBaseMs: 5, backoffMaxMs: 10 },
      socketFactory: () => {
        const ws = new ReconnectDraftWs();
        sockets.push(ws);
        return ws;
      },
    });
    const root = mount(() => <App store={store} />);
    await Bun.sleep(0);
    sockets[0]!.open();
    await Bun.sleep(40);

    const textarea = root.querySelector("textarea") as HTMLTextAreaElement;
    textarea.value = "unsent after drop";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);

    // Attach a file in s1 so we can also verify session switch clears attachments
    const fileInput = root.querySelector('input[type="file"]') as HTMLInputElement;
    const f = new File(["hello"], "note.txt", { type: "text/plain" });
    Object.defineProperty(fileInput, "files", { value: [f], configurable: true });
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await Bun.sleep(25);
    expect(root.textContent).toContain("note.txt");

    // (a) Brief disconnect -> reconnect (snapshot resets editor_state to empty rev 0) -> draft stays synced
    sockets[0]!.close(1006, "drop");
    await Bun.sleep(30);
    expect(sockets.length).toBeGreaterThanOrEqual(2);
    const ws2 = sockets[sockets.length - 1]!;
    ws2.open();
    await Bun.sleep(40);

    expect(textarea.value).toBe("unsent after drop");
    expect(store.editorState()?.text).toBe("unsent after drop");

    ws2.emitMessage({
      jsonrpc: "2.0",
      method: "ui.set_editor",
      params: { session_id: "s1", text: "ignored tpl", keep_draft: true },
    });
    await Bun.sleep(10);
    expect(textarea.value).toBe("unsent after drop");

    ws2.emitMessage({
      jsonrpc: "2.0",
      method: "ui.set_editor",
      params: { session_id: "s1", text: "Prefix:", prepend: true },
    });
    await Bun.sleep(10);
    expect(textarea.value).toBe("Prefix:\n\nunsent after drop");

    // (b) Switching s1 -> s2 clears s1's draft and attachments cleanly
    await store.switchSession("s2");
    await Bun.sleep(40);
    expect(textarea.value).toBe("");
    expect(root.textContent).not.toContain("note.txt");
    expect(store.editorState()?.text ?? "").toBe("");

    store.stop();
  });

  test("Composer isolates history, failed submit rollback, and async attachment reads across session switches", async () => {
    const [sid, setSid] = createSignal<string | undefined>("s1");
    let rejectS1Send!: (err: Error) => void;
    let resolveS2Send!: () => void;
    let sendCalls = 0;
    const syncedDrafts: string[] = [];
    const validationErrors: string[] = [];

    const root = mount(() => (
      <Composer
        sessionId={sid()}
        disabled={false}
        busy={false}
        queue={[]}
        commands={[]}
        onSend={async () => {
          sendCalls += 1;
          if (sendCalls === 1) return;
          if (sendCalls === 2) {
            return new Promise<void>((_, reject) => {
              rejectS1Send = reject;
            });
          }
          return new Promise<void>((resolve) => {
            resolveS2Send = resolve;
          });
        }}
        onCancel={() => {}}
        onDeleteQueued={() => {}}
        onValidationError={(msg) => validationErrors.push(msg)}
        onDraftChange={(d) => syncedDrafts.push(d)}
      />
    ));
    await Bun.sleep(10);

    const textarea = root.querySelector("textarea") as HTMLTextAreaElement;
    // Submit first prompt in s1 to populate s1 history
    textarea.value = "s1 history entry";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Bun.sleep(20);

    // Same-session reconnect (undefined -> s1) preserves history
    setSid(undefined);
    await Bun.sleep(5);
    setSid("s1");
    await Bun.sleep(5);
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    await Bun.sleep(5);
    expect(textarea.value).toBe("s1 history entry");
    textarea.value = "";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(5);

    // Attach a file to s1's failing submit, plus kick off a late-resolving & late-rejecting file read
    const s1SendFile = new File(["attached"], "s1-send-att.txt", { type: "text/plain" });
    const fileInput = root.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(fileInput, "files", { value: [s1SendFile], configurable: true });
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await Bun.sleep(25);
    expect(root.textContent).toContain("s1-send-att.txt");

    textarea.value = "failing s1 message";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Bun.sleep(5);

    const slowResolveFile = new File(["slow"], "s1-slow.txt", { type: "text/plain" });
    Object.defineProperty(slowResolveFile, "slice", {
      value: () => ({
        arrayBuffer: () =>
          new Promise<ArrayBuffer>((resolve) =>
            setTimeout(() => resolve(new TextEncoder().encode("slow").buffer), 30),
          ),
      }),
    });
    let slowRejectStarted = false;
    let slowRejectSettled = false;
    const slowRejectFile = new File(["bad"], "s1-fail.txt", { type: "text/plain" });
    Object.defineProperty(slowRejectFile, "slice", {
      value: () => ({
        arrayBuffer: () => {
          slowRejectStarted = true;
          return new Promise<ArrayBuffer>((_, reject) =>
            setTimeout(() => {
              slowRejectSettled = true;
              reject(new Error("late read failure"));
            }, 30),
          );
        },
      }),
    });
    let resolveLateRoundTrip!: (buf: ArrayBuffer) => void;
    const lateRoundTripFile = new File(["rt"], "s1-roundtrip.txt", { type: "text/plain" });
    Object.defineProperty(lateRoundTripFile, "slice", {
      value: () => ({
        arrayBuffer: () =>
          new Promise<ArrayBuffer>((resolve) => {
            resolveLateRoundTrip = resolve;
          }),
      }),
    });

    // Trigger each async attachment read in its own change event so all 3 are genuinely in-flight before switching
    Object.defineProperty(fileInput, "files", { value: [slowResolveFile], configurable: true });
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    Object.defineProperty(fileInput, "files", { value: [slowRejectFile], configurable: true });
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    Object.defineProperty(fileInput, "files", { value: [lateRoundTripFile], configurable: true });
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));

    // Switch s1 -> s2 while s1 submit (carrying s1-send-att.txt) & all 3 s1 attachment reads are in flight
    setSid("s2");
    await Bun.sleep(10);

    // ArrowUp in s2 must NOT recall s1's history
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    await Bun.sleep(5);
    expect(textarea.value).toBe("");

    // Start a second active in-flight onSend in s2 BEFORE s1's onSend rejects
    textarea.value = "s2 active send";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Bun.sleep(5);
    const sendBtn = Array.from(root.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Send",
    ) as HTMLButtonElement;
    expect(sendBtn).toBeDefined();
    expect(sendBtn.disabled).toBe(true);

    // Reject s1's in-flight submit while s2's send is still pending:
    // s1 catch must NOT restore s1 draft/attachment, s1 finally must NOT unlock s2's sending state,
    // and slowRejectFile must actually reject with onValidationError suppressed!
    rejectS1Send(new Error("network failed"));
    await Bun.sleep(45);
    expect(slowRejectStarted).toBe(true);
    expect(slowRejectSettled).toBe(true);
    expect(textarea.value).toBe("");
    expect(root.textContent).not.toContain("s1-send-att.txt");
    expect(root.textContent).not.toContain("s1-slow.txt");
    expect(validationErrors).toEqual([]);
    expect(syncedDrafts[syncedDrafts.length - 1]).toBe("");

    // Even with non-empty text in s2, Send remains disabled while s2's send is still in flight
    textarea.value = "queued in s2";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(5);
    expect(sendBtn.disabled).toBe(true);

    // Resolve s2 send -> Send unlocks, switch s2 -> s1, then settle first-visit s1 lateRoundTripFile:
    // monotonic sessionGeneration (0 != 2) must reject late first-visit s1 attachment & keep s1 history cleared!
    resolveS2Send();
    await Bun.sleep(15);
    expect(sendBtn.disabled).toBe(false);
    textarea.value = "";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(5);
    setSid("s1");
    await Bun.sleep(10);
    resolveLateRoundTrip(new TextEncoder().encode("rt").buffer);
    await Bun.sleep(20);
    expect(root.textContent).not.toContain("s1-roundtrip.txt");
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    await Bun.sleep(5);
    expect(textarea.value).toBe("");
  });

  test("InteractionDialog clears selection when ui.select.update deletes active tab unless item ID matches", async () => {
    const singleResults: unknown[] = [];
    const [singleSig, setSingleSig] = createSignal<any>({
      kind: "select",
      rpcId: 403,
      params: {
        title: "Tabbed single select",
        tab: 1,
        items: [],
        tabs: [
          { name: "Tab 0", selected: 0, items: [{ id: "a0", label: "Unrelated A" }] },
          { name: "Tab 1", selected: 0, items: [{ id: "b0", label: "Tab 1 Item" }] },
        ],
      },
      resolve: (res: unknown) => singleResults.push(res),
    });
    mount(() => <InteractionDialog dialog={singleSig()} />);
    await Bun.sleep(15);
    expect(document.body.querySelector("button.session-item.active")?.textContent).toContain("Tab 1 Item");

    // 1. Delete Tab 1 -> activeTab clamps to Tab 0; b0 is absent in Tab 0 -> selection clears, Enter must NOT submit Unrelated A
    setSingleSig((prev: any) => ({
      ...prev,
      params: {
        ...prev.params,
        tabs: [{ name: "Tab 0", selected: 0, items: [{ id: "a0", label: "Unrelated A" }] }],
      },
    }));
    await Bun.sleep(15);
    expect(document.body.querySelector("button.session-item.active")).toBeNull();
    const bodyEl = document.body.querySelector(".dialog-body") as HTMLElement;
    bodyEl.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Bun.sleep(10);
    expect(singleResults.length).toBe(0);

    for (const fn of cleanupFns.splice(0)) fn();

    // 2. Same-index tab deletion ([Left, Right] at tab=0 -> [Right] at tab=0) with same-label/no-ID item must clear (single-select)
    const sameIdxResults: unknown[] = [];
    const [sameIdxSig, setSameIdxSig] = createSignal<any>({
      kind: "select",
      rpcId: 405,
      params: {
        title: "Same-index deletion single",
        tab: 0,
        items: [],
        tabs: [
          { name: "Left", selected: 0, items: [{ label: "Shared Label" }] },
          { name: "Right", items: [{ label: "Shared Label" }] },
        ],
      },
      resolve: (res: unknown) => sameIdxResults.push(res),
    });
    mount(() => <InteractionDialog dialog={sameIdxSig()} />);
    await Bun.sleep(15);
    expect(document.body.querySelector("button.session-item.active")?.textContent).toContain("Shared Label");

    setSameIdxSig((prev: any) => ({
      ...prev,
      params: {
        ...prev.params,
        tabs: [{ name: "Right", items: [{ label: "Shared Label" }] }],
      },
    }));
    await Bun.sleep(15);
    expect(document.body.querySelector("button.session-item.active")).toBeNull();
    (document.body.querySelector(".dialog-body") as HTMLElement).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await Bun.sleep(10);
    expect(sameIdxResults.length).toBe(0);

    for (const fn of cleanupFns.splice(0)) fn();

    // 3. Explicit matching item_id/id survives across tab deletion when enabled (single-select)
    const movedResults: unknown[] = [];
    const [movedSig, setMovedSig] = createSignal<any>({
      kind: "select",
      rpcId: 406,
      params: {
        title: "Moved ID single",
        tab: 1,
        items: [],
        tabs: [
          { name: "Tab 0", items: [{ id: "a0", label: "Alpha" }] },
          { name: "Tab 1", selected: 0, items: [{ item_id: "keep-id", label: "Kept Across Tab Delete" }] },
        ],
      },
      resolve: (res: unknown) => movedResults.push(res),
    });
    mount(() => <InteractionDialog dialog={movedSig()} />);
    await Bun.sleep(15);

    setMovedSig((prev: any) => ({
      ...prev,
      params: {
        ...prev.params,
        tabs: [
          {
            name: "Tab 0",
            items: [
              { id: "a0", label: "Alpha" },
              { item_id: "keep-id", label: "Kept Across Tab Delete (Moved)" },
            ],
          },
        ],
      },
    }));
    await Bun.sleep(15);
    expect(document.body.querySelector("button.session-item.active")?.textContent).toContain("Kept Across Tab Delete (Moved)");
    (document.body.querySelector(".dialog-body") as HTMLElement).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await Bun.sleep(10);
    expect(movedResults[0]).toEqual({ index: 1, item_id: "keep-id", tab: 0, filter: "" });

    for (const fn of cleanupFns.splice(0)) fn();

    // 4. Multi-select: deleting active tab (including same-index Left -> Right no-ID collision) clears checkedIndices unless ID matches
    let multiRes: unknown = null;
    const [multiSig, setMultiSig] = createSignal<any>({
      kind: "select",
      rpcId: 404,
      params: {
        title: "Tabbed multi select",
        multi: true,
        tab: 0,
        items: [],
        tabs: [
          {
            name: "Left",
            items: [
              { label: "Same Label No ID", checked: true },
              { id: "keep-multi", label: "Keep Multi", checked: true },
            ],
          },
          {
            name: "Right",
            items: [
              { label: "Same Label No ID", checked: true },
              { id: "other", label: "Other Default", checked: true },
              { id: "keep-multi", label: "Keep Multi Moved" },
            ],
          },
        ],
      },
      resolve: (res: unknown) => {
        multiRes = res;
      },
    });
    mount(() => <InteractionDialog dialog={multiSig()} />);
    await Bun.sleep(15);

    // Delete Left tab -> Right slides into index 0:
    // "Same Label No ID" (no ID) & Right's default "Other Default" must NOT be checked; only "keep-multi" survives at idx 2!
    setMultiSig((prev: any) => ({
      ...prev,
      params: {
        ...prev.params,
        tabs: [
          {
            name: "Right",
            items: [
              { label: "Same Label No ID", checked: true },
              { id: "other", label: "Other Default", checked: true },
              { id: "keep-multi", label: "Keep Multi Moved" },
            ],
          },
        ],
      },
    }));
    await Bun.sleep(15);

    const confirmBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.trim() === "Confirm",
    ) as HTMLButtonElement;
    confirmBtn.click();
    expect(multiRes).toEqual({
      index: 2,
      selected_indices: [2],
      tab: 0,
      filter: "",
    });

    for (const fn of cleanupFns.splice(0)) fn();

    // 5. Duplicate and empty tab names must also clear no-ID items instead of matching across deleted tabs
    const dupResults: unknown[] = [];
    const [dupSig, setDupSig] = createSignal<any>({
      kind: "select",
      rpcId: 407,
      params: {
        title: "Duplicate tab names",
        tab: 0,
        items: [],
        tabs: [
          { name: "Items", selected: 0, items: [{ label: "Same No ID" }] },
          { name: "Items", items: [{ label: "Same No ID" }] },
        ],
      },
      resolve: (res: unknown) => dupResults.push(res),
    });
    mount(() => <InteractionDialog dialog={dupSig()} />);
    await Bun.sleep(15);
    setDupSig((prev: any) => ({
      ...prev,
      params: { ...prev.params, tabs: [{ name: "Items", items: [{ label: "Same No ID" }] }] },
    }));
    await Bun.sleep(15);
    expect(document.body.querySelector("button.session-item.active")).toBeNull();
    (document.body.querySelector(".dialog-body") as HTMLElement).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await Bun.sleep(10);
    expect(dupResults.length).toBe(0);

    for (const fn of cleanupFns.splice(0)) fn();

    const emptyNameResults: unknown[] = [];
    const [emptyNameSig, setEmptyNameSig] = createSignal<any>({
      kind: "select",
      rpcId: 408,
      params: {
        title: "Empty tab names",
        tab: 0,
        items: [],
        tabs: [
          { name: "", selected: 0, items: [{ label: "Same No ID" }] },
          { name: "", items: [{ label: "Same No ID" }] },
        ],
      },
      resolve: (res: unknown) => emptyNameResults.push(res),
    });
    mount(() => <InteractionDialog dialog={emptyNameSig()} />);
    await Bun.sleep(15);
    setEmptyNameSig((prev: any) => ({
      ...prev,
      params: { ...prev.params, tabs: [{ name: "", items: [{ label: "Same No ID" }] }] },
    }));
    await Bun.sleep(15);
    expect(document.body.querySelector("button.session-item.active")).toBeNull();
  });
});
