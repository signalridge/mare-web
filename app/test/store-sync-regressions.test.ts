import { describe, expect, test } from "bun:test";
import { createRoot } from "solid-js";
import type { WebSocketLike } from "../src/rpc/client";
import { createMareStore } from "../src/state/store";
import { applyTimelineEvent, type TimelineEntry } from "../src/state/timeline";
import {
  addMockListener,
  removeMockListener,
  type MockListenerMap,
} from "./mock-listeners";

type RpcMsg = { id?: number; method?: string; params?: any };
type Reply = {
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
};
/** Return a reply, `undefined` to fall through to defaults, or `null` to leave the call pending. */
type Handler = (msg: RpcMsg, ws: MockServerWs) => Reply | null | undefined;

class MockServerWs implements WebSocketLike {
  readyState = 1;
  sent: RpcMsg[] = [];
  private listeners: MockListenerMap = new Map();
  constructor(private handler: Handler) {}
  addEventListener(type: string, fn: (ev: any) => void) {
    addMockListener(this.listeners, type, fn);
  }
  removeEventListener(type: string, fn: (ev: any) => void) {
    removeMockListener(this.listeners, type, fn);
  }
  close() {
    this.readyState = 3;
  }
  emitOpen() {
    this.listeners.get("open")?.forEach((fn) => fn({}));
  }
  emit(msg: unknown) {
    const data = JSON.stringify(msg);
    this.listeners.get("message")?.forEach((fn) => fn({ data }));
  }
  notify(method: string, params: unknown) {
    this.emit({ jsonrpc: "2.0", method, params });
  }
  reply(id: number | undefined, reply: Reply) {
    this.emit({ jsonrpc: "2.0", id, ...reply });
  }
  send(raw: string) {
    const msg = JSON.parse(raw) as RpcMsg;
    this.sent.push(msg);
    if (!msg.method || msg.id === undefined) return;
    queueMicrotask(() => {
      const custom = this.handler(msg, this);
      if (custom === null) return;
      this.reply(msg.id, custom ?? defaultReply(msg));
    });
  }
}

function defaultReply(msg: RpcMsg): Reply {
  switch (msg.method) {
    case "status.get":
      return { result: { state: "idle", message: "", cwd: "/repo", seq: 1 } };
    case "agent.get":
      return { result: { busy: false, queued: 0 } };
    case "usage.get":
      return {
        result: {
          context_tokens: 0,
          totals: { input: 0, output: 0, cost: 0 },
          rate_limits: {},
        },
      };
    case "ui.attach":
      return {
        result: {
          session_id: msg.params?.session_id,
          responder: true,
          takeover: [],
          snapshot: { widgets: [], statuses: [], overlays: [] },
        },
      };
    default:
      return { result: { data: [] } };
  }
}

function initResult(methods: string[], session: Record<string, unknown>) {
  return {
    protocol_version: "3.1",
    server: { name: "mare", version: "1.2.1" },
    capabilities: {
      methods,
      callbacks: {
        callbacks: true,
        ui: true,
        approvals: true,
        elicitation: true,
      },
    },
    session: {
      cwd: "/repo",
      loaded: true,
      created_at_ms: 1,
      updated_at_ms: 1,
      ...session,
    },
  };
}

async function withStore(
  handler: Handler,
  body: (
    store: ReturnType<typeof createMareStore>,
    ws: MockServerWs,
  ) => Promise<void>,
): Promise<void> {
  let ws!: MockServerWs;
  await createRoot(async (cleanup) => {
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => (ws = new MockServerWs(handler)),
    });
    store.start();
    await Bun.sleep(0);
    ws.emitOpen();
    try {
      await body(store, ws);
    } finally {
      store.stop();
      cleanup();
    }
  });
}

const printText = (store: ReturnType<typeof createMareStore>) =>
  store
    .timeline()
    .filter((e) => e.kind === "print")
    .map((e) => (e.kind === "print" ? e.text : ""));

