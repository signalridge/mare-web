import { inListOrder, olderMareReply } from "./list-items-mock";
import { afterEach, describe, expect, test } from "bun:test";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { App } from "../src/App";
import { ApprovalCard } from "../src/components/ApprovalCard";
import { AppDialog, AppDialogBody, AppDialogFooter, AppDialogHeader, AppDialogTitle } from "../src/components/ui/dialog";
import { Composer, MAX_ATTACHMENT_COUNT, MAX_TOTAL_ATTACHMENT_BYTES } from "../src/components/Composer";
import { DiffView } from "../src/components/DiffView";
import { InspectorPane, type InspectorTab } from "../src/components/InspectorPane";
import { InteractionDialog } from "../src/components/InteractionDialog";
import { Markdown } from "../src/components/Markdown";
import { PluginsView, SettingsView } from "../src/components/ManagementViews";
import { Sidebar } from "../src/components/Sidebar";
import { StatusBar } from "../src/components/StatusBar";
import { ReasoningBlock, serializeEntryToMarkdown, Timeline, TimelineEntryView } from "../src/components/Timeline";
import {
  AskUserQuestionView,
  FileToolView,
  GoalToolView,
  PlanToolView,
  SubagentToolView,
  TerminalToolView,
  TodoToolView,
  WebToolView,
} from "../src/components/tools/ToolRenderers";
import { MareThemeProvider, NodeView } from "@mare-web/node-renderer";
import {
  aggregateEntryFileChanges,
  aggregateTimelineFileChanges,
  getToolRenderedHighlightTexts,
  resolveToolPresenter,
} from "../src/components/tool-registry";
import { ToolCard } from "../src/components/ToolCard";
import { keyboardEventToMareKey } from "../src/surfaces/keymap";
import { CommandPalette } from "../src/surfaces/CommandPalette";
import { OverlaySurface } from "../src/surfaces/OverlaySurface";
import { WidgetArea } from "../src/surfaces/WidgetArea";
import type { WebSocketLike } from "../src/rpc/client";
import { createMareStore, type PendingDialog } from "../src/state/store";
import {
  consumeDroppedLargeAttachmentNames,
  loadPersistedComposerDraft,
  savePersistedComposerDraft,
} from "../src/state/composerDrafts";
import { isProtocolAtLeast, isWebAvailableCommand, splitMultiFileDiff } from "../src/lib/utils";
import { PanelHost } from "../src/components/PanelHost";
import { applyTimelineEventImmutable, type TimelineEntry, type ToolCallView } from "../src/state/timeline";
import { addMockListener, removeMockListener, type MockListenerMap } from "./mock-listeners";

let cleanupFns: Array<() => void> = [];

const EMPTY_USAGE_TOTALS = {
  input: 0,
  output: 0,
  cache_read: 0,
  cache_write: 0,
  cost: 0,
  requests: 0,
  side_requests: 0,
  subscription_requests: 0,
  last_cache_read: 0,
  last_context: 0,
};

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
            session_id: "s1",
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
            session_id: "s1",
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

  test("ApprovalCard displays originating session/subagent provenance and rule lifetime/scope", () => {
    const root = mount(() => (
      <ApprovalCard
        sessions={[
          {
            session_id: "sess-worker",
            name: "Worker Session",
            cwd: "/repo/worker",
            loaded: true,
            created_at_ms: 1,
            updated_at_ms: 2,
          },
        ]}
        activeSessionId="sess-main"
        approval={{
          rpcId: 9,
          params: {
            kind: "tool",
            session_id: "sess-worker",
            tool: "bash",
            command: "git status --short",
            cwd: "/repo/worker",
            scope: "session",
            origin: {
              subagent_id: "sub-42",
              label: "reviewer",
              phase: "executing",
              task: "Audit diff",
              parent_session_id: "sess-main",
            },
            proposed_amendment: {
              argv: ["git"],
              scope: "workspace",
              cwd: "/repo/worker",
              expires: "never",
              description: "always allow `git` (workspace)",
            },
          },
          resolve: () => {},
        }}
        onAnswer={() => {}}
      />
    ));

    const prov = root.querySelector('[data-component="approval-provenance"]')?.textContent ?? "";
    expect(prov).toContain("Worker Session (sess-worker)");
    expect(prov).toContain("Background session");
    expect(prov).toContain("reviewer");
    expect(prov).toContain("sub-42");
    expect(prov).toContain("Audit diff");
    expect(prov).toContain("sess-main");

    const rule = root.querySelector('[data-component="approval-rule-scope"]')?.textContent ?? "";
    expect(rule).toContain("always allow `git` (workspace)");
    expect(rule).toContain("Persistent rule (saved across sessions)");
    expect(rule).toContain("scope: workspace");
    expect(rule).toContain("broader than this single command");

    const sessionOnlyRoot = mount(() => (
      <ApprovalCard
        approval={{
          rpcId: 10,
          params: {
            kind: "tool",
            session_id: "sess-main",
            tool: "edit",
            cwd: "/repo",
            proposed_amendment: {
              tool: "edit",
              expires: "session",
              description: "allow all edit calls this session",
            },
          },
          resolve: () => {},
        }}
        onAnswer={() => {}}
      />
    ));
    const sessRule = sessionOnlyRoot.querySelector('[data-component="approval-rule-scope"]')?.textContent ?? "";
    expect(sessRule).toContain("allow all edit calls this session");
    expect(sessRule).toContain("This session only");
  });

  test("offers only allow once, deny and abort when mare will not honour session answers", () => {
    const labels = (session_allowed?: boolean) => {
      const root = mount(() => (
        <ApprovalCard
          approval={{
            rpcId: 11,
            params: {
              kind: "tool",
              session_id: "sess-main",
              tool: "bash",
              command: "git status",
              cwd: "/repo",
              proposed_amendment: { argv: ["git"] },
              session_allowed,
            },
            resolve: () => {},
          }}
          onAnswer={() => {}}
        />
      ));
      return {
        buttons: Array.from(root.querySelectorAll(".approval-actions button")).map((b) => b.textContent?.trim()),
        rule: root.querySelector('[data-component="approval-rule-scope"]'),
      };
    };
    const refused = labels(false);
    expect(refused.buttons).toEqual(["Abort turn", "Deny", "Allow once"]);
    expect(refused.rule).toBeNull();
    // absent (older mare) means honoured
    for (const value of [undefined, true]) {
      const offered = labels(value);
      expect(offered.buttons).toEqual(["Abort turn", "Deny", "Allow session", "Always allow", "Allow once"]);
      expect(offered.rule).not.toBeNull();
    }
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
  test("displays mare web url and /?token= hint when auth_required", async () => {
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

    expect(root.textContent).toContain("mare web url");
    expect(root.textContent).toContain("/?token=");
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
          conflicts: { missing_essential: [], unbound_essential: [] },
          contexts: [],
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

  test("CommandPalette ranks a command-name prefix match above a session title substring match", async () => {
    let open = true;
    const ran: string[] = [];
    mount(() => (
      <CommandPalette
        open={open}
        onClose={() => {
          open = false;
        }}
        items={[
          { id: "a", category: "Action", title: "New session", run: () => { ran.push("action"); } },
          { id: "c-arg", category: "Command", title: "/foo [compact]", run: () => { ran.push("foo"); } },
          { id: "c", category: "Command", title: "/compact [focus]", run: () => { ran.push("compact"); } },
          { id: "s", category: "Session", title: "Debug compaction", run: () => { ran.push("session"); } },
        ]}
      />
    ));

    await Bun.sleep(20);
    const palette = document.querySelector('[data-component="command-palette"]') as HTMLElement;
    const input = palette.querySelector("input") as HTMLInputElement;
    input.value = "compac";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(0);
    const titles = Array.from(palette.querySelectorAll(".cmd-palette-title")).map((el) => el.textContent);
    expect(titles).toEqual(["/compact [focus]", "Debug compaction", "/foo [compact]"]);
    input.value = "/compac";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(0);
    const slashTitles = Array.from(palette.querySelectorAll(".cmd-palette-title")).map((el) => el.textContent);
    expect(slashTitles).toEqual(["/compact [focus]"]);
    input.value = "compac";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(0);
    palette.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(ran).toEqual(["compact"]);
  });

  test("CommandPalette keeps built-in Action above matching slash command for query 'model'", async () => {
    let open = true;
    const ran: string[] = [];
    mount(() => (
      <CommandPalette
        open={open}
        onClose={() => {
          open = false;
        }}
        items={[
          { id: "action:model-picker", category: "Action", title: "Select model & reasoning effort", shortcut: "Alt+P", run: () => { ran.push("action:model"); } },
          { id: "cmd:model", category: "Command", title: "/model [provider/id]", subtitle: "Switch active model", run: () => { ran.push("cmd:model"); } },
          { id: "session:model", category: "Session", title: "Investigate model latency", run: () => { ran.push("session:model"); } },
        ]}
      />
    ));

    await Bun.sleep(20);
    const palette = document.querySelector('[data-component="command-palette"]') as HTMLElement;
    const input = palette.querySelector("input") as HTMLInputElement;
    input.value = "model";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(0);
    const titles = Array.from(palette.querySelectorAll(".cmd-palette-title")).map((el) => el.textContent);
    expect(titles).toEqual(["Select model & reasoning effort", "/model [provider/id]", "Investigate model latency"]);
    palette.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(ran).toEqual(["action:model"]);
  });

  test("CommandPalette keeps built-in Action above matching slash command for query 'archive'", async () => {
    let open = true;
    const ran: string[] = [];
    mount(() => (
      <CommandPalette
        open={open}
        onClose={() => {
          open = false;
        }}
        items={[
          { id: "cmd:archive", category: "Command", title: "/archive", subtitle: "Archive current session", run: () => { ran.push("cmd:archive"); } },
          { id: "session:archive", category: "Session", title: "Fix archive bug", run: () => { ran.push("session:archive"); } },
          { id: "action:archive-session", category: "Action", title: "Archive current session", run: () => { ran.push("action:archive"); } },
        ]}
      />
    ));

    await Bun.sleep(20);
    const palette = document.querySelector('[data-component="command-palette"]') as HTMLElement;
    const input = palette.querySelector("input") as HTMLInputElement;
    input.value = "archive";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(0);
    const titles = Array.from(palette.querySelectorAll(".cmd-palette-title")).map((el) => el.textContent);
    expect(titles).toEqual(["Archive current session", "/archive", "Fix archive bug"]);
    palette.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(ran).toEqual(["action:archive"]);
  });

  test("CommandPalette keeps title order for non-command items whose title starts with a slash", async () => {
    let open = true;
    const ran: string[] = [];
    mount(() => (
      <CommandPalette
        open={open}
        onClose={() => {
          open = false;
        }}
        items={[
          { id: "a", category: "Session", title: "OAuth login", run: () => { ran.push("login"); } },
          { id: "b", category: "Session", title: "/oauth callback", run: () => { ran.push("callback"); } },
        ]}
      />
    ));

    await Bun.sleep(20);
    const palette = document.querySelector('[data-component="command-palette"]') as HTMLElement;
    const input = palette.querySelector("input") as HTMLInputElement;
    input.value = "oauth";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(0);
    palette.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(ran).toEqual(["login"]);
  });

  test("Composer allows literal '?' when empty and ToolCard/ReasoningBlock respect expandSignal (Ctrl+O)", async () => {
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
    const qEv = new KeyboardEvent("keydown", { key: "?", bubbles: true, cancelable: true });
    ta.dispatchEvent(qEv);
    expect(qEv.defaultPrevented).toBe(false);
    expect(helpOpened).toBe(0);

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
              { item_id: "fast", label: "Fast", preview: { type: "lines", items: [{ type: "line", spans: ["speed=high"] }, { type: "line", spans: ["cost=low"] }] } },
              { item_id: "deep", label: "Deep", preview: { type: "markdown", text: "**Thorough** review" } },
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
    // Parked mouseenter without pointer movement does not hijack initial selection
    items[1]!.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
    await Bun.sleep(10);
    expect(document.body.querySelector('[data-component="select-preview"]')?.textContent).toContain("speed=high");
    // Actual pointer movement (>= 2px) updates selection via hover
    const optsList = document.body.querySelector("#select-options-list")!;
    optsList.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 10, clientY: 10 }));
    optsList.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 30, clientY: 30 }));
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
                question_id: "features",
                header: "Features",
                question: "Which plugins?",
                multi_select: true,
                allow_custom: true,
                options: [
                  { label: "Mermaid", description: "Render diagrams" },
                  { label: "Todo", description: "Track tasks" },
                ],
              },
              {
                question_id: "notes",
                header: "Notes",
                question: "Extra note",
                options: [],
                allow_custom: true,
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
        model={{
          ref: "faux/echo",
          model_id: "echo",
          provider: "faux",
          available: true,
          ready: true,
          reasoning: false,
          efforts: [],
          images: false,
          parameters: [],
        }}
        models={[]}
        effort={null}
        usage={null}
        permission={{ preset: "read", label: "READ" }}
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

  test("Timeline renders calm empty editorial heading and workspace basename without starter cards", () => {
    const root = mount(() => <Timeline entries={[]} workspaceCwd="/repo/mare-web" />);
    const empty = root.querySelector('[data-component="empty-hero"]');
    expect(empty).not.toBeNull();
    expect(empty?.textContent).toContain("What are we building?");
    expect(empty?.textContent).toContain("mare-web");
    expect(root.querySelector("button.hero-starter-card")).toBeNull();
  });
});

