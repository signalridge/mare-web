import { afterEach, beforeEach, expect, test } from "bun:test";
import { render } from "solid-js/web";
import { App } from "../src/App";
import type { WebSocketLike } from "../src/rpc/client";
import type { SessionItem } from "../src/rpc/types";
import { createMareStore } from "../src/state/store";
import { inListOrder } from "./list-items-mock";
import { addMockListener, removeMockListener, type MockListenerMap } from "./mock-listeners";

const SID_A = "s-long-a";
const SID_B = "s-short-b";
const EPOCH_A = "ep-a";
const EPOCH_B = "ep-b";
const ROW_HEIGHT = 140;
const VIEWPORT_HEIGHT = 600;
const originalHeights = (["clientHeight", "offsetHeight", "scrollHeight"] as const).map(
  (name) => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)] as const,
);

let dispose: (() => void) | undefined;
let scrollerHeight = () => 30 * ROW_HEIGHT;

beforeEach(() => {
  scrollerHeight = () => 30 * ROW_HEIGHT;
  for (const [name] of originalHeights) {
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      get(this: HTMLElement) {
        if (this.classList.contains("timeline-scroll")) {
          return name === "scrollHeight" ? scrollerHeight() : VIEWPORT_HEIGHT;
        }
        return ROW_HEIGHT;
      },
    });
  }
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  for (const [name, descriptor] of originalHeights) {
    if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor);
    else Reflect.deleteProperty(HTMLElement.prototype, name);
  }
  document.body.innerHTML = "";
});

const text = (t: string) => [{ type: "text", text: t }];
const userItem = (id: string): SessionItem => ({
  item_id: id,
  entry_id: id,
  type: "user_message",
  message: { role: "user", content: text(id) },
});
const editTurn = (
  entryId: string,
  callId: string,
  path: string,
  diff: string,
): SessionItem[] => [
  {
    item_id: entryId,
    entry_id: entryId,
    type: "assistant_message",
    message: {
      role: "assistant",
      stop_reason: "tool_use",
      content: [{ type: "tool_call", id: callId, name: "edit", arguments: { path } }],
    },
  },
  {
    item_id: callId,
    entry_id: `${entryId}-res`,
    type: "tool_call",
    tool_call_id: callId,
    name: "edit",
    arguments: { path },
    message: {
      role: "tool_result",
      tool_call_id: callId,
      content: text("ok"),
      details: { path, diff },
    },
  },
];
const todoTurn = (entryId: string, callId: string): SessionItem[] => [
  {
    item_id: entryId,
    entry_id: entryId,
    type: "assistant_message",
    message: {
      role: "assistant",
      stop_reason: "tool_use",
      content: [
        {
          type: "tool_call",
          id: callId,
          name: "todo_write",
          arguments: { todos: [{ content: "Check window", status: "in_progress" }] },
        },
      ],
    },
  },
  {
    item_id: callId,
    entry_id: `${entryId}-res`,
    type: "tool_call",
    tool_call_id: callId,
    name: "todo_write",
    arguments: { todos: [{ content: "Check window", status: "in_progress" }] },
    message: { role: "tool_result", tool_call_id: callId, content: text("ok") },
  },
];

function buildLongSessionItems(): SessionItem[] {
  const items: SessionItem[] = [];
  for (let i = 0; i < 276; i++) {
    if (i === 10) {
      items.push(...editTurn("a-old", "tc-old", "src/old.ts", "@@ -1,1 +1,2 @@\n-old\n+new1\n+new2"));
    } else {
      items.push(userItem(`u-${i}`));
    }
  }
  items.push(...editTurn("a-new", "tc-new", "src/new.ts", "@@ -1,0 +1,1 @@\n+added"));
  items.push(...todoTurn("a-todo", "tc-todo"));
  return items;
}

class PagedMockWs implements WebSocketLike {
  readyState = 1;
  listCalls: Array<{ sessionId: string; cursor?: string; limit?: number }> = [];
  interceptList: (
    msg: { id: number; params: any },
    reply: (res: unknown) => void,
    fail: (code: number, message: string, rpcCode?: string) => void,
  ) => boolean = () => false;
  private listeners: MockListenerMap = new Map();
  private sessions = new Map<string, { epoch: string; items: SessionItem[] }>();