describe("events.subscribe replay mode (#150)", () => {
  test("resuming from error with mode=replay applies replayed and subsequent live events", async () => {
    let subscribeCount = 0;
    const subscribeParams: any[] = [];
    await withStore(
      (msg) => {
        if (msg.method === "initialize") {
          return {
            result: initResult([], {
              session_id: "s1",
              session_epoch: "ep1",
              name: "One",
            }),
          };
        }
        if (msg.method === "session.list") {
          return {
            result: {
              data: [{ session_id: "s1", cwd: "/repo", loaded: true }],
              next_cursor: null,
            },
          };
        }
        if (msg.method === "session.list_items") {
          return {
            result: {
              data: [
                {
                  type: "user_message",
                  item_id: "u1",
                  message: {
                    role: "user",
                    content: [{ type: "text", text: "hi" }],
                  },
                },
              ],
            },
          };
        }
        if (msg.method === "session.load") {
          return { error: { code: -32000, message: "no such session" } };
        }
        if (msg.method === "events.subscribe" && msg.params?.session_id) {
          subscribeCount += 1;
          subscribeParams.push(msg.params);
          if (subscribeCount === 1)
            return { result: { mode: "live", session_epoch: "ep1", seq: 41 } };
          if (subscribeCount === 2)
            return { error: { code: -32000, message: "transient" } };
          return { result: { mode: "replay", session_epoch: "ep1", seq: 42 } };
        }
        return undefined;
      },
      async (store, ws) => {
        await Bun.sleep(30);
        expect(store.syncState()).toBe("live");
        ws.notify("event", {
          type: "ui/print",
          session_id: "s1",
          session_epoch: "ep1",
          seq: 41,
          data: { text: "p41" },
        });
        await Bun.sleep(5);
        expect(printText(store)).toEqual(["p41"]);

        // Recovery resubscribe fails: the slice parks in "error" with the retained cursor (41).
        ws.notify("dropped", {
          session_id: "s1",
          session_epoch: "ep1",
          count: 1,
        });
        await Bun.sleep(10);
        expect(store.syncState()).toBe("error");

        // A failed transition recovers the previous session through a resumptive subscribe.
        await store.switchSession("s-missing");
        await Bun.sleep(10);
        expect(subscribeParams[2]).toMatchObject({
          session_id: "s1",
          session_epoch: "ep1",
          last_seq: 41,
        });

        ws.notify("event", {
          type: "ui/print",
          session_id: "s1",
          session_epoch: "ep1",
          seq: 42,
          data: { text: "p42" },
        });
        ws.notify("event", {
          type: "ui/print",
          session_id: "s1",
          session_epoch: "ep1",
          seq: 43,
          data: { text: "p43" },
        });
        await Bun.sleep(5);
        expect(store.syncState()).toBe("live");
        expect(printText(store)).toEqual(["p41", "p42", "p43"]);
        expect(subscribeCount).toBe(3);
      },
    );
  });

  test("mode=replay without a retained timeline falls back to a full baseline subscribe", async () => {
    const subscribeParams: any[] = [];
    await withStore(
      (msg) => {
        if (msg.method === "initialize") {
          return { result: initResult([], { session_id: "s1", session_epoch: "ep1" }) };
        }
        if (msg.method === "session.load") return { error: { code: -32000, message: "nope" } };
        if (msg.method === "events.subscribe" && msg.params?.session_id) {
          subscribeParams.push(msg.params);
          const n = subscribeParams.length;
          if (n === 2) return { error: { code: -32000, message: "transient" } };
          if (n === 3) return { result: { mode: "replay", session_epoch: "ep1", seq: 6 } };
          return { result: { mode: "live", session_epoch: "ep1", seq: n === 1 ? 1 : 6 } };
        }
        return undefined;
      },
      async (store, ws) => {
        await Bun.sleep(30);
        expect(store.timeline()).toEqual([]);
        ws.notify("event", { type: "status/changed", session_id: "s1", session_epoch: "ep1", seq: 5, data: { state: "idle" } });
        await Bun.sleep(5);
        ws.notify("dropped", { session_id: "s1", session_epoch: "ep1" });
        await Bun.sleep(10);
        expect(store.syncState()).toBe("error");
        await store.switchSession("s-missing");
        await Bun.sleep(20);
        expect(subscribeParams[2]).toMatchObject({ session_id: "s1", session_epoch: "ep1", last_seq: 5 });
        // replay arrived with an empty local timeline -> re-baseline with last_seq 0
        expect(subscribeParams).toHaveLength(4);
        expect(subscribeParams[3]).toMatchObject({ session_id: "s1", last_seq: 0 });
        expect(store.syncState()).toBe("live");
      },
    );
  });
});