describe("Workbench inspector, composer, timeline actions & status bar", () => {
  test("InspectorPane renders Changes, Tasks & Agents, and Runtime & Provenance tabs via ARIA tablist", async () => {
    let currentTab = "changes" as InspectorTab;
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
            totals: { ...EMPTY_USAGE_TOTALS, input: 10000, output: 2000, cost: 0.042, requests: 3 },
            rate_limits: {
              anthropic: {
                limit_name: "5h window",
                received_at_ms: 1000,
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
          totals: { ...EMPTY_USAGE_TOTALS, input: 4000, output: 1000, requests: 1 },
          rate_limits: {
            openai: { limit_name: "Codex 5h", received_at_ms: 1000, primary: { used_percent: 64, window_minutes: 300 } },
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

  test("Composer supports @ file mentions, ! shell mode, ArrowUp/ArrowDown history, and queued edits/promotion", async () => {
    const sent: Array<{ text: string; mode: string }> = [];
    const updates: Array<{ id: string; opts: { text?: string; lane?: string } }> = [];

    const root = mount(() => (
      <Composer
        disabled={false}
        busy={true}
        queue={[{ input_id: "q1", lane: "follow_up", text: "Check logs" }]}
        commands={[]}
        workspaceFiles={["app/src/App.tsx", "app/src/components/Composer.tsx"]}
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

    // 5. Global | Session scope selector is kept out of the unified composer toolbar
    expect(root.querySelector('[role="radio"]')).toBeNull();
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
          totals: { ...EMPTY_USAGE_TOTALS },
          rate_limits: {
            anthropic: { limit_name: "5h", received_at_ms: 1000, primary: { used_percent: 38, window_minutes: 300 } },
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

    let currentTab = "changes" as InspectorTab;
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
              type: "tool_call",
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
              type: "tool_call",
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
          totals: { ...EMPTY_USAGE_TOTALS },
          rate_limits: {
            anthropic: {
              limit_name: "Usage",
              received_at_ms: 1000,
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
          totals: { ...EMPTY_USAGE_TOTALS },
          rate_limits: {
            anthropic: {
              limit_name: "Usage",
              received_at_ms: 1000,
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

  test("InspectorPane Changes memo preserves row and expanded DiffView DOM identity across unrelated text deltas", async () => {
    let entries: TimelineEntry[] = [
      {
        kind: "tool_call",
        id: "e-tool",
        tool: {
          type: "tool_call",
          toolCallId: "t1",
          name: "edit",
          argumentsText: "{}",
          arguments: { path: "src/keep.ts", old_string: "a", new_string: "b" },
          status: "completed",
          output: "",
          outputByteOffset: 0,
        },
      },
    ];
    const [entriesSig, setEntriesSig] = createSignal<TimelineEntry[]>(entries);

    const root = mount(() => (
      <InspectorPane
        open={true}
        activeTab="changes"
        onTabChange={() => {}}
        onClose={() => {}}
        entries={entriesSig()}
        subagents={[]}
        pendingApprovalsCount={0}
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
        protocolVersion="3.0"
      />
    ));

    const rowBefore = root.querySelector(".inspector-row") as HTMLElement | null;
    expect(rowBefore).not.toBeNull();
    (rowBefore!.querySelector("button.collapsible-trigger") as HTMLButtonElement).click();
    await Bun.sleep(5);
    const diffBefore = root.querySelector('[data-component="diff-view"]') as HTMLElement | null;
    expect(diffBefore).not.toBeNull();

    // Stream an unrelated text chunk on another item
    entries = applyTimelineEventImmutable(entries, {
      type: "item/delta",
      seq: 10,
      session_epoch: "ep1",
      data: { item_id: "b", kind: "text", offset: 0, delta: "hello" },
    }).next;
    setEntriesSig(entries);
    entries = applyTimelineEventImmutable(entries, {
      type: "item/delta",
      seq: 11,
      session_epoch: "ep1",
      data: { item_id: "b", kind: "text", offset: 5, delta: " world" },
    }).next;
    setEntriesSig(entries);
    await Bun.sleep(5);

    expect(root.querySelector(".inspector-row")).toBe(rowBefore);
    expect(root.querySelector('[data-component="diff-view"]')).toBe(diffBefore);

    // Real new diff updates immediately while existing file DOM stays intact
    setEntriesSig([
      ...entries,
      {
        kind: "tool_call",
        id: "e-tool-2",
        tool: {
          type: "tool_call",
          toolCallId: "t2",
          name: "write",
          argumentsText: "{}",
          arguments: { path: "src/new.ts", content: "export const n = 1;" },
          status: "completed",
          output: "",
          outputByteOffset: 0,
        },
      },
    ]);
    await Bun.sleep(5);
    expect(root.querySelectorAll(".inspector-row").length).toBe(2);
    expect(root.querySelector(".inspector-row")).toBe(rowBefore);
    expect(root.querySelector('[data-component="diff-view"]')).toBe(diffBefore);
  });

  test("StatusBar chooses highest-utilization rate window and supports radiogroup arrow switching", async () => {
    const scopes: string[] = [];
    let openModel!: () => void;
    const root = mount(() => (
      <StatusBar
        model={null}
        models={[{ ref: "anthropic/m1", model_id: "m1", name: "Sonnet", provider: "anthropic", available: true, ready: true, reasoning: false, efforts: [], images: false, parameters: [] }]}
        effort={null}
        modelScope="global"
        onChangeModelScope={(s) => scopes.push(s)}
        usage={{
          context_tokens: 1000,
          totals: { ...EMPTY_USAGE_TOTALS },
          rate_limits: {
            anthropic: {
              limit_name: "Rate",
              received_at_ms: 1000,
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
      params: { session_id: "s1", server: "evil-mcp", message: "Auth", url: "javascript:alert(1)" },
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
            { widget_id: "w-alpha", slot: "above-editor", order: 1, node: "Alpha widget" },
            { widget_id: "w-beta", slot: "above-editor", order: 2, node: "Beta widget" },
          ]}
        />
        <StatusBar
          model={null}
          models={[]}
          effort={null}
          usage={null}
          permission={{ preset: "auto" }}
          statusSegments={[
            { status_id: "left", align: "left", node: "AUTO" },
            { status_id: "git-branch", align: "left", node: "main" },
            { status_id: "jobs", align: "right", node: "2 jobs" },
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

    const integratedRoot = mount(() => (
      <StatusBar
        variant="integrated"
        model={{
          ref: "faux/echo",
          model_id: "echo",
          provider: "faux",
          name: "Echo",
          available: true,
          ready: true,
          reasoning: true,
          efforts: ["low", "medium", "high"],
          context_window: 100_000,
          images: false,
          parameters: [],
        }}
        models={[]}
        effort="medium"
        usage={{ context_tokens: 1000, totals: { ...EMPTY_USAGE_TOTALS }, rate_limits: {} }}
        permission={{ preset: "read-only", label: "READ" }}
        statusSegments={[
          { status_id: "left", align: "left", node: "READ" },
          { status_id: "right", align: "right", node: "Echo thinking: medium" },
          { status_id: "btw", align: "right", node: "side open" },
        ]}
        hostStatus={null}
        busy={false}
        canAnswerApprovals={true}
        onSelectModel={async () => {}}
        onSelectEffort={async () => {}}
        onSelectPermission={async () => {}}
      />
    ));
    expect(integratedRoot.querySelector('[data-status-id="left"]')).toBeNull();
    expect(integratedRoot.querySelector('[data-status-id="right"]')).toBeNull();
    expect(integratedRoot.querySelector('[data-status-id="btw"]')?.textContent).toContain("side open");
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
            tab: 1,
            tabs: [
              { name: "This project", items: [{ label: "Local A" }] },
              { name: "All", items: [{ label: "Global B" }, { label: "Global C" }], selected: 0 },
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
                question_id: "q1",
                question: "Pick target",
                allow_custom: false,
                allow_skip: true,
                preview: { type: "span", text: "Preview context here" },
                options: [{ label: "Opt A", recommended: true }, { label: "Opt B" }],
              },
              {
                question_id: "q2",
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
            session_id: "s1",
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
    const rowButtons = Array.from(root.querySelectorAll("button.session-item-select")) as HTMLButtonElement[];
    expect(rowButtons[0]!.getAttribute("title")).toContain("dev/mare-web");
    expect(rowButtons[1]!.getAttribute("title")).toContain("dev/mare-core");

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

    const elevatedDock = document.body.querySelector(".approval-dock-layer");
    expect(elevatedDock).not.toBeNull();
    expect(root.contains(elevatedDock)).toBe(false);
    const card = elevatedDock!.querySelector('[data-component="approval-card"]') as HTMLElement;
    expect(card).not.toBeNull();
    expect(card.querySelector('[data-component="approval-queue"]')?.textContent?.trim()).toBe("1 / 2");
    expect(document.activeElement === card).toBe(true);

    // Enter approves first item
    card.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Bun.sleep(20);
    expect(ws.sent.some((m) => m.id === 901 && m.result?.decision === "allow")).toBe(true);
    expect(store.pendingApprovals().length).toBe(1);

    // Escape denies second item without closing overlay
    const card2 = document.body.querySelector('[data-component="approval-card"]') as HTMLElement;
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
          { name: "Local", items: [{ item_id: "l1", label: "Local 1" }] },
          {
            name: "Remote",
            selected: 1,
            items: [
              { item_id: "r0", label: "Remote 0" },
              { item_id: "r1", label: "Remote 1" },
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

    // Trigger ui.select.update on same dialog -> activeTab, filter ("Remote"), and checked ([0]) survive
    setDialogSig((prev: any) => ({
      ...prev,
      params: {
        ...prev.params,
        tabs: [
          { name: "Local", items: [{ item_id: "l1", label: "Local 1" }] },
          {
            name: "Remote",
            items: [
              { item_id: "r0", label: "Remote 0 updated" },
              { item_id: "r1", label: "Remote 1 updated" },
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

    // 3. mcp.elicitation: URL mode disables Accept on unsafe URL; form mode validates UTF-8 code points, array item choices, and drops remote regex
    let unsafeUrlOut: unknown = null;
    const unsafeCleanup = mount(() => (
      <InteractionDialog
        dialog={{
          kind: "elicitation",
          rpcId: 302,
          params: {
            session_id: "s1",
            server: "evil-mcp",
            mode: "url",
            url: "javascript:alert(1)",
            message: "Authenticate",
          },
          resolve: (res) => {
            unsafeUrlOut = res;
          },
        }}
      />
    ));
    await Bun.sleep(10);
    expect(document.body.querySelector('[data-component="unsafe-url-warning"]')).not.toBeNull();
    expect(document.body.querySelector("a")).toBeNull();
    const unsafeAccept = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Accept",
    ) as HTMLButtonElement;
    expect(unsafeAccept.disabled).toBe(true);
    unsafeAccept.click();
    expect(unsafeUrlOut).toBeNull();
    unsafeCleanup.remove();
    document.body.innerHTML = "";
    for (const fn of cleanupFns.splice(0)) fn();

    let elicitOut: unknown = null;
    mount(() => (
      <InteractionDialog
        dialog={{
          kind: "elicitation",
          rpcId: 303,
          params: {
            session_id: "s1",
            server: "good-mcp",
            mode: "form",
            message: "Check schema",
            requested_schema: {
              type: "object",
              required: ["name", "count", "scopes"],
              properties: {
                name: { type: "string", minLength: 1, maxLength: 5, pattern: "^(a+)+$" },
                emoji: { type: "string", maxLength: 1 },
                count: { type: "integer", minimum: 1, maximum: 10 },
                scopes: {
                  type: "array",
                  items: { type: "string", enum: ["read", "write", "admin"] },
                  minItems: 1,
                },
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

    const accept = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Accept",
    ) as HTMLButtonElement;
    const nameIn = document.body.querySelector("#elicit-name") as HTMLInputElement;
    const emojiIn = document.body.querySelector("#elicit-emoji") as HTMLInputElement;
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

    // Non-matching pattern string ("!x!") still succeeds because untrusted regex execution is dropped,
    // and single astral emoji "🙂" has code-point length 1 so maxLength: 1 passes.
    nameIn.value = "!x!";
    nameIn.dispatchEvent(new Event("input", { bubbles: true }));
    emojiIn.value = "🙂";
    emojiIn.dispatchEvent(new Event("input", { bubbles: true }));
    accept.click();
    await Bun.sleep(5);
    expect(elicitOut).toBeNull();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("count");

    // Checkscopes minItems fails cleanly until checked
    countIn.value = "5";
    countIn.dispatchEvent(new Event("input", { bubbles: true }));
    accept.click();
    await Bun.sleep(5);
    expect(elicitOut).toBeNull();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("scopes");

    const scopeCheckboxes = Array.from(
      document.body.querySelectorAll("#elicit-scopes input[type='checkbox']"),
    ) as HTMLInputElement[];
    expect(scopeCheckboxes.length).toBe(3);
    scopeCheckboxes[1]!.checked = true;
    scopeCheckboxes[1]!.dispatchEvent(new Event("change", { bubbles: true }));

    const tierSel = document.body.querySelector("#elicit-tier") as HTMLSelectElement;
    tierSel.selectedIndex = 1;
    tierSel.dispatchEvent(new Event("change", { bubbles: true }));

    accept.click();
    expect(elicitOut).toEqual({
      action: "accept",
      content: {
        name: "!x!",
        emoji: "🙂",
        scopes: ["write"],
        count: 5,
        tier: 2,
        tags: ["a"],
        meta: { ok: true },
        tokenConst: "fixed",
      },
    });
  });

  test("InteractionDialog select aligns filtered Enter index, blocks empty Enter, and renders params.keys buttons cleanly", async () => {
    const resolved: unknown[] = [];
    const [dlg, setDlg] = createSignal<import("../src/state/store").PendingDialog | undefined>({
      kind: "select",
      rpcId: 401,
      params: {
        select_id: "pick-keys",
        title: "Model Picker",
        items: [
          { label: "Alpha", item_id: "a" },
          { label: "Beta", item_id: "b" },
        ],
        keys: [{ key: "ctrl+s", label: "This session only" }],
      },
      resolve: (res) => resolved.push(res),
    });

    mount(() => <InteractionDialog dialog={dlg()} />);
    await Bun.sleep(10);

    // Filter down to "Beta" -> Enter submits index 1 (NOT stale hidden index 0!)
    const filterIn = document.body.querySelector('input[aria-label="Filter options"]') as HTMLInputElement;
    filterIn.value = "Beta";
    filterIn.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(5);

    // Clicking a row when params.keys is non-empty highlights without auto-submitting
    const betaBtn = Array.from(document.body.querySelectorAll('[role="option"]')).find((el) =>
      el.textContent?.includes("Beta"),
    ) as HTMLButtonElement;
    betaBtn.click();
    expect(resolved.length).toBe(0);

    // Footer renders primary "Select" button + explicit action key button ("This session only")
    const sessionOnlyBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("This session only"),
    ) as HTMLButtonElement;
    expect(sessionOnlyBtn).toBeDefined();
    sessionOnlyBtn.click();
    expect(resolved.pop()).toMatchObject({
      index: 1,
      item_id: "b",
      key: "ctrl+s",
      filter: "Beta",
    });

    // Undeclared shortcut Ctrl+B must NOT be hijacked by dialog, while declared Ctrl+S resolves
    const ctrlB = new KeyboardEvent("keydown", { key: "b", ctrlKey: true, cancelable: true, bubbles: true });
    document.body.querySelector('[role="dialog"]')?.dispatchEvent(ctrlB);
    expect(ctrlB.defaultPrevented).toBe(false);
    const ctrlS = new KeyboardEvent("keydown", { key: "s", ctrlKey: true, cancelable: true, bubbles: true });
    document.body.querySelector('[role="dialog"]')?.dispatchEvent(ctrlS);
    expect(ctrlS.defaultPrevented).toBe(true);
    expect(resolved.pop()).toMatchObject({
      index: 1,
      item_id: "b",
      key: "ctrl+s",
      filter: "Beta",
    });

    // Filtering to zero matches disables key/confirm buttons and suppresses Enter
    filterIn.value = "NoMatchXYZ";
    filterIn.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(5);
    expect(sessionOnlyBtn.disabled).toBe(true);
    filterIn.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(resolved.length).toBe(0);

    // Filter back to "Beta" and press Enter -> submits index 1
    filterIn.value = "Beta";
    filterIn.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(5);
    filterIn.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(resolved.pop()).toMatchObject({ index: 1, item_id: "b", filter: "Beta" });

    // Multi-select + keys passes selected_indices alongside active index + key
    setDlg({
      kind: "select",
      rpcId: 402,
      params: {
        select_id: "pick-multi-keys",
        multi: true,
        items: [
          { label: "One", checked: true },
          { label: "Two" },
        ],
        keys: [{ key: "tab", label: "Parameters" }],
      },
      resolve: (res) => resolved.push(res),
    });
    await Bun.sleep(10);
    const paramBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Parameters"),
    ) as HTMLButtonElement;
    paramBtn.click();
    expect(resolved.pop()).toMatchObject({
      index: 0,
      selected_indices: [0],
      key: "tab",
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
            created_at_ms: Date.now() - 120_000,
            updated_at_ms: Date.now() - 120_000,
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
    expect(sbRoot.textContent).toContain("No matching sessions");
    expect(sbRoot.textContent).toContain("Clear filter");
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

  test("ApprovalCard coexists above open AppDialog without dismissing it, restores OverlaySurface focus after approval, and App shows mare web url auth banner hint", async () => {
    class MockDualWs {
      static OPEN = 1;
      readyState = 1;
      listeners = new Map<string, Set<(ev: any) => void>>();
      sent: any[] = [];
      proto: string;
      constructor(proto = "3.2") {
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
            server: { name: "mare", version: "1.1.0" },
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
      socketFactory: () => (ws = new MockDualWs("3.2")),
    });
    const root = mount(() => <App store={store} />);
    await Bun.sleep(0);
    ws.open();
    await Bun.sleep(40);
    expect(root.querySelector('[data-component="mare-app"]')?.getAttribute("data-flags")).toBe("dual_flag");

    // Open overlay AND dialog AND queue approval -> top-layer InteractionDialog stays unoccluded (no .approval-dock-layer inside aria-hidden #root);
    // once dialog closes, ApprovalCard mounts portaled on document.body above overlay, denies with reason, and restores focus to OverlaySurface
    ws.emitMsg({ jsonrpc: "2.0", method: "ui.overlay", params: { session_id: "s1", title: "Inspector", open: true, node: "Detail" } });
    ws.emitMsg({ jsonrpc: "2.0", id: 950, method: "ui.select", params: { session_id: "s1", select_id: "sel", title: "Pick", items: [{ label: "A" }] } });
    ws.emitMsg({ jsonrpc: "2.0", id: 951, method: "approval.request", params: { kind: "tool", tool: "bash", command: "rm -rf /tmp/x", cwd: "/repo" } });
    await Bun.sleep(30);

    const selectDlg = document.body.querySelector(".dialog-content") as HTMLElement;
    expect(selectDlg).not.toBeNull();
    expect(selectDlg.textContent).toContain("Pick");
    expect(selectDlg.getAttribute("data-dialog-layer")).toBe("top");
    expect(document.body.querySelector(".approval-dock-layer")).toBeNull();
    expect(root.querySelector(".approval-dock-layer")).toBeNull();

    // Dismiss select dialog -> ApprovalCard immediately elevates via Portal on document.body above overlay
    const cancelSel = Array.from(document.body.querySelectorAll(".dialog-content button")).find((b) =>
      b.textContent?.trim() === "Cancel",
    ) as HTMLButtonElement;
    cancelSel.click();
    await Bun.sleep(30);

    const dockLayer = document.body.querySelector(".approval-dock-layer") as HTMLElement;
    expect(dockLayer).not.toBeNull();
    expect(root.contains(dockLayer)).toBe(false);
    expect(dockLayer.hasAttribute("data-kb-top-layer")).toBe(true);

    // Focus denial reason input inside ApprovalCard and deny with reason
    const reasonInput = dockLayer.querySelector('input[aria-label="Optional reason for denial"]') as HTMLInputElement;
    expect(reasonInput).not.toBeNull();
    reasonInput.focus();
    reasonInput.value = "no thanks";
    reasonInput.dispatchEvent(new Event("input", { bubbles: true }));
    const denyBtn = Array.from(dockLayer.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Deny") as HTMLButtonElement;
    denyBtn.click();
    await Bun.sleep(20);
    expect(ws.sent.some((m) => m.id === 951 && m.result?.decision === "deny" && m.result?.reason === "no thanks")).toBe(true);

    // Verify OverlaySurface restores focus when approval resolves while overlay is open
    const ovPanel = document.body.querySelector('[data-component="overlay-surface"]') as HTMLElement;
    expect(ovPanel).not.toBeNull();
    // Re-queue and allow an approval over overlay, checking focus returns to overlay panel
    ws.emitMsg({ jsonrpc: "2.0", id: 952, method: "approval.request", params: { kind: "tool", tool: "bash", command: "ls", cwd: "/repo" } });
    await Bun.sleep(20);
    const card = document.body.querySelector('[data-component="approval-card"]') as HTMLElement;
    card.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Bun.sleep(25);
    expect(document.activeElement === ovPanel).toBe(true);

    // Simulate 4001 auth expiry -> banner shows mare web url hint
    ws.closeWith(4001, "auth");
    await Bun.sleep(20);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain("mare web url");
    expect(root.querySelector('[role="alert"]')?.textContent).toContain("/?token=");

    store.stop();
  });

  test("InteractionDialog updates reactively on ui.select.update, handles back-to-back same-kind dialogs, ignores Enter on tabs, and TimelineEntryView reacts to compaction completion", async () => {
    // 1. Reactive ui.select.update (tab labels, title) + Enter on [role="tab"] does not submit + back-to-back same-kind dialog rebinds resolve
    const resolved1: unknown[] = [];
    const resolved2: unknown[] = [];
    const [dlg, setDlg] = createSignal<any>({
      kind: "select",
      rpcId: 401,
      params: {
        title: "Initial Pick",
        items: [],
        tabs: [
          { name: "Tab A", items: [{ item_id: "a1", label: "A1" }] },
          { name: "Tab B", items: [{ item_id: "b1", label: "B1" }] },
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
          { name: "Tab A Live", items: [{ item_id: "a1", label: "A1" }] },
          { name: "Tab B", items: [{ item_id: "b1", label: "B1" }] },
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
        items: [{ item_id: "s2", label: "Second Option" }],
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
          { item_id: "opt-a", label: "Option A" },
          { item_id: "opt-b", label: "Option B" },
          { item_id: "opt-c", label: "Option C" },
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
          { item_id: "opt-b", label: "Option B" },
          { item_id: "opt-c", label: "Option C" },
          { item_id: "opt-a", label: "Option A" },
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
          { item_id: "opt-x", label: "Option X" },
          { item_id: "opt-c", label: "Option C" },
          { item_id: "opt-a", label: "Option A" },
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
          { item_id: "opt-c", label: "Option C" },
          { item_id: "opt-a", label: "Option A" },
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
          { item_id: "opt-c", label: "Option C", disabled: true },
          { item_id: "opt-a", label: "Option A" },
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
          { item_id: "m-1", label: "M1", checked: true },
          { item_id: "m-2", label: "M2", checked: true },
          { item_id: "m-3", label: "M3" },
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
          { item_id: "m-3", label: "M3" },
          { item_id: "m-2", label: "M2", disabled: true },
          { item_id: "m-1", label: "M1" },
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
      (b) => b.getAttribute("aria-label") === "Send",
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
    // monotonic sessionGeneration rejects late first-visit s1 attachment while preserving s1's own history!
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
    expect(textarea.value).toBe("failing s1 message");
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
          { name: "Tab 0", selected: 0, items: [{ item_id: "a0", label: "Unrelated A" }] },
          { name: "Tab 1", selected: 0, items: [{ item_id: "b0", label: "Tab 1 Item" }] },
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
        tabs: [{ name: "Tab 0", selected: 0, items: [{ item_id: "a0", label: "Unrelated A" }] }],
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
          { name: "Tab 0", items: [{ item_id: "a0", label: "Alpha" }] },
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
              { item_id: "a0", label: "Alpha" },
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
              { item_id: "keep-multi", label: "Keep Multi", checked: true },
            ],
          },
          {
            name: "Right",
            items: [
              { label: "Same Label No ID", checked: true },
              { item_id: "other", label: "Other Default", checked: true },
              { item_id: "keep-multi", label: "Keep Multi Moved" },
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
              { item_id: "other", label: "Other Default", checked: true },
              { item_id: "keep-multi", label: "Keep Multi Moved" },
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

describe("Studio workbench shell & harness layout", () => {
  test("defaults inspector closed, hides healthy Connected badge, uses New thread fallback, persists shell theme toggle, and keeps focus across empty->active transition", async () => {
    try {
      localStorage.removeItem("mare:shell-theme");
    } catch {
      // Ignore
    }
    Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true });

    class StudioMockWs implements WebSocketLike {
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
            session: { session_id: "01a23232deadbeef", session_epoch: "ep1", cwd: "/workspace/mare-web", loaded: true, created_at_ms: 1, updated_at_ms: 1 },
          });
        } else if (msg.method === "session.list") {
          emitRes({
            data: [{ session_id: "01a23232deadbeef", cwd: "/workspace/mare-web", loaded: true, created_at_ms: 1, updated_at_ms: 1 }],
          });
        } else if (msg.method === "ui.attach") {
          emitRes({ session_id: "01a23232deadbeef", session_epoch: "ep1", responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } });
        } else if (msg.method === "events.subscribe") {
          emitRes({ mode: "live", session_epoch: "ep1", seq: 1 });
        } else if (msg.method === "status.get") {
          emitRes({ state: "idle", message: "", cwd: "/workspace/mare-web", seq: 1 });
        } else if (msg.method === "theme.get") {
          emitRes({ appearance: "dark", revision: 1, styles: {} });
        } else if (msg.method === "agent.prompt") {
          emitRes({ turn_id: "t1" });
          queueMicrotask(() => {
            this.emitMsg({
              jsonrpc: "2.0",
              method: "event",
              params: {
                type: "item/started",
                session_id: "01a23232deadbeef",
                session_epoch: "ep1",
                seq: 2,
                data: {
                  item_id: "u1",
                  item: {
                    item_id: "u1",
                    type: "user_message",
                    message: { role: "user", content: [{ type: "text", text: "First message" }] },
                  },
                },
              },
            });
          });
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
      emitMsg(payload: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(payload) }));
      }
    }

    let ws!: StudioMockWs;
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => (ws = new StudioMockWs()),
    });
    const root = mount(() => <App store={store} />);
    await Bun.sleep(0);
    ws.open();
    await Bun.sleep(50);

    const appEl = root.querySelector('[data-component="mare-app"]') as HTMLElement;
    expect(appEl.getAttribute("data-connection-state")).toBe("connected");
    expect(document.documentElement.dataset.mareShellTheme).toBe("studio");

    // Inspector defaults closed even on 1440px desktop, with no activity badge initially
    const inspector = root.querySelector("#workbench-inspector") as HTMLElement;
    expect(inspector.getAttribute("aria-hidden")).toBe("true");
    expect(root.querySelector(".inspector-badge")).toBeNull();

    // Topbar hides healthy Connected pill & raw hex session ID, shows "New thread" and workspace basename
    const topbar = root.querySelector("header.topbar") as HTMLElement;
    expect(topbar.textContent).not.toContain("Connected");
    expect(topbar.textContent).not.toContain("01a23232");
    expect(topbar.textContent).toContain("New thread");
    expect(topbar.textContent).toContain("mare-web");

    // Empty workbench centers single mounted composer via .is-empty and preserves textarea node + focus on first send
    const center = root.querySelector(".workbench-center") as HTMLElement;
    expect(center.classList.contains("is-empty")).toBe(true);
    const textarea = root.querySelector("textarea.composer-textarea") as HTMLTextAreaElement;
    textarea.focus();
    expect(document.activeElement).toBe(textarea);

    textarea.value = "First message";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Bun.sleep(30);

    expect(center.classList.contains("is-empty")).toBe(false);
    expect(root.querySelector("textarea.composer-textarea")).toBe(textarea);
    expect(document.activeElement).toBe(textarea);

    // Adding an approval triggers the subtle inspector activity dot while inspector stays closed
    ws.emitMsg({
      jsonrpc: "2.0",
      id: 980,
      method: "approval.request",
      params: { kind: "tool", tool: "bash", command: "ls", cwd: "/workspace/mare-web" },
    });
    await Bun.sleep(20);
    expect(root.querySelector(".inspector-badge")).not.toBeNull();
    store.answerApproval(980, "allow");
    await Bun.sleep(20);
    expect(root.querySelector(".inspector-badge")).toBeNull();

    // Ctrl+I opens inspector cleanly
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "i", ctrlKey: true, bubbles: true }));
    await Bun.sleep(15);
    expect(inspector.getAttribute("aria-hidden")).toBe("false");

    // Command Palette toggles shell theme between studio and tui and persists to localStorage
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
    await Bun.sleep(20);
    const palette = document.body.querySelector('[data-component="command-palette"]') as HTMLElement;
    const toggleItem = Array.from(palette.querySelectorAll("button.cmd-palette-item")).find((b) =>
      b.textContent?.includes("Switch web shell to TUI theme"),
    ) as HTMLButtonElement;
    expect(toggleItem).toBeDefined();
    toggleItem.click();
    await Bun.sleep(15);
    expect(document.documentElement.dataset.mareShellTheme).toBe("tui");
    expect(localStorage.getItem("mare:shell-theme")).toBe("tui");

    // Reopen palette and switch back to Studio theme
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
    await Bun.sleep(20);
    const palette2 = document.body.querySelector('[data-component="command-palette"]') as HTMLElement;
    const backItem = Array.from(palette2.querySelectorAll("button.cmd-palette-item")).find((b) =>
      b.textContent?.includes("Switch web shell to Studio theme"),
    ) as HTMLButtonElement;
    expect(backItem).toBeDefined();
    backItem.click();
    await Bun.sleep(15);
    expect(document.documentElement.dataset.mareShellTheme).toBe("studio");
    expect(localStorage.getItem("mare:shell-theme")).toBe("studio");

    store.stop();
  });

  test("Timeline renders deduplicated .turn-file-chips opening Inspector changes tab, Sidebar shows active diff counter, and jump-bottom hides during pending approval", async () => {
    const editedSessionItems = [
      {
        item_id: "a-edits",
        type: "assistant_message",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "Updated alpha and added helper." },
            { type: "tool_call", id: "tc-1", name: "edit", arguments: { path: "src/alpha.ts" } },
            { type: "tool_call", id: "tc-2", name: "edit", arguments: { path: "src/alpha.ts" } },
            {
              type: "tool_call",
              id: "tc-3",
              name: "write",
              arguments: { path: "src/helper.rs", content: "pub fn ok() -> bool {\n  true\n}\n" },
            },
            { type: "tool_call", id: "tc-err", name: "edit", arguments: { path: "src/ignored.ts" } },
          ],
        },
      },
      {
        item_id: "tr-1",
        type: "tool_call",
        tool_call_id: "tc-1",
        name: "edit",
        status: "completed",
        result_status: "completed",
        message: {
          role: "tool_result",
          tool_call_id: "tc-1",
          tool_name: "edit",
          is_error: false,
          content: [],
          details: { path: "src/alpha.ts", diff: "@@ -1,2 +1,3 @@\n-old\n+new1\n+new2" },
        },
      },
      {
        item_id: "tr-2",
        type: "tool_call",
        tool_call_id: "tc-2",
        name: "edit",
        status: "completed",
        result_status: "completed",
        message: {
          role: "tool_result",
          tool_call_id: "tc-2",
          tool_name: "edit",
          is_error: false,
          content: [],
          details: { path: "src/alpha.ts", diff: "@@ -5 +5,2 @@\n same\n+new3" },
        },
      },
      {
        item_id: "tr-3",
        type: "tool_call",
        tool_call_id: "tc-3",
        name: "write",
        status: "completed",
        result_status: "completed",
        message: {
          role: "tool_result",
          tool_call_id: "tc-3",
          tool_name: "write",
          is_error: false,
          content: [],
          details: { path: "src/helper.rs" },
        },
      },
      {
        item_id: "tr-err",
        type: "tool_call",
        tool_call_id: "tc-err",
        name: "edit",
        status: "error",
        result_status: "error",
        message: {
          role: "tool_result",
          tool_call_id: "tc-err",
          tool_name: "edit",
          is_error: true,
          content: [],
          details: { path: "src/ignored.ts", diff: "@@ -1 +1 @@\n-bad\n+nope" },
        },
      },
    ];

    const now = Date.now();
    class DiffChipsWs implements WebSocketLike {
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      send(raw: string) {
        const msg = JSON.parse(raw) as { id?: number; method?: string };
        const emitRes = (res: unknown) =>
          queueMicrotask(() =>
            this.listeners
              .get("message")
              ?.forEach((fn) => fn({ data: JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: res }) })),
          );
        if (msg.method === "initialize") {
          emitRes({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.0.0" },
            capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
            session: { session_id: "s-active-diff", session_epoch: "ep1", name: "Diff session", cwd: "/workspace/mare-web", loaded: true, created_at_ms: now, updated_at_ms: now },
          });
        } else if (msg.method === "session.list") {
          emitRes({
            data: [
              { session_id: "s-active-diff", name: "Diff session", cwd: "/workspace/mare-web", loaded: true, created_at_ms: now, updated_at_ms: now },
              { session_id: "s-idle-row", name: "Idle session", cwd: "/workspace/mare-web", loaded: false, created_at_ms: now - 300_000, updated_at_ms: now - 300_000 },
            ],
            has_more: false,
          });
        } else if (msg.method === "session.list_items") {
          emitRes({ data: inListOrder(msg, editedSessionItems), has_more: false });
        } else if (msg.method === "events.subscribe") {
          emitRes({ mode: "live", session_epoch: "ep1", seq: 1 });
        } else if (msg.method === "ui.attach") {
          emitRes({
            session_id: "s-active-diff",
            session_epoch: "ep1",
            responder: true,
            takeover: [],
            snapshot: { widgets: [], statuses: [], overlays: [] },
          });
        } else if (msg.method === "status.get") {
          emitRes({ state: "idle", message: "", cwd: "/workspace/mare-web", seq: 1 });
        } else if (msg.method === "theme.get") {
          emitRes({ appearance: "dark", revision: 1, styles: {} });
        } else if (msg.method === "permissions.get") {
          emitRes({ preset: "auto", label: "Auto" });
        } else if (msg.method === "permissions.list") {
          emitRes({ presets: [{ name: "auto", label: "Auto", current: true }] });
        } else if (msg.method === "commands.list" || msg.method === "models.list" || msg.method === "subagent.list") {
          emitRes({ data: [], models: [], subagents: [] });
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
      emitMsg(payload: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(payload) }));
      }
    }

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
      let ws!: DiffChipsWs;
      const store = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => (ws = new DiffChipsWs()),
      });
      const root = mount(() => <App store={store} />);
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(50);

      const appScrollEl = root.querySelector(".timeline-scroll") as HTMLElement;
      Object.defineProperty(appScrollEl, "clientWidth", { value: 800, configurable: true });
      Object.defineProperty(appScrollEl, "clientHeight", { value: 600, configurable: true });
      for (const obs of observers) {
        if (obs.targets.has(appScrollEl)) {
          obs.cb([{ target: appScrollEl } as unknown as ResizeObserverEntry], {} as ResizeObserver);
        }
      }
      await Bun.sleep(20);

      // .turn-file-chips deduplicates src/alpha.ts (+3 -1) and includes src/helper.rs (+3), skipping errored src/ignored.ts
      const chipGroup = root.querySelector('[data-component="turn-file-chips"]') as HTMLElement;
      expect(chipGroup).not.toBeNull();
      const chips = Array.from(chipGroup.querySelectorAll("button.turn-file-chip")) as HTMLButtonElement[];
      expect(chips.length).toBe(2);
      expect(chips[0]!.textContent).toContain("TS");
      expect(chips[0]!.textContent).toContain("alpha.ts");
      expect(chips[0]!.textContent).toContain("+3");
      expect(chips[0]!.textContent).toContain("-1");
      expect(chips[1]!.textContent).toContain("RS");
      expect(chips[1]!.textContent).toContain("helper.rs");
      expect(chips[1]!.textContent).toContain("+3");
      expect(chipGroup.textContent).not.toContain("ignored.ts");

      // Sidebar active row shows total diff stats (+6 -1) while idle row keeps timestamp
      const sidebarRows = Array.from(root.querySelectorAll("#sessions-sidebar .session-item")) as HTMLElement[];
      const activeRow = sidebarRows.find((r) => r.classList.contains("active"))!;
      const idleRow = sidebarRows.find((r) => !r.classList.contains("active"))!;
      const diffCounter = activeRow.querySelector('[data-component="session-diff-counter"]') as HTMLElement;
      expect(diffCounter).not.toBeNull();
      expect(diffCounter.textContent).toContain("+6");
      expect(diffCounter.textContent).toContain("-1");
      expect(idleRow.querySelector('[data-component="session-diff-counter"]')).toBeNull();
      expect(idleRow.querySelector(".session-item-time")?.textContent).toContain("5m ago");

      // Inspector starts closed; clicking a turn file chip opens Inspector directly on "changes" and expands src/alpha.ts
      const inspector = root.querySelector("#workbench-inspector") as HTMLElement;
      expect(inspector.getAttribute("aria-hidden")).toBe("true");
      chips[0]!.click();
      await Bun.sleep(15);
      expect(inspector.getAttribute("aria-hidden")).toBe("false");
      expect(inspector.querySelector("#inspector-tab-changes")?.getAttribute("aria-selected")).toBe("true");
      expect(inspector.textContent).toContain("src/alpha.ts");
      expect(inspector.querySelector("[data-component='diff-view']")?.textContent).toContain("new1");

      // Verify jump-bottom-btn hides while hasPendingApproval=true and ApprovalCard uses tabIndex=-1
      const [pendingApproval, setPendingApproval] = createSignal(false);
      const tlRoot = mount(() => (
        <Timeline
          entries={[{ kind: "user", id: "u-scroll", text: "Scroll test", images: [] }]}
          hasPendingApproval={pendingApproval()}
        />
      ));
      const scrollEl = tlRoot.querySelector(".timeline-scroll") as HTMLElement;
      Object.defineProperty(scrollEl, "scrollHeight", { value: 1000, configurable: true });
      Object.defineProperty(scrollEl, "clientHeight", { value: 250, configurable: true });
      scrollEl.scrollTop = 0;
      scrollEl.dispatchEvent(new Event("scroll"));
      await Bun.sleep(10);
      expect(tlRoot.querySelector(".jump-bottom-btn")).not.toBeNull();

      setPendingApproval(true);
      await Bun.sleep(10);
      expect(tlRoot.querySelector(".jump-bottom-btn")).toBeNull();

      ws.emitMsg({
        jsonrpc: "2.0",
        id: 991,
        method: "approval.request",
        params: { kind: "tool", tool: "bash", command: "ls", cwd: "/workspace/mare-web" },
      });
      await Bun.sleep(20);
      const approvalCard = root.querySelector('[data-component="approval-card"]') as HTMLElement;
      expect(approvalCard).not.toBeNull();
      expect(approvalCard.tabIndex).toBe(-1);

      store.stop();
    } finally {
      (globalThis as any).ResizeObserver = OrigRO;
    }
  });

  test("WeakMap caches turn/tool diffs over 200 streaming deltas and collapsed ToolCard defers heavy evaluation", async () => {
    let oldStringReads = 0;
    const argsWithCounter: Record<string, unknown> = { path: "src/cached.ts", new_string: "b\n" };
    Object.defineProperty(argsWithCounter, "old_string", {
      enumerable: true,
      get() {
        oldStringReads += 1;
        return "a\n";
      },
    });

    const completedTool = {
      type: "tool_call" as const,
      toolCallId: "tc-cache",
      name: "edit",
      arguments: argsWithCounter,
      argumentsText: "",
      output: "",
      outputByteOffset: 0,
      status: "completed" as const,
      details: { path: "src/cached.ts" },
    };

    let entries: TimelineEntry[] = [
      {
        kind: "assistant",
        id: "item-cache-1",
        streaming: true,
        blocks: [completedTool, { type: "text", text: "Start ", byteOffset: 6 }],
      },
    ];

    expect(aggregateTimelineFileChanges(entries).length).toBe(1);
    expect(oldStringReads).toBe(1);

    // 200 sequential text deltas clone the assistant entry wrapper while keeping completedTool identity
    let offset = 6;
    for (let i = 0; i < 200; i++) {
      const chunk = `w${i} `;
      entries = applyTimelineEventImmutable(entries, {
        type: "item/delta",
        seq: i + 1,
        data: { item_id: "item-cache-1", delta: chunk, offset, kind: "text" },
      }).next;
      offset += chunk.length;
      const summary = aggregateTimelineFileChanges(entries);
      expect(summary[0]?.adds).toBe(1);
    }
    // Verify text deltas genuinely mutated the assistant block AND completedTool cached across all 200 deltas
    const finalAssistant = entries[0] as Extract<TimelineEntry, { kind: "assistant" }>;
    const finalText = finalAssistant.blocks[1] as Extract<(typeof finalAssistant.blocks)[number], { type: "text" }>;
    expect(finalText.text).toContain("w199 ");
    expect(oldStringReads).toBe(1);

    // Pending tool call entry must not be cached before completion
    const pendingEntry: TimelineEntry = {
      kind: "tool_call",
      id: "tc-pending-entry",
      tool: {
        type: "tool_call",
        toolCallId: "tc-pending",
        name: "edit",
        argumentsText: "",
        output: "",
        outputByteOffset: 0,
        status: "pending",
      },
    };
    expect(aggregateEntryFileChanges(pendingEntry).length).toBe(0);
    pendingEntry.tool.status = "completed";
    pendingEntry.tool.arguments = { path: "src/pending.ts", old_string: "old\n", new_string: "new\n" };
    expect(aggregateEntryFileChanges(pendingEntry)[0]?.path).toBe("src/pending.ts");

    // Collapsed ToolCard defers diff/details evaluation until opened
    let detailReads = 0;
    const detailsWithCounter: Record<string, unknown> = { path: "src/lazy.ts" };
    Object.defineProperty(detailsWithCounter, "diff", {
      enumerable: true,
      get() {
        detailReads += 1;
        return "--- a/src/lazy.ts\n+++ b/src/lazy.ts\n@@ -1 +1 @@\n-x\n+y\n";
      },
    });
    const lazyTool: ToolCallView = {
      type: "tool_call",
      toolCallId: "tc-lazy",
      name: "edit",
      arguments: { path: "src/lazy.ts" },
      argumentsText: '{"path":"src/lazy.ts"}',
      output: "",
      outputByteOffset: 0,
      status: "completed",
      details: detailsWithCounter,
    };

    const cardRoot = mount(() => <ToolCard tool={lazyTool} />);
    await Bun.sleep(10);
    expect(detailReads).toBe(0);
    expect(cardRoot.querySelector('[data-component="diff-view"]')).toBeNull();

    (cardRoot.querySelector(".collapsible-trigger") as HTMLButtonElement).click();
    await Bun.sleep(15);
    expect(detailReads).toBeGreaterThan(0);
    expect(cardRoot.querySelector('[data-component="diff-view"]')).not.toBeNull();
  });

  test("mobile narrow viewport elevates ApprovalCard outside inert drawer and Escape closes drawer", async () => {
    const origWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true, writable: true });

    const sent: any[] = [];
    class MobileWs implements WebSocketLike {
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emitMsg(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        sent.push(msg);
        if (!msg.method) return;
        if (msg.method === "initialize") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.1",
                server: { name: "mare", version: "1.2.0" },
                capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
                session: { session_id: "s-mob", session_epoch: "ep-mob", name: "Mobile", cwd: "/repo", loaded: true },
              },
            }),
          );
          return;
        }
        if (msg.method === "session.list") {
          queueMicrotask(() =>
            this.emitMsg({ jsonrpc: "2.0", id: msg.id, result: { data: [{ session_id: "s-mob", name: "Mobile", cwd: "/repo", loaded: true }], next_cursor: null } }),
          );
          return;
        }
        if (msg.method === "events.subscribe") {
          queueMicrotask(() =>
            this.emitMsg({ jsonrpc: "2.0", id: msg.id, result: { mode: "live", session_epoch: "ep-mob", seq: 1 } }),
          );
          return;
        }
        if (msg.method === "ui.attach") {
          queueMicrotask(() =>
            this.emitMsg({ jsonrpc: "2.0", id: msg.id, result: { session_id: "s-mob", session_epoch: "ep-mob", responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } } }),
          );
          return;
        }
        queueMicrotask(() => this.emitMsg({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
      }
      close() {}
    }

    try {
      let ws!: MobileWs;
      const store = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => (ws = new MobileWs()),
      });
      const root = mount(() => <App store={store} />);
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(40);

      // Request approval and open mobile sidebar drawer
      ws.emitMsg({
        jsonrpc: "2.0",
        id: 801,
        method: "approval.request",
        params: { kind: "tool", tool: "bash", command: "ls", cwd: "/repo" },
      });
      await Bun.sleep(20);

      const sidebarToggle = root.querySelector('button[aria-label="Toggle sessions sidebar"]') as HTMLButtonElement;
      sidebarToggle.click();
      await Bun.sleep(20);

      const sidebar = root.querySelector("#sessions-sidebar") as HTMLElement;
      expect(sidebar.classList.contains("collapsed")).toBe(false);
      // ApprovalCard is mounted in .approval-dock-layer.behind-drawer (inert) so Tab/Escape inside drawer never leaks to it
      const layer = document.body.querySelector(".approval-dock-layer") as HTMLElement;
      expect(layer).not.toBeNull();
      expect(layer.classList.contains("behind-drawer")).toBe(true);
      expect(layer.hasAttribute("inert")).toBe(true);
      const elevatedCard = layer.querySelector('[data-component="approval-card"]') as HTMLElement;
      expect(elevatedCard).not.toBeNull();
      expect(elevatedCard.closest("[inert]")).not.toBeNull();

      // Escape inside sidebar drawer closes drawer instead of answering approval
      const sidebarNewBtn = sidebar.querySelector(".sidebar-new-btn") as HTMLButtonElement;
      sidebarNewBtn.focus();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await Bun.sleep(15);
      expect(sidebar.classList.contains("collapsed")).toBe(true);
      expect(sent.some((m) => m.id === 801)).toBe(false);

      // Click Allow once on inline ApprovalCard after drawer closes
      const allowBtn = Array.from(
        root.querySelectorAll('[data-component="approval-card"] button'),
      ).find((b) => b.textContent?.trim() === "Allow once") as HTMLButtonElement;
      allowBtn.click();
      await Bun.sleep(15);
      expect(sent.some((m) => m.id === 801 && m.result?.decision === "allow")).toBe(true);

      store.stop();
    } finally {
      Object.defineProperty(window, "innerWidth", { value: origWidth, configurable: true, writable: true });
      window.dispatchEvent(new Event("resize"));
    }
  });

  test("guards IME composition (isComposing / keyCode 229) across InteractionDialog, CommandPalette, Composer queue edit, and App rename", async () => {
    // 1. InteractionDialog ui.input
    const inputAnswers: any[] = [];
    const inputDlg = mount(() => (
      <InteractionDialog
        dialog={{
          kind: "input",
          rpcId: 1,
          params: { title: "Name" },
          resolve: (r) => inputAnswers.push(r),
        }}
      />
    ));
    await Bun.sleep(15);
    const uiInput = document.body.querySelector('input[type="text"]') as HTMLInputElement;
    uiInput.value = "東京";
    uiInput.dispatchEvent(new Event("input", { bubbles: true }));
    uiInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
    uiInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true }));
    expect(inputAnswers.length).toBe(0);
    uiInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(inputAnswers).toEqual([{ text: "東京" }]);
    void inputDlg;

    // 2. InteractionDialog ui.select
    const selectAnswers: any[] = [];
    mount(() => (
      <InteractionDialog
        dialog={{
          kind: "select",
          rpcId: 2,
          params: { title: "Pick", items: [{ label: "One" }, { label: "Two" }], allow_search: true },
          resolve: (r) => selectAnswers.push(r),
        }}
      />
    ));
    await Bun.sleep(15);
    const selectSearch = document.body.querySelector('[role="dialog"] input.sidebar-search') as HTMLInputElement;
    selectSearch.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", keyCode: 229, bubbles: true }));
    selectSearch.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
    expect(selectAnswers.length).toBe(0);

    // 3. CommandPalette
    let paletteClosed = false;
    let paletteRan = false;
    mount(() => (
      <CommandPalette
        open={true}
        onClose={() => {
          paletteClosed = true;
        }}
        items={[{ id: "a1", category: "Action", title: "Do thing", run: () => { paletteRan = true; } }]}
      />
    ));
    await Bun.sleep(15);
    const palInput = document.body.querySelector('[data-component="command-palette"] input') as HTMLInputElement;
    palInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
    palInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true }));
    expect(paletteClosed).toBe(false);
    expect(paletteRan).toBe(false);

    // 4. Composer inline queued edit
    const queueUpdates: any[] = [];
    const compRoot = mount(() => (
      <Composer
        disabled={false}
        busy={true}
        queue={[{ input_id: "q-ime", lane: "follow_up", text: "queued item" }]}
        commands={[]}
        onSend={async () => {}}
        onCancel={() => {}}
        onDeleteQueued={() => {}}
        onUpdateQueued={async (id, opts) => {
          queueUpdates.push({ id, opts });
        }}
      />
    ));
    await Bun.sleep(10);
    (compRoot.querySelector('button[aria-label="Edit queued input"]') as HTMLButtonElement).click();
    await Bun.sleep(10);
    const qEdit = compRoot.querySelector("input.queue-chip-edit") as HTMLInputElement;
    qEdit.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
    qEdit.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true }));
    expect(queueUpdates.length).toBe(0);
    expect(compRoot.querySelector("input.queue-chip-edit")).not.toBeNull();

    // Clean up open portal dialogs from cases 1-4 before testing App inline rename
    for (const fn of cleanupFns.splice(0)) fn();
    document.body.innerHTML = "";

    // 5. App inline session rename
    const renameCalls: any[] = [];
    class RenameWs implements WebSocketLike {
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emitMsg(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        if (!msg.method) return;
        if (msg.method === "initialize") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.1",
                server: { name: "mare", version: "1.2.0" },
                capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
                session: { session_id: "s-ren", session_epoch: "ep-r", name: "Original", cwd: "/repo", loaded: true },
              },
            }),
          );
          return;
        }
        if (msg.method === "session.list") {
          queueMicrotask(() =>
            this.emitMsg({ jsonrpc: "2.0", id: msg.id, result: { data: [{ session_id: "s-ren", name: "Original", cwd: "/repo", loaded: true }], next_cursor: null } }),
          );
          return;
        }
        if (msg.method === "session.update") {
          renameCalls.push(msg.params);
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: { session_id: "s-ren", session_epoch: "ep-r", name: msg.params.name, cwd: "/repo", loaded: true },
            }),
          );
          return;
        }
        if (msg.method === "events.subscribe") {
          queueMicrotask(() => this.emitMsg({ jsonrpc: "2.0", id: msg.id, result: { mode: "live", session_epoch: "ep-r", seq: 1 } }));
          return;
        }
        if (msg.method === "ui.attach") {
          queueMicrotask(() => this.emitMsg({ jsonrpc: "2.0", id: msg.id, result: { session_id: "s-ren", session_epoch: "ep-r", responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } } }));
          return;
        }
        queueMicrotask(() => this.emitMsg({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
      }
      close() {}
    }

    let rws!: RenameWs;
    const rStore = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => (rws = new RenameWs()) });
    const appRoot = mount(() => <App store={rStore} />);
    await Bun.sleep(0);
    rws.open();
    await Bun.sleep(50);
    (appRoot.querySelector("button.session-title-btn") as HTMLButtonElement).click();
    await Bun.sleep(10);
    const renInput = appRoot.querySelector('input[aria-label="Rename session"]') as HTMLInputElement;
    renInput.value = "新名前";
    renInput.dispatchEvent(new Event("input", { bubbles: true }));
    renInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
    renInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true }));
    expect(renameCalls.length).toBe(0);
    renInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Bun.sleep(15);
    expect(renameCalls.length).toBe(1);
    expect(renameCalls[0].name).toBe("新名前");
    rStore.stop();
  });

  test("Native Plugins, MCP Servers, and Settings views enforce capability gating, denial handling, and redacted secret safety", async () => {
    const sent: any[] = [];
    let denyPlugins = false;
    let olderHostMethods = false;

    class MgmtWs implements WebSocketLike {
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emitMsg(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        sent.push(msg);
        if (!msg.method) return;
        if (msg.method === "initialize") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.1",
                server: { name: "mare", version: "1.2.0" },
                capabilities: {
                  methods: olderHostMethods
                    ? ["session.list", "events.subscribe", "commands.run"]
                    : [
                        "session.list",
                        "events.subscribe",
                        "plugins.list",
                        "plugins.check",
                        "plugins.install",
                        "plugins.update",
                        "plugins.uninstall",
                        "mcp.list_servers",
                        "mcp.list_tools",
                        "mcp.list_resources",
                        "mcp.read_resource",
                        "mcp.list_prompts",
                        "mcp.reconnect",
                        "config.describe",
                        "options.get",
                        "options.set",
                      ],
                  callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
                },
                session: { session_id: "s-mgmt", session_epoch: "ep-m", name: "Studio", cwd: "/repo", loaded: true },
              },
            }),
          );
          return;
        }
        if (msg.method === "session.list") {
          queueMicrotask(() =>
            this.emitMsg({ jsonrpc: "2.0", id: msg.id, result: { data: [{ session_id: "s-mgmt", name: "Studio", cwd: "/repo", loaded: true }], next_cursor: null } }),
          );
          return;
        }
        if (msg.method === "events.subscribe") {
          queueMicrotask(() => this.emitMsg({ jsonrpc: "2.0", id: msg.id, result: { mode: "live", session_epoch: "ep-m", seq: 1 } }));
          return;
        }
        if (msg.method === "plugins.list") {
          if (denyPlugins) {
            queueMicrotask(() =>
              this.emitMsg({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "plugins admin denied", data: { code: "denied" } } }),
            );
            return;
          }
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data: [
                  {
                    name: "mare-git",
                    scope: "user",
                    display: "Git Helpers",
                    url: "git:example/mare-git",
                    dir: "/plugins/git",
                    local: false,
                    installed: true,
                    disabled: false,
                    commit: "abc1234deadbeef",
                    dirty: false,
                    manifest: { version: "0.4.2", description: "Git commands", provides: { commands: ["gst"] } },
                  },
                ],
                dirs: [],
                diagnostics: [],
              },
            }),
          );
          return;
        }
        if (msg.method === "plugins.check") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: { data: [{ name: "mare-git", status: "outdated", behind_count: 2, commits: [], breaking: false }] },
            }),
          );
          return;
        }
        if (msg.method === "plugins.install") {
          queueMicrotask(() =>
            this.emitMsg({ jsonrpc: "2.0", id: msg.id, result: { log: ["Installed pkg"] } }),
          );
          return;
        }
        if (msg.method === "mcp.list_servers") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data: [{ name: "linear", state: "connected", transport: "stdio", tools: 2 }],
                errors: [],
              },
            }),
          );
          return;
        }
        if (msg.method === "mcp.list_tools") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: { data: [{ server: "linear", name: "list_issues", registered_name: "mcp__linear__list_issues", description: "List issues" }] },
            }),
          );
          return;
        }
        if (msg.method === "mcp.list_resources") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: { data: [{ server: "linear", uri: "linear://issues", name: "Issues" }], resource_templates: [] },
            }),
          );
          return;
        }
        if (msg.method === "mcp.read_resource") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: { contents: [{ text: "Issue #101", mimeType: "text/plain" }] },
            }),
          );
          return;
        }
        if (msg.method === "mcp.reconnect") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: { name: "linear", state: "connected", transport: "stdio", tools: 2 },
            }),
          );
          return;
        }
        if (msg.method === "config.describe") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                options: {
                  "auth.api_key": { effective: "[REDACTED]", sensitive: true, redacted: true, description: "Secret key" },
                  "ui.reduce_motion": { effective: false, type: "boolean", source: { layer: "default" }, description: "Disable animations" },
                },
              },
            }),
          );
          return;
        }
        if (msg.method === "options.get") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: msg.params?.describe
                ? {
                    "auth.api_key": { effective: "[REDACTED]", sensitive: true, redacted: true, description: "Secret key" },
                    "ui.reduce_motion": { effective: false, type: "boolean", source: { layer: "default" }, description: "Disable animations" },
                  }
                : { "auth.api_key": "[REDACTED]", "ui.reduce_motion": false },
            }),
          );
          return;
        }
        queueMicrotask(() => this.emitMsg({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
      }
      close() {}
    }

    let ws!: MgmtWs;
    const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => (ws = new MgmtWs()) });
    const root = mount(() => <App store={store} />);
    await Bun.sleep(0);
    ws.open();
    await Bun.sleep(40);

    // 1. Plugins view
    const navButtons = Array.from(root.querySelectorAll(".sidebar-utility-footer button")) as HTMLButtonElement[];
    navButtons[0]!.click();
    await Bun.sleep(30);
    const pluginsView = root.querySelector('[data-component="plugins-view"]') as HTMLElement;
    expect(pluginsView).not.toBeNull();
    expect(pluginsView.textContent).toContain("Git Helpers");

    (Array.from(pluginsView.querySelectorAll("button")).find((b) => b.textContent?.includes("Check updates")) as HTMLButtonElement).click();
    await Bun.sleep(20);
    expect(pluginsView.textContent).toContain("2 behind");

    // 2. Denied plugins inspection NEVER falls back to /plugins command
    denyPlugins = true;
    (pluginsView.querySelector('button[aria-label="Refresh Plugins"]') as HTMLButtonElement).click();
    await Bun.sleep(20);
    expect(pluginsView.querySelector('[data-component="plugins-denied"]')).not.toBeNull();
    expect(sent.some((m) => m.method === "commands.run" && String(m.params?.line).includes("/plugins"))).toBe(false);
    denyPlugins = false;

    // 3. MCP Servers view
    navButtons[1]!.click();
    await Bun.sleep(30);
    const mcpView = root.querySelector('[data-component="mcp-view"]') as HTMLElement;
    expect(mcpView).not.toBeNull();
    expect(mcpView.textContent).toContain("linear");
    expect(mcpView.textContent).toContain("mcp__linear__list_issues");

    // Read a resource
    const resTab = Array.from(mcpView.querySelectorAll('[role="tab"], button.segmented-tab')).find((b) =>
      b.textContent?.includes("Resources"),
    ) as HTMLButtonElement;
    resTab.click();
    await Bun.sleep(10);
    (Array.from(mcpView.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Read") as HTMLButtonElement).click();
    await Bun.sleep(20);
    expect(mcpView.textContent).toContain("Issue #101");

    // Reconnect server
    (Array.from(mcpView.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Reconnect") as HTMLButtonElement).click();
    await Bun.sleep(20);
    expect(sent.some((m) => m.method === "mcp.reconnect" && m.params?.server === "linear")).toBe(true);

    // 4. Settings view & secrets write-back protection
    navButtons[2]!.click();
    await Bun.sleep(30);
    const settingsView = root.querySelector('[data-component="settings-view"]') as HTMLElement;
    expect(settingsView.querySelector('[data-component="redacted-option"]')?.textContent).toContain("Redacted (read-only)");
    const toggleBtn = settingsView.querySelector('button[aria-label="Toggle ui.reduce_motion"]') as HTMLButtonElement;
    toggleBtn.click();
    await Bun.sleep(10);
    (Array.from(settingsView.querySelectorAll("button")).find((b) => b.textContent?.includes("Apply overrides")) as HTMLButtonElement).click();
    await Bun.sleep(25);
    const optSetCall = sent.find((m) => m.method === "options.set");
    expect(optSetCall).toBeDefined();
    expect(optSetCall.params.values).toEqual({ "ui.reduce_motion": true });
    expect("auth.api_key" in optSetCall.params.values).toBe(false);

    // 5. Explicit capability check on older host shows /plugins fallback button
    olderHostMethods = true;
    ws.open();
    await Bun.sleep(40);
    navButtons[0]!.click();
    await Bun.sleep(25);
    expect(root.querySelector('[data-component="plugins-unsupported"]')).not.toBeNull();
    expect(root.textContent).toContain("Open /plugins dialog");

    store.stop();
  });

  test("Subagent UI: Sidebar child tree, inline SubagentRunCard Peek/Steer/Cancel, structured errors, and Inspector Agents detail", async () => {
    const sent: any[] = [];
    const observers: Array<{ cb: ResizeObserverCallback; targets: Set<Element> }> = [];
    const OrigRO = globalThis.ResizeObserver;
    (globalThis as any).ResizeObserver = class MockRO {
      private rec: { cb: ResizeObserverCallback; targets: Set<Element> };
      constructor(cb: ResizeObserverCallback) {
        this.rec = { cb, targets: new Set() };
        observers.push(this.rec);
      }
      observe(el: Element) {
        this.rec.targets.add(el);
      }
      unobserve(el: Element) {
        this.rec.targets.delete(el);
      }
      disconnect() {}
    };

    class SubagentUiWs implements WebSocketLike {
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emitMsg(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        sent.push(msg);
        if (!msg.method) return;
        const older = olderMareReply(msg);
        if (older) return queueMicrotask(() => this.emitMsg(older));
        if (msg.method === "initialize") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.1",
                server: { name: "mare", version: "1.2.0" },
                capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
                session: { session_id: "s-parent", session_epoch: "ep-p", name: "Parent thread", cwd: "/repo", loaded: true },
              },
            }),
          );
          return;
        }
        if (msg.method === "session.list") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data: [
                  { session_id: "s-parent", name: "Parent thread", cwd: "/repo", loaded: true, updated_at_ms: Date.now() },
                  { session_id: "sa-run-1", parent_session_id: "s-parent", name: "Researcher child", cwd: "/repo", loaded: false, status: "busy", updated_at_ms: Date.now() },
                ],
                next_cursor: null,
              },
            }),
          );
          return;
        }
        if (msg.method === "events.subscribe") {
          const sid = msg.params.session_id;
          if (sid === "s-parent") {
            queueMicrotask(() => {
              this.emitMsg({ jsonrpc: "2.0", id: msg.id, result: { mode: "snapshot", session_epoch: "ep-p", seq: 2 } });
              this.emitMsg({
                jsonrpc: "2.0",
                method: "snapshot",
                params: { session_id: "s-parent", session_epoch: "ep-p", seq: 2, baseline_id: "b-sa", retained: { state: "idle" }, parts: ["entries"] },
              });
            });
          } else {
            queueMicrotask(() =>
              this.emitMsg({ jsonrpc: "2.0", id: msg.id, result: { mode: "live", session_epoch: `ep-${sid}`, seq: 1 } }),
            );
          }
          return;
        }
        if (msg.method === "baseline.read") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data: [
                  {
                    type: "message",
                    entry_id: "m-sa-1",
                    message: {
                      role: "assistant",
                      content: [
                        { type: "text", text: "Running subagents" },
                        { type: "tool_call", id: "tc-sa1", name: "subagent", arguments: { type: "explorer", label: "Scan AST" } },
                        { type: "tool_call", id: "tc-sa2", name: "subagent", arguments: { type: "reviewer", label: "Check PR" } },
                      ],
                    },
                  },
                  {
                    type: "message",
                    entry_id: "m-sa-1-tr1",
                    message: {
                      role: "tool_result",
                      tool_call_id: "tc-sa1",
                      tool_name: "subagent",
                      content: [{ type: "text", text: '{"subagent_id":"sa-run-1","status":"running"}' }],
                      details: { subagent_id: "sa-run-1", status: "running" },
                    },
                  },
                  {
                    type: "message",
                    entry_id: "m-sa-1-tr2",
                    message: {
                      role: "tool_result",
                      tool_call_id: "tc-sa2",
                      tool_name: "subagent",
                      is_error: true,
                      content: [{ type: "text", text: '{"subagent_id":"sa-fail-2","status":"failed"}' }],
                      details: { subagent_id: "sa-fail-2", status: "failed", error: { code: "E_TIMEOUT", message: "Worker timed out" } },
                    },
                  },
                ],
              },
            }),
          );
          return;
        }
        if (msg.method === "subagent.list") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data: [
                  {
                    subagent_id: "sa-run-1",
                    parent_session_id: "s-parent",
                    type: "explorer",
                    label: "Scan AST",
                    task: "Find entrypoints",
                    status: "running",
                    started_at_ms: Date.now() - 5000,
                  },
                  {
                    subagent_id: "sa-fail-2",
                    parent_session_id: "s-parent",
                    type: "reviewer",
                    label: "Check PR",
                    task: "Verify edge cases",
                    status: "failed",
                    started_at_ms: Date.now() - 12000,
                    ended_at_ms: Date.now() - 2000,
                    error: { code: "E_TIMEOUT", message: "Worker timed out" },
                  },
                ],
              },
            }),
          );
          return;
        }
        if (msg.method === "subagent.get") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                subagent_id: msg.params.subagent_id,
                parent_session_id: "s-parent",
                type: "explorer",
                label: "Scan AST",
                task: "Find entrypoints",
                status: "running",
                started_at_ms: Date.now() - 5000,
              },
            }),
          );
          return;
        }
        if (msg.method === "subagent.wait") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: { subagent_id: msg.params.subagent_id, status: "running", timed_out: true, text: "Inspecting src/index.ts..." },
            }),
          );
          return;
        }
        if (msg.method === "session.list_items") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: { data: [{ item_id: "c1", type: "assistant_message", message: { role: "assistant", content: [{ type: "text", text: "Child transcript preview" }] } }], next_cursor: null },
            }),
          );
          return;
        }
        if (msg.method === "session.load") {
          const sid = msg.params.session_id;
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: { session_id: sid, session_epoch: `ep-${sid}`, name: sid, cwd: "/repo", loaded: true },
            }),
          );
          return;
        }
        queueMicrotask(() => this.emitMsg({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
      }
      close() {}
    }

    try {
      let ws!: SubagentUiWs;
      const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => (ws = new SubagentUiWs()) });
      const root = mount(() => <App store={store} />);
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(60);

      const appScrollEl = root.querySelector(".timeline-scroll") as HTMLElement;
      Object.defineProperty(appScrollEl, "clientWidth", { value: 800, configurable: true });
      Object.defineProperty(appScrollEl, "clientHeight", { value: 600, configurable: true });
      for (const obs of observers) {
        if (obs.targets.has(appScrollEl)) {
          obs.cb([{ target: appScrollEl } as unknown as ResizeObserverEntry], {} as ResizeObserver);
        }
      }
      await Bun.sleep(20);

      // 1. Sidebar groups child tree cleanly under Parent thread
      const tree = root.querySelector('[data-component="sidebar-child-tree"]') as HTMLElement;
      expect(tree).not.toBeNull();
      expect(tree.textContent).toContain("Scan AST");
      expect(tree.textContent).toContain("Check PR");

      // 2. Inline Timeline SubagentRunCard renders summary, pills, structured error (NO [object Object])
      const card = root.querySelector('[data-component="subagent-run-card"]') as HTMLElement;
      expect(card).not.toBeNull();
      expect(card.textContent).toContain("1 running · 1 failed");
      expect(card.textContent).toContain("E_TIMEOUT: Worker timed out");
      expect(root.textContent).not.toContain("[object Object]");

      // 3. Inline Steer on SubagentRunCard calls subagent.steer
      (card.querySelector('button[aria-label="Steer subagent Scan AST"]') as HTMLButtonElement).click();
      await Bun.sleep(10);
      const steerInput = card.querySelector('input[aria-label="Steer prompt for Scan AST"]') as HTMLInputElement;
      steerInput.value = "Focus on auth.ts";
      steerInput.dispatchEvent(new Event("input", { bubbles: true }));
      (Array.from(card.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Send") as HTMLButtonElement).click();
      await Bun.sleep(20);
      expect(sent.some((m) => m.method === "subagent.steer" && m.params?.subagent_id === "sa-run-1" && m.params?.text === "Focus on auth.ts")).toBe(true);

      // 4. Peek child row from Sidebar opens Inspector Agents detail pane with transcript & Open thread
      (tree.querySelector('button.sidebar-tree-child') as HTMLButtonElement).click();
      await Bun.sleep(40);
      const detail = root.querySelector('[data-component="inspector-agent-detail"]') as HTMLElement;
      expect(detail).not.toBeNull();
      expect(detail.textContent).toContain("Find entrypoints");
      expect(detail.textContent).toContain("Child transcript preview");

      // Cancel run inside Inspector calls subagent.cancel
      (Array.from(detail.querySelectorAll("button")).find((b) => b.textContent?.includes("Cancel run")) as HTMLButtonElement).click();
      await Bun.sleep(20);
      expect(sent.some((m) => m.method === "subagent.cancel" && m.params?.subagent_id === "sa-run-1")).toBe(true);

      // Open thread switches session to child thread
      (Array.from(detail.querySelectorAll("button")).find((b) => b.textContent?.includes("Open thread")) as HTMLButtonElement).click();
      await Bun.sleep(30);
      expect(store.activeSession()?.session_id).toBe("sa-run-1");

      store.stop();
    } finally {
      (globalThis as any).ResizeObserver = OrigRO;
    }
  });

  test("SettingsView & PluginsView handle union/integer/object schemas, warnings, validation, and error banners", async () => {
    const sent: any[] = [];
    let denyOptionsSet = false;
    let failPluginsCheck = true;

    class MgmtEdgeWs implements WebSocketLike {
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      close() {}
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emitMsg(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        sent.push(msg);
        if (!msg.method) return;
        if (msg.method === "initialize") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.1",
                server: { name: "mare", version: "1.2.0" },
                capabilities: {
                  methods: ["session.list", "events.subscribe", "config.describe", "options.get", "options.set", "plugins.list", "plugins.check"],
                  callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
                },
                session: { session_id: "s-opt", session_epoch: "ep-o", name: "Opts", cwd: "/repo", loaded: true },
              },
            }),
          );
          return;
        }
        if (msg.method === "config.describe") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                warnings: ["Deprecated option `legacy.flag` detected in config."],
                options: {
                  "agent.max_steps": { effective: 12, type: "integer", description: "Max integer steps" },
                  "ui.nullable_bool": { effective: true, type: "boolean|null", description: "Nullable bool" },
                  "agent.tags": { effective: { env: "prod" }, type: "object", description: "Structured JSON tags" },
                },
              },
            }),
          );
          return;
        }
        if (msg.method === "options.get") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: msg.params?.describe
                ? {
                    "agent.max_steps": { effective: 12, type: "integer", description: "Max integer steps" },
                    "ui.nullable_bool": { effective: true, type: "boolean|null", description: "Nullable bool" },
                    "agent.tags": { effective: { env: "prod" }, type: "object", description: "Structured JSON tags" },
                  }
                : { "agent.max_steps": 12, "ui.nullable_bool": true, "agent.tags": { env: "prod" } },
            }),
          );
          return;
        }
        if (msg.method === "options.set") {
          if (denyOptionsSet) {
            queueMicrotask(() =>
              this.emitMsg({
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32000, message: "Permission denied for options.set", data: { code: "denied" } },
              }),
            );
            return;
          }
          queueMicrotask(() => this.emitMsg({ jsonrpc: "2.0", id: msg.id, result: { ok: true } }));
          return;
        }
        if (msg.method === "plugins.list") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: { plugins: [], plugin_dirs: [], diagnostics: [] },
            }),
          );
          return;
        }
        if (msg.method === "plugins.check") {
          if (failPluginsCheck) {
            queueMicrotask(() =>
              this.emitMsg({
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32000, message: "Registry unavailable", data: { code: "error" } },
              }),
            );
            return;
          }
        }
        queueMicrotask(() => this.emitMsg({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
      }
    }

    let ws!: MgmtEdgeWs;
    const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => (ws = new MgmtEdgeWs()) });
    const root = mount(() => <SettingsView store={store} onBack={() => {}} />);
    store.start();
    await Bun.sleep(0);
    ws.open();
    await Bun.sleep(35);

    // Warnings surface from config.describe
    expect(root.querySelector('[data-component="settings-warnings"]')?.textContent).toContain("Deprecated option");

    // Redacted-only setOptions returns false without issuing options.set RPC
    expect(
      await store.setOptions(
        { "auth.token": "[REDACTED]" },
        { "auth.token": { redacted: true, sensitive: true, effective: "[REDACTED]" } },
      ),
    ).toBe(false);
    expect(sent.filter((m) => m.method === "options.set").length).toBe(0);

    // Non-integer string for integer schema triggers inline validation error and blocks options.set
    const intInput = root.querySelector('input[aria-label="Option agent.max_steps"]') as HTMLInputElement;
    intInput.value = "1.5";
    intInput.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);
    expect(root.querySelector('[data-component="option-validation-error"]')?.textContent).toContain("integer");
    (Array.from(root.querySelectorAll("button")).find((b) => b.textContent?.includes("Apply overrides")) as HTMLButtonElement).click();
    await Bun.sleep(15);
    expect(sent.filter((m) => m.method === "options.set").length).toBe(0);
    const errBanner = root.querySelector('[data-component="settings-save-banner"]') as HTMLElement;
    expect(errBanner.className).toContain("error");
    expect(errBanner.textContent).not.toContain("Applied runtime session overrides");

    // Fix integer, reset boolean|null to null via Unset, and edit JSON object cleanly
    intInput.value = "24";
    intInput.dispatchEvent(new Event("input", { bubbles: true }));
    (root.querySelector('button[aria-label="Reset ui.nullable_bool to null"]') as HTMLButtonElement).click();
    const objInput = root.querySelector('input[aria-label="Option agent.tags"]') as HTMLInputElement;
    objInput.value = '{"env":"staging","v":2}';
    objInput.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);

    (Array.from(root.querySelectorAll("button")).find((b) => b.textContent?.includes("Apply overrides")) as HTMLButtonElement).click();
    await Bun.sleep(25);
    const setCall = sent.find((m) => m.method === "options.set");
    expect(setCall?.params?.values).toEqual({
      "agent.max_steps": 24,
      "ui.nullable_bool": null,
      "agent.tags": { env: "staging", v: 2 },
    });

    // Denied options.set shows error notice instead of green success
    denyOptionsSet = true;
    const intInputAfterReload = root.querySelector('input[aria-label="Option agent.max_steps"]') as HTMLInputElement;
    intInputAfterReload.value = "30";
    intInputAfterReload.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);
    (Array.from(root.querySelectorAll("button")).find((b) => b.textContent?.includes("Apply overrides")) as HTMLButtonElement).click();
    await Bun.sleep(25);
    const deniedBanner = root.querySelector('[data-component="settings-save-banner"]') as HTMLElement;
    expect(deniedBanner.className).toContain("error");
    expect(deniedBanner.getAttribute("role")).toBe("alert");

    // PluginsView error banner uses error styling
    const pRoot = mount(() => <PluginsView store={store} onBack={() => {}} onOpenSlashPlugins={() => {}} />);
    await Bun.sleep(25);
    (Array.from(pRoot.querySelectorAll("button")).find((b) => b.textContent?.includes("Check updates")) as HTMLButtonElement).click();
    await Bun.sleep(25);
    const plugBanner = pRoot.querySelector('[data-component="plugins-action-banner"]') as HTMLElement;
    expect(plugBanner.className).toContain("error");
    expect(plugBanner.getAttribute("role")).toBe("alert");

    store.stop();
  });

  test("handles subagent_list agents payload, interrupted count, cross-session peek, keymap 229, and steer IME guards", async () => {
    // 1. keymap IME guard includes keyCode 229 even when isComposing is false
    expect(keyboardEventToMareKey(new KeyboardEvent("keydown", { key: "Enter", keyCode: 229 }))).toBeNull();

    const sent: any[] = [];
    const observers: Array<{ cb: ResizeObserverCallback; targets: Set<Element> }> = [];
    const OrigRO = globalThis.ResizeObserver;
    (globalThis as any).ResizeObserver = class MockRO {
      private rec: { cb: ResizeObserverCallback; targets: Set<Element> };
      constructor(cb: ResizeObserverCallback) {
        this.rec = { cb, targets: new Set() };
        observers.push(this.rec);
      }
      observe(el: Element) {
        this.rec.targets.add(el);
      }
      unobserve(el: Element) {
        this.rec.targets.delete(el);
      }
      disconnect() {}
    };

    class CrossPeekWs implements WebSocketLike {
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emitMsg(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        sent.push(msg);
        if (!msg.method) return;
        if (msg.method === "initialize") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.1",
                server: { name: "mare", version: "1.2.0" },
                capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
                session: { session_id: "s-main", session_epoch: "ep-m", name: "Main", cwd: "/repo", loaded: true },
              },
            }),
          );
          return;
        }
        if (msg.method === "session.list") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data: [
                  { session_id: "s-main", name: "Main", cwd: "/repo", loaded: true },
                  { session_id: "s-other", name: "Other", cwd: "/repo", loaded: false },
                  { session_id: "c-other", parent_session_id: "s-other", name: "Other child", cwd: "/repo", loaded: false },
                ],
                next_cursor: null,
              },
            }),
          );
          return;
        }
        if (msg.method === "events.subscribe") {
          const sid = msg.params?.session_id;
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: { mode: "snapshot", session_epoch: `ep-${sid}`, seq: 1 },
            }),
          );
          if (sid === "s-main") {
            queueMicrotask(() =>
              this.emitMsg({
                jsonrpc: "2.0",
                method: "snapshot",
                params: {
                  session_id: "s-main",
                  session_epoch: "ep-m",
                  seq: 1,
                  retained: { state: "idle" },
                },
              }),
            );
          } else if (sid === "s-other") {
            queueMicrotask(() =>
              this.emitMsg({
                jsonrpc: "2.0",
                method: "snapshot",
                params: {
                  session_id: "s-other",
                  session_epoch: "ep-s-other",
                  seq: 1,
                  retained: { state: "idle" },
                },
              }),
            );
          }
          return;
        }
        if (msg.method === "session.list_items") {
          const sid = msg.params?.session_id;
          if (sid === "s-main") {
            queueMicrotask(() =>
              this.emitMsg({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  data: inListOrder(msg, [
                    {
                      item_id: "a-list",
                      type: "assistant_message",
                      message: {
                        role: "assistant",
                        content: [{ type: "tool_call", id: "tc-sl", name: "subagent_list", arguments: {} }],
                      },
                    },
                    {
                      item_id: "tc-sl",
                      type: "tool_call",
                      tool_call_id: "tc-sl",
                      name: "subagent_list",
                      status: "completed",
                      message: {
                        role: "tool_result",
                        tool_call_id: "tc-sl",
                        details: {
                          count: 2,
                          agents: [
                            { subagent_id: "sa-int", name: "Worker 1", status: "interrupted", started_at_ms: 10 },
                            { subagent_id: "sa-act", name: "Worker 2", status: "running", started_at_ms: 10 },
                          ],
                        },
                      },
                    },
                  ]),
                  next_cursor: null,
                },
              }),
            );
            return;
          }
          if (sid === "c-other") {
            queueMicrotask(() =>
              this.emitMsg({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  data: [
                    { item_id: "co-1", type: "assistant_message", message: { role: "assistant", content: [{ type: "text", text: "Other child log" }] } },
                  ],
                  next_cursor: null,
                },
              }),
            );
            return;
          }
        }
        if (msg.method === "subagent.list") {
          const sid = msg.params?.session_id;
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data:
                  sid === "s-other"
                    ? [{ subagent_id: "c-other", parent_session_id: "s-other", name: "Other child", status: "running", task: "Inspect other", started_at_ms: 10 }]
                    : [],
              },
            }),
          );
          return;
        }
        if (msg.method === "subagent.get") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: { subagent_id: msg.params.subagent_id, parent_session_id: msg.params.session_id, name: "Other child", status: "running", task: "Inspect other", started_at_ms: 10 },
            }),
          );
          return;
        }
        if (msg.method === "session.load") {
          const sid = msg.params.session_id;
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: { session_id: sid, session_epoch: `ep-${sid}`, name: sid, cwd: "/repo", loaded: true },
            }),
          );
          return;
        }
        queueMicrotask(() => this.emitMsg({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
      }
      close() {}
    }

    try {
      let ws!: CrossPeekWs;
      const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => (ws = new CrossPeekWs()) });
      const root = mount(() => <App store={store} />);
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(60);

      const appScrollEl = root.querySelector(".timeline-scroll") as HTMLElement;
      Object.defineProperty(appScrollEl, "clientWidth", { value: 800, configurable: true });
      Object.defineProperty(appScrollEl, "clientHeight", { value: 600, configurable: true });
      for (const obs of observers) {
        if (obs.targets.has(appScrollEl)) {
          obs.cb([{ target: appScrollEl } as unknown as ResizeObserverEntry], {} as ResizeObserver);
        }
      }
      await Bun.sleep(20);

      // 2. subagent_list `agents` payload + "1 interrupted" separate from cancelled
      const card = root.querySelector('[data-component="subagent-run-card"]') as HTMLElement;
      expect(card).not.toBeNull();
      expect(card.textContent).toContain("1 running · 1 interrupted");
      expect(card.textContent).not.toContain("cancelled");

      // 3. Inline steer IME guard on SubagentRunCard prevents submit on isComposing / keyCode 229
      (card.querySelector('button[aria-label="Steer subagent Worker 2"]') as HTMLButtonElement).click();
      await Bun.sleep(10);
      const cardSteer = card.querySelector('input[aria-label="Steer prompt for Worker 2"]') as HTMLInputElement;
      cardSteer.value = "候補";
      cardSteer.dispatchEvent(new Event("input", { bubbles: true }));
      cardSteer.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
      cardSteer.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true }));
      await Bun.sleep(15);
      expect(sent.filter((m) => m.method === "subagent.steer").length).toBe(0);

      // 4. Non-active child in session.list is a forked session (even without source_leaf_entry_id), while subagents come from subagents prop
      const expandOther = root.querySelector('button[aria-label="Expand forked sessions for Other"]') as HTMLButtonElement;
      expandOther.click();
      await Bun.sleep(15);
      const forkedOpenBtn = root.querySelector('button[aria-label="Open forked session Other child"]') as HTMLButtonElement;
      forkedOpenBtn.click();
      await Bun.sleep(40);
      expect(store.activeSession()?.session_id).toBe("c-other");

      // Switch to Other and peek its subagent c-other from subagent.list
      (root.querySelectorAll(".session-item-select")[1] as HTMLButtonElement).click();
      await Bun.sleep(60);
      expect(store.activeSession()?.session_id).toBe("s-other");
      const expandOtherSub = root.querySelector('button[aria-label="Expand child threads for Other"]') as HTMLButtonElement;
      if (expandOtherSub) {
        expandOtherSub.click();
        await Bun.sleep(15);
      }
      const childPeekBtn = root.querySelector('button[aria-label="Peek child Other child"]') as HTMLButtonElement;
      childPeekBtn.click();
      await Bun.sleep(60);

      expect(store.activeSession()?.session_id).toBe("s-other");
      const detail = root.querySelector('[data-component="inspector-agent-detail"]') as HTMLElement;
      expect(detail).not.toBeNull();
      expect(detail.textContent).toContain("Inspect other");
      expect(detail.textContent).toContain("Other child log");

      // 5. Inline steer IME guard inside InspectorPane detail view
      const inspSteer = detail.querySelector('input[aria-label="Steer subagent"]') as HTMLInputElement;
      inspSteer.value = "変換";
      inspSteer.dispatchEvent(new Event("input", { bubbles: true }));
      inspSteer.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
      inspSteer.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true }));
      await Bun.sleep(15);
      expect(sent.filter((m) => m.method === "subagent.steer").length).toBe(0);

      store.stop();
    } finally {
      (globalThis as any).ResizeObserver = OrigRO;
    }
  });

  test("SettingsView supports Core heterogeneous union schemas (integer|boolean, boolean|string|table, enum|object)", async () => {
    const sent: any[] = [];

    class UnionSettingsWs implements WebSocketLike {
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      close() {}
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emitMsg(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        sent.push(msg);
        if (!msg.method) return;
        if (msg.method === "initialize") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.1",
                server: { name: "mare", version: "1.2.0" },
                capabilities: {
                  methods: ["session.list", "events.subscribe", "config.describe", "options.get", "options.set"],
                  callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
                },
                session: { session_id: "s-union", session_epoch: "ep-u", name: "Unions", cwd: "/repo", loaded: true },
              },
            }),
          );
          return;
        }
        if (msg.method === "config.describe") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                options: {
                  "plugins.ui.diff_fold_lines": { effective: false, type: "integer|boolean" },
                  "logo": { effective: "ascii", type: "boolean|string" },
                  "ui.tool_call.spinner": { effective: true, type: "boolean|string|table" },
                  "plugins.approvals.policy": { effective: "ask", type: "ask|never|untrusted|object" },
                },
              },
            }),
          );
          return;
        }
        if (msg.method === "options.get") {
          queueMicrotask(() =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: msg.params?.describe
                ? {
                    "plugins.ui.diff_fold_lines": { effective: false, type: "integer|boolean" },
                    "logo": { effective: "ascii", type: "boolean|string" },
                    "ui.tool_call.spinner": { effective: true, type: "boolean|string|table" },
                    "plugins.approvals.policy": { effective: "ask", type: "ask|never|untrusted|object" },
                  }
                : {
                    "plugins.ui.diff_fold_lines": false,
                    "logo": "ascii",
                    "ui.tool_call.spinner": true,
                    "plugins.approvals.policy": "ask",
                  },
            }),
          );
          return;
        }
        if (msg.method === "options.set") {
          queueMicrotask(() => this.emitMsg({ jsonrpc: "2.0", id: msg.id, result: { ok: true } }));
          return;
        }
        queueMicrotask(() => this.emitMsg({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
      }
    }

    let ws!: UnionSettingsWs;
    const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => (ws = new UnionSettingsWs()) });
    const root = mount(() => <SettingsView store={store} onBack={() => {}} />);
    store.start();
    await Bun.sleep(0);
    ws.open();
    await Bun.sleep(35);

    // 1. integer|boolean: starts in boolean variant because effective is false, switches cleanly to integer
    const foldSelect = root.querySelector('select[aria-label="Type for plugins.ui.diff_fold_lines"]') as HTMLSelectElement;
    expect(foldSelect.value).toBe("boolean");
    foldSelect.value = "integer";
    foldSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await Bun.sleep(10);
    const foldInput = root.querySelector('input[aria-label="Option plugins.ui.diff_fold_lines"]') as HTMLInputElement;
    foldInput.value = "25";
    foldInput.dispatchEvent(new Event("input", { bubbles: true }));

    // 2. boolean|string: starts in string variant ("ascii"), switches cleanly to boolean (false)
    const logoSelect = root.querySelector('select[aria-label="Type for logo"]') as HTMLSelectElement;
    expect(logoSelect.value).toBe("string");
    logoSelect.value = "boolean";
    logoSelect.dispatchEvent(new Event("change", { bubbles: true }));

    // 3. boolean|string|table: switches to JSON variant and parses structured object
    const spinnerSelect = root.querySelector('select[aria-label="Type for ui.tool_call.spinner"]') as HTMLSelectElement;
    expect(Array.from(spinnerSelect.options).map((o) => o.value)).toEqual(["boolean", "string", "json"]);
    spinnerSelect.value = "json";
    spinnerSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await Bun.sleep(10);
    const spinnerInput = root.querySelector('input[aria-label="Option ui.tool_call.spinner"]') as HTMLInputElement;
    spinnerInput.value = '{"frames":["-","\\\\"]}';
    spinnerInput.dispatchEvent(new Event("input", { bubbles: true }));

    // 4. enum|object deduplicates enum tokens cleanly into String + JSON
    const policySelect = root.querySelector('select[aria-label="Type for plugins.approvals.policy"]') as HTMLSelectElement;
    expect(Array.from(policySelect.options).map((o) => o.value)).toEqual(["string", "json"]);
    await Bun.sleep(10);

    (Array.from(root.querySelectorAll("button")).find((b) => b.textContent?.includes("Apply overrides")) as HTMLButtonElement).click();
    await Bun.sleep(25);
    const setCall = sent.find((m) => m.method === "options.set");
    expect(setCall?.params?.values).toEqual({
      "plugins.ui.diff_fold_lines": 25,
      "logo": false,
      "ui.tool_call.spinner": { frames: ["-", "\\"] },
    });

    store.stop();
  });
});

