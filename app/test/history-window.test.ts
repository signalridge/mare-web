import { afterEach, describe, expect, test } from "bun:test";
import { createRoot } from "solid-js";
import type { WebSocketLike } from "../src/rpc/client";
import type { SessionItem } from "../src/rpc/types";
import { createMareStore, type MareStore } from "../src/state/store";
import {
  buildTimelineFromBaseline,
  buildTimelineFromSessionItems,
  canForkTimelineEntry,
  type TimelineEntry,
} from "../src/state/timeline";
import { inListOrder, olderMareReply } from "./list-items-mock";
import { addMockListener, removeMockListener, type MockListenerMap } from "./mock-listeners";

const SID = "s-long";
const EPOCH = "ep-long";
const SNAP_SEQ = 10;

type Msg = { id?: number; method?: string; params?: any };

const text = (t: string) => [{ type: "text", text: t }];
const user = (id: string, t = id): SessionItem => ({
  item_id: id,
  entry_id: id,
  type: "user_message",
  message: { role: "user", content: text(t) },
});
const assistant = (id: string, calls: string[] = []): SessionItem => ({
  item_id: id,
  entry_id: id,
  type: "assistant_message",
  message: {
    role: "assistant",
    stop_reason: calls.length > 0 ? "tool_use" : "end_turn",
    content: [...text(id), ...calls.map((c) => ({ type: "tool_call", id: c, name: "bash", arguments: {} }))],
  },
});
const result = (call: string, output: string) => ({
  role: "tool_result",
  tool_call_id: call,
  content: text(output),
});
const toolCall = (call: string, entryId: string, output?: string): SessionItem => ({
  item_id: call,
  entry_id: entryId,
  type: "tool_call",
  tool_call_id: call,
  name: "bash",
  arguments: {},
  ...(output === undefined ? {} : { message: result(call, output) }),
});
const card = (id: string, title: string, markdown: string): SessionItem => ({
  item_id: id,
  entry_id: id,
  type: "record",
  kind: "ui/card",
  data: { title, markdown, kind: "info" },
});
/** `n` items of one-line turns: u0 a1 u2 a3 … */
const turns = (n: number) =>
  Array.from({ length: n }, (_, i) => (i % 2 === 0 ? user(`u${i}`) : assistant(`a${i}`)));

/** A mare that serves `items` (chronological) through `session.list_items` with keyset cursors. */
class HistoryServer implements WebSocketLike {
  readyState = 1;
  calls: Msg[] = [];
  /** Runs before the default answer; a returned message replaces it, `null` leaves the call open. */
  intercept: (msg: Msg) => Record<string, unknown> | null | undefined = () => undefined;
  private listeners: MockListenerMap = new Map();

  constructor(
    public items: SessionItem[],
    private readonly opts: {
      live?: boolean;
      retained?: Record<string, unknown>;
      active?: unknown[];
      entries?: unknown[];
    } = {},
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
  emit(msg: unknown) {
    this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
  }
  event(type: string, seq: number, data: Record<string, unknown>) {
    this.emit({ jsonrpc: "2.0", method: "event", params: { type, seq, session_id: SID, session_epoch: EPOCH, data } });
  }
  page(params: any): { data: SessionItem[]; next_cursor?: string } {
    const wanted = inListOrder(
      { params },
      this.items.filter((it) => !params.types || params.types.includes(it.type)),
    );
    const from = params.cursor ? wanted.findIndex((it) => it.item_id === params.cursor) + 1 : 0;
    const data = wanted.slice(from, from + (params.limit ?? 20));
    return { data, ...(from + data.length < wanted.length ? { next_cursor: data.at(-1)!.item_id } : {}) };
  }
  private result(msg: Msg): unknown {
    switch (msg.method) {
      case "initialize":
        return {
          protocol_version: "3.3",
          server: { name: "mare", version: "1.4.0" },
          capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
          session: { session_id: SID, session_epoch: EPOCH, cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 },
        };
      case "events.subscribe":
        if (msg.params?.session_id !== SID) return {};
        if (this.opts.live) return { mode: "live", session_epoch: EPOCH, seq: SNAP_SEQ + 1 };
        setTimeout(() =>
          this.emit({
            jsonrpc: "2.0",
            method: "snapshot",
            params: {
              session_id: SID,
              session_epoch: EPOCH,
              seq: SNAP_SEQ,
              baseline_id: "b1",
              retained: this.opts.retained ?? { state: "idle" },
              parts: ["entries", "active_items"],
            },
          }),
        );
        return { mode: "snapshot", session_epoch: EPOCH, seq: SNAP_SEQ };
      case "baseline.read":
        return { data: (msg.params.part === "entries" ? this.opts.entries : this.opts.active) ?? [] };
      case "session.list_items":
        return this.page(msg.params);
      case "session.load":
      case "session.fork":
        return { session_id: "s-fork", session_epoch: "ep-fork", cwd: "/repo", loaded: true };
      case "status.get":
        return { state: "idle", message: "", cwd: "/repo", seq: 1 };
      case "agent.get":
        return { busy: false, queued: 0 };
      default:
        return { data: [] };
    }
  }
  send(raw: string) {
    const msg = JSON.parse(raw) as Msg;
    if (!msg.method || msg.id === undefined) return;
    this.calls.push(msg);
    queueMicrotask(() => {
      const custom = this.intercept(msg);
      if (custom === null) return;
      this.emit(custom ?? { jsonrpc: "2.0", id: msg.id, result: this.result(msg) });
    });
  }
  /** History reads, without the sidebar's own `limit: 4` preview read. */
  reads() {
    return this.calls.filter((m) => m.method === "session.list_items" && m.params.limit !== 4).map((m) => m.params);
  }
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

async function connect(server: HistoryServer): Promise<MareStore> {
  const store = createRoot((dispose) => {
    const s = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => server });
    cleanups.push(() => {
      s.stop();
      dispose();
    });
    return s;
  });
  store.start();
  await until(() => store.syncState() === "live");
  return store;
}