describe("bounded item/completed events (#151)", () => {
  test("an omitted denied tool completion renders as denied, not completed", () => {
    const entries: TimelineEntry[] = [];
    applyTimelineEvent(entries, {
      type: "item/started",
      seq: 1,
      data: { item_id: "tc1", item: { item_id: "tc1", type: "tool_call", call_id: "c1", name: "write" } },
    });
    applyTimelineEvent(entries, {
      type: "item/completed",
      seq: 2,
      data: { item_id: "tc1", status: "denied", item_omitted: true },
    });
    const tc = entries.find((e) => e.id === "tc1");
    expect(tc?.kind === "tool_call" && tc.tool.status).toBe("denied");
  });

  test("hydrates omitted items through chunked session.get_item reads", async () => {
    const big = "x".repeat(150_000);
    const canonical = JSON.stringify({
      item_id: "tc1",
      type: "tool_call",
      call_id: "c1",
      name: "read",
      arguments: { path: "/repo/big.txt" },
      status: "completed",
      message: { role: "tool_result", tool_call_id: "c1", content: [{ type: "text", text: big }] },
    });
    const getItemCalls: any[] = [];
    await withStore(
      (msg) => {
        if (msg.method === "initialize") {
          return {
            result: initResult(["events.subscribe", "session.list_items", "session.get_item", "ui.attach"], {
              session_id: "s1",
              session_epoch: "ep1",
            }),
          };
        }
        if (msg.method === "events.subscribe" && msg.params?.session_id) {
          return { result: { mode: "live", session_epoch: "ep1", seq: 1 } };
        }
        if (msg.method === "session.get_item") {
          getItemCalls.push(msg.params);
          const off = msg.params.offset ?? 0;
          const end = Math.min(canonical.length, off + msg.params.max_bytes);
          return {
            result: {
              session_id: "s1",
              item_id: msg.params.item_id,
              corpus_revision: "r1",
              seq: 3,
              neighbors: [],
              chunk: canonical.slice(off, end),
              chunk_offset: off,
              total_bytes: canonical.length,
              ...(end < canonical.length ? { next_offset: end } : {}),
            },
          };
        }
        return undefined;
      },
      async (store, ws) => {
        await Bun.sleep(30);
        expect(store.syncState()).toBe("live");
        const ev = (seq: number, type: string, data: unknown) =>
          ws.notify("event", { type, session_id: "s1", session_epoch: "ep1", seq, data });
        ev(1, "item/started", { item_id: "tc1", item: { item_id: "tc1", type: "tool_call", call_id: "c1", name: "read" } });
        ev(2, "item/completed", { item_id: "tc1", status: "completed", item_omitted: true });
        await Bun.sleep(20);

        expect(getItemCalls.map((p) => p.offset)).toEqual([0, 65536, 131072]);
        expect(getItemCalls.every((p) => p.session_id === "s1" && p.item_id === "tc1")).toBe(true);
        const tc = store.timeline().find((e) => e.id === "tc1");
        expect(tc?.kind === "tool_call" && tc.tool.resultText).toBe(big);
        expect(tc?.kind === "tool_call" && tc.tool.arguments).toEqual({ path: "/repo/big.txt" });
        expect(tc?.kind === "tool_call" && tc.tool.status).toBe("completed");
      },
    );
  });
});

/** Real Mare `semantic_items` tool_call shape: tool_call_id + message carrying the tool result. */
function semanticToolItem(text: string) {
  return {
    item_id: "tc1",
    type: "tool_call",
    tool_call_id: "c1",
    name: "read",
    arguments: { path: "/repo/big.txt" },
    entry_id: "e-assistant",
    result_entry_id: "e-result",
    message: { role: "tool_result", tool_call_id: "c1", content: [{ type: "text", text }] },
  };
}