  constructor(sessions: Array<{ id: string; epoch: string; items: SessionItem[] }>) {
    for (const s of sessions) this.sessions.set(s.id, { epoch: s.epoch, items: s.items });
  }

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
    this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
  }
  send(raw: string) {
    const msg = JSON.parse(raw) as { id?: number; method?: string; params?: any };
    if (!msg.method || msg.id === undefined) return;
    const id = msg.id;
    const reply = (result: unknown) =>
      queueMicrotask(() => this.emit({ jsonrpc: "2.0", id, result }));
    const fail = (code: number, message: string, rpcCode?: string) =>
      queueMicrotask(() =>
        this.emit({
          jsonrpc: "2.0",
          id,
          error: { code, message, ...(rpcCode ? { data: { code: rpcCode } } : {}) },
        }),
      );

    if (msg.method === "session.list_items") {
      this.listCalls.push({
        sessionId: msg.params.session_id,
        cursor: msg.params.cursor,
        limit: msg.params.limit,
      });
      if (this.interceptList({ id, params: msg.params }, reply, fail)) return;
      const sess = this.sessions.get(msg.params.session_id);
      const items = sess?.items ?? [];
      const wanted = inListOrder(
        { params: msg.params },
        items.filter((it) => !msg.params.types || msg.params.types.includes(it.type)),
      );
      const from = msg.params.cursor
        ? wanted.findIndex((it) => it.item_id === msg.params.cursor) + 1
        : 0;
      const data = wanted.slice(from, from + (msg.params.limit ?? 20));
      reply({
        data,
        ...(from + data.length < wanted.length ? { next_cursor: data.at(-1)!.item_id } : {}),
      });
      return;
    }

    switch (msg.method) {
      case "initialize":
        reply({
          protocol_version: "3.3",
          server: { name: "mare", version: "1.4.0" },
          capabilities: {
            methods: [],
            callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
          },
          session: {
            session_id: SID_A,
            session_epoch: EPOCH_A,
            cwd: "/repo",
            loaded: true,
            created_at_ms: 1,
            updated_at_ms: 1,
          },
        });
        return;
      case "session.list":
        reply({
          data: Array.from(this.sessions.keys()).map((sid) => ({
            session_id: sid,
            cwd: "/repo",
            loaded: true,
            created_at_ms: 1,
            updated_at_ms: 1,
          })),
        });
        return;
      case "session.load": {
        const sid = msg.params.session_id as string;
        const epoch = this.sessions.get(sid)?.epoch ?? "ep-x";
        reply({ session_id: sid, session_epoch: epoch, cwd: "/repo", loaded: true });
        return;
      }
      case "ui.attach": {
        const sid = msg.params.session_id as string;
        const epoch = this.sessions.get(sid)?.epoch ?? "ep-x";
        reply({
          session_id: sid,
          session_epoch: epoch,
          responder: true,
          takeover: [],
          snapshot: { widgets: [], statuses: [], overlays: [] },
        });
        return;
      }
      case "events.subscribe": {
        const sid = msg.params.session_id as string;
        const epoch = this.sessions.get(sid)?.epoch ?? "ep-x";
        reply({ mode: "live", session_epoch: epoch, seq: 1 });
        return;
      }
      case "status.get":
        reply({ state: "idle", message: "", cwd: "/repo", seq: 1 });
        return;
      case "agent.get":
        reply({ busy: false, queued: 0 });
        return;
      case "theme.get":
        reply({ appearance: "dark", revision: 1, styles: {} });
        return;
      default:
        reply({ data: [] });
    }
  }
}

async function waitFor(fn: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await Bun.sleep(10);
  }
  throw new Error("timed out waiting for condition");
}