async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !done(); i++) await Bun.sleep(5);
  expect(done()).toBe(true);
}

const ids = (entries: readonly TimelineEntry[]) => entries.map((e) => e.id);
const failure = (msg: Msg, code: string) => ({
  jsonrpc: "2.0",
  id: msg.id,
  error: { code: -32000, message: code, data: { code } },
});

describe("newest-window hydration", () => {
  // Port of dim web/tests/chat-history.mjs:792 (initial reads stop, earlier loads only on request).
  for (const live of [false, true]) {
    test(`the first paint of a 1000-item session reads one newest page (${live ? "live" : "snapshot"})`, async () => {
      const server = new HistoryServer(turns(1000), { live });
      const store = await connect(server);

      expect(store.syncState()).toBe("live");
      expect(ids(store.timeline())).toEqual(ids(buildTimelineFromSessionItems(server.items.slice(-50))));
      expect(server.reads()).toEqual([
        {
          session_id: SID,
          expected_epoch: EPOCH,
          branch: "current",
          direction: "desc",
          limit: 50,
          types: ["user_message", "assistant_message", "tool_call", "custom", "compaction", "record"],
          record_kinds: ["ui/card"],
        },
      ]);
      expect(server.calls.some((m) => m.method === "baseline.read" && m.params.part === "entries")).toBe(false);

      expect(await store.loadOlderHistory()).toBe(true);
      expect(server.reads().length).toBe(2);
      expect(ids(store.timeline())).toEqual(server.items.slice(-250).map((it) => it.item_id));
    });
  }

  test("items carry the same rows as the baseline journal of the branch", () => {
    const message = (id: string, parent: string | null, msg: unknown) => ({
      type: "message",
      entry_id: id,
      parent_entry_id: parent,
      message: msg,
    });
    const cardRecord = (id: string, at: string, title: string) => ({
      type: "custom",
      entry_id: id,
      kind: "ui/card",
      at_entry_id: at,
      data: { title, markdown: `${title} body` },
    });
    const compaction = { summary: "Earlier work", tokens_before: 9000, tokens_after: 800 };
    const journal = [
      message("u1", null, user("u1").message),
      message("a1", "u1", assistant("a1", ["c1"]).message),
      message("r1", "a1", result("c1", "ok")),
      cardRecord("k1", "r1", "Kept card"),
      { type: "custom", entry_id: "k2", kind: "agent/request", at_entry_id: "r1", data: { n: 1 } },
      message("x1", "r1", user("x1", "abandoned").message),
      cardRecord("k3", "x1", "Abandoned card"),
      { type: "compaction", entry_id: "p1", parent_entry_id: "r1", ...compaction },
      message("u2", "p1", user("u2").message),
    ];
    // What `session.list_items` returns for that branch.
    const items: SessionItem[] = [
      user("u1"),
      assistant("a1", ["c1"]),
      toolCall("c1", "a1", "ok"),
      card("k1", "Kept card", "Kept card body"),
      { item_id: "p1", entry_id: "p1", type: "compaction", ...compaction },
      user("u2"),
    ];
    const fromItems = buildTimelineFromSessionItems(items);
    expect(fromItems.map((e) => e.kind)).toEqual(["user", "assistant", "notice", "compaction", "user"]);
    expect(fromItems).toEqual(buildTimelineFromBaseline(journal, [], { hasLeafEntryId: true, leafEntryId: "u2" }));
  });

  test("a mare without record items gets the full load, asked only once per connection", async () => {
    const entries = Array.from({ length: 120 }, (_, i) => ({
      type: "message",
      entry_id: `e${i}`,
      message: { role: "user", content: text(`old ${i}`) },
    }));
    const server = new HistoryServer([], { entries });
    server.intercept = (msg) => olderMareReply(msg) ?? undefined;
    const store = await connect(server);

    expect(store.timeline().length).toBe(120);
    expect(store.historyWindow()).toBeNull();

    server.emit({ jsonrpc: "2.0", method: "dropped", params: { count: 1, session_id: SID, session_epoch: EPOCH } });
    const subscribes = () => server.calls.filter((m) => m.method === "events.subscribe" && m.params.session_id === SID);
    await until(() => subscribes().length === 2 && store.syncState() === "live");
    expect(store.timeline().length).toBe(120);
    expect(server.reads().length).toBe(1);
  });

  test("events buffered while the page is read leave one row each", async () => {
    const server = new HistoryServer([...turns(60)], {
      retained: { state: "running" },
      active: [{ item_id: "a-now", item: { type: "assistant_message" }, content: [{ kind: "text", text: "Hel", offset: 3 }] }],
    });
    const now: SessionItem = { ...assistant("a-now"), message: { role: "assistant", content: text("Hello") } };
    const compaction = { summary: "Earlier work", tokens_before: 9000, tokens_after: 800 };
    server.intercept = (msg) => {
      if (msg.method !== "session.list_items" || msg.params.limit !== 50) return undefined;
      // All of this happens after the snapshot cut and before the page is read.
      server.items.push(now, card("k-now", "Done", "All good"), {
        item_id: "p-now",
        entry_id: "p-now",
        type: "compaction",
        ...compaction,
      });
      server.event("item/delta", 11, { item_id: "a-now", kind: "text", delta: "lo", offset: 3 });
      server.event("item/completed", 12, { item_id: "a-now", item: now });
      server.event("ui/card", 13, { title: "Done", markdown: "All good", persistent: true });
      server.event("compact/started", 14, { compact_id: "cmp" });
      server.event("compact/completed", 15, { compact_id: "cmp", status: "completed", changed: true, ...compaction });
      server.event("ui/print", 16, { text: "only live" });
      return undefined;
    };
    const store = await connect(server);

    expect(ids(store.timeline()).slice(-4)).toEqual(["a-now", "k-now", "p-now", "print-16"]);
    expect(new Set(ids(store.timeline())).size).toBe(store.timeline().length);
    const last = store.timeline().find((e) => e.id === "a-now");
    expect(last?.kind === "assistant" && last.blocks).toMatchObject([{ type: "text", text: "Hello" }]);
  });

  test("the thread preview stays the session's first message", async () => {
    const server = new HistoryServer(turns(300));
    const store = await connect(server);
    await until(() => Boolean(store.sessionPreviews()[SID]));
    expect(store.sessionPreviews()[SID]).toBe("u0");
  });
});

