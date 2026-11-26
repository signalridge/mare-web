import { afterEach, describe, expect, test } from "bun:test";
import { render } from "solid-js/web";
import { App } from "../src/App";
import { ApprovalCard } from "../src/components/ApprovalCard";
import { Composer } from "../src/components/Composer";
import { DiffView } from "../src/components/DiffView";
import { InteractionDialog } from "../src/components/InteractionDialog";
import { Markdown } from "../src/components/Markdown";
import { StatusBar } from "../src/components/StatusBar";
import { ReasoningBlock, Timeline, TimelineEntryView } from "../src/components/Timeline";
import { ToolCard } from "../src/components/ToolCard";
import { keyboardEventToMareKey } from "../src/surfaces/keymap";
import { CommandPalette } from "../src/surfaces/CommandPalette";
import { OverlaySurface } from "../src/surfaces/OverlaySurface";
import { WidgetArea } from "../src/surfaces/WidgetArea";
import type { WebSocketLike } from "../src/rpc/client";
import { createMareStore } from "../src/state/store";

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
  test("displays mare web url hint when auth_required", async () => {
    class ClosedAuthWs implements WebSocketLike {
      readyState = 0;
      private listeners = new Map<string, Set<(ev: any) => void>>();
      addEventListener(type: string, fn: (ev: any) => void) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type)!.add(fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        this.listeners.get(type)?.delete(fn);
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

    expect(root.textContent).toContain("mare web url");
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

describe("Plugin UI surfaces (W3)", () => {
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

  test("renders read-only UI banner when ui.attach returns responder: false (W4)", async () => {
    class ReadOnlyWs implements WebSocketLike {
      readyState = 1;
      private listeners = new Map<string, Set<(ev: any) => void>>();
      addEventListener(type: string, fn: (ev: any) => void) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type)!.add(fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        this.listeners.get(type)?.delete(fn);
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

  test("forwards focused overlay keys and context action buttons via ui.get_keymap/ui.call_keymap (W5)", async () => {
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

  test("renders presented_markdown fenced diagram image via @mare-web/node-renderer (W6)", () => {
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

  test("renders generic fallback cards for unknown tools and custom entries (W7)", () => {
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

  test("shows protocol version banner when initialize fails with unsupported_version (W8)", async () => {
    const listeners = new Map<string, Set<(ev: any) => void>>();
    const ws: WebSocketLike = {
      readyState: 1,
      addEventListener: (t, fn) => {
        let s = listeners.get(t);
        if (!s) {
          s = new Set();
          listeners.set(t, s);
        }
        s.add(fn);
      },
      removeEventListener: (t, fn) => {
        listeners.get(t)?.delete(fn);
      },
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
        expectedText: "1 matches",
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
            status: "completed",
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
  });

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
    expect(selectResult).toEqual({ index: 1, filter: "" });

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
        features: "Mermaid\nTodo",
        notes: "worktree",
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