test("whole-session views qualify windowed history, hide sidebar diff totals, support Load all retry, and reveal full totals when complete", async () => {
  Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true });
  const ws = new PagedMockWs([{ id: SID_A, epoch: EPOCH_A, items: buildLongSessionItems() }]);
  let failedOnce = false;
  let yieldedBeforePage3 = false;
  let timerFired = false;
  let olderSuccesses = 0;
  ws.interceptList = (msg, _reply, fail) => {
    if (msg.params.cursor && !failedOnce) {
      failedOnce = true;
      fail(-32000, "temporary failure", "internal_error");
      return true;
    }
    if (msg.params.cursor) {
      olderSuccesses += 1;
      if (olderSuccesses === 1) {
        setTimeout(() => {
          timerFired = true;
        }, 0);
      } else if (olderSuccesses === 2) {
        yieldedBeforePage3 = timerFired;
      }
    }
    return false;
  };

  const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => ws });
  scrollerHeight = () => Math.max(0, store.timeline().length - 2) * ROW_HEIGHT;
  const root = document.createElement("div");
  document.body.appendChild(root);
  dispose = render(() => <App store={store} />, root);

  // Wait for initial newest window (and keep scroll at the bottom so top sentinel stays idle).
  await waitFor(() => Boolean(store.historyWindow()?.olderCursor) && store.timeline().length > 0);
  await Bun.sleep(20);
  expect(ws.listCalls.filter((c) => Boolean(c.cursor))).toEqual([]);

  // Sidebar diff total stays hidden while older history is unloaded.
  expect(root.querySelector('[data-component="session-diff-counter"]')).toBeNull();

  // Open Inspector and verify Changes tab.
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "i", ctrlKey: true, bubbles: true }));
  await Bun.sleep(20);
  expect(root.querySelector('[data-inspector-tab="changes"]')?.textContent).toContain("(1+)");
  expect(root.querySelector('[data-inspector-tab="tasks"]')?.textContent).toContain("(1+)");

  const changesNotice = root.querySelector('[data-inspector-panel="changes"] [data-component="loaded-history-notice"]')!;
  expect(changesNotice.textContent).toContain("Covers loaded history");
  expect(changesNotice.textContent).toContain("Load all");

  // Tasks tab carries the qualifier too; Runtime tab does not.
  (root.querySelector('[data-inspector-tab="tasks"]') as HTMLElement).click();
  await Bun.sleep(10);
  expect(root.querySelector('#inspector-panel-tasks [data-component="loaded-history-notice"]')?.textContent).toContain(
    "Covers loaded history",
  );
  (root.querySelector('[data-inspector-tab="runtime"]') as HTMLElement).click();
  await Bun.sleep(10);
  expect(root.querySelector('#inspector-panel-runtime [data-component="loaded-history-notice"]')).toBeNull();

  // Search bar carries the qualifier while older history is unloaded.
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true }));
  await Bun.sleep(10);
  expect(root.querySelector('[data-component="timeline-search"] [data-component="loaded-history-notice"]')?.textContent).toContain(
    "Covers loaded history",
  );

  // Switch back to Changes and click Load all -> first older page fails and offers Retry.
  (root.querySelector('[data-inspector-tab="changes"]') as HTMLElement).click();
  await Bun.sleep(10);
  const loadAllBtn = root.querySelector('[data-inspector-panel="changes"] [data-component="loaded-history-notice"] button') as HTMLButtonElement;
  loadAllBtn.click();

  await waitFor(() => Boolean(store.historyWindow()?.error));
  expect(ws.listCalls.filter((c) => Boolean(c.cursor)).length).toBe(1); // 1 failed older page, no spin
  const errNotice = root.querySelector('[data-inspector-panel="changes"] [data-component="loaded-history-notice"]')!;
  expect(errNotice.textContent).toContain("Couldn't load earlier messages");
  const retryBtn = errNotice.querySelector("button")!;
  expect(retryBtn.textContent).toContain("Retry");
  expect(root.querySelector('[data-component="timeline-search"] [data-component="loaded-history-notice"]')?.textContent).toContain(
    "Couldn't load earlier messages",
  );

  // Retry finishes paging until olderCursor is null; qualifiers clear and full diff totals appear.
  retryBtn.click();
  await waitFor(() => store.historyWindow()?.olderCursor === null && !store.loadingAllHistory());
  await Bun.sleep(20);

  expect(root.querySelector('[data-component="loaded-history-notice"]')).toBeNull();
  expect(root.querySelector('[data-inspector-tab="changes"]')?.textContent).toContain("(2)");
  expect(root.querySelector('[data-inspector-tab="changes"]')?.textContent).not.toContain("+");
  const sidebarDiff = root.querySelector('[data-component="session-diff-counter"]');
  expect(sidebarDiff).not.toBeNull();
  expect(sidebarDiff?.textContent).toContain("+3");
  expect(sidebarDiff?.textContent).toContain("-1");
  expect(yieldedBeforePage3).toBe(true);
});

test("loadAllHistory stops on session switch", async () => {
  const longItems = Array.from({ length: 500 }, (_, i) => userItem(`a-${i}`));
  const shortItems = Array.from({ length: 5 }, (_, i) => userItem(`b-${i}`));
  const ws = new PagedMockWs([
    { id: SID_A, epoch: EPOCH_A, items: longItems },
    { id: SID_B, epoch: EPOCH_B, items: shortItems },
  ]);
  let releaseSecondPage: (() => void) | null = null;
  let heldSecondPage = false;
  ws.interceptList = (msg, reply) => {
    if (msg.params.session_id === SID_A && msg.params.cursor && !heldSecondPage) {
      heldSecondPage = true;
      releaseSecondPage = () => reply({ data: [userItem("a-stale")], next_cursor: "a-stale" });
      return true;
    }
    return false;
  };

  const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => ws });
  store.start();
  await waitFor(() => Boolean(store.historyWindow()?.olderCursor) && store.activeSession()?.session_id === SID_A);

  const loadAllPromise = store.loadAllHistory();
  await waitFor(() => releaseSecondPage !== null);
  expect(store.loadingAllHistory()).toBe(true);

  await store.switchSession(SID_B);
  await waitFor(() => store.activeSession()?.session_id === SID_B && store.historyWindow()?.olderCursor === null);
  expect(store.loadingAllHistory()).toBe(false);

  const callsForABeforeRelease = ws.listCalls.filter((c) => c.sessionId === SID_A).length;
  releaseSecondPage!();
  expect(await loadAllPromise).toBe(false);
  await Bun.sleep(20);

  expect(ws.listCalls.filter((c) => c.sessionId === SID_A).length).toBe(callsForABeforeRelease);
  expect(store.activeSession()?.session_id).toBe(SID_B);
  expect(store.timeline().length).toBe(5);
  expect(store.loadingAllHistory()).toBe(false);
  store.stop();
});