describe("loading earlier history", () => {
  // Port of Kimi apps/desktop/tests/renderer/client/conversation-events.test.ts:1515.
  test("each older page is read once despite concurrent requests, up to the start", async () => {
    const server = new HistoryServer(turns(600));
    const store = await connect(server);
    while (store.historyWindow()?.olderCursor) {
      await Promise.all([store.loadOlderHistory(), store.loadOlderHistory()]);
    }
    expect(await store.loadOlderHistory()).toBe(false);
    expect(server.reads().map((p) => [p.limit, p.cursor])).toEqual([
      [50, undefined],
      [200, "u550"],
      [200, "u350"],
      [200, "u150"],
    ]);
    expect(ids(store.timeline())).toEqual(server.items.map((it) => it.item_id));
  });

  // Port of dim web/tests/chat-history.mjs:616.
  test("a failed older page changes nothing and can be retried", async () => {
    const server = new HistoryServer(turns(100));
    const store = await connect(server);
    const before = store.timeline();
    server.intercept = (msg) => (msg.params?.cursor ? failure(msg, "storage_failed") : undefined);
    expect(await store.loadOlderHistory()).toBe(false);
    expect(store.timeline()).toBe(before);
    expect(store.historyWindow()).toMatchObject({ olderCursor: "u50", loading: false, error: true });

    server.event("item/completed", 11, { item_id: "u-new", item: user("u-new") });
    await Bun.sleep(5);
    server.intercept = () => undefined;
    expect(await store.loadOlderHistory()).toBe(true);
    expect(ids(store.timeline())).toEqual([...server.items.map((it) => it.item_id), "u-new"]);
    expect(store.historyWindow()).toMatchObject({ olderCursor: null, error: false });
  });

  test("a stale older page reloads the newest window instead of splicing", async () => {
    const server = new HistoryServer(turns(100));
    const store = await connect(server);
    server.items = [...turns(20), user("other-branch")];
    server.intercept = (msg) => (msg.params?.cursor ? failure(msg, "stale_session") : undefined);
    await store.loadOlderHistory();
    await until(() => store.historyWindow()?.olderCursor === null);
    expect(ids(store.timeline())).toEqual(server.items.map((it) => it.item_id));
    expect(store.historyWindow()?.olderCursor).toBeNull();
  });

  // Port of dim web/tests/chat-history.mjs:843.
  test("a live result whose call is in an unread page adds no row and shows once the page loads", async () => {
    const calls = Array.from({ length: 60 }, (_, i) => `c${i}`);
    const server = new HistoryServer(
      [user("u1"), assistant("a1", calls), ...calls.map((c) => toolCall(c, "a1"))],
      { retained: { state: "running" } },
    );
    const store = await connect(server);
    const before = ids(store.timeline());
    const done = { type: "tool_call", tool_call_id: "c3", message: result("c3", "late output") };
    server.event("item/completed", 11, { item_id: "c3", status: "completed", item: done });
    server.event("item/completed", 12, { item_id: "u2", item: user("u2") });
    await Bun.sleep(5);
    expect(ids(store.timeline())).toEqual([...before, "u2"]);

    await store.loadOlderHistory();
    expect(ids(store.timeline())).toEqual(["u1", "a1", "u2"]);
    const row = store.timeline()[1]!;
    const tools = row.kind === "assistant" ? row.blocks.filter((b) => b.type === "tool_call") : [];
    expect(tools.map((t) => t.toolCallId)).toEqual(calls);
    expect(tools[3]).toMatchObject({ status: "completed", resultText: "late output" });
    expect(tools[4]).toMatchObject({ status: "pending" });
  });

  test("a page boundary between a message and its tool calls keeps one row and its live state", async () => {
    const calls = Array.from({ length: 52 }, (_, i) => `c${i}`);
    const server = new HistoryServer(
      [user("u1"), assistant("a1", calls), ...calls.map((c) => toolCall(c, "a1", c === "c51" ? undefined : `${c} out`))],
      { retained: { state: "running" } },
    );
    const store = await connect(server);
    expect(ids(store.timeline())).toEqual(["a1"]);
    server.event("item/delta", 11, { item_id: "c51", kind: "tool_output", delta: "partial", offset: 0 });
    await Bun.sleep(5);

    await store.loadOlderHistory();
    expect(ids(store.timeline())).toEqual(["u1", "a1"]);
    const row = store.timeline()[1]!;
    expect(row.kind === "assistant" && row.blocks.length).toBe(53);
    expect(row.kind === "assistant" && row.blocks[0]).toMatchObject({ type: "text", text: "a1" });
    expect(row.kind === "assistant" && row.blocks[1]).toMatchObject({ toolCallId: "c0", resultText: "c0 out" });
    expect(row.kind === "assistant" && row.blocks[52]).toMatchObject({ toolCallId: "c51", output: "partial" });
  });
});

