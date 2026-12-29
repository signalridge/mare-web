import { afterEach, describe, expect, test } from "bun:test";
import { render } from "solid-js/web";
import { App } from "../src/App";
import type { WebSocketLike } from "../src/rpc/client";
import { createMareStore } from "../src/state/store";
import {
  addMockListener,
  removeMockListener,
  type MockListenerMap,
} from "./mock-listeners";

const SID = "s-att";
const EPOCH = "ep-att";
const SNAP_SEQ = 10;
const BASE_TITLE = "Fix tests · mare";

let visibility: "visible" | "hidden" = "visible";
let cleanupFns: Array<() => void> = [];

Object.defineProperty(document, "visibilityState", {
  configurable: true,
  get: () => visibility,
});

function setVisibility(next: "visible" | "hidden"): void {
  visibility = next;
  document.dispatchEvent(new Event("visibilitychange"));
}

afterEach(() => {
  for (const fn of cleanupFns.splice(0)) fn();
  document.body.innerHTML = "";
  document.title = "mare";
  visibility = "visible";
});

function status(
  state: "idle" | "working" | "blocked",
  message: string,
  seq: number,
) {
  return {
    state,
    message,
    cwd: "/repo",
    pid: 1,
    seq,
    session: { session_id: SID },
  };
}

/** One connection of a mock mare: answers the startup calls and sends a subscribe snapshot. */
class AttentionWs implements WebSocketLike {
  readyState = 1;
  private listeners: MockListenerMap = new Map();

  constructor(
    private readonly retained: Record<string, unknown>,
    private readonly duringHydration: unknown[] = [],
  ) {}

  addEventListener(type: string, fn: (ev: any) => void) {
    addMockListener(this.listeners, type, fn);
    // The client binds its listeners right after creating the socket; open once it has.
    if (type === "open") setTimeout(() => fn({}), 0);
  }
  removeEventListener(type: string, fn: (ev: any) => void) {
    removeMockListener(this.listeners, type, fn);
  }
  close() {
    this.readyState = 3;
  }
  drop() {
    this.readyState = 3;
    this.listeners
      .get("close")
      ?.forEach((fn) => fn({ code: 1006, reason: "drop" }));
  }
  private emit(msg: unknown) {
    this.listeners
      .get("message")
      ?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
  }
  event(type: string, seq: number, data: Record<string, unknown>) {
    this.emit({
      jsonrpc: "2.0",
      method: "event",
      params: { type, seq, session_id: SID, session_epoch: EPOCH, data },
    });
  }
  send(raw: string) {
    const msg = JSON.parse(raw);
    if (!msg.method || msg.id === undefined) return;
    const reply = (result: unknown) =>
      queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result }));
    switch (msg.method) {
      case "initialize":
        return reply({
          protocol_version: "3.1",
          server: { name: "mare", version: "1.3.0" },
          capabilities: {
            methods: [],
            callbacks: {
              callbacks: false,
              ui: true,
              approvals: true,
              elicitation: true,
            },
          },
          session: {
            session_id: SID,
            session_epoch: EPOCH,
            name: "Fix tests",
            cwd: "/repo",
            loaded: true,
            created_at_ms: 1,
            updated_at_ms: 1,
          },
        });
      case "status.get":
        return reply(status("idle", "", 1));
      case "events.subscribe":
        if (msg.params?.session_id !== SID) return reply({});
        reply({ mode: "snapshot", session_epoch: EPOCH, seq: SNAP_SEQ });
        queueMicrotask(() =>
          this.emit({
            jsonrpc: "2.0",
            method: "snapshot",
            params: {
              session_id: SID,
              session_epoch: EPOCH,
              seq: SNAP_SEQ,
              retained: this.retained,
              parts: [],
            },
          }),
        );
        return;
      case "session.list_items":
        // Events that arrive while the baseline loads are buffered, then applied at commit.
        for (const ev of this.duringHydration.splice(0)) this.emit(ev);
        return reply({ data: [], next_cursor: null });
      case "ui.attach":
        return reply({
          session_id: SID,
          session_epoch: EPOCH,
          responder: true,
          takeover: [],
          snapshot: {},
        });
      default:
        return reply({ data: [] });
    }
  }
}

async function mountApp(connections: AttentionWs[]) {
  const sockets: AttentionWs[] = [];
  const store = createMareStore({
    url: "ws://localhost/rpc",
    reconnect: { backoffBaseMs: 1, backoffMaxMs: 1 },
    socketFactory: () => {
      const ws = connections.shift() ?? new AttentionWs({ state: "idle" });
      sockets.push(ws);
      return ws;
    },
  });
  const root = document.createElement("div");
  document.body.appendChild(root);
  const dispose = render(() => <App store={store} />, root);
  cleanupFns.push(() => {
    dispose();
    store.stop();
  });
  await Bun.sleep(60);
  return { sockets };
}

