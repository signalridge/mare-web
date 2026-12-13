import { afterEach, describe, expect, test } from "bun:test";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { App } from "../src/App";
import { ApprovalCard } from "../src/components/ApprovalCard";
import { Composer } from "../src/components/Composer";
import { InteractionDialog } from "../src/components/InteractionDialog";
import { MermaidDiagram } from "../src/components/MermaidDiagram";
import { Sidebar } from "../src/components/Sidebar";
import { StatusBar } from "../src/components/StatusBar";
import { Timeline, TimelineEntryView } from "../src/components/Timeline";
import { ToolCard } from "../src/components/ToolCard";
import type { WebSocketLike } from "../src/rpc/client";
import { createMareStore } from "../src/state/store";
import { CommandPalette } from "../src/surfaces/CommandPalette";
import { OverlaySurface } from "../src/surfaces/OverlaySurface";
import { addMockListener, removeMockListener, type MockListenerMap } from "./mock-listeners";

let cleanupFns: Array<() => void> = [];

afterEach(() => {
  for (const fn of cleanupFns.splice(0)) fn();
  document.body.innerHTML = "";
  document.title = "mare";
});

function mount(ui: () => any): HTMLDivElement {
  const root = document.createElement("div");
  document.body.appendChild(root);
  cleanupFns.push(render(ui, root));
  return root;
}