describe("forking from a window", () => {
  test("the first message of the window is forkable and /fork finds it", async () => {
    // The newest 50 items start with a message and hold no completed turn.
    const calls = Array.from({ length: 48 }, (_, i) => `c${i}`);
    const server = new HistoryServer([
      ...turns(20),
      user("u-last"),
      assistant("a-last", calls),
      ...calls.map((c) => toolCall(c, "a-last", "ok")),
    ]);
    const store = await connect(server);
    expect(ids(store.timeline())).toEqual(["u-last", "a-last"]);
    expect(canForkTimelineEntry(store.timeline(), 0, true)).toBe(true);
    expect(canForkTimelineEntry(store.timeline(), 0, false)).toBe(false);

    await store.sendPrompt("/fork", "prompt");
    expect(server.calls.find((m) => m.method === "session.fork")?.params.before_item_id).toBe("u-last");
    expect(server.reads().filter((p) => p.session_id === SID).length).toBe(1);
  });

  test("/fork reads back to the last message when the window holds only the tail of its turn", async () => {
    const calls = Array.from({ length: 300 }, (_, i) => `c${i}`);
    const server = new HistoryServer([
      ...turns(20),
      user("u-last"),
      assistant("a-last", calls),
      ...calls.map((c) => toolCall(c, "a-last", "ok")),
    ]);
    const store = await connect(server);
    await store.sendPrompt("/fork", "prompt");
    expect(server.calls.find((m) => m.method === "session.fork")?.params.before_item_id).toBe("u-last");
  });
});