function getItemChunk(msg: RpcMsg, encoded: string, revision: string): Reply {
  const off = msg.params.offset ?? 0;
  const end = Math.min(encoded.length, off + msg.params.max_bytes);
  return {
    result: {
      session_id: msg.params.session_id,
      item_id: msg.params.item_id,
      corpus_revision: revision,
      seq: 3,
      neighbors: [],
      chunk: encoded.slice(off, end),
      chunk_offset: off,
      total_bytes: encoded.length,
      ...(end < encoded.length ? { next_offset: end } : {}),
    },
  };
}

const GET_ITEM_METHODS = ["events.subscribe", "session.list_items", "session.get_item", "session.load", "ui.attach"];

const toolResultText = (store: ReturnType<typeof createMareStore>) => {
  const tc = store.timeline().find((e) => e.id === "tc1");
  if (tc?.kind === "tool_call") return tc.tool.resultText;
  for (const e of store.timeline()) {
    if (e.kind !== "assistant") continue;
    for (const b of e.blocks) if (b.type === "tool_call" && b.toolCallId === "c1") return b.resultText;
  }
  return undefined;
};

describe("bounded item hydration review fixes (#151)", () => {
  test("restarts chunked reads from offset 0 when corpus_revision changes mid-read", async () => {
    const big = "y".repeat(150_000);
    const encoded = JSON.stringify(semanticToolItem(big));
    const offsets: number[] = [];
    await withStore(
      (msg) => {
        if (msg.method === "initialize") {
          return { result: initResult(GET_ITEM_METHODS, { session_id: "s1", session_epoch: "ep1" }) };
        }
        if (msg.method === "events.subscribe" && msg.params?.session_id) {
          return { result: { mode: "live", session_epoch: "ep1", seq: 1 } };
        }
        if (msg.method === "session.get_item") {
          offsets.push(msg.params.offset);
          // A parallel append lands after the first chunk: r1 once, then a stable r2.
          return getItemChunk(msg, encoded, offsets.length === 1 ? "r1" : "r2");
        }
        return undefined;
      },
      async (store, ws) => {
        await Bun.sleep(30);
        const ev = (seq: number, type: string, data: unknown) =>
          ws.notify("event", { type, session_id: "s1", session_epoch: "ep1", seq, data });
        ev(1, "item/started", { item_id: "tc1", item: { item_id: "tc1", type: "tool_call", tool_call_id: "c1", name: "read" } });
        ev(2, "item/completed", { item_id: "tc1", status: "completed", item_omitted: true });
        await Bun.sleep(30);
        expect(offsets).toEqual([0, 65536, 0, 65536, 131072]);
        expect(toolResultText(store)).toBe(big);
      },
    );
  });

  test("bounded completions buffered while the baseline is pending are hydrated after commit", async () => {
    const big = "z".repeat(70_000);
    const encoded = JSON.stringify(semanticToolItem(big));
    let heldListItems: RpcMsg | null = null;
    let getItemReads = 0;
    await withStore(
      (msg) => {
        if (msg.method === "initialize") {
          return { result: initResult(GET_ITEM_METHODS, { session_id: "s1", session_epoch: "ep1" }) };
        }
        if (msg.method === "events.subscribe" && msg.params?.session_id) {
          return { result: { mode: "live", session_epoch: "ep1", seq: 5 } };
        }
        if (msg.method === "session.list_items") {
          heldListItems = msg;
          return null;
        }
        if (msg.method === "session.get_item") {
          getItemReads += 1;
          return getItemChunk(msg, encoded, "r1");
        }
        return undefined;
      },
      async (store, ws) => {
        await Bun.sleep(30);
        expect(heldListItems).not.toBeNull();
        ws.notify("event", {
          type: "item/completed",
          session_id: "s1",
          session_epoch: "ep1",
          seq: 5,
          data: { item_id: "tc1", status: "completed", item_omitted: true },
        });
        await Bun.sleep(5);
        expect(getItemReads).toBe(0);
        ws.reply(heldListItems!.id, {
          result: { data: [{ item_id: "tc1", type: "tool_call", tool_call_id: "c1", name: "read", status: "running" }] },
        });
        await Bun.sleep(30);
        expect(store.syncState()).toBe("live");
        expect(getItemReads).toBe(2);
        expect(toolResultText(store)).toBe(big);
      },
    );
  });

  test("a failed session switch that keeps the original subscription does not drop in-flight hydration", async () => {
    const big = "w".repeat(10_000);
    const encoded = JSON.stringify(semanticToolItem(big));
    const held: RpcMsg[] = [];
    let hold = true;
    await withStore(
      (msg) => {
        if (msg.method === "initialize") {
          return { result: initResult(GET_ITEM_METHODS, { session_id: "s1", session_epoch: "ep1" }) };
        }
        if (msg.method === "events.subscribe" && msg.params?.session_id) {
          return { result: { mode: "live", session_epoch: "ep1", seq: 1 } };
        }
        if (msg.method === "session.load") return { error: { code: -32000, message: "no such session" } };
        if (msg.method === "session.get_item") {
          if (hold) {
            held.push(msg);
            return null;
          }
          return getItemChunk(msg, encoded, "r1");
        }
        return undefined;
      },
      async (store, ws) => {
        await Bun.sleep(30);
        const ev = (seq: number, type: string, data: unknown) =>
          ws.notify("event", { type, session_id: "s1", session_epoch: "ep1", seq, data });
        ev(1, "item/started", { item_id: "tc1", item: { item_id: "tc1", type: "tool_call", tool_call_id: "c1", name: "read" } });
        ev(2, "item/completed", { item_id: "tc1", status: "completed", item_omitted: true });
        await Bun.sleep(5);
        expect(held).toHaveLength(1);

        await store.switchSession("s-missing");
        await Bun.sleep(10);
        expect(store.activeSession()?.session_id).toBe("s1");
        expect(store.syncState()).toBe("live");

        hold = false;
        for (const msg of held.splice(0)) ws.reply(msg.id, getItemChunk(msg, encoded, "r1"));
        await Bun.sleep(20);
        expect(toolResultText(store)).toBe(big);
      },
    );
  });
});