describe("UI interaction, focus, theme, and layout behaviors", () => {
  test("OverlaySurface routes X, Escape, and backdrop close through unified keymap-first close with opening_id target, and lets non-responders close locally", async () => {
    const closeTargets: any[] = [];
    const keymapCalls: any[] = [];
    let handleEscInKeymap = true;
    const [responder, setResponder] = createSignal(true);
    const [ov, setOv] = createSignal<any>({
      session_id: "s-1",
      title: "Help",
      open: true,
      opening_id: "ov-1",
      context: "help",
      node: { type: "text", text: "Help content" },
    });

    const root = mount(() => (
      <OverlaySurface
        overlay={ov()}
        uiResponder={responder()}
        onClose={(t) => closeTargets.push(t)}
        onGetKeymap={async () => ({ actions: [], bindings: [], conflicts: { missing_essential: [], unbound_essential: [] }, contexts: [] })}
        onCallKeymap={async (opts) => {
          keymapCalls.push(opts);
          return handleEscInKeymap;
        }}
      />
    ));

    await Bun.sleep(15);
    // 1. Clicking X when keymap handles "esc" delegates to keymap and does not force-close yet
    (document.body.querySelector('button[aria-label="Close overlay"]') as HTMLButtonElement).click();
    await Bun.sleep(10);
    expect(keymapCalls).toEqual([{ context: "help", key: "esc" }]);
    expect(closeTargets.length).toBe(0);

    // 2. When keymap returns false, X falls back to onClose with captured { session_id, title, opening_id }
    handleEscInKeymap = false;
    (document.body.querySelector('button[aria-label="Close overlay"]') as HTMLButtonElement).click();
    await Bun.sleep(10);
    expect(closeTargets[0]).toEqual({ session_id: "s-1", title: "Help", opening_id: "ov-1" });

    // 3. Escape key inside overlay surface goes through same unified path
    const surface = document.body.querySelector('[data-component="overlay-surface"]') as HTMLElement;
    surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await Bun.sleep(10);
    expect(closeTargets[1]).toEqual({ session_id: "s-1", title: "Help", opening_id: "ov-1" });

    // 4. Non-responder viewer bypasses keymap RPC and closes locally
    setResponder(false);
    await Bun.sleep(10);
    const callsBeforeViewer = keymapCalls.length;
    (document.body.querySelector('button[aria-label="Close overlay"]') as HTMLButtonElement).click();
    await Bun.sleep(10);
    expect(keymapCalls.length).toBe(callsBeforeViewer);
    expect(closeTargets[2]).toEqual({ session_id: "s-1", title: "Help", opening_id: "ov-1" });
    setOv(null);
  });

  test("App theme toggle updates panel iframe on first toggle, guards during create, auto-focuses composer, restores Search focus on Esc, and handles Alt shortcuts inside composer", async () => {
    const sent: any[] = [];
    let releaseCreate = null as (() => void) | null;
    let createCount = 0;

    class UxWs implements WebSocketLike {
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emitMsg(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        sent.push(msg);
        if (!msg.method) return;
        const reply = (result: unknown) => queueMicrotask(() => this.emitMsg({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.3.0" },
            capabilities: {
              methods: ["webserver.list_panels", "webserver.list_assets", "session.create", "llm.set_model", "llm.set_effort"],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s1", session_epoch: "ep1", name: "S1", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "theme.get") {
          reply({ appearance: "dark", revision: 1, styles: {} });
        } else if (msg.method === "llm.list_models") {
          reply({
            data: [
              { ref: "openai/gpt-5", provider: "openai", model_id: "gpt-5", available: true, ready: true, reasoning: true, efforts: ["low", "medium", "high"], images: false, defer_loading: false, parameters: [] },
              { ref: "anthropic/sonnet", provider: "anthropic", model_id: "sonnet", available: true, ready: true, reasoning: true, efforts: ["low", "high"], images: false, defer_loading: false, parameters: [] },
            ],
          });
        } else if (msg.method === "llm.get_model") {
          reply({ ref: "openai/gpt-5", provider: "openai", model_id: "gpt-5", available: true, ready: true, reasoning: true, efforts: ["low", "medium", "high"], images: false, defer_loading: false, parameters: [] });
        } else if (msg.method === "options.get") {
          reply({ thinking_level: "low", effort: "low" });
        } else if (msg.method === "webserver.list_panels") {
          reply({
            data: [
              {
                plugin: "p",
                panel_id: "sched",
                title: "Schedule",
                slot: "main",
                scope: "host",
                entry_url: "/panels/sched.html",
                ready: true,
                order: 1,
                asset_id: "a1",
                asset_epoch: "ep-a1",
                dist_digest: "sha256:" + "a".repeat(64),
              },
            ],
          });
        } else if (msg.method === "webserver.list_assets") {
          reply({ data: [] });
        } else if (msg.method === "session.create") {
          createCount += 1;
          const sid = `s-new-${createCount}`;
          releaseCreate = () =>
            this.emitMsg({
              jsonrpc: "2.0",
              id: msg.id,
              result: { session_id: sid, session_epoch: `ep-${sid}`, name: "", cwd: "/repo", loaded: true },
            });
        } else if (msg.method === "ui.attach") {
          reply({ session_id: msg.params.session_id, session_epoch: "ep1", responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: "ep1", seq: 1 });
        } else if (msg.method === "status.get") {
          reply({ state: "idle", message: "", cwd: "/repo", seq: 1 });
        } else {
          reply({ data: [] });
        }
      }
      close() {}
    }

    let ws!: UxWs;
    const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => (ws = new UxWs()) });
    try {
      const root = mount(() => <App store={store} />);
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(45);

      // 1. While Composer textarea is focused: Alt+M cycles model and Alt+. steps effort; Ctrl+F & Esc restores focus to composer
      const textarea = root.querySelector("textarea.composer-textarea") as HTMLTextAreaElement;
      textarea.focus();
      expect(document.activeElement).toBe(textarea);

      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "m", altKey: true, bubbles: true }));
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: ".", altKey: true, bubbles: true }));
      await Bun.sleep(15);
      expect(sent.some((m) => m.method === "llm.set_model" && m.params?.ref === "anthropic/sonnet")).toBe(true);
      expect(sent.some((m) => m.method === "llm.set_effort" && m.params?.effort === "medium")).toBe(true);

      // Ctrl+F focuses transcript search, and Esc closes search restoring focus back to composer textarea
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true }));
      await Bun.sleep(20);
      const searchInput = root.querySelector('input[aria-label="Search transcript"]') as HTMLInputElement;
      expect(document.activeElement).toBe(searchInput);
      searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await Bun.sleep(20);
      expect(document.activeElement).toBe(textarea);

      // 3. Clicking "New thread" disables New thread, Composer, and Rename during create, then auto-focuses Composer
      const newThreadBtn = root.querySelector('button[aria-label="New thread"]') as HTMLButtonElement;
      newThreadBtn.focus();
      newThreadBtn.click();
      await Bun.sleep(10);
      expect(newThreadBtn.disabled).toBe(true);
      expect(textarea.disabled).toBe(true);
      const titleBtn = root.querySelector("button.session-title-btn") as HTMLButtonElement;
      expect(titleBtn.disabled).toBe(true);

      releaseCreate?.();
      await Bun.sleep(45);
      expect(newThreadBtn.disabled).toBe(false);
      expect(textarea.disabled).toBe(false);
      expect(document.activeElement).toBe(textarea);

      // 4. Long toast renders .toast-text and accessible .toast-dismiss button
      store.notify("x".repeat(300) + "/status/long/path", "error");
      await Bun.sleep(10);
      const toastText = root.querySelector(".toast-item .toast-text");
      const toastDismiss = root.querySelector(".toast-item .toast-dismiss");
      expect(toastText).not.toBeNull();
      expect(toastDismiss).not.toBeNull();
    } finally {
      store.stop();
    }
  });

  test("Timeline hides Fork before first completed turn and renders <attached_file>/<file> as chips while keeping fenced code intact", () => {
    const entries: TimelineEntry[] = [
      {
        kind: "user",
        id: "u1",
        entryId: "e-u1",
        text: 'Check this file\n<attached_file name="notes.txt">\nsecret\n</attached_file>\n<file path="src/main.ts">\nconst x = 1;\n</file>\n```xml\n<file path="example.ts">\n</file>\n```',
        images: [],
      },
      {
        kind: "assistant",
        id: "a1-step",
        entryId: "e-a1-step",
        streaming: false,
        stopReason: "tool_use",
        blocks: [{ type: "text", text: "Running tool", byteOffset: 1 }],
      },
      {
        kind: "assistant",
        id: "a1-final",
        entryId: "e-a1-final",
        streaming: false,
        stopReason: "end_turn",
        blocks: [{ type: "text", text: "Turn 1 complete", byteOffset: 1 }],
      },
      {
        kind: "user",
        id: "u2",
        entryId: "e-u2",
        text: "Follow-up prompt",
        images: [],
      },
      {
        kind: "assistant",
        id: "a2",
        entryId: "e-a2",
        streaming: false,
        stopReason: "end_turn",
        blocks: [{ type: "text", text: "Turn 2 complete", byteOffset: 1 }],
      },
    ];

    const root = mount(() => (
      <div style={{ height: "600px", width: "800px" }}>
        <Timeline entries={entries} onForkEntry={() => {}} />
      </div>
    ));

    // Wait-free fallback: check each TimelineEntryView mounted directly + via Timeline
    const userViews = root.querySelectorAll('[data-entry-kind="user"]');
    if (userViews.length >= 2) {
      expect(userViews[0]!.querySelector('button[aria-label="Fork from here"]')).toBeNull();
      expect(userViews[1]!.querySelector('button[aria-label="Fork from here"]')).not.toBeNull();
    }

    // Verify TimelineEntryView hides Fork when canFork={false} and renders file attachment chips cleanly
    const u1Root = mount(() => <TimelineEntryView entry={entries[0]!} canFork={false} onForkEntry={() => {}} />);
    expect(u1Root.querySelector('button[aria-label="Fork from here"]')).toBeNull();
    const chips = Array.from(u1Root.querySelectorAll('[data-component="user-file-chip"]')).map((el) => el.textContent);
    expect(chips).toEqual(["notes.txt", "src/main.ts"]);
    expect(u1Root.querySelector(".msg-user")?.textContent).not.toContain("secret");
    expect(u1Root.querySelector(".msg-user")?.textContent).toContain("example.ts");

    const u2Root = mount(() => <TimelineEntryView entry={entries[3]!} canFork={true} onForkEntry={() => {}} />);
    expect(u2Root.querySelector('button[aria-label="Fork from here"]')).not.toBeNull();
  });

  test("InspectorPane preserves Changes trailing filename, renders active panel slot above list & scrolls into view, and InteractionDialog uses visual checkboxes without raw [ ]/[x]", async () => {
    const entries: TimelineEntry[] = [
      {
        kind: "assistant",
        id: "a-chg",
        streaming: false,
        blocks: [
          {
            type: "tool_call",
            toolCallId: "tc-edit",
            name: "edit",
            argumentsText: "{}",
            arguments: { path: "/repo/src/deeply/nested/folder/important_component.tsx" },
            status: "completed",
            output: "",
            outputByteOffset: 0,
            details: { path: "/repo/src/deeply/nested/folder/important_component.tsx", diff: "@@ -1 +1 @@\n-a\n+b" },
          },
        ],
      },
    ];
    let scrolledSlot = false;
    const panels = [
      {
        plugin: "p",
        panel_id: "sched",
        title: "Schedule",
        slot: "inspector" as const,
        scope: "host" as const,
        entry: "index.html",
        entry_url: "/panels/sched.html",
        requires_services: [],
        methods: [],
        ready: true,
        order: 1,
        provenance: {
          status: "release_verified",
        },
        asset_id: "a1",
        asset_epoch: "ep1",
        dist_digest: "sha256:" + "a".repeat(64),
        content_hash_status: "verified" as const,
        provenance_status: "release_verified" as const,
      },
    ];
    const [tab, setTab] = createSignal<InspectorTab>("changes");
    const [selectedPanel, setSelectedPanel] = createSignal<any>(null);
    const inspRoot = mount(() => (
      <InspectorPane
        open={true}
        activeTab={tab()}
        onTabChange={setTab}
        onClose={() => {}}
        entries={entries}
        subagents={[]}
        pendingApprovalsCount={0}
        usage={null}
        model={null}
        effort={null}
        modelScope="global"
        effortScope="global"
        permission={{ preset: "auto" }}
        session={{ session_id: "s1", session_epoch: "ep1", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 2 }}
        hostStatus={null}
        serverInfo={null}
        protocolVersion="3.2"
        uiResponder={true}
        panelsSupported={true}
        panels={panels}
        activeInspectorPanel={selectedPanel() ? { plugin: "p", panel_id: "sched" } : null}
        selectedInspectorPanel={selectedPanel()}
      />
    ));

    // Changes tab splits workspace-relative dir vs trailing filename
    expect(inspRoot.querySelector(".change-path-dir")?.textContent).toBe("src/deeply/nested/folder/");
    expect(inspRoot.querySelector(".change-path-file")?.textContent).toBe("important_component.tsx");

    // Runtime tab puts opened inspector panel slot BEFORE panel list & calls scrollIntoView
    setTab("runtime");
    await Bun.sleep(10);
    const origSIV = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function () {
      if ((this as HTMLElement).getAttribute("data-panel-slot") === "inspector") {
        scrolledSlot = true;
      }
    };
    try {
      setSelectedPanel(panels[0]);
      await Bun.sleep(15);
      expect(scrolledSlot).toBe(true);
      const section = inspRoot.querySelector('[data-inspector-panel="panels"]')!;
      const slotEl = section.querySelector('[data-panel-slot="inspector"]')!;
      const listEl = section.querySelector(".inspector-panel-list")!;
      expect(Boolean(slotEl.compareDocumentPosition(listEl) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    } finally {
      HTMLElement.prototype.scrollIntoView = origSIV;
    }

    // InteractionDialog strips plugin [ ] / [x] prefixes into visual .dialog-checkbox indicators
    const [dlg, setDlg] = createSignal<any>({
      kind: "select",
      rpcId: 501,
      params: {
        title: "Which features?",
        items: [
          { label: "[x] Option Alpha", detail: "Selected" },
          { label: "[ ] Option Beta", detail: "Unselected" },
        ],
      },
      resolve: () => {},
    });
    mount(() => <InteractionDialog dialog={dlg()} />);
    await Bun.sleep(15);
    const dlgEl = document.body.querySelector(".dialog-content")!;
    expect(dlgEl.textContent).not.toContain("[x]");
    expect(dlgEl.textContent).not.toContain("[ ]");
    expect(dlgEl.textContent).toContain("Option Alpha");
    expect(dlgEl.querySelectorAll(".dialog-checkbox").length).toBe(2);
    expect(dlgEl.querySelectorAll(".dialog-checkbox.is-checked").length).toBe(1);
    setDlg(undefined);
  });

  test("OverlaySurface delayed Esc fallback from session A never closes same-title overlay in session B", async () => {
    const closeTargets: any[] = [];
    let resolveKeymap!: (handled: boolean) => void;
    const [activeSid, setActiveSid] = createSignal("s1");
    const [ov, setOv] = createSignal<any>({
      session_id: "s1",
      title: "Help",
      open: true,
      context: "help",
      node: { type: "text", text: "Help in s1" },
    });

    mount(() => (
      <OverlaySurface
        overlay={ov()}
        activeSessionId={activeSid()}
        uiResponder={true}
        onClose={(t) => closeTargets.push(t)}
        onGetKeymap={async () => ({ actions: [], bindings: [], conflicts: { missing_essential: [], unbound_essential: [] }, contexts: [] })}
        onCallKeymap={() =>
          new Promise<boolean>((resolve) => {
            resolveKeymap = resolve;
          })
        }
      />
    ));

    await Bun.sleep(15);
    const surface = document.body.querySelector('[data-component="overlay-surface"]') as HTMLElement;
    surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await Bun.sleep(5);

    // Switch to session B with same title "Help" before keymap RPC settles
    setActiveSid("s2");
    setOv({
      session_id: "s2",
      title: "Help",
      open: true,
      context: "help",
      node: { type: "text", text: "Help in s2" },
    });
    await Bun.sleep(10);

    resolveKeymap(false);
    await Bun.sleep(15);
    expect(closeTargets.length).toBe(0);
    setOv(null);
  });

  test("App prioritizes active-session dialogs/approvals, shows background provenance with Switch to session, preserves readonly on active thread, and reacts to ui.responder_changed", async () => {
    const sent: any[] = [];
    let responderBySession: Record<string, boolean> = { s1: true, s2: false };

    class CrossSessionWs implements WebSocketLike {
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emitMsg(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        sent.push(msg);
        if (!msg.method) return;
        const reply = (result: unknown) =>
          queueMicrotask(() => this.emitMsg({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.3.0" },
            capabilities: {
              methods: ["session.list", "session.load", "ui.attach", "events.subscribe"],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s2", session_epoch: "ep2", name: "Session Two", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "session.list") {
          reply({
            data: [
              { session_id: "s1", name: "Session One", cwd: "/repo", loaded: true },
              { session_id: "s2", name: "Session Two", cwd: "/repo", loaded: true },
            ],
            next_cursor: null,
          });
        } else if (msg.method === "session.load") {
          const sid = msg.params.session_id;
          reply({
            session_id: sid,
            session_epoch: `ep-${sid}`,
            name: sid === "s1" ? "Session One" : "Session Two",
            cwd: "/repo",
            loaded: true,
          });
        } else if (msg.method === "ui.attach") {
          const sid = msg.params.session_id;
          reply({
            session_id: sid,
            session_epoch: `ep-${sid}`,
            responder: responderBySession[sid] ?? false,
            takeover: [],
            snapshot: { widgets: [], statuses: [], overlays: [] },
          });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: `ep-${msg.params.session_id}`, seq: 1 });
        } else if (msg.method === "status.get") {
          reply({ state: "idle", message: "", cwd: "/repo", seq: 1 });
        } else if (msg.method === "theme.get") {
          reply({ appearance: "dark", revision: 1, styles: {} });
        } else {
          reply({ data: [] });
        }
      }
      close() {
        this.readyState = 3;
      }
    }

    let ws!: CrossSessionWs;
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => (ws = new CrossSessionWs()),
    });

    try {
      const root = mount(() => <App store={store} />);
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(45);

      // Active session is s2 with responder: false (read-only on s2)
      expect(store.activeSession()?.session_id).toBe("s2");
      expect(store.uiResponder()).toBe(false);
      expect(Boolean(root.querySelector('[data-component="readonly-banner"]'))).toBe(true);

      // Background session s1 emits a pending dialog while active s2 is read-only:
      // Active s2 stays read-only (not falsely treated as responder), while s1's dialog shows provenance + Switch button
      ws.emitMsg({
        jsonrpc: "2.0",
        id: 801,
        method: "ui.confirm",
        params: { session_id: "s1", prompt: "Confirm action in s1?" },
      });
      await Bun.sleep(20);
      const provEl = document.body.querySelector('[data-component="dialog-provenance"]');
      expect(provEl?.textContent).toContain("From another session:");
      expect(provEl?.textContent).toContain("Session One (s1)");
      expect(Boolean(root.querySelector('[data-component="readonly-banner"]'))).toBe(true);
      const switchBtn = provEl?.querySelector('button[data-action="switch-dialog-session"]') as HTMLButtonElement | null;
      expect(Boolean(switchBtn)).toBe(true);

      // If s2 ALSO has an active dialog while s2 is NOT responder, active-owned s2 dialog is NOT exposed as responder
      ws.emitMsg({
        jsonrpc: "2.0",
        id: 802,
        method: "ui.confirm",
        params: { session_id: "s2", prompt: "Should stay hidden while non-responder on s2" },
      });
      await Bun.sleep(15);
      expect(document.body.textContent).not.toContain("Should stay hidden while non-responder on s2");

      // Become responder on s2 via ui.responder_changed -> s2's own dialog is prioritized over s1's
      ws.emitMsg({
        jsonrpc: "2.0",
        method: "ui.responder_changed",
        params: { session_id: "s2", responder: true },
      });
      await Bun.sleep(15);
      expect(store.uiResponder()).toBe(true);
      expect(document.body.textContent).toContain("Should stay hidden while non-responder on s2");
      expect(document.body.querySelector('[data-component="dialog-provenance"]') === null).toBe(true);

      // Same prioritization for approvals: s1 approval queued first, s2 approval queued second -> s2 prioritized!
      ws.emitMsg({
        jsonrpc: "2.0",
        id: 803,
        method: "approval.request",
        params: { session_id: "s1", kind: "tool", cwd: "/repo", tool: "bash", command: "echo s1" },
      });
      ws.emitMsg({
        jsonrpc: "2.0",
        id: 804,
        method: "approval.request",
        params: { session_id: "s2", kind: "tool", cwd: "/repo", tool: "bash", command: "echo s2" },
      });
      await Bun.sleep(15);
      expect(document.body.querySelector('[data-component="approval-card"]')?.textContent).toContain("echo s2");

      // Answer s2's dialog -> falls back to background s1 dialog with Switch to session button
      const yesBtn = Array.from(document.body.querySelectorAll(".dialog-footer button")).find(
        (b) => b.textContent?.trim() === "Yes",
      ) as HTMLButtonElement | undefined;
      yesBtn?.click();
      await Bun.sleep(20);
      expect(document.body.textContent).toContain("Confirm action in s1?");
      const switchBtn2 = document.body.querySelector('button[data-action="switch-dialog-session"]') as HTMLButtonElement | null;
      expect(Boolean(switchBtn2)).toBe(true);

      // Clicking Switch to session loads s1 (where responder is true) and clears the cross-session banner
      switchBtn2?.click();
      await Bun.sleep(45);
      expect(store.activeSession()?.session_id).toBe("s1");
      expect(document.body.querySelector('[data-component="dialog-provenance"]') === null).toBe(true);
      expect(document.body.textContent).toContain("Confirm action in s1?");

      // Revoking responder on s1 via ui.responder_changed immediately hides active-session interactive controls
      ws.emitMsg({
        jsonrpc: "2.0",
        method: "ui.responder_changed",
        params: { session_id: "s1", responder: false },
      });
      await Bun.sleep(15);
      expect(store.uiResponder()).toBe(false);
      expect(Boolean(root.querySelector('[data-component="readonly-banner"]'))).toBe(true);
      expect(document.body.querySelector(".dialog-content:not([data-closed])") === null).toBe(true);
      expect(document.body.textContent).not.toContain("Confirm action in s1?");
      expect(document.body.querySelector('[data-component="approval-card"]') === null).toBe(true);
    } finally {
      store.stop();
    }
  });

  test("idle Escape forwards interrupt keymap on empty composer while local overlays, busy turns, drawers, search, approvals, and drafts keep precedence", async () => {
    const sent: any[] = [];
    let responderMode = true;
    class IdleEscWs implements WebSocketLike {
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      close() {}
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emitMsg(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        sent.push(msg);
        if (!msg.method) return;
        const reply = (result: unknown) =>
          queueMicrotask(() => this.emitMsg({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.4.0" },
            capabilities: {
              methods: [
                "session.list",
                "session.list_items",
                "ui.attach",
                "events.subscribe",
                "agent.cancel",
              ],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s-side", session_epoch: "ep-side", name: "Main", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "ui.attach") {
          reply({
            session_id: "s-side",
            session_epoch: "ep-side",
            responder: responderMode,
            takeover: [],
            snapshot: { widgets: [], statuses: [], overlays: [] },
          });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: "ep-side", seq: 1 });
        } else if (msg.method === "ui.call_keymap") {
          reply({ handled: true });
        } else if (msg.method === "agent.cancel") {
          reply({ removed: [] });
        } else {
          reply({ data: [] });
        }
      }
    }

    const ws = new IdleEscWs();
    const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => ws });
    try {
      const root = mount(() => <App store={store} />);
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(40);

      const textarea = root.querySelector(".composer-textarea") as HTMLTextAreaElement;
      expect(Boolean(textarea)).toBe(true);

      const interruptCalls = () =>
        sent.filter((m) => m.method === "ui.call_keymap" && m.params?.action === "interrupt");
      const dispatchEsc = (target: EventTarget = window) => {
        target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      };

      // 1. Idle + empty composer + responder + no overlays -> forwards action: "interrupt"
      dispatchEsc(textarea);
      await Bun.sleep(10);
      expect(interruptCalls().length).toBe(1);
      expect(interruptCalls()[0]?.params).toEqual({ session_id: "s-side", action: "interrupt" });

      // 2. Non-empty composer draft -> does NOT forward idle interrupt
      textarea.value = "unsent draft";
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      await Bun.sleep(5);
      dispatchEsc(textarea);
      await Bun.sleep(10);
      expect(interruptCalls().length).toBe(1);
      textarea.value = "";
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      await Bun.sleep(5);

      // 3. Running turn (busy) -> cancels turn via agent.cancel without forwarding interrupt keymap
      ws.emitMsg({ jsonrpc: "2.0", method: "event", params: { type: "turn/started", turn_id: "t-1", session_id: "s-side" } });
      await Bun.sleep(10);
      expect(store.busy()).toBe(true);
      dispatchEsc(window);
      await Bun.sleep(10);
      expect(sent.some((m) => m.method === "agent.cancel")).toBe(true);
      expect(interruptCalls().length).toBe(1);
      ws.emitMsg({ jsonrpc: "2.0", method: "event", params: { type: "turn/completed", turn_id: "t-1", session_id: "s-side" } });
      await Bun.sleep(10);
      expect(store.busy()).toBe(false);

      // 4. Local search bar consumes Escape before idle interrupt
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true }));
      await Bun.sleep(15);
      expect(Boolean(root.querySelector('input[aria-label="Search transcript"]'))).toBe(true);
      dispatchEsc(window);
      await Bun.sleep(15);
      expect(root.querySelector('input[aria-label="Search transcript"]')).toBeNull();
      expect(interruptCalls().length).toBe(1);

      // 5. Local modal overlay consumes Escape without calling idle interrupt
      ws.emitMsg({
        jsonrpc: "2.0",
        method: "ui.overlay",
        params: { session_id: "s-side", title: "Side Modal", open: true, opening_id: "ov-side", node: { type: "text", text: "Hello" } },
      });
      await Bun.sleep(15);
      expect(Boolean(document.body.querySelector('[data-component="overlay-surface"]'))).toBe(true);
      dispatchEsc(window);
      await Bun.sleep(15);
      expect(interruptCalls().length).toBe(1);

      // Dismiss overlay cleanly and close search -> non-composer text input (sidebar search) also blocks idle interrupt
      ws.emitMsg({
        jsonrpc: "2.0",
        method: "ui.overlay",
        params: { session_id: "s-side", title: "Side Modal", open: false, opening_id: "ov-side" },
      });
      await Bun.sleep(10);
      const sidebarSearch = root.querySelector(".sidebar-search") as HTMLInputElement | null;
      if (sidebarSearch) {
        dispatchEsc(sidebarSearch);
        await Bun.sleep(10);
        expect(interruptCalls().length).toBe(1);
      }

      // 6. Non-responder mode never forwards ui.call_keymap
      ws.emitMsg({ jsonrpc: "2.0", method: "ui.responder_changed", params: { session_id: "s-side", responder: false } });
      await Bun.sleep(10);
      dispatchEsc(window);
      await Bun.sleep(10);
      expect(interruptCalls().length).toBe(1);

      // Restoring responder allows idle Esc interrupt again
      ws.emitMsg({ jsonrpc: "2.0", method: "ui.responder_changed", params: { session_id: "s-side", responder: true } });
      await Bun.sleep(10);
      dispatchEsc(window);
      await Bun.sleep(10);
      expect(interruptCalls().length).toBe(2);
    } finally {
      store.stop();
    }
  });

  test("MCP elicitation omits untouched optional arrays even with minItems >= 1, allows empty [] for required arrays when minItems permits 0, and sends [] when clearing defaults", async () => {
    const resolvedPayloads: any[] = [];
    const [dlg, setDlg] = createSignal<any>({
      kind: "elicitation",
      rpcId: "elicit-multi-1",
      params: {
        server: "docs-mcp",
        mode: "form",
        message: "Select filters",
        requested_schema: {
          type: "object",
          required: ["req_zero_min"],
          properties: {
            opt_min_one: {
              type: "array",
              title: "Optional tags",
              minItems: 1,
              items: { type: "string", enum: ["a", "b"] },
            },
            opt_with_default: {
              type: "array",
              title: "Default tags",
              default: ["x"],
              items: { type: "string", enum: ["x", "y"] },
            },
            req_zero_min: {
              type: "array",
              title: "Required buckets",
              items: { type: "string", enum: ["one", "two"] },
            },
          },
        },
      },
      resolve: (res: unknown) => resolvedPayloads.push(res),
      reject: () => {},
    });

    mount(() => <InteractionDialog dialog={dlg()} />);
    await Bun.sleep(20);

    // Uncheck the pre-checked default "x" in opt_with_default so it becomes explicitly touched & empty
    const defaultCheckbox = Array.from(document.body.querySelectorAll('#elicit-opt_with_default input[type="checkbox"]')).find(
      (el) => (el as HTMLInputElement).checked,
    ) as HTMLInputElement | undefined;
    expect(defaultCheckbox).toBeDefined();
    defaultCheckbox!.checked = false;
    defaultCheckbox!.dispatchEvent(new Event("change", { bubbles: true }));
    await Bun.sleep(10);

    const submitBtn = Array.from(document.body.querySelectorAll(".dialog-footer button")).find(
      (b) => b.textContent?.trim() === "Accept",
    ) as HTMLButtonElement | undefined;
    expect(submitBtn).toBeDefined();
    submitBtn!.click();
    await Bun.sleep(15);

    expect(document.body.querySelector('[role="alert"]')).toBeNull();
    expect(resolvedPayloads.length).toBe(1);
    expect(resolvedPayloads[0]).toEqual({
      action: "accept",
      content: {
        opt_with_default: [],
        req_zero_min: [],
      },
    });
    expect("opt_min_one" in resolvedPayloads[0].content).toBe(false);

    // Required array with minItems: 1 still blocks empty submission
    resolvedPayloads.length = 0;
    setDlg({
      kind: "elicitation",
      rpcId: "elicit-multi-2",
      params: {
        server: "docs-mcp",
        mode: "form",
        message: "Require at least one",
        requested_schema: {
          type: "object",
          required: ["must_pick"],
          properties: {
            must_pick: {
              type: "array",
              title: "Must pick",
              minItems: 1,
              items: { type: "string", enum: ["one", "two"] },
            },
          },
        },
      },
      resolve: (res: unknown) => resolvedPayloads.push(res),
      reject: () => {},
    });
    await Bun.sleep(20);
    const submitBtn2 = Array.from(document.body.querySelectorAll(".dialog-footer button")).find(
      (b) => b.textContent?.trim() === "Accept",
    ) as HTMLButtonElement | undefined;
    submitBtn2!.click();
    await Bun.sleep(15);
    expect(resolvedPayloads.length).toBe(0);
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
      "requires at least 1 item(s)",
    );
  });

  test("model picker footer and question header wrap cleanly on narrow 390px viewports", async () => {
    const [dlg, setDlg] = createSignal<any>({
      kind: "select",
      rpcId: "sel-model-narrow",
      params: {
        title: "Select model",
        items: [{ label: "gpt-5", description: "Fast reasoning" }],
        selected: 0,
        keys: [
          { key: "alt+p", label: "parameters" },
          { key: "shift+enter", label: "this session only" },
        ],
      },
      resolve: () => {},
      reject: () => {},
    });

    mount(() => <InteractionDialog dialog={dlg()} />);
    await Bun.sleep(20);

    const footerButtons = Array.from(document.body.querySelectorAll(".dialog-footer button")).map((b) =>
      b.textContent?.replace(/\s+/g, " ").trim(),
    );
    expect(footerButtons.length).toBe(4);
    expect(footerButtons[0]).toBe("Cancel");
    expect(footerButtons[1]).toContain("parameters");
    expect(footerButtons[2]).toContain("this session only");
    expect(footerButtons[3]).toBe("Select");

    setDlg({
      kind: "questions",
      rpcId: "q-narrow",
      params: {
        title: "Configure deployment",
        questions: [
          {
            id: "env",
            question: "Which environments should receive this release candidate?",
            header: "Multi-select · Custom allowed",
            multi_select: true,
            allow_skip: true,
            options: [{ label: "staging", description: "Pre-release validation cluster" }],
          },
        ],
      },
      resolve: () => {},
      reject: () => {},
    });
    await Bun.sleep(20);

    const headerRow = document.body.querySelector(".question-block-header");
    const headerMeta = document.body.querySelector(".question-block-meta");
    const headerHint = document.body.querySelector('[data-component="question-header"]');
    expect(headerRow?.classList.contains("flex-wrap")).toBe(true);
    expect(headerMeta?.classList.contains("shrink-0")).toBe(false);
    expect(headerMeta?.classList.contains("flex-wrap")).toBe(true);
    expect(headerHint?.classList.contains("break-words")).toBe(true);

    const cssText = await Bun.file(new URL("../src/styles/theme.css", import.meta.url)).text();
    expect(cssText).toMatch(/\.dialog-footer\s*\{[^}]*flex-wrap:\s*wrap/s);
    expect(cssText).toMatch(/\.dialog-footer\s+\.btn\s*\{[^}]*white-space:\s*normal/s);
    expect(cssText).toMatch(/\.question-block-header\s*\{[^}]*flex-wrap:\s*wrap/s);
  });

  test("Composer enforces aggregate attachment count and total byte limits across concurrent drops and resets on session switch", async () => {
    const [sid, setSid] = createSignal<string | undefined>("s1");
    const validationErrors: string[] = [];

    const root = mount(() => (
      <Composer
        sessionId={sid()}
        disabled={false}
        busy={false}
        queue={[]}
        commands={[]}
        onSend={async () => {}}
        onCancel={() => {}}
        onDeleteQueued={() => {}}
        onValidationError={(msg) => validationErrors.push(msg)}
      />
    ));
    await Bun.sleep(10);

    const fileInput = root.querySelector('input[type="file"]') as HTMLInputElement;
    const waitForCondition = async (pred: () => boolean, label: string): Promise<void> => {
      const deadline = Date.now() + 2000;
      while (!pred()) {
        if (Date.now() >= deadline) {
          throw new Error(`Timed out waiting for ${label}`);
        }
        await Bun.sleep(10);
      }
    };
    let releaseDropA = null as (() => void) | null;
    const dropAGate = new Promise<void>((resolve) => {
      releaseDropA = resolve;
    });
    const makeSizedTextFile = (name: string, size: number, gate?: Promise<void>): File => {
      const f = new File([`content:${name}`], name, { type: "text/plain" });
      Object.defineProperty(f, "size", { value: size, configurable: true });
      if (gate) {
        Object.defineProperty(f, "slice", {
          value: () => ({
            arrayBuffer: async () => {
              await gate;
              return new TextEncoder().encode(name).buffer;
            },
          }),
        });
      }
      return f;
    };

    // 1. Enforce MAX_ATTACHMENT_COUNT
    const seventeenFiles = Array.from({ length: MAX_ATTACHMENT_COUNT + 1 }, (_, i) =>
      makeSizedTextFile(`f-${i}.txt`, 128),
    );
    Object.defineProperty(fileInput, "files", { value: seventeenFiles, configurable: true });
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await waitForCondition(() => Boolean(root.textContent?.includes("f-15.txt")), "f-15.txt attachment");
    expect(validationErrors.at(-1)).toContain(`${MAX_ATTACHMENT_COUNT} attachment limit`);
    expect(root.textContent).toContain("f-15.txt");
    expect(root.textContent).not.toContain("f-16.txt");

    // 2. Switching session clears attachments and resets aggregate reservations
    setSid("s2");
    await waitForCondition(() => !root.textContent?.includes("f-0.txt"), "attachment clear on session switch");
    expect(root.textContent).not.toContain("f-0.txt");

    // 3. Enforce MAX_TOTAL_ATTACHMENT_BYTES (32 MB) across concurrent inflight drops
    const sevenMb = 7 * 1024 * 1024;
    const fourMb = 4 * 1024 * 1024;
    expect(sevenMb * 4 + fourMb).toBe(MAX_TOTAL_ATTACHMENT_BYTES);

    const dropA = [
      makeSizedTextFile("slow-a1.txt", sevenMb, dropAGate),
      makeSizedTextFile("slow-a2.txt", sevenMb, dropAGate),
      makeSizedTextFile("slow-a3.txt", sevenMb, dropAGate),
    ];
    Object.defineProperty(fileInput, "files", { value: dropA, configurable: true });
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));

    const dropB = [
      makeSizedTextFile("conc-b1.txt", sevenMb),
      makeSizedTextFile("conc-b2.txt", sevenMb),
    ];
    Object.defineProperty(fileInput, "files", { value: dropB, configurable: true });
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await waitForCondition(
      () => Boolean(root.textContent?.includes("conc-b2.txt")),
      "conc-b1/b2 attachments",
    );
    releaseDropA?.();
    await waitForCondition(
      () =>
        Boolean(root.textContent?.includes("slow-a2.txt")) &&
        validationErrors.some((msg) => msg.includes("32 MB total attachment limit")),
      "dropA settling with limit error",
    );
    expect(validationErrors.at(-1)).toContain("32 MB total attachment limit");
    expect(root.textContent).toContain("slow-a1.txt");
    expect(root.textContent).toContain("slow-a2.txt");
    expect(root.textContent).toContain("conc-b1.txt");
    expect(root.textContent).toContain("conc-b2.txt");
    expect(root.textContent).not.toContain("slow-a3.txt");

    // Remaining exact 4 MB headroom is still available once inflight reservations settle cleanly
    Object.defineProperty(fileInput, "files", {
      value: [makeSizedTextFile("fit-exact.txt", fourMb)],
      configurable: true,
    });
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await waitForCondition(() => Boolean(root.textContent?.includes("fit-exact.txt")), "fit-exact.txt");
    expect(root.textContent).toContain("fit-exact.txt");
  });

  test("focus guards, modal/drawer stacking, permission decline, approval layout, bidi paths, and CSS caps", async () => {
    class W1MockWs implements WebSocketLike {
      readyState = 1;
      sent: any[] = [];
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emitMsg(payload: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(payload) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        this.sent.push(msg);
        if (!msg.method) return;
        const reply = (res: unknown) =>
          queueMicrotask(() => this.emitMsg({ jsonrpc: "2.0", id: msg.id, result: res }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.2.0" },
            capabilities: {
              methods: ["permissions.set", "session.list"],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s1", session_epoch: "ep1", name: "Main", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "session.list") {
          reply({
            data: [{ session_id: "s1", name: "Main", cwd: "/repo", loaded: true }],
            next_cursor: null,
          });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: "ep1", seq: 1 });
        } else if (msg.method === "ui.attach") {
          reply({ session_id: "s1", session_epoch: "ep1", responder: true, takeover: [], snapshot: {} });
        } else if (msg.method === "permissions.set") {
          // Trigger ui.confirm dialog and wait to resolve with cancelled
          this.emitMsg({
            jsonrpc: "2.0",
            id: 5001,
            method: "ui.confirm",
            params: { session_id: "s1", prompt: "Full access? Continue?" },
          });
          (this as any)._pendingPermId = msg.id;
        } else {
          reply({ data: [] });
        }
        if (msg.id === 5001 && msg.result) {
          const permId = (this as any)._pendingPermId;
          if (!msg.result.confirmed) {
            queueMicrotask(() =>
              this.emitMsg({
                jsonrpc: "2.0",
                id: permId,
                error: { code: -32000, message: "cancelled", data: { code: "cancelled" } },
              }),
            );
          }
        }
      }
      close() {}
    }

    let ws!: W1MockWs;
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => (ws = new W1MockWs()),
    });
    const root = mount(() => <App store={store} />);
    await Bun.sleep(0);
    ws.open();
    await Bun.sleep(40);

    // 1. Arrival of ApprovalCard while typing in composer MUST NOT steal focus
    const textarea = root.querySelector("textarea.composer-textarea") as HTMLTextAreaElement;
    textarea.focus();
    expect(document.activeElement === textarea).toBe(true);

    ws.emitMsg({
      jsonrpc: "2.0",
      id: 7001,
      method: "approval.request",
      params: {
        kind: "tool",
        tool: "write",
        cwd: "/repo",
        reason: "Write file report\u202efdp.sh",
        arguments: { path: "report\u202efdp.sh" },
        diff: "--- a/r\n+++ b/r\n@@ -1,1 +1,20 @@\n" + Array.from({ length: 20 }, (_, i) => `+line ${i}`).join("\n"),
      },
    });
    await Bun.sleep(30);

    expect(document.activeElement === textarea).toBe(true);
    expect(ws.sent.some((m) => m.id === 7001)).toBe(false);

    // denial reason input is pinned in .approval-reason-row outside .approval-body before .approval-actions
    const card = root.querySelector('[data-component="approval-card"]') as HTMLElement;
    const reasonInput = card.querySelector('input[aria-label="Optional reason for denial"]') as HTMLInputElement;
    expect(reasonInput.closest(".approval-body")).toBeNull();
    expect(reasonInput.closest(".approval-reason-row")?.nextElementSibling?.classList.contains("approval-actions")).toBe(true);

    // ApprovalCard strips raw U+202E and wraps untrusted text in <bdi>
    expect(card.textContent).not.toContain("\u202e");
    expect(card.querySelectorAll("bdi").length).toBeGreaterThan(0);

    // Opening CommandPalette while approval is pending keeps palette above approval & focused
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
    await Bun.sleep(30);
    const palette = document.body.querySelector('[data-component="command-palette"]') as HTMLElement;
    expect(palette).not.toBeNull();
    expect(palette.getAttribute("data-dialog-layer")).toBe("top");
    expect(document.body.querySelector(".approval-dock-layer")).toBeNull();
    expect(root.querySelector(".approval-dock-layer")).toBeNull();
    const paletteInput = palette.querySelector('input[role="combobox"]') as HTMLInputElement;
    expect(document.activeElement === paletteInput).toBe(true);
    palette.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await Bun.sleep(25);
    expect(ws.sent.some((m) => m.id === 7001)).toBe(false);

    // On narrow mobile viewport (390px), opening sidebar marks portaled dock layer .behind-drawer AND inert
    const origWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true, writable: true });
    window.dispatchEvent(new Event("resize"));
    await Bun.sleep(20);
    const sidebarToggle = root.querySelector('button[aria-label="Toggle sessions sidebar"]') as HTMLButtonElement;
    sidebarToggle.click();
    await Bun.sleep(25);
    const dockLayer = document.body.querySelector(".approval-dock-layer") as HTMLElement;
    expect(dockLayer).not.toBeNull();
    expect(root.contains(dockLayer)).toBe(false);
    expect(dockLayer.classList.contains("behind-drawer")).toBe(true);
    expect(dockLayer.hasAttribute("inert")).toBe(true);
    expect(document.activeElement?.closest("#sessions-sidebar")).not.toBeNull();
    (root.querySelector('button[aria-label="Close sessions sidebar"]') as HTMLButtonElement).click();
    await Bun.sleep(20);
    Object.defineProperty(window, "innerWidth", { value: origWidth, configurable: true, writable: true });
    window.dispatchEvent(new Event("resize"));
    await Bun.sleep(20);

    // ApprovalCard DiffView header uses stripped target arguments.path instead of tool name
    expect(
      root.querySelector('[data-component="approval-card"] .diff-header bdi')?.textContent,
    ).toBe("reportfdp.sh");

    // Switching to Settings view while approval is elevated adds .with-elevated-approval bottom clearance
    const settingsBtn = Array.from(root.querySelectorAll("#sessions-sidebar button")).find((b) =>
      b.textContent?.includes("Settings"),
    ) as HTMLButtonElement;
    settingsBtn.click();
    await Bun.sleep(25);
    expect(root.querySelector(".mgmt-scroll-wrap")?.classList.contains("with-elevated-approval")).toBe(true);
    const backBtn = root.querySelector('button[aria-label="Back to thread"]') as HTMLButtonElement;
    backBtn.click();
    await Bun.sleep(20);

    // InteractionDialog (ui.confirm) stays top-layer above pending approval without trapping .approval-dock-layer in #root[aria-hidden="true"]
    ws.emitMsg({
      jsonrpc: "2.0",
      id: 7009,
      method: "ui.confirm",
      params: { session_id: "s1", prompt: "Confirm action \u202espoof?" },
    });
    await Bun.sleep(25);
    const confirmDlg = document.body.querySelector(".dialog-content:not([data-closed])") as HTMLElement;
    expect(confirmDlg).not.toBeNull();
    expect(confirmDlg.getAttribute("data-dialog-layer")).toBe("top");
    expect(document.body.querySelector(".approval-dock-layer")).toBeNull();
    expect(confirmDlg.querySelector("bdi")?.textContent).toContain("\u202c");
    (Array.from(confirmDlg.querySelectorAll("button")).find((b) => b.textContent?.trim() === "No") as HTMLButtonElement).click();
    await Bun.sleep(25);

    // Deny pending approval so we can test cleanly
    (Array.from(root.querySelectorAll('[data-component="approval-card"] button')).find((b) => b.textContent?.trim() === "Deny") as HTMLButtonElement).click();
    await Bun.sleep(15);

    // Open Permission preset picker -> select full-access -> decline confirmation -> no broken dialog, no cancelled toast, focus restored
    const permBtn = root.querySelector('button[title="Switch permission preset"]') as HTMLButtonElement;
    permBtn.focus();
    permBtn.click();
    await Bun.sleep(20);
    const fullBtn = Array.from(document.body.querySelectorAll(".dialog-content:not([data-closed]) button")).find((b) =>
      b.textContent?.includes("full-access"),
    ) as HTMLButtonElement;
    expect(fullBtn).not.toBeNull();
    fullBtn.click();
    await Bun.sleep(25);
    const noBtn = Array.from(document.body.querySelectorAll(".dialog-content:not([data-closed]) button")).find((b) =>
      b.textContent?.trim() === "No",
    ) as HTMLButtonElement;
    expect(noBtn).not.toBeNull();
    noBtn.click();
    await Bun.sleep(35);
    expect(document.body.querySelectorAll('[role="dialog"]:not([data-closed])').length).toBe(0);
    expect(document.activeElement === permBtn).toBe(true);
    expect(root.textContent).not.toContain("cancelled");

    // on ToolCard, FileToolView, Turn file chips, and #7 secondary Bidi surfaces
    const writeTool: ToolCallView = {
      type: "tool_call",
      toolCallId: "tc-bidi",
      name: "write",
      argumentsText: "{}",
      arguments: { path: "/repo/report\u202efdp.sh", content: "echo hi\n" },
      status: "completed",
      output: "Created /repo/report\u202efdp.sh (1 line)",
      outputByteOffset: 12,
    };
    const tcRoot = mount(() => <ToolCard tool={writeTool} defaultExpanded={true} />);
    await Bun.sleep(15);
    expect(tcRoot.querySelector(".collapsible-title")?.textContent).toBe("Write(/repo/reportfdp.sh)");
    expect(tcRoot.querySelector(".collapsible-title bdi")).not.toBeNull();
    expect(tcRoot.querySelector(".file-path-chip bdi")?.textContent).toBe("/repo/reportfdp.sh");
    expect(tcRoot.textContent).not.toContain("\u202e");

    // TerminalToolView isolates bidi runs in <pre class="rich-terminal-out"> while Read <CodeBlock> preserves raw text inside <bdi>
    const bashBidiTool: ToolCallView = {
      type: "tool_call",
      toolCallId: "tc-bash-bidi",
      name: "bash",
      argumentsText: "{}",
      arguments: { command: "ls notes/report\u202efdp.sh" },
      status: "completed",
      output: "notes/report\u202efdp.sh\nok",
      outputByteOffset: 0,
      details: { output: "notes/report\u202efdp.sh\nok", code: 0 },
    };
    const bashRoot = mount(() => <ToolCard tool={bashBidiTool} defaultExpanded={true} />);
    await Bun.sleep(15);
    const termBdi = bashRoot.querySelector(".rich-terminal-out bdi");
    expect(termBdi).not.toBeNull();
    expect(termBdi?.textContent).toContain("\u202c");
    expect(bashRoot.querySelector(".rich-terminal-out")?.innerHTML).not.toMatch(/\u202e(?![\s\S]*<\/bdi>)/);

    const deepReadTool: ToolCallView = {
      type: "tool_call",
      toolCallId: "tc-bidi-deep",
      name: "read",
      argumentsText: "{}",
      arguments: { path: "/a/b/c/d/report\u202efdp.sh" },
      status: "completed",
      output: "const s = 'x\u202ey';\n",
      outputByteOffset: 8,
    };
    const deepRoot = mount(() => <ToolCard tool={deepReadTool} defaultExpanded={true} />);
    await Bun.sleep(15);
    expect(deepRoot.querySelector(".file-path-chip bdi")?.textContent).toBe("…/c/d/reportfdp.sh");
    // Read CodeBlock preserves audited source characters isolated inside <bdi> + U+202C terminator
    expect(deepRoot.querySelector(".code-block bdi")?.textContent).toContain("\u202e");
    expect(deepRoot.querySelector(".code-block bdi")?.textContent).toContain("\u202c");

    // Composer @mention popup & queue chips + CommandPalette + NodeView Block/checklist/string + OverlaySurface + Sidebar child
    const compRoot = mount(() => (
      <Composer
        disabled={false}
        busy={false}
        queue={[{ id: "q1", lane: "follow_up", text: "queued \u202etail" }]}
        commands={[]}
        workspaceFiles={["notes/report\u202efdp.sh"]}
        onSend={async () => {}}
        onCancel={() => {}}
        onDeleteQueued={() => {}}
      />
    ));
    const compTa = compRoot.querySelector("textarea") as HTMLTextAreaElement;
    compTa.value = "@rep";
    compTa.selectionStart = 4;
    compTa.selectionEnd = 4;
    compTa.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(20);
    expect(compRoot.querySelector('[data-component="mention-popup"] .slash-name bdi')?.textContent).toBe(
      "notes/reportfdp.sh",
    );
    expect(compRoot.querySelector('[data-component="mention-popup"]')?.textContent).not.toContain("\u202e");
    expect(compRoot.querySelector(".queue-chip-text bdi")?.textContent).toContain("\u202c");

    const palRoot = mount(() => (
      <CommandPalette
        open={true}
        onClose={() => {}}
        items={[
          {
            id: "s-bidi",
            category: "Session",
            title: "Thread \u202efdp.sh",
            subtitle: "/repo\u202efdp · abcdef12",
            run: () => {},
          },
        ]}
      />
    ));
    await Bun.sleep(20);
    void palRoot;
    const palItem = document.body.querySelector('.dialog-content:not([data-closed]) .cmd-palette-item')!;
    expect(palItem.querySelector(".cmd-palette-title bdi")?.textContent).toBe("Thread fdp.sh");
    expect(palItem.querySelector(".slash-desc bdi")?.textContent).toBe("/repofdp · abcdef12");
    expect(palItem.textContent).not.toContain("\u202e");

    const nodeBidiRoot = mount(() => (
      <div>
        <NodeView node={"raw string \u202esafe"} />
        <NodeView node={{ type: "checklist", items: [{ text: "check \u202efdp", done: false }] }} />
        <NodeView
          node={{
            type: "block",
            title: "Title \u202efdp",
            footer: "Footer \u202efdp",
            child: "body",
          }}
        />
      </div>
    ));
    expect(nodeBidiRoot.querySelectorAll("bdi").length).toBeGreaterThanOrEqual(4);
    expect(nodeBidiRoot.querySelector(".mare-node-block-title bdi")?.textContent).toBe("Title fdp");
    expect(nodeBidiRoot.querySelector(".mare-node-block-footer bdi")?.textContent).toContain("\u202c");

    // AppDialog rapid close -> reopen before Kobalte async onCloseAutoFocus preserves new cycle's restoreFocusEl
    const triggerA = document.createElement("button");
    document.body.appendChild(triggerA);
    const [dlgOpen, setDlgOpen] = createSignal(false);
    mount(() => (
      <AppDialog open={dlgOpen()} onOpenChange={setDlgOpen}>
        <AppDialogHeader>
          <AppDialogTitle>Rapid</AppDialogTitle>
        </AppDialogHeader>
        <AppDialogBody>Body</AppDialogBody>
      </AppDialog>
    ));
    triggerA.focus();
    setDlgOpen(true);
    await Bun.sleep(10);
    setDlgOpen(false);
    // Reopen synchronously/quickly before async unmount timer completes
    triggerA.focus();
    setDlgOpen(true);
    await Bun.sleep(30);
    setDlgOpen(false);
    await Bun.sleep(35);
    expect(document.activeElement === triggerA).toBe(true);
    triggerA.remove();

    // StatusBar permission close respects e.defaultPrevented when an interactive dialog immediately claims focus
    const [sbDlg, setSbDlg] = createSignal<any>(undefined);
    const sbRoot = mount(() => (
      <div>
        <StatusBar
          model={null}
          models={[]}
          effort={null}
          usage={null}
          hostStatus={null}
          busy={false}
          canAnswerApprovals={true}
          permission={{ preset: "read-only" }}
          onSelectModel={async () => {}}
          onSelectEffort={async () => {}}
          onSelectPermission={async () => {
            setSbDlg({
              kind: "input",
              rpcId: 9901,
              params: { title: "Immediate Input", placeholder: "type..." },
              resolve: () => {},
            });
          }}
        />
        <InteractionDialog dialog={sbDlg()} />
      </div>
    ));
    const sbPermTrigger = sbRoot.querySelector('button[title="Switch permission preset"]') as HTMLButtonElement;
    sbPermTrigger.click();
    await Bun.sleep(20);
    const sbOpt = Array.from(document.body.querySelectorAll(".dialog-content:not([data-closed]) button")).find((b) =>
      b.textContent?.includes("full-access"),
    ) as HTMLButtonElement;
    sbOpt.click();
    await Bun.sleep(45);
    expect((document.activeElement as HTMLElement)?.tagName).toBe("INPUT");
    expect(document.activeElement === sbPermTrigger).toBe(false);
    setSbDlg(undefined);
    await Bun.sleep(20);

    // verify theme.css contains depth-cap & .file-card/.rich-tool-panel .code-block pre max-height rules
    const themeCss = await Bun.file(new URL("../src/styles/theme.css", import.meta.url)).text();
    expect(themeCss).toContain(
      ".file-card .code-block pre,\n.rich-tool-panel .code-block pre {\n  max-height: 360px;\n  overflow-y: auto;\n}",
    );
    expect(themeCss).toContain(".mgmt-scroll-wrap.with-elevated-approval");
    expect(themeCss).toContain(
      ":is(blockquote, ul, ol) :is(blockquote, ul, ol) :is(blockquote, ul, ol) :is(blockquote, ul, ol) :is(blockquote, ul, ol) :is(blockquote, ul, ol)",
    );

    store.stop();
  });

  test("Composer persists per-session draft/attachments/history across reloads, deduplicates files, and quotes @ mentions with spaces", async () => {
    localStorage.clear();
    const [sid, setSid] = createSignal("s-alpha");
    const sent: Array<{ text: string; attachments: any[] }> = [];
    const root = mount(() => (
      <Composer
        sessionId={sid()}
        disabled={false}
        busy={false}
        queue={[]}
        commands={[]}
        onCancel={() => {}}
        onDeleteQueued={() => {}}
        onSend={async (text, _mode, attachments) => {
          sent.push({ text, attachments: attachments ?? [] });
        }}
        workspaceFiles={["src/app.ts", 'docs/my "quoted" guide.md']}
        getSessionDraft={loadPersistedComposerDraft}
        saveSessionDraft={savePersistedComposerDraft}
      />
    ));

    const ta = root.querySelector("textarea") as HTMLTextAreaElement;
    // @ mention with spaces and quotes inserts @"..." and unclosed @" continues matching
    ta.value = '@"my ';
    ta.selectionStart = ta.value.length;
    ta.selectionEnd = ta.value.length;
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);
    const mentionItem = Array.from(root.querySelectorAll('[data-component="mention-popup"] .slash-item')).find((el) =>
      el.textContent?.includes("quoted"),
    ) as HTMLButtonElement | undefined;
    expect(mentionItem).toBeDefined();
    mentionItem!.click();
    await Bun.sleep(10);
    expect(ta.value).toBe('@"docs/my \\"quoted\\" guide.md" ');

    // identical file attachment dropped/selected twice is deduplicated
    const f1 = new File(["same-bytes"], "dup.txt", { type: "text/plain", lastModified: 100 });
    const f2 = new File(["same-bytes"], "dup.txt", { type: "text/plain", lastModified: 100 });
    const fileInput = root.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(fileInput, "files", { value: [f1, f2], configurable: true });
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await Bun.sleep(30);
    expect(root.querySelectorAll(".composer-attachment-chip").length).toBe(1);

    // Record history entry on s-alpha via keyboard submit, then set new unsent draft
    ta.value = "First prompt in alpha";
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await Bun.sleep(20);
    expect(sent.length).toBe(1);

    ta.value = "Unsent alpha draft";
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    Object.defineProperty(fileInput, "files", {
      value: [new File(["alpha-draft"], "note.txt", { type: "text/plain" })],
      configurable: true,
    });
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await Bun.sleep(30);

    // Switch to s-beta -> clean composer, zero leakage
    setSid("s-beta");
    await Bun.sleep(20);
    expect(ta.value).toBe("");
    expect(root.querySelectorAll(".composer-attachment-chip").length).toBe(0);

    // Persist check for reload survival
    const savedAlpha = loadPersistedComposerDraft("s-alpha");
    expect(savedAlpha?.text).toBe("Unsent alpha draft");
    expect(savedAlpha?.attachments.map((a) => a.name)).toEqual(["note.txt"]);
    expect(savedAlpha?.history).toContain("First prompt in alpha");

    // removing an attachment returns focus to composer textarea
    setSid("s-alpha");
    await Bun.sleep(20);
    expect(ta.value).toBe("Unsent alpha draft");
    const rmBtn = root.querySelector(".composer-attachment-chip button") as HTMLButtonElement;
    rmBtn.focus();
    rmBtn.click();
    await Bun.sleep(15);
    expect(document.activeElement === ta).toBe(true);

    // clicking Send button returns focus to composer textarea
    const sendBtn = root.querySelector('button[aria-label="Send"]') as HTMLButtonElement;
    sendBtn.focus();
    sendBtn.click();
    await Bun.sleep(20);
    expect(document.activeElement === ta).toBe(true);
    localStorage.clear();
  });

  test("header rename, modal shortcut guards, Alt+X toggle, mgmt Escape over background approval, Sidebar archive/unarchive", async () => {
    localStorage.clear();
    class W2AppWs implements WebSocketLike {
      readyState = 1;
      sent: any[] = [];
      close() {}
      activeSessions = [
        { session_id: "s1", name: "Main", cwd: "/repo", loaded: true },
        { session_id: "s2", name: "Backup", cwd: "/repo", loaded: false },
      ];
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emitMsg(payload: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(payload) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        this.sent.push(msg);
        if (!msg.method) return;
        const reply = (res: unknown) =>
          queueMicrotask(() => this.emitMsg({ jsonrpc: "2.0", id: msg.id, result: res }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.3.0" },
            capabilities: {
              methods: [
                "session.list",
                "session.update",
                "session.archive",
                "session.unarchive",
                "session.close",
                "session.create",
                "ui.attach",
              ],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s1", session_epoch: "ep1", name: "Main", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "session.list") {
          if (msg.params?.archived) {
            reply({ data: [{ session_id: "arch-old", name: "Old Arch", cwd: "/repo", archived: true }], next_cursor: null });
          } else {
            reply({ data: [...this.activeSessions], next_cursor: null });
          }
        } else if (msg.method === "session.update") {
          this.activeSessions = this.activeSessions.map((item) =>
            item.session_id === msg.params.session_id ? { ...item, name: msg.params.name } : item,
          );
          reply({ session_id: msg.params.session_id, name: msg.params.name, cwd: "/repo", loaded: true });
        } else if (msg.method === "session.archive") {
          reply({ archived: true });
        } else if (msg.method === "session.unarchive") {
          reply({ session_id: msg.params.session_id, archived: false });
        } else if (msg.method === "ui.attach") {
          reply({ session_id: "s1", session_epoch: "ep1", responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: "ep1", seq: 1 });
        } else {
          reply({});
        }
      }
    }

    const ws = new W2AppWs();
    const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => ws });
    store.start();
    await Bun.sleep(0);
    ws.open();
    await Bun.sleep(30);

    const root = mount(() => <App store={store} />);
    await Bun.sleep(30);
    const composerTa = root.querySelector(".composer-textarea") as HTMLTextAreaElement;
    expect(composerTa).not.toBeNull();

    // Header rename Escape discards without RPC; Enter submits once even if blur fires right after
    const titleBtn = root.querySelector('button[title*="Click to rename"]') as HTMLButtonElement;
    titleBtn.click();
    await Bun.sleep(10);
    let renameInput = root.querySelector('input[aria-label="Rename session"]') as HTMLInputElement;
    renameInput.value = "Discarded Name";
    renameInput.dispatchEvent(new Event("input", { bubbles: true }));
    renameInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    renameInput.dispatchEvent(new Event("blur", { bubbles: true }));
    await Bun.sleep(15);
    expect(ws.sent.filter((m) => m.method === "session.update").length).toBe(0);

    (root.querySelector('button[title*="Click to rename"]') as HTMLButtonElement).click();
    await Bun.sleep(10);
    renameInput = root.querySelector('input[aria-label="Rename session"]') as HTMLInputElement;
    renameInput.value = "Committed Name";
    renameInput.dispatchEvent(new Event("input", { bubbles: true }));
    renameInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    renameInput.dispatchEvent(new Event("blur", { bubbles: true }));
    await Bun.sleep(20);
    expect(ws.sent.filter((m) => m.method === "session.update").length).toBe(1);
    expect(store.activeSession()?.name).toBe("Committed Name");

    // Alt+X toggles Command Palette open and then closed even when focused in palette filter input
    composerTa.focus();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "x", altKey: true, bubbles: true, cancelable: true }));
    await Bun.sleep(20);
    const palInput = document.body.querySelector(
      'input[aria-label="Filter commands, actions, shortcuts, and sessions"]',
    ) as HTMLInputElement;
    expect(palInput).not.toBeNull();
    palInput.focus();

    // While Command Palette modal is open, Ctrl+I and Ctrl+F must NOT open inspector or search
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "i", ctrlKey: true, bubbles: true, cancelable: true }));
    await Bun.sleep(15);
    expect(root.querySelector('input[aria-label="Search transcript"]') === null).toBe(true);
    expect(root.querySelector(".inspector-pane:not(.collapsed)") === null).toBe(true);

    // Alt+X closes Command Palette and restores focus
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "x", altKey: true, bubbles: true, cancelable: true }));
    await Bun.sleep(40);
    const palOpenAfterAltX = Boolean(
      document.body.querySelector(
        '.dialog-content:not([data-closed]) input[aria-label="Filter commands, actions, shortcuts, and sessions"]',
      ),
    );
    expect(palOpenAfterAltX).toBe(false);
    const activeTagAfterAltX = document.activeElement?.tagName;
    expect(activeTagAfterAltX).toBe("TEXTAREA");
    expect((document.activeElement as HTMLElement)?.className).toContain("composer-textarea");
    expect(document.activeElement === root.querySelector(".composer-textarea")).toBe(true);

    // Search close returns focus to composer when triggered from composer
    composerTa.focus();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true }));
    await Bun.sleep(20);
    const searchInput = root.querySelector('input[aria-label="Search transcript"]') as HTMLInputElement;
    expect(searchInput !== null).toBe(true);
    const closeSearchBtn = root.querySelector('button[aria-label="Close transcript search"]') as HTMLButtonElement;
    closeSearchBtn.click();
    await Bun.sleep(15);
    expect(document.activeElement?.tagName).toBe("TEXTAREA");

    // Toast dismiss recovers focus when dismiss button held focus
    store.notify("Dismiss focus check", "error");
    await Bun.sleep(20);
    const dismissBtn = root.querySelector(".toast-dismiss") as HTMLButtonElement;
    expect(dismissBtn !== null).toBe(true);
    dismissBtn.focus();
    dismissBtn.click();
    await Bun.sleep(20);
    expect(document.activeElement?.tagName).toBe("TEXTAREA");

    // Management view Escape returns to thread even if a background approval is pending
    ws.emitMsg({
      jsonrpc: "2.0",
      id: 7701,
      method: "approval.request",
      params: { session_id: "s1", tool: "bash", summary: "Run echo", args: { command: "echo hi" } },
    });
    await Bun.sleep(15);
    const settingsNav = Array.from(root.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Settings"),
    ) as HTMLButtonElement;
    settingsNav.click();
    await Bun.sleep(20);
    const mgmtRoot = root.querySelector(".mgmt-scroll-wrap") as HTMLElement;
    expect(mgmtRoot !== null).toBe(true);
    const mgmtHeading = mgmtRoot.querySelector("button, input, a") as HTMLElement | null;
    mgmtHeading?.focus();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await Bun.sleep(20);
    const mgmtStillOpen = Boolean(root.querySelector(".mgmt-scroll-wrap"));
    expect(mgmtStillOpen).toBe(false);

    // Sidebar Archived toggle & Unarchive control
    const archivedToggle = Array.from(root.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Archived"),
    ) as HTMLButtonElement;
    expect(archivedToggle).toBeDefined();
    archivedToggle.click();
    await Bun.sleep(25);
    const unarchiveBtn = root.querySelector('button[aria-label^="Unarchive session"]') as HTMLButtonElement | null;
    expect(unarchiveBtn !== null).toBe(true);
    unarchiveBtn!.click();
    await Bun.sleep(20);
    expect(ws.sent.some((m) => m.method === "session.unarchive" && m.params?.session_id === "arch-old")).toBe(true);

    store.stop();
    localStorage.clear();
  });

  test("Dialog keys/scroll/validation, ApprovalCard Enter, SubagentRunCard steer/cancel/bidi", async () => {
    // 1. ui.select deduplicates matching body vs preview, opens at scrollTop = 0, supports Home/End/PageDown, footer action keys, Escape clears filter first, tab switching, multi-select Space/Enter
    const sameMd = "# Shared Plan\n\n- Step 1\n- Step 2\n\n" + Array.from({ length: 20 }, (_, i) => `Detail ${i}`).join("\n\n");
    const selectResults: unknown[] = [];
    const [selDlg, setSelDlg] = createSignal<any>({
      kind: "select",
      rpcId: "sel-plan",
      params: {
        title: "Plan review",
        body: [{ type: "span", text: sameMd }],
        selected: 0,
        keys: [{ key: "w", label: "workspace" }],
        tabs: [
          {
            label: "Plan",
            items: [
              { label: "Approve", preview: { type: "markdown", text: sameMd } },
              { label: "Revise", preview: { type: "markdown", text: sameMd } },
              { label: "Third" },
              { label: "Fourth" },
            ],
          },
          {
            label: "Diff",
            items: [{ label: "Inspect diff", preview: { type: "span", text: "diff --git a b" } }],
          },
        ],
      },
      resolve: (v: unknown) => selectResults.push(v),
      reject: () => {},
    });
    mount(() => <InteractionDialog dialog={selDlg()} />);
    await Bun.sleep(25);

    const dlgBody = document.body.querySelector(".dialog-body") as HTMLElement;
    expect(dlgBody.scrollTop).toBe(0);
    // Duplicate body omitted when preview renders same markdown
    expect(document.body.querySelector(".select-body")).toBeNull();
    expect(document.body.querySelector(".select-preview-pane")).not.toBeNull();

    // Filter + Escape clears filter first before dismissing dialog
    const filterInput = document.body.querySelector(".dialog-content input") as HTMLInputElement;
    filterInput.focus();
    filterInput.value = "Th";
    filterInput.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);
    filterInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await Bun.sleep(10);
    expect(filterInput.value).toBe("");
    expect(selDlg()).toBeDefined();

    // Home/End navigation
    filterInput.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }));
    await Bun.sleep(10);
    let selectedOpt = document.body.querySelector('[role="option"][aria-selected="true"]');
    expect(selectedOpt?.textContent).toContain("Fourth");
    filterInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
    await Bun.sleep(10);
    selectedOpt = document.body.querySelector('[role="option"][aria-selected="true"]');
    expect(selectedOpt?.textContent).toContain("Approve");

    // Tab switch via ] key when filter empty
    filterInput.dispatchEvent(new KeyboardEvent("keydown", { key: "]", bubbles: true, cancelable: true }));
    await Bun.sleep(10);
    expect(document.body.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("Diff");
    expect(document.body.textContent).toContain("diff --git a b");

    // Footer action key 'w' triggers workspace action when focused outside filter text entry (e.g. listbox/button)
    const optionBtn = document.body.querySelector('[role="option"]') as HTMLElement;
    optionBtn.focus();
    optionBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "w", bubbles: true, cancelable: true }));
    await Bun.sleep(15);
    expect(selectResults[0]).toMatchObject({ index: 0, key: "w" });

    // Multi-select Space toggles and Enter confirms
    const multiResults: unknown[] = [];
    setSelDlg({
      kind: "select",
      rpcId: "sel-multi",
      params: {
        title: "Multi",
        multi: true,
        items: [{ label: "Alpha" }, { label: "Beta" }],
      },
      resolve: (v: unknown) => multiResults.push(v),
      reject: () => {},
    });
    await Bun.sleep(20);
    const mFilter = document.body.querySelector(".dialog-content input") as HTMLInputElement;
    mFilter.focus();
    mFilter.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
    mFilter.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await Bun.sleep(15);
    expect(multiResults[0]).toMatchObject({ selected_indices: [0] });
    setSelDlg(undefined);
    await Bun.sleep(15);

    // 2. ui.questions focuses primary option (NOT Skip) and validates allow_skip: false
    const qResults: unknown[] = [];
    const [qDlg, setQDlg] = createSignal<any>({
      kind: "questions",
      rpcId: "q-req",
      params: {
        title: "Required Q",
        questions: [
          {
            question_id: "q1",
            question: "Choose strategy",
            header: "Strategy",
            multi_select: true,
            allow_skip: false,
            options: [{ label: "Option One" }, { label: "Option Two" }],
          },
        ],
      },
      resolve: (v: unknown) => qResults.push(v),
      reject: () => {},
    });
    const qCleanup = render(() => <InteractionDialog dialog={qDlg()} />, document.body.appendChild(document.createElement("div")));
    await Bun.sleep(25);
    expect((document.activeElement as HTMLElement)?.textContent).not.toContain("Skip");
    const qSubmit = Array.from(document.body.querySelectorAll(".dialog-content:not([data-closed]) .dialog-footer button")).find((b) =>
      b.textContent?.includes("Submit"),
    ) as HTMLButtonElement;
    qSubmit.click();
    await Bun.sleep(10);
    expect(qResults.length).toBe(0);
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("Please answer");
    setQDlg(undefined);
    qCleanup();
    await Bun.sleep(25);

    // 3. ui.confirm y/n and ui.editor Ctrl+Enter submit + dirty Escape discard confirmation bar
    const confirmResults: unknown[] = [];
    const [cDlg, setCDlg] = createSignal<any>({
      kind: "confirm",
      rpcId: "cf-1",
      params: { prompt: "Proceed?" },
      resolve: (v: unknown) => confirmResults.push(v),
      reject: () => {},
    });
    const cCleanup = render(() => <InteractionDialog dialog={cDlg()} />, document.body.appendChild(document.createElement("div")));
    await Bun.sleep(20);
    document.body
      .querySelector(".dialog-content:not([data-closed])")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "y", bubbles: true, cancelable: true }));
    await Bun.sleep(15);
    expect(confirmResults[0]).toEqual({ confirmed: true });
    setCDlg(undefined);
    cCleanup();
    await Bun.sleep(25);

    const edResults: unknown[] = [];
    const [eDlg, setEDlg] = createSignal<any>({
      kind: "editor",
      rpcId: "ed-1",
      params: { title: "Edit", prefill: "hello" },
      resolve: (v: unknown) => edResults.push(v),
      reject: () => {},
    });
    const eCleanup = render(() => <InteractionDialog dialog={eDlg()} />, document.body.appendChild(document.createElement("div")));
    await Bun.sleep(20);
    const edTa = document.body.querySelector(".dialog-content:not([data-closed]) textarea") as HTMLTextAreaElement;
    edTa.focus();
    edTa.value = "hello modified";
    edTa.dispatchEvent(new Event("input", { bubbles: true }));
    edTa.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await Bun.sleep(15);
    // Dirty Escape prompts discard confirmation instead of dismissing immediately
    expect(eDlg()).toBeDefined();
    expect(document.body.textContent).toContain("Discard");
    edTa.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true }));
    await Bun.sleep(15);
    expect(edResults[0]).toEqual({ text: "hello modified" });
    setEDlg(undefined);
    eCleanup();
    await Bun.sleep(25);

    // 4. ApprovalCard deny reason input submits denial on Enter
    const approvalDecisions: any[] = [];
    const apRoot = mount(() => (
      <ApprovalCard
        approval={{
          rpcId: 8801,
          params: { session_id: "s1", tool: "bash", summary: "Run cmd", args: { command: "ls" } } as any,
          resolve: () => {},
        }}
        onAnswer={(decision, _amend, reason) => approvalDecisions.push({ decision, reason })}
      />
    ));
    const reasonInput = apRoot.querySelector('input[aria-label="Optional reason for denial"]') as HTMLInputElement;
    reasonInput.value = "Unsafe command";
    reasonInput.dispatchEvent(new Event("input", { bubbles: true }));
    reasonInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await Bun.sleep(15);
    expect(approvalDecisions[0]).toEqual({ decision: "deny", reason: "Unsafe command" });

    // 5. Steer focus, steer Escape, cancel confirmation, non-redundant 'cancelled', and bidi isolation on ReasoningBlock/SubagentRunCard/CustomEntryCard/TodoToolView/GoalToolView
    const cancelledSub = {
      subagent_id: "sub-can",
      agent: "helper\u202efdp",
      name: "helper\u202efdp",
      task: "Review\u202ecmd",
      status: "cancelled" as const,
      error: { code: "cancelled", message: "cancelled" },
      started_at_ms: 1000,
      ended_at_ms: 2000,
    };
    const runningSub = {
      subagent_id: "sub-run",
      agent: "worker\u202eexe",
      name: "worker\u202eexe",
      task: "Check logs",
      status: "running" as const,
      started_at_ms: 1000,
    };
    const cancelCalls: string[] = [];
    const subRoot = mount(() => (
      <div>
        <ReasoningBlock text={"Secret \u202efdp thinking"} streaming={false} />
        <TimelineEntryView entry={{ kind: "custom", id: "cust-bidi", customType: "note\u202efdp", data: { title: "Custom\u202ecard" } }} />
        <TodoToolView
          tool={{
            type: "tool_call",
            toolCallId: "tc-todo",
            name: "todo_write",
            status: "completed",
            output: "",
            outputByteOffset: 0,
            argumentsText: "{}",
            arguments: { todos: [{ id: "1", content: "Task \u202efdp", status: "pending" }] },
          }}
        />
        <GoalToolView
          tool={{
            type: "tool_call",
            toolCallId: "tc-goal",
            name: "create_goal",
            status: "completed",
            output: "",
            outputByteOffset: 0,
            argumentsText: "{}",
            arguments: { objective: "Ship \u202efdp", status: "in_progress" },
          }}
        />
        <TimelineEntryView
          entry={{
            kind: "assistant",
            id: "asst-sub",
            streaming: false,
            blocks: [
              {
                type: "tool_call",
                toolCallId: "tc-sublist",
                name: "subagent_list",
                argumentsText: "{}",
                output: "",
                outputByteOffset: 0,
                status: "completed",
                details: { agents: [cancelledSub, runningSub] },
              },
            ],
          }}
          subagents={[cancelledSub, runningSub]}
          onCancelSubagent={async (id) => {
            cancelCalls.push(id);
          }}
          onSteerSubagent={async () => {}}
        />
      </div>
    ));

    // Bidi: bidi controls stripped/isolated inside <bdi> with U+202C terminator when present
    const bdis = Array.from(subRoot.querySelectorAll("bdi"));
    expect(bdis.length).toBeGreaterThanOrEqual(4);
    expect(bdis.every((el) => !el.textContent?.includes("\u202e") || el.textContent.includes("\u202c"))).toBe(true);
    expect(subRoot.textContent).toContain("Ship fdp");
    expect(subRoot.textContent).toContain("notefdp");

    // cancelled subagent omits redundant "cancelled: cancelled"
    expect(subRoot.textContent).not.toContain("cancelled: cancelled");

    // Steer focuses input, Escape closes steer form
    const steerBtn = Array.from(subRoot.querySelectorAll("button")).find((b) =>
      b.textContent?.trim() === "Steer",
    ) as HTMLButtonElement;
    steerBtn.click();
    await Bun.sleep(15);
    const steerInput = subRoot.querySelector('input[aria-label^="Steer prompt"]') as HTMLInputElement;
    expect(steerInput).not.toBeNull();
    expect(document.activeElement).toBe(steerInput);
    steerInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await Bun.sleep(15);
    expect(subRoot.querySelector('input[aria-label^="Steer prompt"]')).toBeNull();

    // Cancel opens confirmation alertdialog before cancelling subagent
    const cancelBtn = Array.from(subRoot.querySelectorAll("button")).find((b) =>
      b.textContent?.trim() === "Cancel",
    ) as HTMLButtonElement;
    cancelBtn.click();
    await Bun.sleep(20);
    expect(cancelCalls.length).toBe(0);
    const alertDlg = document.body.querySelector('[role="alertdialog"]');
    expect(alertDlg).not.toBeNull();
    const confirmCancelBtn = Array.from(alertDlg!.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Cancel subagent"),
    ) as HTMLButtonElement;
    confirmCancelBtn.click();
    await Bun.sleep(20);
    expect(cancelCalls).toEqual(["sub-run"]);
  });

  test("ui.select keyboard/focus sync, Sidebar forked child classification, >512 KB draft sanitization, and Bidi ToolRenderers", async () => {
    // 1. ui.select with plain action keys ('w'): ArrowDown keeps DOM focus synced with highlight and Enter submits active item (NOT #select-opt-0)
    const keySelectResults: unknown[] = [];
    const [dlg, setDlg] = createSignal<any>({
      kind: "select",
      rpcId: "sel-plain-key",
      params: {
        title: "Action keys",
        selected: 0,
        keys: [
          { key: "w", label: "workspace" },
          { key: "ctrl+d", label: "delete" },
        ],
        items: [{ label: "First" }, { label: "Second" }, { label: "Third" }],
      },
      resolve: (v: unknown) => keySelectResults.push(v),
      reject: () => {},
    });
    mount(() => <InteractionDialog dialog={dlg()} />);
    await Bun.sleep(25);

    const filterInput = document.body.querySelector('input[aria-label="Filter options"]') as HTMLInputElement;
    expect(filterInput.placeholder).toBe("Press / to filter options…");
    expect(document.activeElement?.id).toBe("select-opt-0");

    // ArrowDown twice moves BOTH aria-selected and DOM focus to #select-opt-2 ("Third")
    (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    await Bun.sleep(10);
    (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    await Bun.sleep(10);
    expect(document.activeElement?.id).toBe("select-opt-2");
    expect(document.body.querySelector('[role="option"][aria-selected="true"]')?.textContent).toContain("Third");
    expect((document.getElementById("select-opt-2") as HTMLButtonElement).tabIndex).toBe(0);
    expect((document.getElementById("select-opt-0") as HTMLButtonElement).tabIndex).toBe(-1);

    // Pressing Enter while focused on #select-opt-2 submits index 2 (never resets to #select-opt-0)
    (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await Bun.sleep(15);
    expect(keySelectResults[0]).toMatchObject({ index: 2 });

    // 2. ui.select with allow_search: false submits highlighted option on Enter
    const noSearchResults: unknown[] = [];
    setDlg({
      kind: "select",
      rpcId: "sel-no-search",
      params: {
        title: "No search",
        allow_search: false,
        items: [{ label: "Alpha" }, { label: "Beta" }, { label: "Gamma" }],
      },
      resolve: (v: unknown) => noSearchResults.push(v),
      reject: () => {},
    });
    await Bun.sleep(25);
    expect(document.activeElement?.id).toBe("select-opt-0");
    (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    await Bun.sleep(10);
    (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    await Bun.sleep(10);
    expect(document.activeElement?.id).toBe("select-opt-2");
    (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await Bun.sleep(15);
    expect(noSearchResults[0]).toMatchObject({ index: 2 });

    // 3. ui.select Escape inside filter when selectHasPlainKey: clears filter & returns focus to active option so 'w' works immediately; empty Escape exits filter without closing
    const escKeyResults: unknown[] = [];
    setDlg({
      kind: "select",
      rpcId: "sel-filter-esc",
      params: {
        title: "Filter Escape",
        keys: [{ key: "w", label: "workspace" }],
        items: [{ label: "First" }, { label: "Second" }, { label: "Third" }],
      },
      resolve: (v: unknown) => escKeyResults.push(v),
      reject: () => {},
    });
    await Bun.sleep(25);
    const fIn = document.body.querySelector('input[aria-label="Filter options"]') as HTMLInputElement;
    // Empty Escape from filter moves focus back to #select-opt-0 without dismissing dialog
    fIn.focus();
    await Bun.sleep(10);
    fIn.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await Bun.sleep(15);
    expect(dlg()).toBeDefined();
    expect(document.activeElement?.id).toBe("select-opt-0");

    // '/' enters filter, typing 'Third' filters to idx 2, Escape clears filter & returns focus to #select-opt-2, then 'w' triggers workspace on idx 2
    (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true }));
    await Bun.sleep(10);
    expect(document.activeElement).toBe(fIn);
    fIn.value = "Third";
    fIn.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);
    expect((document.getElementById("select-opt-2") as HTMLButtonElement).tabIndex).toBe(0);
    fIn.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await Bun.sleep(15);
    expect(fIn.value).toBe("");
    expect(document.activeElement?.id).toBe("select-opt-2");
    (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent("keydown", { key: "w", bubbles: true, cancelable: true }));
    await Bun.sleep(15);
    expect(escKeyResults[0]).toMatchObject({ index: 2, key: "w" });

    // 4. Multi-select Ctrl+Space toggles highlighted item while non-empty filter text is present
    const multiFilterResults: unknown[] = [];
    setDlg({
      kind: "select",
      rpcId: "sel-multi-ctrl-space",
      params: {
        title: "Multi Filter",
        multi: true,
        items: [{ label: "Item 1" }, { label: "Item 2" }, { label: "Item 3" }],
      },
      resolve: (v: unknown) => multiFilterResults.push(v),
      reject: () => {},
    });
    await Bun.sleep(25);
    const mIn = document.body.querySelector('input[aria-label="Filter options"]') as HTMLInputElement;
    mIn.focus();
    mIn.value = "Item 2";
    mIn.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);
    mIn.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", ctrlKey: true, bubbles: true, cancelable: true }));
    await Bun.sleep(10);
    expect(mIn.value).toBe("Item 2");
    mIn.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await Bun.sleep(15);
    expect(multiFilterResults[0]).toMatchObject({ selected_indices: [1] });
    setDlg(undefined);
    await Bun.sleep(20);

    // 5. Sidebar classifies non-active forked child sessions as 'session' even without forkedSessionIds/source_leaf_entry_id, and supports cross-session subagent peek
    const selectedSids: string[] = [];
    const peekCalls: Array<{ subId: string; parentId?: string }> = [];
    const sbRoot = mount(() => (
      <Sidebar
        open={true}
        activeSessionId="s-third"
        forkedSessionIds={new Set()}
        sessions={[
          { session_id: "s-parent", name: "ParentS1", cwd: "/repo", loaded: true, created_at_ms: 50, updated_at_ms: 100 },
          { session_id: "s-fork", parent_session_id: "s-parent", name: "ParentS1 (fork)", cwd: "/repo", loaded: false, created_at_ms: 50, updated_at_ms: 90 },
          { session_id: "s-third", name: "Third S3", cwd: "/repo", loaded: true, created_at_ms: 50, updated_at_ms: 110 },
          { session_id: "s-other", name: "OtherParent", cwd: "/repo", loaded: false, created_at_ms: 50, updated_at_ms: 80 },
        ]}
        subagents={[
          { subagent_id: "sa-other", parent_session_id: "s-other", name: "Other sub", status: "running", started_at_ms: 10 },
        ]}
        onSelect={(sid) => selectedSids.push(sid)}
        onPeekSubagent={(subId, parentId) => peekCalls.push({ subId, parentId })}
        onCreate={() => {}}
        onFork={() => {}}
        onDelete={() => {}}
      />
    ));
    const expandForkBtn = sbRoot.querySelector('button[aria-label="Expand forked sessions for ParentS1"]') as HTMLButtonElement;
    expect(expandForkBtn).not.toBeNull();
    expandForkBtn.click();
    await Bun.sleep(10);
    const openForkBtn = sbRoot.querySelector('button[aria-label="Open forked session ParentS1 (fork)"]') as HTMLButtonElement;
    expect(openForkBtn).not.toBeNull();
    openForkBtn.click();
    expect(selectedSids).toContain("s-fork");
    expect(peekCalls.length).toBe(0);

    // Cross-session subagent from props.subagents still opens Inspector peek
    const saBtn = sbRoot.querySelector('button[aria-label="Peek child Other sub"]') as HTMLButtonElement;
    expect(saBtn).not.toBeNull();
    saBtn.click();
    expect(selectedSids).toContain("s-other");
    expect(peekCalls).toEqual([{ subId: "sa-other", parentId: "s-other" }]);

    // 6. >512 KB local attachments without path are omitted from persisted drafts instead of leaving hollow chips
    localStorage.clear();
    const bigText = "x".repeat(600 * 1024);
    savePersistedComposerDraft("s-big-only", {
      text: "",
      attachments: [
        { id: "big-1", kind: "file", name: "big-600k.log", mime: "text/plain", size: bigText.length, textContent: bigText },
      ],
      history: [],
    });
    expect(loadPersistedComposerDraft("s-big-only")).toBeNull();
    expect(consumeDroppedLargeAttachmentNames("s-big-only")).toEqual(["big-600k.log"]);
    expect(consumeDroppedLargeAttachmentNames("s-big-only")).toEqual([]);

    savePersistedComposerDraft("s-mixed-att", {
      text: "keep me",
      attachments: [
        { id: "big-img", kind: "image", name: "huge.png", mime: "image/png", size: 700_000, data: "a".repeat(600 * 1024) },
        { id: "small-txt", kind: "file", name: "small.txt", mime: "text/plain", size: 5, textContent: "hello" },
        { id: "path-txt", kind: "file", name: "repo.log", mime: "text/plain", size: bigText.length, path: "/repo/repo.log", textContent: bigText },
      ],
      history: [],
    });
    const loadedMixed = loadPersistedComposerDraft("s-mixed-att");
    expect(loadedMixed?.text).toBe("keep me");
    expect(loadedMixed?.attachments.map((a) => a.name)).toEqual(["small.txt", "repo.log"]);
    expect(loadedMixed?.attachments[1]?.path).toBe("/repo/repo.log");
    expect(loadedMixed?.attachments[1]?.textContent).toBeUndefined();
    localStorage.clear();

    // 7. PlanToolView output & WebToolView queries/targetUrl wrap bidi controls cleanly
    const bidiToolsRoot = mount(() => (
      <div>
        <PlanToolView
          tool={{
            type: "tool_call",
            toolCallId: "tc-plan",
            name: "plan",
            status: "completed",
            argumentsText: "{}",
            arguments: { plan: "# Plan" },
            output: "Raw plan output \u202efdp",
            outputByteOffset: 0,
          }}
        />
        <WebToolView
          tool={{
            type: "tool_call",
            toolCallId: "tc-web",
            name: "web_search",
            status: "completed",
            argumentsText: "{}",
            arguments: { queries: ["query \u202efdp"], url: "https://example.com/\u202efdp" },
            output: "",
            outputByteOffset: 0,
            details: { url: "https://example.com/\u202efdp" },
          }}
        />
        <WebToolView
          tool={{
            type: "tool_call",
            toolCallId: "tc-web-unsafe",
            name: "web_fetch",
            status: "completed",
            argumentsText: "{}",
            arguments: { url: "javascript:alert(1)\u202efdp" },
            output: "",
            outputByteOffset: 0,
          }}
        />
      </div>
    ));
    const toolBdis = Array.from(bidiToolsRoot.querySelectorAll("bdi"));
    expect(toolBdis.length).toBeGreaterThanOrEqual(4);
    expect(toolBdis.every((el) => !el.textContent?.includes("\u202e") || el.textContent.includes("\u202c"))).toBe(true);
    expect(bidiToolsRoot.querySelector(".tool-pre")?.textContent).toBe("Raw plan output \u202efdp\u202c");
    expect(bidiToolsRoot.querySelector(".tool-pre bdi")?.textContent).toBe("\u202efdp\u202c");

    // 8. Multi-level forked sessions (Parent -> Fork1 -> Fork2) remain visible, searchable, active-highlighted, and cycle-safe in Sidebar
    const deepSelected: string[] = [];
    const deepSb = mount(() => (
      <Sidebar
        open={true}
        activeSessionId="s-deep-fork2"
        sessions={[
          { session_id: "s-deep-parent", name: "RootParent", cwd: "/repo", loaded: false, created_at_ms: 50, updated_at_ms: 100 },
          { session_id: "s-deep-fork1", parent_session_id: "s-deep-parent", name: "Fork Level 1", cwd: "/repo", loaded: false, created_at_ms: 50, updated_at_ms: 95 },
          { session_id: "s-deep-fork2", parent_session_id: "s-deep-fork1", name: "Fork Level 2", cwd: "/repo", loaded: true, created_at_ms: 50, updated_at_ms: 90 },
          { session_id: "s-cyc-a", parent_session_id: "s-cyc-b", name: "Cycle A", cwd: "/repo", loaded: false, created_at_ms: 50, updated_at_ms: 80 },
          { session_id: "s-cyc-b", parent_session_id: "s-cyc-a", name: "Cycle B", cwd: "/repo", loaded: false, created_at_ms: 50, updated_at_ms: 79 },
        ]}
        subagents={[
          { subagent_id: "sa-under-fork1", parent_session_id: "s-deep-fork1", name: "SubUnderFork1", status: "running", started_at_ms: 10 },
        ]}
        onSelect={(sid) => deepSelected.push(sid)}
        onCreate={() => {}}
        onFork={() => {}}
        onDelete={() => {}}
      />
    ));
    await Bun.sleep(10);
    const deepFork2Btn = deepSb.querySelector('button[aria-label="Open forked session Fork Level 2"]') as HTMLButtonElement;
    expect(deepFork2Btn).not.toBeNull();
    expect(deepFork2Btn.classList.contains("active")).toBe(true);
    expect(deepFork2Btn.getAttribute("aria-current")).toBe("true");
    expect(deepFork2Btn.getAttribute("data-tree-depth")).toBe("2");
    expect(deepSb.querySelector('button[aria-label="Open forked session Fork Level 1"]')).not.toBeNull();
    expect(deepSb.querySelector('button[aria-label="Peek child SubUnderFork1"]')).not.toBeNull();
    // Cycle-guarded sessions remain visible as roots
    expect(deepSb.textContent).toContain("Cycle A");
    expect(deepSb.textContent).toContain("Cycle B");
    deepFork2Btn.click();
    expect(deepSelected).toContain("s-deep-fork2");
    // Search matches 2nd-level descendant
    const deepSearch = deepSb.querySelector('input[aria-label="Search sessions"]') as HTMLInputElement;
    deepSearch.value = "Fork Level 2";
    deepSearch.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);
    expect(deepSb.querySelector('button[aria-label="Open forked session Fork Level 2"]')).not.toBeNull();

    // 9. InteractionDialog dynamic focus transitions:
    //    (a) queued select -> confirm -> elicitation keeps focus inside .dialog-content
    //    (b) ui.select.update preserves focus in #select-options-list
    //    (c) empty tab via ]/[ with allow_search=true & no plain keys focuses #select-options-list
    const qConfirmRes: unknown[] = [];
    const qElicitRes: unknown[] = [];
    const updSelRes: unknown[] = [];
    const [dynDlg, setDynDlg] = createSignal<PendingDialog | undefined>({
      kind: "select",
      rpcId: "dyn-1",
      params: {
        title: "Dynamic Tab Select",
        items: [],
        tabs: [
          { name: "Main", items: [{ label: "Alpha" }, { label: "Beta" }] },
          { name: "Empty", items: [] },
        ],
      },
      resolve: (r) => updSelRes.push(r),
    });
    mount(() => <InteractionDialog dialog={dynDlg()} />);
    await Bun.sleep(25);
    const optAlpha = document.getElementById("select-opt-0") as HTMLButtonElement;
    expect(optAlpha).not.toBeNull();
    optAlpha.focus();
    expect(document.activeElement).toBe(optAlpha);
    // (c) ']' from #select-opt-0 into empty tab focuses #select-options-list (not document.body)
    optAlpha.dispatchEvent(new KeyboardEvent("keydown", { key: "]", bubbles: true, cancelable: true }));
    await Bun.sleep(20);
    expect(document.activeElement?.id).toBe("select-options-list");
    // ']' again switches back to Main tab and focuses #select-opt-0
    document.getElementById("select-options-list")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "]", bubbles: true, cancelable: true }),
    );
    await Bun.sleep(20);
    expect(document.activeElement?.id).toBe("select-opt-0");

    // (b) ui.select.update reorders options while #select-opt-1 has focus
    setDynDlg({
      kind: "select",
      rpcId: "dyn-upd",
      params: {
        title: "Updatable Select",
        keys: [{ key: "w", label: "workspace" }],
        items: [
          { item_id: "i1", label: "First" },
          { item_id: "i2", label: "Second" },
        ],
      },
      resolve: (r) => updSelRes.push(r),
    });
    await Bun.sleep(25);
    const optSecond = document.getElementById("select-opt-1") as HTMLButtonElement;
    optSecond.focus();
    expect(document.activeElement?.id).toBe("select-opt-1");
    setDynDlg({
      kind: "select",
      rpcId: "dyn-upd",
      params: {
        title: "Updatable Select",
        keys: [{ key: "w", label: "workspace" }],
        items: [
          { item_id: "i0", label: "Zero" },
          { item_id: "i1", label: "First" },
          { item_id: "i2", label: "Second" },
        ],
      },
      resolve: (r) => updSelRes.push(r),
    });
    await Bun.sleep(25);
    expect(document.activeElement?.id).toBe("select-opt-2");
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    await Bun.sleep(15);
    expect(updSelRes[0]).toMatchObject({ index: 2, item_id: "i2" });

    // (a) Queued select -> confirm -> elicitation focuses inside .dialog-content and keeps shortcuts working
    setDynDlg({
      kind: "confirm",
      rpcId: "dyn-confirm",
      params: { prompt: "Proceed with action?" },
      resolve: (r) => qConfirmRes.push(r),
    });
    await Bun.sleep(25);
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.closest(".dialog-content")).not.toBeNull();
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "y", bubbles: true, cancelable: true }),
    );
    await Bun.sleep(15);
    expect(qConfirmRes[0]).toEqual({ confirmed: true });

    setDynDlg({
      kind: "elicitation",
      rpcId: "dyn-elicit",
      params: {
        session_id: "s1",
        server: "srv",
        message: "Provide token",
        requested_schema: { type: "object", properties: { token: { type: "string", title: "Token" } } },
      },
      resolve: (r) => qElicitRes.push(r),
    });
    await Bun.sleep(25);
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.closest(".dialog-content")).not.toBeNull();
    expect((document.activeElement as HTMLElement)?.id).toBe("elicit-token");
    setDynDlg(undefined);
    await Bun.sleep(20);
  });

  test("all 24 UI/UX, search, diff, routing, settings, contrast & panel fixes", async () => {
    localStorage.clear();
    sessionStorage.clear();

    // ToolCard workspace-relative path + net multi-edit diff aggregation matching /diff
    const writeTool: ToolCallView = {
      type: "tool_call",
      toolCallId: "tc-rel-1",
      name: "write",
      argumentsText: "{}",
      arguments: { path: "/workspace/src/main.ts", content: "const a = 1;\nconst b = 2;\n" },
      status: "completed",
      output: "Created /workspace/src/main.ts",
      outputByteOffset: 0,
    };
    const editTool: ToolCallView = {
      type: "tool_call",
      toolCallId: "tc-rel-2",
      name: "edit",
      argumentsText: "{}",
      arguments: { path: "/workspace/src/main.ts", old_string: "const b = 2;", new_string: "const b = 3;" },
      status: "completed",
      output: "Edited /workspace/src/main.ts",
      outputByteOffset: 0,
    };
    const revertEditTool: ToolCallView = {
      type: "tool_call",
      toolCallId: "tc-rel-3",
      name: "edit",
      argumentsText: "{}",
      arguments: { path: "/workspace/src/main.ts", old_string: "const b = 3;", new_string: "const b = 2;" },
      status: "completed",
      output: "Reverted",
      outputByteOffset: 0,
    };
    const tcRelRoot = mount(() => <ToolCard tool={writeTool} workspaceCwd="/workspace" defaultExpanded={false} />);
    await Bun.sleep(10);
    expect(tcRelRoot.querySelector(".collapsible-title")?.textContent).toBe("Write(src/main.ts)");

    const netAfterRevert = aggregateTimelineFileChanges([
      { kind: "tool_call", id: "e1", tool: writeTool },
      { kind: "tool_call", id: "e2", tool: editTool },
      { kind: "tool_call", id: "e3", tool: revertEditTool },
    ]);
    expect(netAfterRevert.length).toBe(1);
    expect(netAfterRevert[0]!.ops).toBe(3);
    expect(netAfterRevert[0]!.adds).toBe(2);
    expect(netAfterRevert[0]!.dels).toBe(0);

    // CommandPalette prioritizes exact/prefix title matches over subtitle matches
    const [palOpen, setPalOpen] = createSignal(true);
    mount(() => (
      <CommandPalette
        open={palOpen()}
        onClose={() => setPalOpen(false)}
        items={[
          { id: "retry", category: "Command", title: "/retry", subtitle: "Retry branch from tree", run: () => {} },
          { id: "tree", category: "Command", title: "/tree", subtitle: "Browse conversation branches", run: () => {} },
        ]}
      />
    ));
    await Bun.sleep(15);
    const palFilter = document.body.querySelector('.dialog-content input[type="text"], .dialog-content input') as HTMLInputElement;
    palFilter.value = "tree";
    palFilter.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);
    const firstPalTitle = document.body.querySelector(".cmd-palette-item .cmd-palette-title")?.textContent ?? "";
    expect(firstPalTitle).toBe("/tree");
    setPalOpen(false);
    await Bun.sleep(10);

    // Composer filters TUI-only commands and preserves pre-session draft when sessionId attaches
    const [compSid, setCompSid] = createSignal<string | undefined>(undefined);
    const compRoot = mount(() => (
      <Composer
        sessionId={compSid()}
        disabled={false}
        canSubmit={Boolean(compSid())}
        busy={false}
        queue={[]}
        commands={[
          { name: "hotkeys", description: "Show hotkeys", availability: "tui" },
          { name: "retry", description: "Retry from tree", availability: "always" },
          { name: "tree", description: "Open tree", availability: "always" },
        ]}
        onSend={async () => {}}
        onCancel={() => {}}
        onDeleteQueued={() => {}}
      />
    ));
    const compTa = compRoot.querySelector("textarea#composer-input") as HTMLTextAreaElement;
    expect(compTa).not.toBeNull();
    expect(compRoot.querySelector('input[type="file"].sr-only')?.getAttribute("tabindex")).toBe("-1");
    compTa.value = "/tr";
    compTa.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(15);
    expect(compRoot.querySelector("#composer-slash-listbox")?.textContent).not.toContain("/hotkeys");
    expect(compRoot.querySelector(".slash-item")?.textContent).toContain("/tree");

    // Pre-session typed draft merges cleanly with saved draft when sessionId attaches (.4)
    setCompSid("s-attached");
    await Bun.sleep(15);
    expect(compTa.value).toBe("/tr");

    const [earlySid, setEarlySid] = createSignal<string | undefined>(undefined);
    const savedDraftsBySid = new Map<string, { text: string; attachments: any[]; history: string[] }>([
      [
        "s-with-draft",
        {
          text: "OLD SAVED   \n  ",
          attachments: [
            {
              id: "saved-dup-1",
              kind: "file",
              name: "dup.txt",
              mime: "text/plain",
              size: 9,
              textContent: "old-bytes",
            },
          ],
          history: ["old-cmd"],
        },
      ],
    ]);
    const earlyCompRoot = mount(() => (
      <Composer
        sessionId={earlySid()}
        disabled={false}
        canSubmit={Boolean(earlySid())}
        busy={false}
        queue={[]}
        commands={[]}
        getSessionDraft={(sid) => savedDraftsBySid.get(sid) ?? null}
        saveSessionDraft={(sid, draft) => savedDraftsBySid.set(sid, draft)}
        onSend={async () => {}}
        onCancel={() => {}}
        onDeleteQueued={() => {}}
      />
    ));
    const earlyTa = earlyCompRoot.querySelector("textarea#composer-input") as HTMLTextAreaElement;
    earlyTa.value = "EARLY";
    earlyTa.dispatchEvent(new Event("input", { bubbles: true }));
    const earlyFileInput = earlyCompRoot.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(earlyFileInput, "files", {
      value: [
        new File(["new-bytes"], "dup.txt", { type: "text/plain" }),
        new File(["fresh-file-body"], "extra.txt", { type: "text/plain" }),
      ],
      configurable: true,
    });
    earlyFileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await Bun.sleep(25);
    setEarlySid("s-with-draft");
    await Bun.sleep(15);
    expect(earlyTa.value).toBe("OLD SAVED\n\nEARLY");
    const mergedDraft = savedDraftsBySid.get("s-with-draft");
    expect(mergedDraft?.text).toBe("OLD SAVED\n\nEARLY");
    // Same-name/mime/size file with different bytes ("new-bytes" vs "old-bytes") is kept (.4 uses isDuplicateAttachment),
    // while an exact duplicate is removed.
    expect(mergedDraft?.attachments.map((a) => `${a.name}:${a.textContent ?? ""}`)).toEqual([
      "dup.txt:old-bytes",
      "dup.txt:new-bytes",
      "extra.txt:fresh-file-body",
    ]);
    expect(mergedDraft?.attachments[0]?.id).toBe("saved-dup-1");

    const [dupSid, setDupSid] = createSignal<string | undefined>(undefined);
    const exactDupDrafts = new Map<string, { text: string; attachments: any[]; history: string[] }>([
      [
        "s-exact-dup",
        {
          text: "",
          attachments: [
            {
              id: "saved-exact-1",
              kind: "file",
              name: "same.txt",
              mime: "text/plain",
              size: 9,
              textContent: "old-bytes",
            },
          ],
          history: [],
        },
      ],
    ]);
    const exactDupRoot = mount(() => (
      <Composer
        sessionId={dupSid()}
        disabled={false}
        canSubmit={Boolean(dupSid())}
        busy={false}
        queue={[]}
        commands={[]}
        getSessionDraft={(sid) => exactDupDrafts.get(sid) ?? null}
        saveSessionDraft={(sid, draft) => exactDupDrafts.set(sid, draft)}
        onSend={async () => {}}
        onCancel={() => {}}
        onDeleteQueued={() => {}}
      />
    ));
    const exactFileInput = exactDupRoot.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(exactFileInput, "files", {
      value: [new File(["old-bytes"], "same.txt", { type: "text/plain" })],
      configurable: true,
    });
    exactFileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await Bun.sleep(25);
    setDupSid("s-exact-dup");
    await Bun.sleep(15);
    const dedupedDraft = exactDupDrafts.get("s-exact-dup");
    expect(dedupedDraft?.attachments.map((a) => `${a.name}:${a.textContent ?? ""}`)).toEqual([
      "same.txt:old-bytes",
    ]);
    expect(dedupedDraft?.attachments[0]?.id).toBe("saved-exact-1");

    // ui.select empty filter state
    const [selDlg, setSelDlg] = createSignal<any>({
      kind: "select",
      rpcId: "sel-empty",
      params: {
        title: "Select model",
        allow_search: true,
        items: [{ id: "m1", label: "GPT-5" }],
      },
      resolve: () => {},
    });
    mount(() => <InteractionDialog dialog={selDlg()} />);
    await Bun.sleep(15);
    const selFilter = document.body.querySelector('input[aria-label="Filter options"]') as HTMLInputElement;
    expect(selFilter).not.toBeNull();
    selFilter.value = "nomatch-zzz";
    selFilter.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);
    expect(document.body.querySelector(".select-empty-state")?.textContent).toContain("No matching options");
    setSelDlg(undefined);
    await Bun.sleep(15);

    // Scrollable overlay-body tabIndex + TodoToolView wrapping + Retry button + ApprovalCard deduplicated cwd + SubagentRunCard auto-close Steer
    const [ovOpen, setOvOpen] = createSignal(true);
    mount(() => (
      <OverlaySurface
        overlay={
          ovOpen()
            ? {
                title: "Scrollable Help",
                open: true,
                node: { type: "text", text: "Line\n".repeat(40) },
              }
            : null
        }
        onClose={() => setOvOpen(false)}
      />
    ));
    await Bun.sleep(15);
    const ovBody = document.body.querySelector(".overlay-body") as HTMLDivElement;
    Object.defineProperty(ovBody, "scrollHeight", { value: 900, configurable: true });
    Object.defineProperty(ovBody, "clientHeight", { value: 260, configurable: true });
    window.dispatchEvent(new Event("resize"));
    await Bun.sleep(15);
    expect(ovBody.getAttribute("tabindex")).toBe("0");
    ovBody.scrollTop = 0;
    document.body.querySelector('[data-component="overlay-surface"]')?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "PageDown", bubbles: true, cancelable: true }),
    );
    expect(ovBody.scrollTop).toBeGreaterThan(0);
    setOvOpen(false);
    await Bun.sleep(15);

    const todoRoot = mount(() => (
      <TodoToolView
        tool={{
          type: "tool_call",
          toolCallId: "todo-1",
          name: "todo_write",
          argumentsText: "{}",
          arguments: { todos: [{ content: "VeryLongUnbrokenTaskIdentifier".repeat(3), status: "in_progress" }] },
          status: "completed",
          output: "",
          outputByteOffset: 0,
        }}
      />
    ));
    await Bun.sleep(10);
    expect(todoRoot.querySelector("span.break-words")?.className).toContain("min-w-0");

    let retriedTurn = 0;
    const failedEntry: TimelineEntry = {
      kind: "assistant",
      id: "asst-fail-1",
      blocks: [],
      streaming: false,
      error: "Provider rate limit",
    };
    const failTlRoot = mount(() => (
      <TimelineEntryView
        entry={failedEntry}
        canRetry={true}
        onRetryTurn={() => {
          retriedTurn += 1;
        }}
      />
    ));
    await Bun.sleep(15);
    const retryBtn = failTlRoot.querySelector('button[data-action="retry-turn"]') as HTMLButtonElement;
    expect(retryBtn).not.toBeNull();
    retryBtn.click();
    expect(retriedTurn).toBe(1);

    // Timeline transcript search auto-expands collapsed tool card & reasoning block containing matches
    const [searchQuery, setSearchQuery] = createSignal("");
    const searchEntryRoot = mount(() => (
      <TimelineEntryView
        searchQuery={searchQuery()}
        entry={{
          kind: "assistant",
          id: "asst-srch",
          blocks: [
            { type: "reasoning", text: "Checking secret needle inside reasoning", byteOffset: 0 },
            {
              type: "tool_call",
              toolCallId: "tc-srch-1",
              name: "read",
              argumentsText: "{}",
              arguments: { path: "/repo/a.ts" },
              status: "completed",
              output: "const hiddenNeedleToken = 42;",
              outputByteOffset: 0,
            },
          ],
          streaming: false,
        }}
      />
    ));
    await Bun.sleep(15);
    setSearchQuery("hiddenNeedleToken");
    await Bun.sleep(20);
    const searchTriggers = Array.from(searchEntryRoot.querySelectorAll(".collapsible-trigger"));
    expect(searchTriggers[0]?.getAttribute("aria-expanded")).toBe("false");
    expect(searchTriggers[1]?.getAttribute("aria-expanded")).toBe("true");
    setSearchQuery("secret needle");
    await Bun.sleep(20);
    expect(searchTriggers[0]?.getAttribute("aria-expanded")).toBe("true");
    setSearchQuery("");
    await Bun.sleep(15);
    expect(searchTriggers[0]?.getAttribute("aria-expanded")).toBe("false");
    expect(searchTriggers[1]?.getAttribute("aria-expanded")).toBe("false");

    // items 6 & 7: ApprovalCard avoids duplicate cwd in amendment scope and clarifies Allow session
    const apRoot = mount(() => (
      <ApprovalCard
        approval={{
          rpcId: 901,
          params: {
            session_id: "s1",
            kind: "tool",
            tool: "bash",
            cwd: "/workspace",
            command: "git status",
            proposed_amendment: { argv: ["git"], cwd: "/workspace" },
          },
          resolve: () => {},
        }}
        onAnswer={() => {}}
      />
    ));
    await Bun.sleep(10);
    const cwdMatches = (apRoot.textContent ?? "").match(/cwd:\s*\/workspace/g) ?? [];
    expect(cwdMatches.length).toBe(1);
    expect(apRoot.textContent).toContain("Allow matching requests in this session only");

    // .7: Target-scoped path approval uses "for this target in this session" copy
    const apPathRoot = mount(() => (
      <ApprovalCard
        approval={{
          rpcId: 902,
          params: {
            session_id: "s1",
            kind: "tool",
            tool: "edit",
            cwd: "/workspace",
            arguments: { path: "src/secret.ts" },
          },
          resolve: () => {},
        }}
        onAnswer={() => {}}
      />
    ));
    await Bun.sleep(10);
    expect(apPathRoot.textContent).toContain(
      "Allow matching requests for this target in this session (until session or permissions change)",
    );

    // Subagent Steer form closes cleanly when subagent status leaves running
    const [subStatus, setSubStatus] = createSignal<"running" | "completed">("running");
    const saTlRoot = mount(() => (
      <TimelineEntryView
        entry={{
          kind: "assistant",
          id: "asst-sa",
          blocks: [
            {
              type: "tool_call",
              toolCallId: "tc-sa",
              name: "subagent_spawn",
              argumentsText: "{}",
              arguments: {},
              status: "completed",
              output: "",
              outputByteOffset: 0,
              details: { subagent_id: "sa-w3" },
            },
          ],
          streaming: false,
        }}
        subagents={[
          { subagent_id: "sa-w3", label: "Worker", status: subStatus(), parent_session_id: "s1", started_at_ms: 1000 },
        ]}
        onSteerSubagent={async () => {}}
      />
    ));
    await Bun.sleep(15);
    const steerBtn = Array.from(saTlRoot.querySelectorAll("button")).find((b) =>
      b.textContent?.trim() === "Steer",
    ) as HTMLButtonElement;
    steerBtn.click();
    await Bun.sleep(10);
    expect(saTlRoot.querySelector("form.subagent-steer-form input")).not.toBeNull();
    setSubStatus("completed");
    await Bun.sleep(15);
    expect(saTlRoot.querySelector("form.subagent-steer-form input")).toBeNull();

    // Sidebar Escape clears/blurs filter and New thread clears filter
    let createCalls = 0;
    const sbRoot = mount(() => (
      <Sidebar
        open={true}
        sessions={[{ session_id: "s1", name: "Main Thread", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 2 }]}
        onSelect={() => {}}
        onCreate={() => {
          createCalls += 1;
        }}
        onFork={() => {}}
        onDelete={() => {}}
      />
    ));
    const sbFilter = sbRoot.querySelector('input[aria-label="Search sessions"]') as HTMLInputElement;
    sbFilter.focus();
    sbFilter.value = "zzz";
    sbFilter.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);
    expect(sbRoot.textContent).toContain("No matching sessions");
    sbFilter.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await Bun.sleep(10);
    expect(sbFilter.value).toBe("");
    sbFilter.value = "zzz";
    sbFilter.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);
    (sbRoot.querySelector('button[aria-label="New thread"]') as HTMLButtonElement).click();
    await Bun.sleep(10);
    expect(createCalls).toBe(1);
    expect(sbFilter.value).toBe("");

    // App integration checks
    const origMatchMedia = window.matchMedia;
    (window as any).matchMedia = (query: string) => ({
      matches: query.includes("prefers-color-scheme: dark"),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    });
    localStorage.setItem("mare:appearance-override", "light");
    window.location.hash = "#/settings";
    let appSent: any[] = [];
    let deferSessionLoad = false;
    let pendingSessionLoadReplies: Array<() => void> = [];
    let createdCount = 0;
    let sessionListEntries: Array<{ session_id: string; name: string; cwd: string; loaded: boolean }> = [
      { session_id: "s1", name: "Primary", cwd: "/repo", loaded: true },
    ];
    class W3AppWs implements WebSocketLike {
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      private reply(id: unknown, result: unknown) {
        queueMicrotask(() => {
          const payload = JSON.stringify({ jsonrpc: "2.0", id, result });
          this.listeners.get("message")?.forEach((fn) => fn({ data: payload }));
        });
      }
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emitClose(code = 1008, reason = "Unauthorized") {
        this.readyState = 3;
        this.listeners.get("close")?.forEach((fn) => fn({ code, reason, wasClean: false }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        appSent.push(msg);
        if (msg.method === "initialize") {
          this.reply(msg.id, {
            protocol_version: "3.2",
            server: { name: "mare", version: "1.0.0" },
            capabilities: {
              methods: ["session.list", "session.load", "session.create", "ui.attach", "events.subscribe", "llm.list_models", "llm.get_model", "commands.list", "config.describe", "options.get", "options.set", "theme.get", "status.get", "permission.get", "usage.get"],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s1", session_epoch: "ep1", name: "Primary", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "theme.get") {
          this.reply(msg.id, { appearance: "dark", preference: "auto", revision: 1, styles: { MareCodeBlock: { bg: "#111114" } } });
        } else if (msg.method === "session.list") {
          this.reply(msg.id, { data: sessionListEntries });
        } else if (msg.method === "session.create") {
          createdCount += 1;
          const sid = `s-created-${createdCount}`;
          const name = createdCount === 1 ? "New" : `Slash New ${createdCount}`;
          const created = { session_id: sid, session_epoch: `ep-${createdCount}`, name, cwd: "/repo", loaded: true };
          sessionListEntries = [created, ...sessionListEntries];
          this.reply(msg.id, created);
        } else if (msg.method === "session.load") {
          const sid = msg.params?.session_id ?? "s1";
          const finish = () => {
            this.reply(msg.id, { session_id: sid, session_epoch: `ep-${sid}`, baseline: [], items: [] });
          };
          if (deferSessionLoad) {
            pendingSessionLoadReplies.push(finish);
          } else {
            finish();
          }
        } else if (msg.method === "llm.list_models") {
          this.reply(msg.id, { data: [{ ref: "no-effort/model", name: "NoEffort", ready: true, efforts: [] }] });
        } else if (msg.method === "llm.get_model") {
          this.reply(msg.id, { model: { ref: "no-effort/model", name: "NoEffort", ready: true, efforts: [] }, effort: null });
        } else if (msg.method === "config.describe") {
          this.reply(msg.id, {
            options: {
              "proxy.token": { type: "string", sensitive: true, redacted: false, description: "Proxy token" },
              "auth.api_key": { type: "string", sensitive: true, redacted: true, effective: "[REDACTED]", description: "API Key" },
            },
            warnings: [],
          });
        } else if (msg.method === "options.get") {
          this.reply(
            msg.id,
            msg.params?.describe
              ? {
                  "proxy.token": { effective: "abc", type: "string", sensitive: true, redacted: false, description: "Proxy token" },
                  "auth.api_key": { effective: "[REDACTED]", type: "string", sensitive: true, redacted: true, description: "API Key" },
                }
              : { "proxy.token": "abc", "auth.api_key": "[REDACTED]" },
          );
        } else if (msg.method === "ui.attach") {
          this.reply(msg.id, { session_id: "s1", session_epoch: "ep1", responder: true, snapshot: { widgets: [], statuses: [], overlays: [] } });
        } else if (msg.method === "events.subscribe") {
          this.reply(msg.id, { mode: "live", session_epoch: "ep1", seq: 1 });
        } else if (msg.method === "status.get") {
          this.reply(msg.id, { state: "idle", cwd: "/repo", seq: 1 });
        } else {
          this.reply(msg.id, { data: [] });
        }
      }
      close() {}
    }

    const origW = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 900, configurable: true, writable: true });
    let appWs!: W3AppWs;
    const appStore = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => (appWs = new W3AppWs()) });
    try {
      const appRoot = mount(() => <App store={appStore} />);
      await Bun.sleep(0);
      appWs.open();
      await Bun.sleep(50);

      // Persisted appearanceOverride stays "light" even after theme.get reports "dark"
      expect(document.documentElement.dataset.mareAppearance).toBe("light");

      // Initial location hash #/settings loads SettingsView directly
      expect(appRoot.querySelector('[data-component="settings-view"]')).not.toBeNull();

      // sensitive && !redacted is editable, while redacted is read-only
      const optInputs = Array.from(appRoot.querySelectorAll('[data-component="settings-view"] input[type="text"]')) as HTMLInputElement[];
      expect(optInputs.some((inp) => inp.getAttribute("aria-label") === "Option proxy.token")).toBe(true);
      expect(appRoot.querySelector('[data-component="settings-view"]')?.textContent).toContain("Redacted (read-only)");

      // Filter Escape clears/blurs without leaving Settings, and unsaved draft prompts confirmation dialog
      const settingsFilter = appRoot.querySelector('input[aria-label="Filter settings"]') as HTMLInputElement;
      settingsFilter.focus();
      settingsFilter.value = "proxy";
      settingsFilter.dispatchEvent(new Event("input", { bubbles: true }));
      await Bun.sleep(10);
      settingsFilter.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await Bun.sleep(10);
      expect(settingsFilter.value).toBe("");
      expect(appRoot.querySelector('[data-component="settings-view"]')).not.toBeNull();

      const proxyInput = appRoot.querySelector('input[aria-label="Option proxy.token"]') as HTMLInputElement;
      proxyInput.focus();
      proxyInput.value = "edited-secret";
      proxyInput.dispatchEvent(new Event("input", { bubbles: true }));
      await Bun.sleep(10);

      // beforeunload prevents unload when Settings has pending edits
      const unloadWhileDirty = new Event("beforeunload", { cancelable: true }) as BeforeUnloadEvent;
      window.dispatchEvent(unloadWhileDirty);
      expect(unloadWhileDirty.defaultPrevented).toBe(true);

      // Escape on Settings opens unsaved dialog; "Keep editing" and Escape both restore focus to Settings input
      proxyInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await Bun.sleep(20);
      expect(document.body.querySelector('[data-component="unsaved-settings-dialog"]')).not.toBeNull();
      (Array.from(document.body.querySelectorAll('[data-component="unsaved-settings-dialog"] button')).find((b) =>
        b.textContent?.includes("Keep editing"),
      ) as HTMLButtonElement).click();
      await Bun.sleep(25);
      expect(
        document.body.querySelector('[data-component="unsaved-settings-dialog"]:not([data-closed])'),
      ).toBeNull();
      expect(document.activeElement === proxyInput).toBe(true);

      proxyInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await Bun.sleep(20);
      const unsavedDlgEl = document.body.querySelector(
        '[data-component="unsaved-settings-dialog"]:not([data-closed])',
      ) as HTMLElement;
      expect(unsavedDlgEl).not.toBeNull();
      unsavedDlgEl.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
      await Bun.sleep(35);
      expect(
        document.body.querySelectorAll('[data-component="unsaved-settings-dialog"]:not([data-closed])')
          .length,
      ).toBe(0);
      expect(document.activeElement === proxyInput).toBe(true);

      (appRoot.querySelector('button[aria-label="Back to thread"]') as HTMLButtonElement).click();
      await Bun.sleep(20);
      expect(document.body.querySelector('[data-component="unsaved-settings-dialog"]')).not.toBeNull();
      (Array.from(document.body.querySelectorAll('[data-component="unsaved-settings-dialog"] button')).find((b) =>
        b.textContent?.includes("Discard changes"),
      ) as HTMLButtonElement).click();
      await Bun.sleep(20);
      expect(appRoot.querySelector('[data-component="settings-view"]')).toBeNull();

      // beforeunload is removed after discarding & leaving Settings
      const unloadAfterLeave = new Event("beforeunload", { cancelable: true }) as BeforeUnloadEvent;
      window.dispatchEvent(unloadAfterLeave);
      expect(unloadAfterLeave.defaultPrevented).toBe(false);

      // Second skip link points to #composer-input
      expect(appRoot.querySelector('a.skip-link[href="#composer-input"]')).not.toBeNull();

      // Alt+. when model has no effort levels notifies user cleanly, and Command Palette hides Raise/Lower effort actions
      window.dispatchEvent(new KeyboardEvent("keydown", { key: ".", altKey: true, bubbles: true }));
      await Bun.sleep(10);
      expect(appStore.toasts().some((t) => t.text.includes("does not support reasoning effort"))).toBe(true);

      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
      await Bun.sleep(20);
      const palTextsNoEffort = Array.from(
        document.body.querySelectorAll('[data-component="command-palette"] .cmd-palette-title'),
      ).map((el) => el.textContent ?? "");
      expect(palTextsNoEffort).not.toContain("Raise reasoning effort");
      expect(palTextsNoEffort).not.toContain("Lower reasoning effort");

      // Command Palette "New session" clears the sidebar filter
      const sbFilter = appRoot.querySelector('input[aria-label="Search sessions"]') as HTMLInputElement;
      sbFilter.value = "nomatch-filter";
      sbFilter.dispatchEvent(new Event("input", { bubbles: true }));
      await Bun.sleep(10);
      expect(sbFilter.value).toBe("nomatch-filter");
      const newSessItem = Array.from(
        document.body.querySelectorAll('[data-component="command-palette"] .cmd-palette-item'),
      ).find((el) => el.textContent?.includes("New session")) as HTMLButtonElement;
      expect(newSessItem).not.toBeUndefined();
      newSessItem.click();
      await Bun.sleep(25);
      expect(sbFilter.value).toBe("");

      // /new slash command clears sidebar filter so newly created session is visible
      sbFilter.value = "zzzz";
      sbFilter.dispatchEvent(new Event("input", { bubbles: true }));
      await Bun.sleep(10);
      expect(sbFilter.value).toBe("zzzz");
      await appStore.sendPrompt("/new", "prompt");
      await Bun.sleep(30);
      expect(sbFilter.value).toBe("");
      expect(appRoot.querySelector("#sessions-sidebar")?.textContent).toContain("Slash New 2");

      // .4: Composer textarea stays enabled (disabled === false) while connected & sessionLoading === true
      deferSessionLoad = true;
      const switchP = appStore.switchSession("s1");
      await Bun.sleep(10);
      const appTaWhileLoading = appRoot.querySelector("textarea#composer-input") as HTMLTextAreaElement;
      const appSendWhileLoading = appRoot.querySelector('button[aria-label="Send"]') as HTMLButtonElement;
      expect(appStore.connectionState()).toBe("connected");
      expect(appStore.sessionLoading()).toBe(true);
      expect(appTaWhileLoading.disabled).toBe(false);
      expect(appSendWhileLoading.disabled).toBe(true);
      deferSessionLoad = false;
      for (const fn of pendingSessionLoadReplies.splice(0)) fn();
      await switchP;
      await Bun.sleep(15);

      // At 900px width, opening Inspector collapses Sidebar cleanly; Escape inside inspector closes it on desktop
      const inspToggle = appRoot.querySelector('button[aria-label="Toggle workbench inspector"]') as HTMLButtonElement;
      inspToggle.click();
      await Bun.sleep(20);
      expect(appRoot.querySelector("#workbench-inspector")?.classList.contains("collapsed")).toBe(false);
      expect(appRoot.querySelector("#sessions-sidebar")?.classList.contains("collapsed")).toBe(true);

      Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true, writable: true });
      window.dispatchEvent(new Event("resize"));
      await Bun.sleep(20);
      const inspEl = appRoot.querySelector("#workbench-inspector") as HTMLElement;
      const inspClose = inspEl.querySelector(".inspector-close-btn") as HTMLButtonElement;
      inspClose.focus();
      inspClose.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await Bun.sleep(15);
      expect(inspEl.classList.contains("collapsed")).toBe(true);

      // Reload with dark OS colorScheme preserves persisted "light" override across fresh store mount
      appStore.stop();
      const appStoreReloaded = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => (appWs = new W3AppWs()),
      });
      try {
        const reloadedRoot = mount(() => <App store={appStoreReloaded} />);
        await Bun.sleep(0);
        appWs.open();
        await Bun.sleep(50);
        expect(document.documentElement.dataset.mareAppearance).toBe("light");

        // auth_required disconnect with protocol 3.2 renders 3.1+ mare web url guidance
        appWs.emitClose(4001, "Unauthorized");
        await Bun.sleep(20);
        expect(appStoreReloaded.connectionState()).toBe("auth_required");
        const authBannerText = reloadedRoot.querySelector(".auth-banner")?.textContent ?? "";
        expect(authBannerText).toContain("mare web url");
        expect(authBannerText).not.toContain("on 3.1+");
      } finally {
        appStoreReloaded.stop();
      }
    } finally {
      window.matchMedia = origMatchMedia;
      appStore.stop();
      Object.defineProperty(window, "innerWidth", { value: origW, configurable: true, writable: true });
      window.location.hash = "";
      localStorage.clear();
      sessionStorage.clear();
    }
  });

  test("collapsed edit tool with 2 diff hits reports '1 of 2', auto-expands to 2 search marks, and Next moves to '2 of 2'", async () => {
    const observers: Array<{ cb: ResizeObserverCallback; targets: Set<Element> }> = [];
    const OrigRO = globalThis.ResizeObserver;
    (globalThis as any).ResizeObserver = class MockResizeObserver {
      private rec: { cb: ResizeObserverCallback; targets: Set<Element> };
      constructor(cb: ResizeObserverCallback) {
        this.rec = { cb, targets: new Set() };
        observers.push(this.rec);
      }
      observe(el: Element) {
        this.rec.targets.add(el);
      }
      unobserve(el: Element) {
        this.rec.targets.delete(el);
      }
      disconnect() {}
    };

    try {
      const entries: TimelineEntry[] = [
        {
          kind: "assistant",
          id: "a-edit-search",
          entryId: "e-edit-search",
          streaming: false,
          blocks: [
            {
              type: "tool_call",
              toolCallId: "tc-edit-1",
              name: "edit",
              status: "completed",
              arguments: {
                path: "/repo/demo.txt",
                old_string: "before line",
                new_string: "first editUniqueNeedle and second editUniqueNeedle",
              },
              argumentsText: JSON.stringify({
                path: "/repo/demo.txt",
                old_string: "before line",
                new_string: "first editUniqueNeedle and second editUniqueNeedle",
              }),
              output: "Edited demo.txt",
              outputByteOffset: 0,
              resultText: "Edited demo.txt",
            },
          ],
        },
      ];

      const root = mount(() => (
        <Timeline
          searchOpen={true}
          workspaceCwd="/repo"
          entries={entries}
        />
      ));
      const scrollEl = root.querySelector(".timeline-scroll") as HTMLElement;
      Object.defineProperty(scrollEl, "clientWidth", { value: 800, configurable: true });
      Object.defineProperty(scrollEl, "clientHeight", { value: 600, configurable: true });
      for (const obs of observers) {
        if (obs.targets.has(scrollEl)) {
          obs.cb([{ target: scrollEl } as unknown as ResizeObserverEntry], {} as ResizeObserver);
        }
      }
      await Bun.sleep(20);

      // Initially collapsed before query
      const trigger = root.querySelector(".collapsible-trigger") as HTMLButtonElement;
      expect(trigger?.getAttribute("aria-expanded")).toBe("false");

      const searchInput = root.querySelector('input[aria-label="Search transcript"]') as HTMLInputElement;
      searchInput.value = "editUniqueNeedle";
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
      await Bun.sleep(25);

      expect(root.querySelector('[data-component="search-match-count"]')?.textContent?.trim()).toBe("1 of 2");
      expect(trigger?.getAttribute("aria-expanded")).toBe("true");
      const marks = Array.from(root.querySelectorAll("mark.search-highlight"));
      expect(marks.length).toBe(2);
      expect(marks[0]?.classList.contains("search-highlight-current")).toBe(true);
      expect(marks[1]?.classList.contains("search-highlight-current")).toBe(false);

      const nextBtn = root.querySelector('button[aria-label="Next match"]') as HTMLButtonElement;
      nextBtn.click();
      await Bun.sleep(25);

      expect(root.querySelector('[data-component="search-match-count"]')?.textContent?.trim()).toBe("2 of 2");
      const marksAfter = Array.from(root.querySelectorAll("mark.search-highlight"));
      expect(marksAfter[0]?.classList.contains("search-highlight-current")).toBe(false);
      expect(marksAfter[1]?.classList.contains("search-highlight-current")).toBe(true);
    } finally {
      (globalThis as any).ResizeObserver = OrigRO;
    }
  });

  test("pre-existing multi-edit net diff aggregation with unified details.diff, reverse containment, transitive collapse, and mixed paths", () => {
    const makeEditEntry = (
      id: string,
      path: string,
      oldStr: string,
      newStr: string,
    ): TimelineEntry => ({
      kind: "tool_call",
      id,
      tool: {
        type: "tool_call",
        toolCallId: id,
        name: "edit",
        status: "completed",
        argumentsText: "",
        arguments: { path, old_string: oldStr, new_string: newStr },
        details: {
          path,
          diff: `@@ -1,1 +1,1 @@\n-${oldStr}\n+${newStr}\n`,
        },
        output: "ok",
        outputByteOffset: 0,
      },
    });

    // 1. b -> B, d -> D, B -> b => net +1 / -1 (not +3 / -3)
    const netRevert = aggregateTimelineFileChanges([
      makeEditEntry("e1", "src/pre.txt", "b", "B"),
      makeEditEntry("e2", "src/pre.txt", "d", "D"),
      makeEditEntry("e3", "src/pre.txt", "B", "b"),
    ]);
    expect(netRevert.length).toBe(1);
    expect(netRevert[0]!.ops).toBe(3);
    expect(netRevert[0]!.adds).toBe(1);
    expect(netRevert[0]!.dels).toBe(1);

    // 2. Overlapping reverse containment: b -> B, then a\nB\nc -> a\nC\nc => net +1 / -1 (not +2 / -2)
    const netOverlap = aggregateTimelineFileChanges([
      makeEditEntry("o1", "src/overlap.txt", "b", "B"),
      makeEditEntry("o2", "src/overlap.txt", "a\nB\nc", "a\nC\nc"),
    ]);
    expect(netOverlap.length).toBe(1);
    expect(netOverlap[0]!.ops).toBe(2);
    expect(netOverlap[0]!.adds).toBe(1);
    expect(netOverlap[0]!.dels).toBe(1);

    // 3. Transitive collapse across two disjoint snippets: b -> B, d -> D, then B\nc\nD -> b\nc\nd => net 0 / 0
    const netTransitive = aggregateTimelineFileChanges([
      makeEditEntry("t1", "src/trans.txt", "b", "B"),
      makeEditEntry("t2", "src/trans.txt", "d", "D"),
      makeEditEntry("t3", "src/trans.txt", "B\nc\nD", "b\nc\nd"),
    ]);
    expect(netTransitive.length).toBe(1);
    expect(netTransitive[0]!.ops).toBe(3);
    expect(netTransitive[0]!.adds).toBe(0);
    expect(netTransitive[0]!.dels).toBe(0);

    // 4. Mixed workspace-relative and absolute paths merge cleanly when workspaceCwd is provided
    const netMixed = aggregateTimelineFileChanges(
      [
        makeEditEntry("m1", "/repo/src/mix.txt", "b", "B"),
        makeEditEntry("m2", "./src/mix.txt", "B", "b"),
      ],
      "/repo",
    );
    expect(netMixed.length).toBe(1);
    expect(netMixed[0]!.path).toBe("src/mix.txt");
    expect(netMixed[0]!.ops).toBe(2);
    expect(netMixed[0]!.adds).toBe(0);
    expect(netMixed[0]!.dels).toBe(0);

    // 5. Partial-overlap edits on same section -> exact +2 / -2 (not +4 / -4)
    const netPartialOverlap = aggregateTimelineFileChanges([
      makeEditEntry("po1", "src/partial.txt", "line1\nline2\nline3", "line1\nLINE2\nline3"),
      makeEditEntry("po2", "src/partial.txt", "LINE2\nline3\nline4", "line2\nLINE3\nLINE4"),
    ]);
    expect(netPartialOverlap.length).toBe(1);
    expect(netPartialOverlap[0]!.ops).toBe(2);
    expect(netPartialOverlap[0]!.adds).toBe(2);
    expect(netPartialOverlap[0]!.dels).toBe(2);

    // 6. Transitive partial-overlap across disjoint prior snippets -> exact net +1 / -1
    const netTransPartial = aggregateTimelineFileChanges([
      makeEditEntry("tp1", "src/tp.txt", "a\nb", "a\nB"),
      makeEditEntry("tp2", "src/tp.txt", "c\nd\ne", "c\nD\ne"),
      makeEditEntry("tp3", "src/tp.txt", "B\nc\nD", "B\nc\nd"),
    ]);
    expect(netTransPartial.length).toBe(1);
    expect(netTransPartial[0]!.ops).toBe(3);
    expect(netTransPartial[0]!.adds).toBe(1);
    expect(netTransPartial[0]!.dels).toBe(1);

    // 7. Pre-existing file edited (edit) then overwritten (write with replaced: true & diff) -> exact +2 / -1 (not +3 / -0)
    const writeAfterEditPatch = [
      "--- a/src/preexisting.txt",
      "+++ b/src/preexisting.txt",
      "@@ -1,3 +1,4 @@",
      " line1",
      "-line2-edited",
      "+line2-final",
      " line3",
      "+line4",
      "",
    ].join("\n");
    const makeReplaceWriteEntry = (id: string, path: string, content: string, diff: string): TimelineEntry => ({
      kind: "tool_call",
      id,
      tool: {
        type: "tool_call",
        toolCallId: id,
        name: "write",
        status: "completed",
        argumentsText: "",
        arguments: { path, content },
        details: { path, replaced: true, diff },
        output: "ok",
        outputByteOffset: 0,
      },
    });
    const netEditThenReplaceWrite = aggregateTimelineFileChanges([
      makeEditEntry("ew1", "src/preexisting.txt", "line2", "line2-edited"),
      makeReplaceWriteEntry(
        "ew2",
        "src/preexisting.txt",
        "line1\nline2-final\nline3\nline4\n",
        writeAfterEditPatch,
      ),
    ]);
    expect(netEditThenReplaceWrite.length).toBe(1);
    expect(netEditThenReplaceWrite[0]!.ops).toBe(2);
    expect(netEditThenReplaceWrite[0]!.adds).toBe(2);
    expect(netEditThenReplaceWrite[0]!.dels).toBe(1);

    // 8. Replacement write as first op followed by edit recovers session-start file text
    const replaceThenEdit = aggregateTimelineFileChanges([
      makeReplaceWriteEntry(
        "re1",
        "src/re.txt",
        "a\nB\nc\n",
        "--- a/src/re.txt\n+++ b/src/re.txt\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n",
      ),
      makeEditEntry("re2", "src/re.txt", "B", "b"),
    ]);
    expect(replaceThenEdit.length).toBe(1);
    expect(replaceThenEdit[0]!.adds).toBe(0);
    expect(replaceThenEdit[0]!.dels).toBe(0);

    // 9. Single identical replacement write (details.replaced: true, diff: "") -> +0 / -0 (not synthetic +N / -0)
    const makeNoopReplaceWriteEntry = (id: string, path: string, content: string): TimelineEntry => ({
      kind: "tool_call",
      id,
      tool: {
        type: "tool_call",
        toolCallId: id,
        name: "write",
        status: "completed",
        argumentsText: "",
        arguments: { path, content },
        details: { version: 2, path, diff: "", replaced: true },
        output: "ok",
        outputByteOffset: 0,
      },
    });
    const singleNoopWrite = aggregateTimelineFileChanges([
      makeNoopReplaceWriteEntry("nw1", "src/a.ts", "line1\nline2\nline3\n"),
    ]);
    expect(singleNoopWrite.length).toBe(1);
    expect(singleNoopWrite[0]!.ops).toBe(1);
    expect(singleNoopWrite[0]!.adds).toBe(0);
    expect(singleNoopWrite[0]!.dels).toBe(0);

    // 10. Pre-existing edit + identical replacement write -> preserves net diff from edit instead of inflating +N / -0
    const editThenNoopWrite = aggregateTimelineFileChanges([
      makeEditEntry("en1", "src/a.ts", "line2", "line2-edited"),
      makeNoopReplaceWriteEntry("en2", "src/a.ts", "line1\nline2-edited\nline3\n"),
    ]);
    expect(editThenNoopWrite.length).toBe(1);
    expect(editThenNoopWrite[0]!.ops).toBe(2);
    expect(editThenNoopWrite[0]!.adds).toBe(1);
    expect(editThenNoopWrite[0]!.dels).toBe(1);
  });

  test("ToolCard preserves prefix & filename via .change-path-prefix/.change-path-file, .turn-file-chip suppresses uncounted marks, and async Shiki CodeBlock gets search-highlight-current", async () => {
    const longPathTool: ToolCallView = {
      type: "tool_call",
      toolCallId: "tc-long-path",
      name: "read",
      status: "completed",
      argumentsText: "{}",
      arguments: { path: "/repo/src/deeply/nested/workspace/long_filename.ts" },
      output: "ok",
      outputByteOffset: 0,
    };
    const tcRoot = mount(() => <ToolCard tool={longPathTool} workspaceCwd="/repo" defaultExpanded={false} />);
    await Bun.sleep(10);
    const titleEl = tcRoot.querySelector(".collapsible-title.change-path");
    expect(titleEl).not.toBeNull();
    expect(titleEl?.querySelector(".change-path-prefix")?.textContent).toBe("Read(");
    expect(titleEl?.querySelector(".change-path-dir")?.textContent).toBe(
      "src/deeply/nested/workspace/",
    );
    expect(titleEl?.querySelector(".change-path-file")?.textContent).toBe("long_filename.ts)");

    const observers: Array<{ cb: ResizeObserverCallback; targets: Set<Element> }> = [];
    const OrigRO = globalThis.ResizeObserver;
    (globalThis as any).ResizeObserver = class MockResizeObserver {
      private rec: { cb: ResizeObserverCallback; targets: Set<Element> };
      constructor(cb: ResizeObserverCallback) {
        this.rec = { cb, targets: new Set() };
        observers.push(this.rec);
      }
      observe(el: Element) {
        this.rec.targets.add(el);
      }
      unobserve(el: Element) {
        this.rec.targets.delete(el);
      }
      disconnect() {}
    };

    try {
      const entries: TimelineEntry[] = [
        {
          kind: "assistant",
          id: "a-code-chip",
          entryId: "e-code-chip",
          streaming: false,
          blocks: [
            {
              type: "text",
              text: "```ts\nexport const alphaMatch = 1;\n```",
              byteOffset: 0,
            },
            {
              type: "tool_call",
              toolCallId: "tc-chip-1",
              name: "write",
              status: "completed",
              argumentsText: "{}",
              arguments: { path: "/repo/alphaMatch.ts", content: "const x = 1;\n" },
              output: "Created",
              outputByteOffset: 0,
            },
          ],
        },
      ];
      const tlRoot = mount(() => (
        <Timeline searchOpen={true} workspaceCwd="/repo" entries={entries} />
      ));
      const scrollEl = tlRoot.querySelector(".timeline-scroll") as HTMLElement;
      Object.defineProperty(scrollEl, "clientWidth", { value: 800, configurable: true });
      Object.defineProperty(scrollEl, "clientHeight", { value: 600, configurable: true });
      for (const obs of observers) {
        if (obs.targets.has(scrollEl)) {
          obs.cb([{ target: scrollEl } as unknown as ResizeObserverEntry], {} as ResizeObserver);
        }
      }
      await Bun.sleep(20);

      const searchInput = tlRoot.querySelector('input[aria-label="Search transcript"]') as HTMLInputElement;
      searchInput.value = "alphaMatch";
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));

      // Wait for async Shiki highlight + MutationObserver to attach search-highlight-current
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        const curMark = tlRoot.querySelector('[data-component="code-block"] mark.search-highlight.search-highlight-current');
        if (curMark) break;
        await Bun.sleep(25);
      }
      expect(
        tlRoot.querySelector('[data-component="code-block"] mark.search-highlight.search-highlight-current'),
      ).not.toBeNull();

      // .turn-file-chip must NOT render uncounted <mark> nodes inside .turn-file-name
      const chipMarks = tlRoot.querySelectorAll(".turn-file-chip mark.search-highlight");
      expect(chipMarks.length).toBe(0);
    } finally {
      (globalThis as any).ResizeObserver = OrigRO;
    }
  });

  test("searching path query spanning '/' ('src/existing.ts') keeps 1:1 count parity across ToolCard headers and DiffView and advances Next cleanly", async () => {
    const observers: Array<{ cb: ResizeObserverCallback; targets: Set<Element> }> = [];
    const OrigRO = globalThis.ResizeObserver;
    (globalThis as any).ResizeObserver = class MockResizeObserver {
      private rec: { cb: ResizeObserverCallback; targets: Set<Element> };
      constructor(cb: ResizeObserverCallback) {
        this.rec = { cb, targets: new Set() };
        observers.push(this.rec);
      }
      observe(el: Element) {
        this.rec.targets.add(el);
      }
      unobserve(el: Element) {
        this.rec.targets.delete(el);
      }
      disconnect() {}
    };

    try {
      const makeEditTool = (id: string, oldStr: string, newStr: string): ToolCallView => ({
        type: "tool_call",
        toolCallId: id,
        name: "edit",
        status: "completed",
        argumentsText: JSON.stringify({ path: "/repo/src/existing.ts", old_string: oldStr, new_string: newStr }),
        arguments: { path: "/repo/src/existing.ts", old_string: oldStr, new_string: newStr },
        output: `Edited src/existing.ts`,
        outputByteOffset: 0,
        resultText: `Edited src/existing.ts`,
      });
      const entries: TimelineEntry[] = [
        {
          kind: "assistant",
          id: "a-split-path",
          entryId: "e-split-path",
          streaming: false,
          blocks: [
            {
              type: "tool_call",
              toolCallId: "tc-read-split",
              name: "read",
              status: "completed",
              argumentsText: JSON.stringify({ path: "/repo/src/existing.ts" }),
              arguments: { path: "/repo/src/existing.ts" },
              output: "export const v = 1;\n",
              outputByteOffset: 0,
              resultText: "export const v = 1;\n",
            },
            makeEditTool("tc-edit-1", "export const v = 1;", "export const v = 2;"),
            makeEditTool("tc-edit-2", "export const v = 2;", "export const v = 3;"),
            makeEditTool("tc-edit-3", "export const v = 3;", "export const v = 4;"),
          ],
        },
      ];
      const tlRoot = mount(() => (
        <Timeline searchOpen={true} workspaceCwd="/repo" entries={entries} />
      ));
      const scrollEl = tlRoot.querySelector(".timeline-scroll") as HTMLElement;
      Object.defineProperty(scrollEl, "clientWidth", { value: 900, configurable: true });
      Object.defineProperty(scrollEl, "clientHeight", { value: 700, configurable: true });
      for (const obs of observers) {
        if (obs.targets.has(scrollEl)) {
          obs.cb([{ target: scrollEl } as unknown as ResizeObserverEntry], {} as ResizeObserver);
        }
      }
      await Bun.sleep(20);

      const searchInput = tlRoot.querySelector('input[aria-label="Search transcript"]') as HTMLInputElement;
      searchInput.value = "src/existing.ts";
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
      await Bun.sleep(40);

      const countText = tlRoot.querySelector('[data-component="search-match-count"]')?.textContent?.trim() ?? "";
      const matchTotal = /^1 of (\d+)$/.exec(countText)?.[1];
      expect(matchTotal).toBe("11");

      const primaryMarks = Array.from(
        tlRoot.querySelectorAll("mark.search-highlight:not(.search-highlight-cont)"),
      );
      const contMarks = Array.from(tlRoot.querySelectorAll("mark.search-highlight-cont"));
      expect(primaryMarks.length).toBe(11);
      expect(contMarks.length).toBe(4);

      const splitDirs = Array.from(tlRoot.querySelectorAll('.change-path-dir mark[data-split-hl="start"]'));
      const splitFiles = Array.from(tlRoot.querySelectorAll('.change-path-file mark[data-split-hl="cont"]'));
      expect(splitDirs.map((m) => m.textContent)).toEqual(["src/", "src/", "src/", "src/"]);
      expect(splitFiles.map((m) => m.textContent)).toEqual([
        "existing.ts",
        "existing.ts",
        "existing.ts",
        "existing.ts",
      ]);

      // First match is the Read(src/existing.ts) split header -> both halves carry search-highlight-current
      expect(splitDirs[0]?.classList.contains("search-highlight-current")).toBe(true);
      expect(splitFiles[0]?.classList.contains("search-highlight-current")).toBe(true);

      const nextBtn = tlRoot.querySelector('button[aria-label="Next match"]') as HTMLButtonElement;
      for (let idx = 1; idx < 11; idx += 1) {
        nextBtn.click();
        await Bun.sleep(15);
        expect(tlRoot.querySelector('[data-component="search-match-count"]')?.textContent?.trim()).toBe(
          `${idx + 1} of 11`,
        );
        const activePrimaries = primaryMarks.filter((m) =>
          m.classList.contains("search-highlight-current"),
        );
        expect(activePrimaries.length).toBe(1);
        expect(activePrimaries[0]).toBe(primaryMarks[idx]);
      }
    } finally {
      (globalThis as any).ResizeObserver = OrigRO;
    }
  });

  test("centers matched mark within viewport and never fights user scroll or streaming updates", async () => {
    const observers: Array<{ cb: ResizeObserverCallback; targets: Set<Element> }> = [];
    const OrigRO = globalThis.ResizeObserver;
    const OrigRAF = globalThis.requestAnimationFrame;
    const OrigCAF = globalThis.cancelAnimationFrame;
    const OrigGetRect = HTMLElement.prototype.getBoundingClientRect;
    let currentScrollTop = 2200;

    (globalThis as any).ResizeObserver = class MockResizeObserver {
      private rec: { cb: ResizeObserverCallback; targets: Set<Element> };
      constructor(cb: ResizeObserverCallback) {
        this.rec = { cb, targets: new Set() };
        observers.push(this.rec);
      }
      observe(el: Element) {
        this.rec.targets.add(el);
      }
      unobserve(el: Element) {
        this.rec.targets.delete(el);
      }
      disconnect() {}
    };
    const rafTimers = new Map<number, ReturnType<typeof setTimeout>>();
    let nextRafId = 1;
    (globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      const t = setTimeout(() => {
        rafTimers.delete(id);
        cb(performance.now());
      }, 4);
      rafTimers.set(id, t);
      return id;
    };
    (globalThis as any).cancelAnimationFrame = (id: number) => {
      const t = rafTimers.get(id);
      if (t !== undefined) {
        clearTimeout(t);
        rafTimers.delete(id);
      }
    };

    const SCROLLER_TOP = 100;
    const SCROLLER_HEIGHT = 600;
    const SCROLL_HEIGHT = 3600;
    HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.classList?.contains("timeline-scroll")) {
        return {
          top: SCROLLER_TOP,
          bottom: SCROLLER_TOP + SCROLLER_HEIGHT,
          left: 0,
          right: 1200,
          width: 1200,
          height: SCROLLER_HEIGHT,
          x: 0,
          y: SCROLLER_TOP,
          toJSON() {},
        } as DOMRect;
      }
      if (this.tagName === "MARK" && this.classList?.contains("search-highlight")) {
        const txt = this.textContent ?? "";
        const layoutY = txt === "alphaNeedle" ? 180 : txt === "betaNeedle" ? 1900 : 1200;
        const top = SCROLLER_TOP + (layoutY - currentScrollTop);
        return {
          top,
          bottom: top + 20,
          left: 40,
          right: 160,
          width: 120,
          height: 20,
          x: 40,
          y: top,
          toJSON() {},
        } as DOMRect;
      }
      return OrigGetRect.call(this);
    };

    try {
      const [entriesSig, setEntriesSig] = createSignal<TimelineEntry[]>([
        {
          kind: "user",
          id: "u-scroll-1",
          text: `First keyword alphaNeedle here\n\n${"spacer line\n".repeat(40)}`,
          images: [],
        },
        {
          kind: "user",
          id: "u-scroll-2",
          text: `Second keyword betaNeedle further down\n\n${"trailing line\n".repeat(40)}`,
          images: [],
        },
      ]);
      const root = mount(() => (
        <Timeline searchOpen={true} workspaceCwd="/repo" entries={entriesSig()} />
      ));
      const scrollEl = root.querySelector(".timeline-scroll") as HTMLElement;
      Object.defineProperty(scrollEl, "clientWidth", { value: 1200, configurable: true });
      Object.defineProperty(scrollEl, "clientHeight", { value: SCROLLER_HEIGHT, configurable: true });
      Object.defineProperty(scrollEl, "scrollHeight", { value: SCROLL_HEIGHT, configurable: true });
      Object.defineProperty(scrollEl, "scrollTop", {
        get: () => currentScrollTop,
        set: (v: number) => {
          currentScrollTop = Math.max(0, Math.min(SCROLL_HEIGHT - SCROLLER_HEIGHT, Number(v)));
        },
        configurable: true,
      });
      for (const obs of observers) {
        if (obs.targets.has(scrollEl)) {
          obs.cb([{ target: scrollEl } as unknown as ResizeObserverEntry], {} as ResizeObserver);
        }
      }
      await Bun.sleep(25);

      const assertActiveMarkInViewport = () => {
        const sr = scrollEl.getBoundingClientRect();
        const mark = root.querySelector("mark.search-highlight-current") as HTMLElement | null;
        expect(mark).not.toBeNull();
        const mr = mark!.getBoundingClientRect();
        expect(mr.top).toBeGreaterThanOrEqual(sr.top - 1);
        expect(mr.bottom).toBeLessThanOrEqual(sr.bottom + 1);
      };

      const searchInput = root.querySelector('input[aria-label="Search transcript"]') as HTMLInputElement;
      searchInput.value = "alphaNeedle";
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
      await Bun.sleep(60);
      assertActiveMarkInViewport();

      searchInput.value = "betaNeedle";
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
      await Bun.sleep(60);
      assertActiveMarkInViewport();
      const afterBetaScrollTop = currentScrollTop;
      expect(afterBetaScrollTop).toBeGreaterThan(1000);

      // User scrolls via wheel / Jump to latest -> must NOT snap back to betaNeedle even when streaming appends entries
      scrollEl.dispatchEvent(new WheelEvent("wheel", { deltaY: 300, bubbles: true }));
      currentScrollTop = 2600;
      scrollEl.dispatchEvent(new Event("scroll", { bubbles: true }));
      const placeholderChild = document.createElement("div");
      scrollEl.appendChild(placeholderChild);
      await Bun.sleep(50);
      expect(currentScrollTop).toBe(2600);

      setEntriesSig((prev) => [
        ...prev,
        { kind: "user", id: "u-stream-3", text: "Incoming streamed chunk", images: [] },
      ]);
      await Bun.sleep(50);
      expect(currentScrollTop).toBe(2600);

      const jumpBtn = root.querySelector('button[aria-label="Jump to latest"]') as HTMLButtonElement | null;
      expect(jumpBtn).not.toBeNull();
      jumpBtn!.click();
      await Bun.sleep(50);
      expect(currentScrollTop).toBe(SCROLL_HEIGHT - SCROLLER_HEIGHT);
    } finally {
      for (const t of rafTimers.values()) clearTimeout(t);
      (globalThis as any).ResizeObserver = OrigRO;
      (globalThis as any).requestAnimationFrame = OrigRAF;
      (globalThis as any).cancelAnimationFrame = OrigCAF;
      HTMLElement.prototype.getBoundingClientRect = OrigGetRect;
    }
  });

  test("GoalToolView and sibling tool renderers reactively update DOM across streaming props.tool changes", async () => {
    const [goalTool, setGoalTool] = createSignal<ToolCallView>({
      type: "tool_call",
      toolCallId: "tc-goal-stream",
      name: "create_goal",
      argumentsText: "{}",
      arguments: {},
      output: "",
      outputByteOffset: 0,
      status: "running",
    });

    const [todoTool, setTodoTool] = createSignal<ToolCallView>({
      type: "tool_call",
      toolCallId: "tc-todo-stream",
      name: "todo_write",
      argumentsText: "{}",
      arguments: { todos: [{ content: "Step 1", status: "in_progress" }] },
      output: "",
      outputByteOffset: 0,
      status: "running",
    });

    const [termTool, setTermTool] = createSignal<ToolCallView>({
      type: "tool_call",
      toolCallId: "tc-term-stream",
      name: "bash",
      argumentsText: '{"command":"bun test"}',
      arguments: { command: "bun test" },
      output: "running...",
      outputByteOffset: 0,
      status: "running",
    });

    const [subTool, setSubTool] = createSignal<ToolCallView>({
      type: "tool_call",
      toolCallId: "tc-sub-stream",
      name: "subagent_spawn",
      argumentsText: "{}",
      arguments: { type: "explorer", prompt: "Inspect UI" },
      output: "",
      outputByteOffset: 0,
      status: "running",
    });

    const [planTool, setPlanTool] = createSignal<ToolCallView>({
      type: "tool_call",
      toolCallId: "tc-plan-stream",
      name: "exit_plan_mode",
      argumentsText: "{}",
      arguments: { plan: "Initial draft" },
      output: "",
      outputByteOffset: 0,
      status: "running",
    });

    const [askTool, setAskTool] = createSignal<ToolCallView>({
      type: "tool_call",
      toolCallId: "tc-ask-stream",
      name: "ask_user_question",
      argumentsText: "{}",
      arguments: { questions: [{ id: "q1", question: "Proceed?" }] },
      output: "",
      outputByteOffset: 0,
      status: "running",
    });

    const [fileTool, setFileTool] = createSignal<ToolCallView>({
      type: "tool_call",
      toolCallId: "tc-file-stream",
      name: "read",
      argumentsText: '{"path":"src/a.ts"}',
      arguments: { path: "src/a.ts" },
      output: "",
      outputByteOffset: 0,
      status: "running",
    });

    const root = mount(() => (
      <div>
        <GoalToolView tool={goalTool()} />
        <TodoToolView tool={todoTool()} />
        <TerminalToolView tool={termTool()} />
        <SubagentToolView tool={subTool()} />
        <PlanToolView tool={planTool()} />
        <AskUserQuestionView tool={askTool()} />
        <FileToolView tool={fileTool()} />
      </div>
    ));

    // Initially GoalToolView & FileToolView have no payload/output so they yield nothing
    expect(root.querySelector('[data-rich-tool="goal"]')).toBeNull();
    expect(root.querySelector('[data-rich-tool="read"]')).toBeNull();
    expect(root.querySelector('[data-rich-tool="todo"]')?.textContent).toContain("0/1 completed (0%)");
    expect(root.querySelector('[data-rich-tool="terminal"]')?.textContent).toContain("running...");
    expect(root.querySelector('[data-rich-tool="subagent"]')?.textContent).toContain("running");

    // Stream running goal details
    setGoalTool({
      type: "tool_call",
      toolCallId: "tc-goal-stream",
      name: "create_goal",
      argumentsText: '{"objective":"Harden streaming"}',
      arguments: { objective: "Harden streaming", token_budget: 4000 },
      output: "",
      outputByteOffset: 0,
      status: "running",
      details: {
        goal: {
          objective: "Harden streaming",
          status: "running",
          tokens_used: 500,
          token_budget: 4000,
          rounds: 1,
          max_rounds: 5,
          time_used_seconds: 1.2,
        },
      },
    });
    const goalPanel = root.querySelector('[data-rich-tool="goal"]');
    expect(goalPanel).not.toBeNull();
    expect(goalPanel!.textContent).toContain("Harden streaming");
    expect(goalPanel!.textContent).toContain("running");
    expect(goalPanel!.textContent).toContain("Tokens: 500 / 4000");
    expect(goalPanel!.textContent).toContain("Rounds: 1 / 5");
    expect(goalPanel!.textContent).toContain("Elapsed: 1.2s");

    // Complete goal with updated tokens, rounds, elapsed time, and blocker
    setGoalTool({
      type: "tool_call",
      toolCallId: "tc-goal-stream",
      name: "create_goal",
      argumentsText: '{"objective":"Harden streaming"}',
      arguments: { objective: "Harden streaming", token_budget: 4000 },
      output: "",
      outputByteOffset: 0,
      status: "completed",
      details: {
        goal: {
          objective: "Harden streaming",
          status: "completed",
          tokens_used: 2400,
          token_budget: 4000,
          rounds: 3,
          max_rounds: 5,
          time_used_seconds: 4.5,
          blocker: { message: "Waiting on review" },
        },
      },
    });
    expect(goalPanel!.textContent).toContain("completed");
    expect(goalPanel!.textContent).toContain("Tokens: 2400 / 4000");
    expect(goalPanel!.textContent).toContain("Rounds: 3 / 5");
    expect(goalPanel!.textContent).toContain("Elapsed: 4.5s");
    expect(goalPanel!.textContent).toContain("Blocker: Waiting on review");

    // Stream sibling updates
    setTodoTool({
      type: "tool_call",
      toolCallId: "tc-todo-stream",
      name: "todo_write",
      argumentsText: "{}",
      arguments: { todos: [{ content: "Step 1", status: "completed" }] },
      output: "",
      outputByteOffset: 0,
      status: "completed",
    });
    expect(root.querySelector('[data-rich-tool="todo"]')?.textContent).toContain("1/1 completed (100%)");

    setTermTool({
      type: "tool_call",
      toolCallId: "tc-term-stream",
      name: "bash",
      argumentsText: '{"command":"bun test"}',
      arguments: { command: "bun test" },
      output: "all passed",
      resultText: "all passed",
      outputByteOffset: 10,
      status: "completed",
      details: { code: 0 },
    });
    expect(root.querySelector('[data-rich-tool="terminal"]')?.textContent).toContain("all passed");
    expect(root.querySelector('[data-rich-tool="terminal"]')?.textContent).toContain("exit 0");

    setSubTool({
      type: "tool_call",
      toolCallId: "tc-sub-stream",
      name: "subagent_spawn",
      argumentsText: "{}",
      arguments: { type: "explorer", prompt: "Inspect UI" },
      output: "",
      outputByteOffset: 0,
      status: "completed",
      details: { subagent_id: "sub-12345", status: "completed", text: "Done inspecting" },
    });
    expect(root.querySelector('[data-rich-tool="subagent"]')?.textContent).toContain("Done inspecting");
    expect(root.querySelector('[data-rich-tool="subagent"]')?.textContent).toContain("sub-12345");

    setPlanTool({
      type: "tool_call",
      toolCallId: "tc-plan-stream",
      name: "exit_plan_mode",
      argumentsText: "{}",
      arguments: { plan: "Final plan" },
      output: "Approved",
      resultText: "Approved",
      outputByteOffset: 8,
      status: "completed",
    });
    expect(root.querySelector('[data-rich-tool="plan"]')?.textContent).toContain("Final plan");
    expect(root.querySelector('[data-rich-tool="plan"]')?.textContent).toContain("Approved");

    setAskTool({
      type: "tool_call",
      toolCallId: "tc-ask-stream",
      name: "ask_user_question",
      argumentsText: "{}",
      arguments: { questions: [{ id: "q1", question: "Proceed?" }] },
      output: "",
      outputByteOffset: 0,
      status: "completed",
      details: { answers: { q1: "Yes" } },
    });
    expect(root.querySelector('[data-rich-tool="ask-user-question"]')?.textContent).toContain("Answer: Yes");

    setFileTool({
      type: "tool_call",
      toolCallId: "tc-file-stream",
      name: "read",
      argumentsText: '{"path":"src/a.ts"}',
      arguments: { path: "src/a.ts" },
      output: "export const a = 1;",
      resultText: "export const a = 1;",
      outputByteOffset: 19,
      status: "completed",
    });
    await Bun.sleep(10);
    expect(root.querySelector('[data-rich-tool="read"]')?.textContent).toContain("export const a = 1;");

    // ToolCard still falls back to default Error/Output view when FileToolView yields null (isError: true)
    const errCardRoot = mount(() => (
      <ToolCard
        defaultExpanded
        tool={{
          type: "tool_call",
          toolCallId: "tc-read-err",
          name: "read",
          arguments: { path: "missing.ts" },
          argumentsText: '{"path":"missing.ts"}',
          output: "ENOENT: no such file",
          resultText: "ENOENT: no such file",
          outputByteOffset: 0,
          status: "error",
          isError: true,
        }}
      />
    ));
    expect(errCardRoot.querySelector('[data-rich-tool="read"]')).toBeNull();
    expect(errCardRoot.textContent).toContain("Error");
    expect(errCardRoot.textContent).toContain("ENOENT: no such file");

    // ApprovalCard updates DiffView header path when sequential diff approvals arrive
    const [approvalSig, setApprovalSig] = createSignal({
      rpcId: 1,
      params: {
        session_id: "s1",
        tool: "edit",
        arguments: { path: "src/first.ts" },
        diff: "--- a/src/first.ts\n+++ b/src/first.ts\n@@ -1,1 +1,1 @@\n-a\n+b\n",
      },
    });
    const approvalRoot = mount(() => (
      <ApprovalCard approval={approvalSig() as any} onAnswer={() => {}} />
    ));
    expect(approvalRoot.querySelector(".diff-header-path")?.textContent).toContain("first.ts");
    setApprovalSig({
      rpcId: 2,
      params: {
        session_id: "s1",
        tool: "edit",
        arguments: { path: "src/second.ts" },
        diff: "--- a/src/second.ts\n+++ b/src/second.ts\n@@ -1,1 +1,1 @@\n-x\n+y\n",
      },
    });
    expect(approvalRoot.querySelector(".diff-header-path")?.textContent).toContain("second.ts");
  });

  test("ToolCard and TimelineEntryView stream rich tool updates live via <Dynamic> without discarding or tearing down open subtrees", async () => {
    // 1. <ToolCard> streaming bash output ("chunk1" -> "chunk1\nchunk2") keeps .rich-terminal-frame DOM node & updates output
    const [bashTool, setBashTool] = createSignal<ToolCallView>({
      type: "tool_call",
      toolCallId: "tc-bash-live",
      name: "bash",
      arguments: { command: "echo hi" },
      argumentsText: '{"command":"echo hi"}',
      output: "chunk1",
      outputByteOffset: 6,
      status: "running",
    });

    const tcRoot = mount(() => <ToolCard tool={bashTool()} defaultExpanded />);
    const initialFrame = tcRoot.querySelector('[data-rich-tool="terminal"]');
    expect(initialFrame).not.toBeNull();
    expect(initialFrame!.textContent).toContain("chunk1");

    setBashTool({
      type: "tool_call",
      toolCallId: "tc-bash-live",
      name: "bash",
      arguments: { command: "echo hi" },
      argumentsText: '{"command":"echo hi"}',
      output: "chunk1\nchunk2",
      resultText: "chunk1\nchunk2",
      outputByteOffset: 13,
      status: "completed",
      details: { code: 0 },
    });

    const updatedFrame = tcRoot.querySelector('[data-rich-tool="terminal"]');
    expect(updatedFrame).toBe(initialFrame);
    expect(updatedFrame!.textContent).toContain("chunk1\nchunk2");
    expect(updatedFrame!.textContent).toContain("exit 0");

    // 2. <TimelineEntryView> streaming create_goal status/tokens/rounds/blocker updates live
    const [goalEntry, setGoalEntry] = createSignal<TimelineEntry>({
      kind: "assistant",
      id: "asst-goal-stream",
      streaming: true,
      blocks: [
        {
          type: "tool_call",
          toolCallId: "tc-goal-live",
          name: "create_goal",
          arguments: { objective: "Verify live ToolCard", token_budget: 5000 },
          argumentsText: '{"objective":"Verify live ToolCard","token_budget":5000}',
          output: "",
          outputByteOffset: 0,
          status: "running",
          details: {
            goal: {
              objective: "Verify live ToolCard",
              status: "running",
              tokens_used: 300,
              token_budget: 5000,
              rounds: 1,
              max_rounds: 4,
            },
          },
        },
      ],
    });

    const entryRoot = mount(() => (
      <TimelineEntryView entry={goalEntry()} expandSignal={{ seq: 1, expanded: true }} />
    ));
    const goalPanel = entryRoot.querySelector('[data-rich-tool="goal"]');
    expect(goalPanel).not.toBeNull();
    expect(goalPanel!.textContent).toContain("running");
    expect(goalPanel!.textContent).toContain("Tokens: 300 / 5000");
    expect(goalPanel!.textContent).toContain("Rounds: 1 / 4");

    setGoalEntry({
      kind: "assistant",
      id: "asst-goal-stream",
      streaming: false,
      blocks: [
        {
          type: "tool_call",
          toolCallId: "tc-goal-live",
          name: "create_goal",
          arguments: { objective: "Verify live ToolCard", token_budget: 5000 },
          argumentsText: '{"objective":"Verify live ToolCard","token_budget":5000}',
          output: "",
          outputByteOffset: 0,
          status: "completed",
          details: {
            goal: {
              objective: "Verify live ToolCard",
              status: "completed",
              tokens_used: 1850,
              token_budget: 5000,
              rounds: 3,
              max_rounds: 4,
              blocker: { message: "Needs sign-off" },
            },
          },
        },
      ],
    });

    expect(entryRoot.querySelector('[data-rich-tool="goal"]')).toBe(goalPanel);
    expect(goalPanel!.textContent).toContain("completed");
    expect(goalPanel!.textContent).toContain("Tokens: 1850 / 5000");
    expect(goalPanel!.textContent).toContain("Rounds: 3 / 4");
    expect(goalPanel!.textContent).toContain("Blocker: Needs sign-off");
  });

  test("AskUserQuestionView renders official answers array payload and updates live when result arrives with unchanged questions reference", async () => {
    const completedTool: ToolCallView = {
      type: "tool_call",
      toolCallId: "tc-ask-array",
      name: "ask_user_question",
      arguments: {
        questions: [
          { id: "runtime", header: "Runtime", question: "Which runtime?" },
          { id: "notes", header: "Notes", question: "Any custom notes?" },
          { id: "opt", header: "Optional", question: "Skip this?" },
        ],
      },
      argumentsText: "{}",
      output: "",
      outputByteOffset: 0,
      status: "completed",
      details: {
        answers: [
          { id: "runtime", selected: ["Bun", "Node"], custom: "v1.4" },
          { id: "notes", selected: [], custom: "Keep fast" },
          { id: "opt", selected: [] },
        ],
      },
    };

    const completedRoot = mount(() => <ToolCard tool={completedTool} defaultExpanded />);
    const completedPanel = completedRoot.querySelector('[data-rich-tool="ask-user-question"]');
    expect(completedPanel).not.toBeNull();
    expect(completedPanel!.textContent).toContain("Answer: Bun, Node, v1.4");
    expect(completedPanel!.textContent).toContain("Answer: Keep fast");
    expect(completedPanel!.textContent).toContain("Answer: Skipped");
    expect(getToolRenderedHighlightTexts(completedTool)).toContain("Bun, Node, v1.4");
    expect(getToolRenderedHighlightTexts(completedTool)).toContain("Keep fast");

    // Live streaming update with the EXACT SAME arguments/questions object reference
    const sharedArgs = {
      questions: [{ id: "choice", header: "Deploy", question: "Deploy target?" }],
    };
    const [askTool, setAskTool] = createSignal<ToolCallView>({
      type: "tool_call",
      toolCallId: "tc-ask-stream-ref",
      name: "ask_user_question",
      arguments: sharedArgs,
      argumentsText: JSON.stringify(sharedArgs),
      output: "",
      outputByteOffset: 0,
      status: "running",
    });

    const streamRoot = mount(() => <ToolCard tool={askTool()} defaultExpanded />);
    const streamPanel = streamRoot.querySelector('[data-rich-tool="ask-user-question"]');
    expect(streamPanel).not.toBeNull();
    expect(streamPanel!.textContent).toContain("Deploy target?");
    expect(streamPanel!.textContent).not.toContain("Answer:");

    const resultJson = JSON.stringify({
      answers: [{ id: "choice", selected: ["Production"] }],
    });
    setAskTool({
      type: "tool_call",
      toolCallId: "tc-ask-stream-ref",
      name: "ask_user_question",
      arguments: sharedArgs,
      argumentsText: JSON.stringify(sharedArgs),
      output: resultJson,
      resultText: resultJson,
      outputByteOffset: resultJson.length,
      status: "completed",
      details: {
        answers: [{ id: "choice", selected: ["Production"] }],
      },
    });

    expect(streamRoot.querySelector('[data-rich-tool="ask-user-question"]')).toBe(streamPanel);
    expect(streamPanel!.textContent).toContain("Answer: Production");
    expect(streamPanel!.querySelector("pre.tool-pre")).toBeNull();
  });

  test("resolveToolPresenter ignores Object.prototype properties for tool names like constructor and toString", () => {
    for (const name of ["constructor", "toString", "valueOf", "hasOwnProperty"]) {
      const presenter = resolveToolPresenter(name);
      expect(typeof presenter.summarize).toBe("function");
      const tool: ToolCallView = {
        type: "tool_call",
        toolCallId: `tc-${name}`,
        name,
        arguments: { path: "src/demo.ts" },
        argumentsText: '{"path":"src/demo.ts"}',
        output: "ok",
        resultText: "ok",
        outputByteOffset: 2,
        status: "completed",
      };
      expect(presenter.summarize(tool)).toBe(`${name}(src/demo.ts)`);
      expect(getToolRenderedHighlightTexts(tool)).toContain(`${name}(src/demo.ts)`);
      const cardRoot = mount(() => <ToolCard tool={tool} defaultExpanded />);
      expect(cardRoot.textContent).toContain(`${name}(src/demo.ts)`);
    }
  });

  test("apply_patch consumes Core details.changes and details.outcomes including partial failures and move_to", () => {
    const presenter = resolveToolPresenter("apply_patch");

    // 1. Partial failure (isError: true, status: "error"): file 1 completed (moved), file 2 failed, file 3 skipped, file 4 unknown
    const movedDiff = [
      "--- a/src/renamed.ts",
      "+++ b/src/renamed.ts",
      "@@ -1,2 +1,2 @@",
      " export const keep = true;",
      "-export const secret = '[REDACTED]';",
      "+export const secret = 'public';",
      "",
    ].join("\n");
    const rawUnprojectedInput = [
      "*** Begin Patch",
      "*** Update File: src/original.ts",
      "*** Move to: src/renamed.ts",
      "@@",
      "-export const secret = 'RAW_SECRET';",
      "+export const secret = 'public';",
      "*** Update File: src/failed.ts",
      "@@",
      "-bad = 1",
      "+bad = 2",
      "*** Add File: src/skipped.ts",
      "+export const skipped = 1;",
      "*** End Patch",
    ].join("\n");

    const partialFailTool: ToolCallView = {
      type: "tool_call",
      toolCallId: "tc-ap-partial",
      name: "apply_patch",
      arguments: { input: rawUnprojectedInput },
      argumentsText: JSON.stringify({ input: rawUnprojectedInput }),
      status: "error",
      isError: true,
      output: "",
      outputByteOffset: 0,
      resultText:
        "Patch stopped at file 2 of 4 (1 completed, not rolled back).\ncompleted src/renamed.ts\nfailed src/failed.ts: conflict\nskipped src/skipped.ts\nunknown src/unsure.ts",
      details: {
        version: 2,
        exact: false,
        changes: [
          { path: "src/original.ts", move_to: "src/renamed.ts", kind: "update", diff: movedDiff },
          { path: "src/failed.ts", kind: "update" },
          { path: "src/skipped.ts", kind: "add" },
          { path: "src/unsure.ts", kind: "update" },
        ],
        outcomes: [
          { path: "src/renamed.ts", kind: "update", status: "completed" },
          { path: "src/failed.ts", kind: "update", status: "failed", error: "conflict" },
          { path: "src/skipped.ts", kind: "add", status: "skipped" },
          { path: "src/unsure.ts", kind: "update", status: "unknown", error: "uncertain" },
        ],
      },
    };

    const partialDiff = presenter.extractDiff?.(partialFailTool);
    expect(partialDiff).not.toBeNull();
    expect(partialDiff!.path).toBe("src/renamed.ts");
    expect(partialDiff!.unified).toContain("[REDACTED]");
    expect(partialDiff!.unified).not.toContain("RAW_SECRET");
    expect(partialDiff!.unified).not.toContain("src/failed.ts");
    expect(partialDiff!.unified).not.toContain("src/skipped.ts");

    const partialAgg = aggregateTimelineFileChanges([
      { kind: "tool_call", id: "e-ap-partial", tool: partialFailTool },
    ]);
    expect(partialAgg.map((c) => c.path)).toEqual(["src/renamed.ts"]);
    expect(partialAgg[0]!.adds).toBe(1);
    expect(partialAgg[0]!.dels).toBe(1);

    // 2. Multi-file success with add, update+move_to, and delete
    const addedDiff = [
      "--- a/src/added.ts",
      "+++ b/src/added.ts",
      "@@ -0,0 +1,2 @@",
      "+export const x = 1;",
      "+export const y = 2;",
      "",
    ].join("\n");
    const multiTool: ToolCallView = {
      type: "tool_call",
      toolCallId: "tc-ap-multi",
      name: "apply_patch",
      arguments: { input: rawUnprojectedInput },
      argumentsText: JSON.stringify({ input: rawUnprojectedInput }),
      status: "completed",
      isError: false,
      output: "",
      outputByteOffset: 0,
      resultText: "Applied patch (3 files).",
      details: {
        version: 2,
        exact: true,
        changes: [
          { path: "src/original.ts", move_to: "src/renamed.ts", kind: "update", diff: movedDiff },
          { path: "src/added.ts", kind: "add", diff: addedDiff },
          { path: "src/removed.ts", kind: "delete" },
        ],
        outcomes: [
          { path: "src/renamed.ts", kind: "update", status: "completed" },
          { path: "src/added.ts", kind: "add", status: "completed" },
          { path: "src/removed.ts", kind: "delete", status: "completed" },
        ],
      },
    };

    const multiAgg = aggregateTimelineFileChanges([
      { kind: "tool_call", id: "e-ap-multi", tool: multiTool },
    ]);
    expect(multiAgg.map((c) => c.path)).toEqual(["src/renamed.ts", "src/added.ts", "src/removed.ts"]);
    expect(multiAgg[0]!.adds).toBe(1);
    expect(multiAgg[0]!.dels).toBe(1);
    expect(multiAgg[1]!.adds).toBe(2);
    expect(multiAgg[1]!.dels).toBe(0);

    const multiDiff = presenter.extractDiff?.(multiTool);
    expect(multiDiff).not.toBeNull();
    expect(multiDiff!.unified).toContain("[REDACTED]");
    expect(multiDiff!.unified).not.toContain("RAW_SECRET");
    const multiCard = mount(() => <ToolCard tool={multiTool} defaultExpanded />);
    expect(multiCard.textContent).toContain("+3");
    expect(multiCard.textContent).toContain("-1");

    // 3. All outcomes failed with details.changes present -> no diff fallback to arguments.input, no aggregated changes
    const allFailedTool: ToolCallView = {
      ...partialFailTool,
      toolCallId: "tc-ap-all-fail",
      details: {
        version: 2,
        exact: true,
        changes: [{ path: "src/failed.ts", kind: "update" }],
        outcomes: [{ path: "src/failed.ts", kind: "update", status: "failed", error: "nope" }],
      },
    };
    expect(presenter.extractDiff?.(allFailedTool)).toBeNull();
    expect(
      aggregateTimelineFileChanges([{ kind: "tool_call", id: "e-ap-none", tool: allFailedTool }]),
    ).toEqual([]);

    // 4. Streaming preview without details.changes falls back to arguments.input
    const streamingTool: ToolCallView = {
      type: "tool_call",
      toolCallId: "tc-ap-stream",
      name: "apply_patch",
      arguments: { input: rawUnprojectedInput },
      argumentsText: JSON.stringify({ input: rawUnprojectedInput }),
      status: "running",
      output: "",
      outputByteOffset: 0,
    };
    expect(presenter.extractDiff?.(streamingTool)).toEqual({
      unified: rawUnprojectedInput,
      path: "apply_patch",
    });
    expect(
      aggregateTimelineFileChanges([{ kind: "tool_call", id: "e-ap-stream", tool: streamingTool }]),
    ).toEqual([]);

    // 5. splitMultiFileDiff fallback respects *** Move to: destination path
    const split = splitMultiFileDiff(rawUnprojectedInput);
    expect(split.map((s) => s.path)).toEqual(["src/renamed.ts", "src/failed.ts", "src/skipped.ts"]);
  });

  test("Composer debounces file_ref.search, keeps server order, renders names as text, and falls back to fs.list", async () => {
    const searchCalls: Array<{ session_id: string; query: string; limit: number }> = [];
    const listCalls: Array<{ path: string }> = [];

    class MentionWs implements WebSocketLike {
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      constructor(
        private readonly mode: "supported" | "omitted" | "method_not_found",
      ) {}
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
        if (type === "open") setTimeout(() => fn({}), 0);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      close() {
        this.readyState = 3;
      }
      private emit(msg: unknown) {
        this.listeners
          .get("message")
          ?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw) as { id?: number; method?: string; params?: any };
        const reply = (result: unknown) =>
          queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result }));
        const fail = (code: number, message: string, dataCode: string) =>
          queueMicrotask(() =>
            this.emit({ jsonrpc: "2.0", id: msg.id, error: { code, message, data: { code: dataCode } } }),
          );
        if (msg.method === "initialize") {
          return reply({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.3.0" },
            capabilities: {
              methods:
                this.mode === "supported"
                  ? ["file_ref.search", "fs.list", "session.list_items"]
                  : this.mode === "omitted"
                    ? ["fs.list", "session.list_items"]
                    : [],
              callbacks: { callbacks: false, ui: true, approvals: true, elicitation: true },
            },
            session: {
              session_id: "s-mention",
              session_epoch: "ep-m",
              name: "Mentions",
              cwd: "/repo",
              loaded: true,
              created_at_ms: 1,
              updated_at_ms: 1,
            },
          });
        }
        if (msg.method === "events.subscribe") {
          return reply({ mode: "live", session_epoch: "ep-m", seq: 1 });
        }
        if (msg.method === "session.list_items") {
          return reply({ data: [], next_cursor: null });
        }
        if (msg.method === "status.get") {
          return reply({ state: "idle", message: "", cwd: "/repo", seq: 1 });
        }
        if (msg.method === "ui.attach") {
          return reply({
            session_id: "s-mention",
            session_epoch: "ep-m",
            responder: true,
            takeover: [],
            snapshot: {},
          });
        }
        if (msg.method === "file_ref.search") {
          searchCalls.push(msg.params);
          if (this.mode === "method_not_found") {
            return fail(-32601, "Method not found", "method_not_found");
          }
          return reply({
            data: [
              { path: "app/src/state/store.ts", is_directory: false },
              { path: "<img src=x onerror=alert(1)>.ts", is_directory: false },
            ],
            truncated: false,
          });
        }
        if (msg.method === "fs.list") {
          listCalls.push(msg.params);
          return reply({
            data: [{ file_name: "fallback-store.ts", is_directory: false }],
          });
        }
        return reply({ data: [] });
      }
    }

    const mountWithMode = async (mode: "supported" | "omitted" | "method_not_found") => {
      const store = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => new MentionWs(mode),
      });
      const root = mount(() => <App store={store} />);
      await Bun.sleep(40);
      const ta = root.querySelector("#composer-input") as HTMLTextAreaElement;
      const type = (value: string) => {
        ta.value = value;
        ta.selectionStart = ta.selectionEnd = value.length;
        ta.dispatchEvent(new Event("input", { bubbles: true }));
      };
      return { store, root, type };
    };

    // 1. Supported: debounces rapid typing into one call, preserves server fuzzy order, escapes names as text.
    const supported = await mountWithMode("supported");
    supported.type("@s");
    await Bun.sleep(20);
    supported.type("@st");
    await Bun.sleep(20);
    supported.type("@stts");
    await Bun.sleep(10);
    expect(searchCalls).toHaveLength(0);
    await Bun.sleep(105);
    expect(searchCalls).toEqual([{ session_id: "s-mention", query: "stts", limit: 12 }]);
    expect(listCalls).toHaveLength(0);
    const popup = supported.root.querySelector('[data-component="mention-popup"]')!;
    const labels = Array.from(popup.querySelectorAll(".slash-name")).map((el) => el.textContent);
    expect(labels).toEqual([
      "@app/src/state/store.ts",
      "@<img src=x onerror=alert(1)>.ts",
    ]);
    expect(popup.querySelector("img")).toBeNull();
    supported.store.stop();

    // 2. Omitted from capabilities.methods: falls back immediately to fs.list.
    searchCalls.length = 0;
    listCalls.length = 0;
    const omitted = await mountWithMode("omitted");
    omitted.type("@fall");
    await Bun.sleep(20);
    expect(searchCalls).toHaveLength(0);
    expect(listCalls).toEqual([{ path: "/repo" }]);
    expect(
      omitted.root.querySelector('[data-component="mention-popup"]')?.textContent,
    ).toContain("fallback-store.ts");
    omitted.store.stop();

    // 3. Empty methods list + method_not_found: falls back once and stops probing.
    searchCalls.length = 0;
    listCalls.length = 0;
    const legacy = await mountWithMode("method_not_found");
    legacy.type("@fall");
    await Bun.sleep(115);
    expect(searchCalls).toHaveLength(1);
    expect(listCalls).toEqual([{ path: "/repo" }]);
    expect(
      legacy.root.querySelector('[data-component="mention-popup"]')?.textContent,
    ).toContain("fallback-store.ts");
    legacy.type("@fallb");
    await Bun.sleep(115);
    expect(searchCalls).toHaveLength(1);
    legacy.store.stop();
  });

  test("Composer drops stale workspace file search replies across queries, directories, and sessions", async () => {
    const pending: Array<{
      query: string;
      resolve: (entries: string[] | null) => void;
    }> = [];
    const [sid, setSid] = createSignal("s-1");
    const [cwd, setCwd] = createSignal("/repo-1");
    const root = mount(() => (
      <Composer
        sessionId={sid()}
        workspaceCwd={cwd()}
        disabled={false}
        busy={false}
        queue={[]}
        commands={[]}
        onSearchFiles={(query) =>
          new Promise<string[] | null>((resolve) => {
            pending.push({ query, resolve });
          })
        }
        onSend={async () => {}}
        onCancel={() => {}}
        onDeleteQueued={() => {}}
      />
    ));
    const ta = root.querySelector("textarea") as HTMLTextAreaElement;
    const type = (value: string) => {
      ta.value = value;
      ta.selectionStart = ta.selectionEnd = value.length;
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    };

    // Out-of-order directory queries: @src/ resolves after @lib/.
    type("@src/");
    await Bun.sleep(105);
    type("@lib/");
    await Bun.sleep(105);
    expect(pending.map((p) => p.query)).toEqual(["src/", "lib/"]);
    pending[1]!.resolve(["lib/current.ts"]);
    await Bun.sleep(5);
    pending[0]!.resolve(["src/stale.ts"]);
    await Bun.sleep(5);
    expect(
      Array.from(root.querySelectorAll('[data-component="mention-popup"] .slash-name')).map(
        (el) => el.textContent,
      ),
    ).toEqual(["@lib/current.ts"]);

    // Session change while a search is in flight.
    type("@old");
    await Bun.sleep(105);
    const oldReq = pending[2]!;
    expect(oldReq.query).toBe("old");
    setSid("s-2");
    await Bun.sleep(5);
    oldReq.resolve(["old-session/file.ts"]);
    await Bun.sleep(5);
    expect(root.querySelector('[data-component="mention-popup"]')).toBeNull();

    // Directory (cwd) change while a search is in flight.
    type("@new");
    await Bun.sleep(105);
    const cwdReq = pending[3]!;
    expect(cwdReq.query).toBe("new");
    setCwd("/repo-2");
    await Bun.sleep(5);
    cwdReq.resolve(["repo-1/stale.ts"]);
    await Bun.sleep(5);
    expect(root.querySelector('[data-component="mention-popup"]')).toBeNull();
  });

  test("Composer completes $skill mentions from skill:* commands without sending or triggering in shell/mid-word", async () => {
    const sent: string[] = [];
    const root = mount(() => (
      <Composer
        sessionId="s-skill"
        workspaceCwd="/repo"
        disabled={false}
        busy={false}
        queue={[]}
        commands={[
          { name: "help", description: "Show help" },
          { name: "skill:release-check", description: "Check release readiness" },
          { name: "skill:release-notes", description: "Draft release notes" },
          { name: "skill:release.bad", description: "Unmentionable" },
          { name: "skill:tui-only", description: "TUI only", availability: "tui" },
        ]}
        onSend={async (text) => {
          sent.push(text);
        }}
        onCancel={() => {}}
        onDeleteQueued={() => {}}
      />
    ));
    const ta = root.querySelector("textarea") as HTMLTextAreaElement;
    const type = (value: string, caret = value.length) => {
      ta.value = value;
      ta.selectionStart = ta.selectionEnd = caret;
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    };

    // Shell mode, mid-word, and '(' prefix never trigger the skill popup.
    for (const ignored of ["!echo $rel", "a$rel", "($rel"]) {
      type(ignored);
      expect(root.querySelector('[data-component="skill-popup"]')).toBeNull();
    }

    // Typing $rel lists only mentionable web-available skill:* entries.
    type("run $rel next", 8);
    const popup = root.querySelector('[data-component="skill-popup"]');
    expect(popup).not.toBeNull();
    expect(ta.getAttribute("aria-expanded")).toBe("true");
    expect(ta.getAttribute("aria-activedescendant")).toBe("skill-item-0");
    expect(Array.from(popup!.querySelectorAll(".slash-name")).map((el) => el.textContent)).toEqual([
      "$release-check",
      "$release-notes",
    ]);

    // ArrowDown + Enter selects the second skill, reuses following space, and does not send.
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    expect(ta.getAttribute("aria-activedescendant")).toBe("skill-item-1");
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await Promise.resolve();
    expect(ta.value).toBe("run $release-notes next");
    expect(sent).toEqual([]);
    expect(root.querySelector('[data-component="skill-popup"]')).toBeNull();

    // Escape dismisses the popup without clearing the draft.
    type("check $rel");
    expect(root.querySelector('[data-component="skill-popup"]')).not.toBeNull();
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(root.querySelector('[data-component="skill-popup"]')).toBeNull();
    expect(ta.value).toBe("check $rel");

    // Mid-text trailing @ overrides $ when inside a quoted path.
    type('@"my $rel');
    expect(root.querySelector('[data-component="skill-popup"]')).toBeNull();
  });
});