describe("hidden-tab attention title", () => {
  test("a hidden tab shows waiting while blocked; the wait ending or showing the tab restores it", async () => {
    const { sockets } = await mountApp([new AttentionWs({ state: "idle" })]);
    const ws = sockets[0]!;
    expect(document.title).toBe(BASE_TITLE);

    ws.event(
      "status/changed",
      SNAP_SEQ + 1,
      status("blocked", "waiting: approve shell", 100),
    );
    await Bun.sleep(5);
    // A visible tab never changes the title.
    expect(document.title).toBe(BASE_TITLE);

    setVisibility("hidden");
    await Bun.sleep(5);
    expect(document.title).toBe(`waiting: approve shell · ${BASE_TITLE}`);

    setVisibility("visible");
    await Bun.sleep(5);
    expect(document.title).toBe(BASE_TITLE);

    setVisibility("hidden");
    await Bun.sleep(5);
    expect(document.title).toBe(`waiting: approve shell · ${BASE_TITLE}`);

    ws.event("status/changed", SNAP_SEQ + 2, status("working", "shell", 101));
    await Bun.sleep(5);
    expect(document.title).toBe(BASE_TITLE);
  });

  test("a blocked status retained in a reconnect snapshot sets the waiting title", async () => {
    setVisibility("hidden");
    const blocked = status("blocked", "waiting: approve edit", 50);
    const { sockets } = await mountApp([
      new AttentionWs({ state: "idle" }),
      new AttentionWs({
        state: "running",
        events: { "status/changed": blocked },
      }),
    ]);
    expect(document.title).toBe(BASE_TITLE);

    sockets[0]!.drop();
    await Bun.sleep(80);
    expect(sockets.length).toBe(2);
    expect(document.title).toBe(`waiting: approve edit · ${BASE_TITLE}`);
  });

  test("done from a live completion clears on the next turn/started", async () => {
    setVisibility("hidden");
    const { sockets } = await mountApp([new AttentionWs({ state: "idle" })]);
    const ws = sockets[0]!;

    ws.event("turn/started", SNAP_SEQ + 1, {
      turn_id: "t-1",
      trigger: "prompt",
    });
    ws.event("turn/completed", SNAP_SEQ + 2, {
      turn_id: "t-1",
      status: "completed",
    });
    await Bun.sleep(5);
    expect(document.title).toBe(`done · ${BASE_TITLE}`);

    ws.event("turn/started", SNAP_SEQ + 3, {
      turn_id: "t-2",
      trigger: "queue",
    });
    await Bun.sleep(5);
    expect(document.title).toBe(BASE_TITLE);

    // A cancelled turn is not "done".
    ws.event("turn/completed", SNAP_SEQ + 4, {
      turn_id: "t-2",
      status: "cancelled",
    });
    await Bun.sleep(5);
    expect(document.title).toBe(BASE_TITLE);
  });

  test("a turn the user has seen finish is not announced as done", async () => {
    const { sockets } = await mountApp([new AttentionWs({ state: "idle" })]);
    const ws = sockets[0]!;
    const finishTurn = (id: string, seq: number) => {
      ws.event("turn/started", seq, { turn_id: id, trigger: "prompt" });
      ws.event("turn/completed", seq + 1, { turn_id: id, status: "completed" });
    };

    // Finished while the tab was visible.
    finishTurn("t-1", SNAP_SEQ + 1);
    await Bun.sleep(5);
    setVisibility("hidden");
    await Bun.sleep(5);
    expect(document.title).toBe(BASE_TITLE);

    // Finished while hidden, then looked at.
    finishTurn("t-2", SNAP_SEQ + 3);
    await Bun.sleep(5);
    expect(document.title).toBe(`done · ${BASE_TITLE}`);
    setVisibility("visible");
    await Bun.sleep(5);
    setVisibility("hidden");
    await Bun.sleep(5);
    expect(document.title).toBe(BASE_TITLE);
  });

  test("a completion received during hydration does not produce done", async () => {
    setVisibility("hidden");
    const buffered = {
      jsonrpc: "2.0",
      method: "event",
      params: {
        type: "turn/completed",
        seq: SNAP_SEQ + 1,
        session_id: SID,
        session_epoch: EPOCH,
        data: { turn_id: "t-old", status: "completed" },
      },
    };
    const { sockets } = await mountApp([
      new AttentionWs({ state: "idle" }, [buffered]),
    ]);
    expect(document.title).toBe(BASE_TITLE);

    sockets[0]!.event("turn/started", SNAP_SEQ + 2, {
      turn_id: "t-new",
      trigger: "prompt",
    });
    sockets[0]!.event("turn/completed", SNAP_SEQ + 3, {
      turn_id: "t-new",
      status: "completed",
    });
    await Bun.sleep(5);
    expect(document.title).toBe(`done · ${BASE_TITLE}`);
  });
});