describe("WCAG 2.2 Accessibility & Keyboard Navigation", () => {
  test("Sidebar renders semantic list with native session buttons, aria-current, Label-in-Name, and non-nested actions", () => {
    const selected: string[] = [];
    const forked: string[] = [];
    const root = mount(() => (
      <Sidebar
        open={true}
        sessions={[
          {
            session_id: "s-active",
            name: "Active session",
            cwd: "/repo/app",
            loaded: true,
            status: "busy",
            created_at_ms: Date.now() - 10_000,
            updated_at_ms: Date.now(),
          },
          {
            session_id: "s-other",
            name: "Other session",
            cwd: "/repo/other",
            loaded: false,
            status: "idle",
            created_at_ms: Date.now() - 20_000,
            updated_at_ms: Date.now() - 5_000,
          },
        ]}
        activeSessionId="s-active"
        onSelect={(sid) => selected.push(sid)}
        onCreate={() => {}}
        onFork={(sid) => forked.push(sid)}
        onDelete={() => {}}
      />
    ));

    const newBtn = Array.from(root.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("New"),
    )!;
    // WCAG 2.5.3 Label in Name: accessible name starts with visible label "New"
    expect(newBtn.getAttribute("aria-label")?.startsWith("New")).toBe(true);

    // No <div role="button"> wrapping nested buttons
    expect(root.querySelectorAll('div[role="button"]').length).toBe(0);

    const sessionBtns = Array.from(root.querySelectorAll("button.session-item-select")) as HTMLButtonElement[];
    expect(sessionBtns.length).toBe(2);
    expect(sessionBtns[0]!.getAttribute("aria-current")).toBe("true");
    expect(sessionBtns[1]!.getAttribute("aria-current")).toBeNull();
    // Non-color status text for busy session
    expect(sessionBtns[0]!.textContent).toContain("Running:");
    // Action buttons are siblings, not nested inside session button
    expect(sessionBtns[0]!.querySelector("button")).toBeNull();

    sessionBtns[1]!.click();
    expect(selected).toEqual(["s-other"]);

    const forkBtn = root.querySelector('button[aria-label="Fork session Active session"]') as HTMLButtonElement;
    expect(forkBtn.className).toContain("btn-icon-sm");
    forkBtn.click();
    expect(forked).toEqual(["s-active"]);
  });

  test("Sidebar collapsed state sets aria-hidden and inert", () => {
    const [open, setOpen] = createSignal(false);
    const root = mount(() => (
      <Sidebar
        open={open()}
        sessions={[]}
        onSelect={() => {}}
        onCreate={() => {}}
        onFork={() => {}}
        onDelete={() => {}}
      />
    ));
    const aside = root.querySelector("#sessions-sidebar") as HTMLElement;
    expect(aside.getAttribute("aria-hidden")).toBe("true");
    expect(aside.inert).toBe(true);

    setOpen(true);
    expect(aside.getAttribute("aria-hidden")).toBe("false");
    expect(aside.inert).toBe(false);
  });

  test("OverlaySurface exposes aria-labelledby heading, traps Tab focus, and restores focus on close", async () => {
    const trigger = document.createElement("button");
    trigger.textContent = "Open";
    document.body.appendChild(trigger);
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    const [open, setOpen] = createSignal(true);
    const [ovTitle, setOvTitle] = createSignal("Diagnostics");
    const root = mount(() => (
      <OverlaySurface
        overlay={
          open()
            ? {
                title: ovTitle(),
                open: true,
                node: {
                  type: "line",
                  spans: [{ type: "span", text: "Docs", style: { link: "https://example.com" } }],
                },
              }
            : null
        }
        onClose={() => setOpen(false)}
      />
    ));

    await Bun.sleep(15);
    const dialog = root.querySelector('[data-component="overlay-surface"]') as HTMLElement;
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const labelId = dialog.getAttribute("aria-labelledby");
    expect(labelId).toBeTruthy();
    const heading = document.getElementById(labelId!);
    expect(heading?.tagName).toBe("H2");
    expect(heading?.textContent).toBe("Diagnostics");

    // Live overlay update keeps focus trap & original focus-restore target intact
    setOvTitle("Diagnostics Updated");
    await Bun.sleep(10);
    expect(document.getElementById(labelId!)?.textContent).toBe("Diagnostics Updated");

    // Tab wraps between Close button and link inside overlay-panel without escaping
    const closeBtn = dialog.querySelector('button[aria-label="Close overlay"]') as HTMLButtonElement;
    const link = dialog.querySelector('a[href="https://example.com"]') as HTMLAnchorElement;
    closeBtn.focus();
    expect(document.activeElement).toBe(closeBtn);
    dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(document.activeElement).toBe(link);
    dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(document.activeElement).toBe(closeBtn);
    dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }));
    expect(document.activeElement).toBe(link);

    // Closing via Escape restores focus to trigger
    dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await Bun.sleep(15);
    expect(root.querySelector('[data-component="overlay-surface"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  test("CommandPalette exposes combobox aria-activedescendant and supports Home/End", async () => {
    const root = mount(() => (
      <CommandPalette
        open={true}
        onClose={() => {}}
        items={[
          { id: "1", category: "Action", title: "First", run: () => {} },
          { id: "2", category: "Action", title: "Second", run: () => {} },
          { id: "3", category: "Action", title: "Third", run: () => {} },
        ]}
      />
    ));
    await Bun.sleep(15);
    const palette = document.querySelector('[data-component="command-palette"]') as HTMLElement;
    const input = palette.querySelector("input") as HTMLInputElement;
    expect(input.getAttribute("role")).toBe("combobox");
    expect(input.getAttribute("aria-controls")).toBe("cmd-palette-listbox");
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(input.getAttribute("aria-activedescendant")).toBe("cmd-palette-opt-0");

    palette.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    expect(input.getAttribute("aria-activedescendant")).toBe("cmd-palette-opt-2");

    palette.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    expect(input.getAttribute("aria-activedescendant")).toBe("cmd-palette-opt-0");
    void root;
  });

  test("InteractionDialog exposes accessible labels, tablist roving tabindex, and checkbox/pressed states", async () => {
    let resolved: unknown = null;
    mount(() => (
      <InteractionDialog
        dialog={{
          kind: "select",
          rpcId: 501,
          params: {
            title: "Select plugins",
            multi: true,
            tabs: [{ name: "Installed", items: [] }, { name: "Available", items: [] }],
            tab: 0,
            items: [{ label: "Alpha", checked: true }, { label: "Beta" }],
          },
          resolve: (res) => {
            resolved = res;
          },
        }}
      />
    ));
    await Bun.sleep(15);

    const tablist = document.body.querySelector('[role="tablist"]') as HTMLElement;
    expect(tablist).not.toBeNull();
    const tabs = Array.from(tablist.querySelectorAll('[role="tab"]')) as HTMLButtonElement[];
    expect(tabs.length).toBe(2);
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
    expect(tabs[0]!.tabIndex).toBe(0);
    expect(tabs[1]!.tabIndex).toBe(-1);

    // ArrowRight moves tab selection & focus
    tabs[0]!.focus();
    tablist.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
    expect(tabs[1]!.tabIndex).toBe(0);
    expect(document.activeElement).toBe(tabs[1]);

    // Filter input has accessible label
    const filterInput = document.body.querySelector('input[aria-label="Filter options"]') as HTMLInputElement;
    expect(filterInput).not.toBeNull();

    // Multi-select checkboxes have role="checkbox" and aria-checked
    const checkboxes = Array.from(document.body.querySelectorAll('button[role="checkbox"]')) as HTMLButtonElement[];
    expect(checkboxes.length).toBe(2);
    expect(checkboxes[0]!.getAttribute("aria-checked")).toBe("true");
    expect(checkboxes[1]!.getAttribute("aria-checked")).toBe("false");
    expect(resolved).toBeNull();
  });

  test("ApprovalCard sets region/labelledby, links disabled buttons via aria-describedby, and preserves DiffView focus", async () => {
    const longDiff = [
      "--- a/file.ts",
      "+++ b/file.ts",
      "@@ -1,20 +1,20 @@",
      ...Array.from({ length: 20 }, (_, i) => `+line ${i}`),
    ].join("\n");

    const root = mount(() => (
      <ApprovalCard
        approval={{
          rpcId: 9,
          params: { session_id: "s1", kind: "tool", tool: "edit", diff: longDiff, cwd: "/repo" },
          resolve: () => {},
        }}
        onAnswer={() => {}}
      />
    ));
    await Bun.sleep(15);

    const card = root.querySelector('[data-component="approval-card"]') as HTMLElement;
    expect(card.getAttribute("role")).toBe("region");
    const labelId = card.getAttribute("aria-labelledby");
    expect(labelId).toBeTruthy();
    expect(document.getElementById(labelId!)?.textContent).toContain("Approval required");

    const allowBtn = Array.from(root.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Allow once",
    ) as HTMLButtonElement;
    const describedBy = allowBtn.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toContain("Review the full diff");

    const markBtn = Array.from(root.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Mark reviewed",
    ) as HTMLButtonElement;
    markBtn.focus();
    expect(document.activeElement).toBe(markBtn);
    markBtn.click();
    await Bun.sleep(15);

    const diffLines = root.querySelector(".diff-lines") as HTMLElement;
    expect(diffLines.getAttribute("tabindex")).toBe("0");
    expect(document.activeElement).toBe(diffLines);
    expect(allowBtn.getAttribute("aria-describedby")).toBeNull();
  });

  test("StatusBar, ToolCard, Composer, MermaidDiagram, and CustomEntryCard expose expected ARIA & compositor styles", async () => {
    const statusRoot = mount(() => (
      <StatusBar
        model={{
          ref: "openai/gpt-5",
          provider: "openai",
          model_id: "gpt-5",
          available: true,
          ready: true,
          reasoning: true,
          efforts: ["low", "high"],
          images: true,
          parameters: [],
          context_window: 1000,
        }}
        models={[]}
        effort="high"
        usage={{
          context_tokens: 250,
          totals: {
            input: 200,
            output: 50,
            cache_read: 0,
            cache_write: 0,
            cost: 0,
            requests: 1,
            side_requests: 0,
            subscription_requests: 0,
            last_cache_read: 0,
            last_context: 250,
          },
          rate_limits: {},
        }}
        permission={{ preset: "auto", label: "AUTO" }}
        hostStatus={null}
        busy={false}
        canAnswerApprovals={true}
        onSelectModel={async () => {}}
        onSelectEffort={async () => {}}
        onSelectPermission={async () => {}}
      />
    ));
    const permPill = statusRoot.querySelector('button[title="Switch permission preset"]') as HTMLButtonElement;
    expect(permPill.getAttribute("aria-haspopup")).toBe("dialog");
    expect(permPill.getAttribute("aria-expanded")).toBe("false");
    const meterFill = statusRoot.querySelector(".context-meter-fill") as HTMLElement;
    expect(meterFill.style.transform).toBe("scaleX(0.25)");

    const mermaidRoot = mount(() => <MermaidDiagram source={"flowchart LR\nA-->B"} />);
    expect(mermaidRoot.querySelector(".icon-crossfade")).not.toBeNull();
    expect(mermaidRoot.querySelector('[role="status"][aria-live="polite"]')).not.toBeNull();

    const compRoot = mount(() => (
      <Composer
        disabled={false}
        busy={false}
        queue={[{ input_id: "q1", lane: "follow_up", text: "Check tests" }]}
        commands={[{ name: "help", description: "Help" }]}
        onSend={async () => {}}
        onCancel={() => {}}
        onDeleteQueued={() => {}}
      />
    ));
    const ta = compRoot.querySelector("textarea")!;
    expect(ta.getAttribute("role")).toBe("combobox");
    expect(ta.getAttribute("aria-controls")).toBe("composer-slash-listbox");
    const delBtn = compRoot.querySelector('button[aria-label="Remove queued input: Check tests"]') as HTMLButtonElement;
    expect(delBtn.className).toContain("btn-icon-sm");

    const customRoot = mount(() => (
      <TimelineEntryView
        entry={{
          kind: "custom",
          id: "c-aria",
          customType: "plugin/test",
          title: "Custom",
          data: { ok: true },
        }}
      />
    ));
    const customToggle = customRoot.querySelector('[data-component="custom-entry-card"] button') as HTMLButtonElement;
    expect(customToggle.getAttribute("aria-expanded")).toBe("true");
    expect(customToggle.getAttribute("aria-controls")).toBeTruthy();

    const toolRoot = mount(() => (
      <ToolCard
        defaultExpanded
        tool={{
          type: "tool_call",
          toolCallId: "t-aria",
          name: "todo_write",
          arguments: { todos: [{ content: "Audit", status: "completed" }] },
          argumentsText: "{}",
          status: "completed",
          output: "",
          outputByteOffset: 0,
        }}
      />
    ));
    await Bun.sleep(5);
    const todoFill = toolRoot.querySelector(".todo-progress-fill") as HTMLElement;
    expect(todoFill.style.transform).toBe("scaleX(1)");
    const rawToggle = Array.from(toolRoot.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Raw payload"),
    ) as HTMLButtonElement;
    expect(rawToggle.getAttribute("aria-pressed")).toBe("false");
    rawToggle.click();
    await Bun.sleep(5);
    expect(rawToggle.getAttribute("aria-pressed")).toBe("true");

    const emptyHeroRoot = mount(() => <Timeline entries={[]} />);
    expect(emptyHeroRoot.querySelector("h1.hero-title")).not.toBeNull();
    expect(emptyHeroRoot.querySelector(".timeline-scroll")?.getAttribute("tabindex")).toBe("0");
  });

  test("App shell manages rename focus, persistent error toasts, and mounted notification region", async () => {
    class ReadyWs implements WebSocketLike {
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
            session: {
              session_id: "s-title",
              session_epoch: "ep1",
              name: "Audit Session",
              cwd: "/repo",
              loaded: true,
              created_at_ms: 1,
              updated_at_ms: 1,
            },
          });
        } else if (msg.method === "events.subscribe") {
          emit({ mode: "live", session_epoch: "ep1", seq: 1 });
        } else if (msg.method === "ui.attach") {
          emit({ session_id: "s-title", session_epoch: "ep1", responder: true, takeover: [], snapshot: {} });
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
      notify(method: string, params: unknown) {
        this.listeners
          .get("message")
          ?.forEach((fn) => fn({ data: JSON.stringify({ jsonrpc: "2.0", method, params }) }));
      }
    }

    let ws!: ReadyWs;
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => (ws = new ReadyWs()),
    });
    const root = mount(() => <App store={store} />);
    await Bun.sleep(0);
    ws.open();
    await Bun.sleep(40);

    expect(document.title).toContain("Audit Session");
    expect(root.querySelector("main#main-timeline")?.getAttribute("tabindex")).toBe("-1");
    expect(root.querySelector('.toast-stack[role="region"][aria-live="polite"]')).not.toBeNull();

    // Rename button focuses input and Escape returns focus to title button
    const titleBtn = root.querySelector("button.session-title-btn") as HTMLButtonElement;
    expect(titleBtn.getAttribute("aria-label")).toContain("Audit Session");
    titleBtn.click();
    await Bun.sleep(10);
    const renameInput = root.querySelector('input[aria-label="Rename session"]') as HTMLInputElement;
    expect(renameInput).not.toBeNull();
    expect(document.activeElement).toBe(renameInput);
    renameInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await Bun.sleep(10);
    expect(document.activeElement).toBe(root.querySelector("button.session-title-btn"));

    // Error toast uses role="alert" and stays until dismissed
    ws.notify("ui.notify", { text: "Critical failure", level: "error" });
    await Bun.sleep(10);
    const alertToast = root.querySelector('.toast-item[role="alert"]');
    expect(alertToast?.textContent).toContain("Critical failure");

    // Info toast uses role="status" and pauses/resumes timer cleanly on hover
    ws.notify("ui.notify", { text: "Saved preset", level: "info" });
    await Bun.sleep(10);
    const statusToast = root.querySelector('.toast-item[role="status"]') as HTMLElement;
    expect(statusToast?.textContent).toContain("Saved preset");
    statusToast.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
    statusToast.dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
    store.stop();
  });
});