describe("replay after an invalidated baseline (#150)", () => {
  test("a failed post-navigation rebuild never lets mode=replay mark the stale branch live", async () => {
    let listItemsCalls = 0;
    const subscribeParams: any[] = [];
    await withStore(
      (msg) => {
        if (msg.method === "initialize") {
          return { result: initResult([], { session_id: "s1", session_epoch: "ep1" }) };
        }
        if (msg.method === "session.load") return { error: { code: -32000, message: "no such session" } };
        if (msg.method === "session.list_items") {
          listItemsCalls += 1;
          const text = listItemsCalls === 1 ? "stale branch" : "authoritative branch";
          return {
            result: { data: [{ type: "user_message", item_id: `u${listItemsCalls}`, message: { role: "user", content: [{ type: "text", text }] } }] },
          };
        }
        if (msg.method === "events.subscribe" && msg.params?.session_id) {
          subscribeParams.push(msg.params);
          const n = subscribeParams.length;
          if (n === 1) return { result: { mode: "live", session_epoch: "ep1", seq: 41 } };
          if (n === 2) return { error: { code: -32000, message: "overloaded", data: { code: "overloaded" } } };
          // A resumptive subscribe would get replay; a reset one gets a fresh live baseline.
          return msg.params.last_seq > 0
            ? { result: { mode: "replay", session_epoch: "ep1", seq: msg.params.last_seq + 1 } }
            : { result: { mode: "live", session_epoch: "ep1", seq: 43 } };
        }
        return undefined;
      },
      async (store, ws) => {
        await Bun.sleep(30);
        const userTexts = () => store.timeline().map((e) => (e.kind === "user" ? e.text : e.kind));
        expect(userTexts()).toEqual(["stale branch"]);

        ws.notify("event", {
          type: "session/navigated",
          session_id: "s1",
          session_epoch: "ep1",
          seq: 41,
          data: { session_id: "s1", leaf_entry_id: "e-fork" },
        });
        await Bun.sleep(15);
        expect(store.syncState()).toBe("error");

        await store.switchSession("s-missing");
        await Bun.sleep(30);
        expect(subscribeParams.at(-1)).toMatchObject({ session_id: "s1", last_seq: 0 });
        expect(store.syncState()).toBe("live");
        expect(userTexts()).toEqual(["authoritative branch"]);
      },
    );
  });
});
