import { describe, expect, test } from "bun:test";
import { MareRpcClient, RpcCallError, type WebSocketLike } from "../src/rpc/client";
import { addMockListener, removeMockListener, type MockListenerMap } from "./mock-listeners";

class MockWebSocket implements WebSocketLike {
  readyState = 0;
  sent: string[] = [];
  closed = false;
  closeCode?: number;
  private listeners: MockListenerMap = new Map();

  addEventListener(type: string, listener: (ev: any) => void): void {
    addMockListener(this.listeners, type, listener);
  }

  removeEventListener(type: string, listener: (ev: any) => void): void {
    removeMockListener(this.listeners, type, listener);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number): void {
    this.closed = true;
    this.readyState = 3;
    this.closeCode = code;
  }

  emitOpen(): void {
    this.readyState = 1;
    this.listeners.get("open")?.forEach((fn) => fn({}));
  }

  emitMessage(payload: unknown): void {
    const data = JSON.stringify(payload);
    this.listeners.get("message")?.forEach((fn) => fn({ data }));
  }

  emitClose(code = 1006, reason = ""): void {
    this.readyState = 3;
    this.listeners.get("close")?.forEach((fn) => fn({ code, reason }));
  }
}

describe("MareRpcClient", () => {
  test("performs initialize handshake on connect and routes RPC calls", async () => {
    const sockets: MockWebSocket[] = [];
    let connectedInit: any = null;

    const client = new MareRpcClient({
      url: "ws://localhost/rpc",
      socketFactory: () => {
        const s = new MockWebSocket();
        sockets.push(s);
        return s;
      },
      onConnected: (init) => {
        connectedInit = init;
      },
    });

    client.start();
    await Bun.sleep(0);
    expect(sockets.length).toBe(1);
    const ws = sockets[0]!;
    ws.emitOpen();
    await Bun.sleep(0);

    const initMsg = JSON.parse(ws.sent[0]!);
    expect(initMsg.method).toBe("initialize");
    expect(initMsg.params.protocol_version).toBe("3.2");
    expect(initMsg.params.capabilities).toEqual({
      callbacks: false,
      ui: true,
      approvals: true,
      elicitation: true,
    });

    ws.emitMessage({
      jsonrpc: "2.0",
      id: initMsg.id,
      result: {
        protocol_version: "3.2",
        server: { name: "mare", version: "1.0.0" },
        capabilities: {
          methods: ["session.list"],
          callbacks: { callbacks: false, ui: true, approvals: true, elicitation: true },
        },
        session: {
          session_id: "s-1",
          session_epoch: "ep-1",
          cwd: "/repo",
          loaded: true,
          created_at_ms: 1,
          updated_at_ms: 1,
        },
      },
    });
    await Bun.sleep(0);

    expect(client.getState()).toBe("connected");
    expect(connectedInit?.session?.session_id).toBe("s-1");

    const callPromise = client.call<{ ok: boolean }>("status.get", {});
    const reqMsg = JSON.parse(ws.sent[1]!);
    expect(reqMsg.method).toBe("status.get");
    ws.emitMessage({ jsonrpc: "2.0", id: reqMsg.id, result: { ok: true } });
    expect(await callPromise).toEqual({ ok: true });

    client.stop();
  });

  test("answers supported callbacks, rejects unsupported callbacks, and respects $/cancel_request", async () => {
    const sockets: MockWebSocket[] = [];
    const client = new MareRpcClient({
      url: "ws://localhost/rpc",
      socketFactory: () => {
        const s = new MockWebSocket();
        sockets.push(s);
        return s;
      },
    });

    const cancelledIds: Array<number | string> = [];
    client.onCallback("approval.request", (_params, { id, signal }) => {
      return new Promise((resolve) => {
        signal.addEventListener("abort", () => {
          cancelledIds.push(id);
          resolve({ decision: "deny" });
        });
      });
    });

    client.start();
    await Bun.sleep(0);
    const ws = sockets[0]!;
    ws.emitOpen();
    await Bun.sleep(0);
    const initMsg = JSON.parse(ws.sent[0]!);
    expect(initMsg.params.protocol_version).toBe("3.2");
    expect(client.getProtocolVersion()).toBeNull();
    ws.emitMessage({
      jsonrpc: "2.0",
      id: initMsg.id,
      result: {
        protocol_version: "3.2",
        server: { name: "mare", version: "1.1.0" },
        capabilities: { methods: [], callbacks: { callbacks: false, ui: true, approvals: true, elicitation: true } },
      },
    });
    await Bun.sleep(0);
    expect(client.getProtocolVersion()).toBe("3.2");

    // Unsupported callback must reply -32601
    ws.emitMessage({ jsonrpc: "2.0", id: 99, method: "ui.unknown", params: {} });
    await Bun.sleep(0);
    const unsupportedReply = JSON.parse(ws.sent[1]!);
    expect(unsupportedReply.id).toBe(99);
    expect(unsupportedReply.error.code).toBe(-32601);

    // Supported callback cancelled by $/cancel_request must abort without sending late reply
    ws.emitMessage({
      jsonrpc: "2.0",
      id: 101,
      method: "approval.request",
      params: { kind: "tool", cwd: "/repo", tool: "bash" },
    });
    await Bun.sleep(0);
    ws.emitMessage({ jsonrpc: "2.0", method: "$/cancel_request", params: { id: 101 } });
    await Bun.sleep(10);

    expect(cancelledIds).toEqual([101]);
    expect(ws.sent.length).toBe(2);

    client.stop();
    expect(client.getProtocolVersion()).toBeNull();
  });

  test("enters auth_required state on 4001 close or failed auth probe without spinning", async () => {
    const sockets: MockWebSocket[] = [];
    const states: string[] = [];
    const client = new MareRpcClient({
      url: "ws://localhost/rpc",
      socketFactory: () => {
        const s = new MockWebSocket();
        sockets.push(s);
        return s;
      },
      probeAuth: async () => false,
      onStateChange: (s) => states.push(s),
    });

    client.start();
    await Bun.sleep(0);
    sockets[0]!.emitClose(1006, "");
    await Bun.sleep(10);

    expect(client.getState()).toBe("auth_required");
    expect(sockets.length).toBe(1);

    // Manual reconnect retries immediately
    client.reconnect();
    await Bun.sleep(0);
    expect(sockets.length).toBe(2);

    // Token rotation close code 4001 also transitions to auth_required
    sockets[1]!.emitOpen();
    await Bun.sleep(0);
    sockets[1]!.emitClose(4001, "token rotated");
    await Bun.sleep(10);
    expect(client.getState()).toBe("auth_required");
    expect(states).toContain("auth_required");

    client.stop();
  });

  test("reconnects automatically with backoff on transient drop and rejects pending calls", async () => {
    const sockets: MockWebSocket[] = [];
    const client = new MareRpcClient({
      url: "ws://localhost/rpc",
      reconnect: { backoffBaseMs: 20, backoffFactor: 1.5, backoffMaxMs: 50 },
      socketFactory: () => {
        const s = new MockWebSocket();
        sockets.push(s);
        return s;
      },
      probeAuth: async () => true,
    });

    client.start();
    await Bun.sleep(0);
    const ws1 = sockets[0]!;
    ws1.emitOpen();
    await Bun.sleep(0);
    const init1 = JSON.parse(ws1.sent[0]!);
    ws1.emitMessage({
      jsonrpc: "2.0",
      id: init1.id,
      result: {
        protocol_version: "3.0",
        server: { name: "mare", version: "1.0.0" },
        capabilities: { methods: [], callbacks: { callbacks: false, ui: true, approvals: true, elicitation: true } },
      },
    });
    await Bun.sleep(0);

    const pendingCall = client.call("agent.get", { session_id: "s1" });
    ws1.emitClose(1006, "network drop");
    await expect(pendingCall).rejects.toBeInstanceOf(RpcCallError);

    await Bun.sleep(60);
    expect(sockets.length).toBeGreaterThanOrEqual(2);

    client.stop();
  });

  test("probeOrReconnect keeps healthy socket and replaces timed-out socket", async () => {
    const sockets: MockWebSocket[] = [];
    const client = new MareRpcClient({
      url: "ws://localhost/rpc",
      reconnect: { probeTimeoutMs: 25, backoffBaseMs: 10 },
      socketFactory: () => {
        const s = new MockWebSocket();
        sockets.push(s);
        return s;
      },
      probeAuth: async () => true,
    });

    client.start();
    await Bun.sleep(0);
    const ws1 = sockets[0]!;
    ws1.emitOpen();
    await Bun.sleep(0);
    const init1 = JSON.parse(ws1.sent[0]!);
    ws1.emitMessage({
      jsonrpc: "2.0",
      id: init1.id,
      result: {
        protocol_version: "3.0",
        server: { name: "mare", version: "1.0.0" },
        capabilities: { methods: [], callbacks: { callbacks: false, ui: true, approvals: true, elicitation: true } },
      },
    });
    await Bun.sleep(0);

    // Healthy probe keeps ws1
    const healthyPromise = client.probeOrReconnect();
    const probeReq = JSON.parse(ws1.sent[1]!);
    expect(probeReq.method).toBe("status.get");
    ws1.emitMessage({ jsonrpc: "2.0", id: probeReq.id, result: { state: "idle", message: "", cwd: "/", seq: 1 } });
    expect(await healthyPromise).toBe(true);
    expect(sockets.length).toBe(1);

    // Unanswered probe times out and replaces ws1
    const deadResult = await client.probeOrReconnect();
    expect(deadResult).toBe(false);
    await Bun.sleep(30);
    expect(sockets.length).toBeGreaterThanOrEqual(2);

    client.stop();
  });

  test("stops reconnecting and reports incompatible state on unsupported_version", async () => {
    const sockets: MockWebSocket[] = [];
    const states: string[] = [];
    let detailMsg = "";

    const client = new MareRpcClient({
      url: "ws://localhost/rpc",
      reconnect: { backoffBaseMs: 5 },
      socketFactory: () => {
        const s = new MockWebSocket();
        sockets.push(s);
        return s;
      },
      onStateChange: (s, detail) => {
        states.push(s);
        if (detail) detailMsg = detail;
      },
    });

    client.start();
    await Bun.sleep(0);
    const ws = sockets[0]!;
    ws.emitOpen();
    await Bun.sleep(0);

    const initReq = JSON.parse(ws.sent[0]!);
    ws.emitMessage({
      jsonrpc: "2.0",
      id: initReq.id,
      error: {
        code: -32600,
        message: "Server requires protocol 4.0",
        data: { code: "unsupported_version" },
      },
    });

    await Bun.sleep(40);
    expect(sockets.length).toBe(1);
    expect(states).toContain("incompatible");
    expect(detailMsg).toContain("Server requires protocol 4.0");

    // Manual Retry via reconnect() after incompatible must open a fresh socket
    client.reconnect();
    await Bun.sleep(10);
    expect(sockets.length).toBe(2);
    const ws2 = sockets[1]!;
    ws2.emitOpen();
    await Bun.sleep(0);
    const initReq2 = JSON.parse(ws2.sent[0]!);
    ws2.emitMessage({
      jsonrpc: "2.0",
      id: initReq2.id,
      result: {
        protocol_version: "3.1",
        server: { name: "mare", version: "1.0.0" },
        capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
      },
    });
    await Bun.sleep(15);
    expect(client.getState()).toBe("connected");
    client.stop();
  });

  test("never buffers or auto-replays write operations across disconnects or reconnects", async () => {
    const sockets: MockWebSocket[] = [];
    const client = new MareRpcClient({
      url: "ws://localhost/rpc",
      reconnect: { backoffBaseMs: 5 },
      socketFactory: () => {
        const s = new MockWebSocket();
        sockets.push(s);
        return s;
      },
      probeAuth: async () => true,
    });

    client.start();
    await Bun.sleep(0);
    const ws1 = sockets[0]!;
    ws1.emitOpen();
    await Bun.sleep(0);
    const init1 = JSON.parse(ws1.sent[0]!);
    ws1.emitMessage({
      jsonrpc: "2.0",
      id: init1.id,
      result: {
        protocol_version: "3.0",
        server: { name: "mare", version: "1.0.0" },
        capabilities: { methods: [], callbacks: { callbacks: false, ui: true, approvals: true, elicitation: true } },
      },
    });
    await Bun.sleep(0);

    // In-flight write fails immediately when socket drops and must NOT be replayed on ws2.
    const inflightWrite = client.call("agent.prompt", { session_id: "s1", input: "write-once" });
    ws1.emitClose(1006, "killed");
    await expect(inflightWrite).rejects.toThrow("connection closed");

    // Calling while disconnected rejects immediately without queuing.
    await expect(client.call("permissions.set", { session_id: "s1", name: "auto" })).rejects.toThrow(
      "RPC connection is not ready",
    );

    await Bun.sleep(20);
    expect(sockets.length).toBeGreaterThanOrEqual(2);
    const ws2 = sockets[1]!;
    ws2.emitOpen();
    await Bun.sleep(0);
    const init2 = JSON.parse(ws2.sent[0]!);
    ws2.emitMessage({
      jsonrpc: "2.0",
      id: init2.id,
      result: {
        protocol_version: "3.0",
        server: { name: "mare", version: "1.0.0" },
        capabilities: { methods: [], callbacks: { callbacks: false, ui: true, approvals: true, elicitation: true } },
      },
    });
    await Bun.sleep(10);

    const replayedMethods = ws2.sent.map((raw) => JSON.parse(raw).method);
    expect(replayedMethods).toEqual(["initialize"]);
    client.stop();
  });

  test("retains getLastProtocolVersion across 4001/disconnect and clears it on stop()", async () => {
    const sockets: MockWebSocket[] = [];
    const client = new MareRpcClient({
      url: "ws://localhost/rpc",
      reconnect: { backoffBaseMs: 5 },
      socketFactory: () => {
        const s = new MockWebSocket();
        sockets.push(s);
        return s;
      },
      probeAuth: async () => false,
    });

    client.start();
    await Bun.sleep(0);
    const ws = sockets[0]!;
    ws.emitOpen();
    await Bun.sleep(0);
    const init = JSON.parse(ws.sent[0]!);
    ws.emitMessage({
      jsonrpc: "2.0",
      id: init.id,
      result: {
        protocol_version: "3.0",
        server: { name: "mare", version: "1.0.2" },
        capabilities: { methods: [], callbacks: { callbacks: false, ui: true, approvals: true, elicitation: true } },
      },
    });
    await Bun.sleep(0);
    expect(client.getProtocolVersion()).toBe("3.0");
    expect(client.getLastProtocolVersion()).toBe("3.0");

    // Simulate token expiry 4001 close
    ws.emitClose(4001, "auth");
    await Bun.sleep(10);
    expect(client.getProtocolVersion()).toBeNull();
    expect(client.getLastProtocolVersion()).toBe("3.0");

    client.stop();
    expect(client.getLastProtocolVersion()).toBeNull();
  });

  test("probeOrReconnect clears probe timer on early settle and loop wait detaches abort listeners across cycles (#17)", async () => {
    const sockets: MockWebSocket[] = [];
    const client = new MareRpcClient({
      url: "ws://localhost/rpc",
      reconnect: { backoffBaseMs: 5, probeTimeoutMs: 9500 },
      socketFactory: () => {
        const s = new MockWebSocket();
        sockets.push(s);
        return s;
      },
      probeAuth: async () => false,
    });

    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    const probeTimers = new Set<unknown>();
    const clearedProbeTimers = new Set<unknown>();

    (globalThis as any).setTimeout = (fn: any, ms?: number, ...args: any[]) => {
      const handle = origSetTimeout(fn, ms, ...args);
      if (ms === 9500) probeTimers.add(handle);
      return handle;
    };
    (globalThis as any).clearTimeout = (handle: any) => {
      if (probeTimers.has(handle)) clearedProbeTimers.add(handle);
      return origClearTimeout(handle);
    };

    const origRemoveListener = AbortSignal.prototype.removeEventListener;
    let abortRemoveCount = 0;
    AbortSignal.prototype.removeEventListener = function (type: string, listener: any, opts?: any) {
      if (type === "abort") abortRemoveCount += 1;
      return origRemoveListener.call(this, type, listener, opts);
    };

    try {
      client.start();
      await Bun.sleep(0);
      const ws1 = sockets[0]!;
      ws1.emitOpen();
      await Bun.sleep(0);
      const init1 = JSON.parse(ws1.sent[0]!);
      ws1.emitMessage({
        jsonrpc: "2.0",
        id: init1.id,
        result: {
          protocol_version: "3.1",
          server: { name: "mare", version: "1.2.0" },
          capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
        },
      });
      await Bun.sleep(0);

      const probePromise = client.probeOrReconnect();
      await Bun.sleep(0);
      const statusReq = ws1.sent.map((raw) => JSON.parse(raw)).find((m) => m.method === "status.get");
      expect(statusReq).toBeDefined();
      ws1.emitMessage({ jsonrpc: "2.0", id: statusReq.id, result: {} });
      expect(await probePromise).toBe(true);
      expect(probeTimers.size).toBe(1);
      for (const t of probeTimers) {
        expect(clearedProbeTimers.has(t)).toBe(true);
      }

      // Cycle 3 auth_required -> reconnect transitions and 3 offline -> online transitions
      for (let i = 0; i < 3; i++) {
        const curWs = sockets[sockets.length - 1]!;
        curWs.emitClose(4001, "auth");
        await Bun.sleep(10);
        expect(client.getState()).toBe("auth_required");
        client.reconnect();
        await Bun.sleep(5);
        const nextWs = sockets[sockets.length - 1]!;
        nextWs.emitOpen();
        await Bun.sleep(0);
        const initNext = JSON.parse(nextWs.sent[0]!);
        nextWs.emitMessage({
          jsonrpc: "2.0",
          id: initNext.id,
          result: {
            protocol_version: "3.1",
            server: { name: "mare", version: "1.2.0" },
            capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
          },
        });
        await Bun.sleep(0);
      }

      for (let i = 0; i < 3; i++) {
        client.setNetworkAvailable(false);
        await Bun.sleep(0);
        // Reject/drop socket via offline probe or close so offline wait loop enters
        const curWs = sockets[sockets.length - 1]!;
        curWs.emitClose(1006, "offline");
        await Bun.sleep(10);
        client.setNetworkAvailable(true);
        await Bun.sleep(10);
        const nextWs = sockets[sockets.length - 1]!;
        nextWs.emitOpen();
        await Bun.sleep(0);
        const initNext = JSON.parse(nextWs.sent[0]!);
        nextWs.emitMessage({
          jsonrpc: "2.0",
          id: initNext.id,
          result: {
            protocol_version: "3.1",
            server: { name: "mare", version: "1.2.0" },
            capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
          },
        });
        await Bun.sleep(0);
      }

      // waitForAbortSignal removes both primary & secondary abort listeners on every wait exit
      expect(abortRemoveCount).toBeGreaterThanOrEqual(6);
      client.stop();
    } finally {
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
      AbortSignal.prototype.removeEventListener = origRemoveListener;
    }
  });

  test("call({ signal }) sends $/cancel_request and rejects aborted calls while ignoring late replies", async () => {
    const sockets: MockWebSocket[] = [];
    const client = new MareRpcClient({
      url: "ws://localhost/rpc",
      socketFactory: () => {
        const s = new MockWebSocket();
        sockets.push(s);
        return s;
      },
      probeAuth: async () => true,
    });

    client.start();
    await Bun.sleep(0);
    const ws = sockets[0]!;
    ws.emitOpen();
    await Bun.sleep(0);
    const init = JSON.parse(ws.sent[0]!);
    ws.emitMessage({
      jsonrpc: "2.0",
      id: init.id,
      result: {
        protocol_version: "3.1",
        server: { name: "mare", version: "1.1.0" },
        capabilities: { methods: [], callbacks: { callbacks: false, ui: true, approvals: true, elicitation: true } },
      },
    });
    await Bun.sleep(0);

    // Pre-aborted signal must not dispatch over WebSocket
    const preAc = new AbortController();
    preAc.abort();
    const sentBefore = ws.sent.length;
    await expect(client.call("usage.get", {}, { signal: preAc.signal })).rejects.toMatchObject({
      rpcCode: "aborted",
    });
    expect(ws.sent.length).toBe(sentBefore);

    // In-flight abort sends $/cancel_request with request id and ignores late result
    const ac = new AbortController();
    const pendingCall = client.call("usage.get", { session_id: "s1" }, { signal: ac.signal });
    const reqMsg = JSON.parse(ws.sent[ws.sent.length - 1]!);
    ac.abort();
    await expect(pendingCall).rejects.toMatchObject({ rpcCode: "aborted" });

    const cancelMsg = JSON.parse(ws.sent[ws.sent.length - 1]!);
    expect(cancelMsg).toEqual({
      jsonrpc: "2.0",
      method: "$/cancel_request",
      params: { id: reqMsg.id },
    });

    // Late response after abort should not throw
    ws.emitMessage({ jsonrpc: "2.0", id: reqMsg.id, result: { late: true } });
    client.stop();
  });

  test("#135: offline/online events preserve auth_required state and keep reconnect loop paused after 4001", async () => {
    const sockets: MockWebSocket[] = [];
    const states: string[] = [];
    const client = new MareRpcClient({
      url: "ws://localhost/rpc",
      socketFactory: () => {
        const s = new MockWebSocket();
        sockets.push(s);
        return s;
      },
      probeAuth: async () => true,
      onStateChange: (s) => states.push(s),
    });

    client.start();
    await Bun.sleep(0);
    expect(sockets.length).toBe(1);
    const ws1 = sockets[0]!;
    ws1.emitOpen();
    await Bun.sleep(0);
    const init = JSON.parse(ws1.sent[0]!);
    ws1.emitMessage({
      jsonrpc: "2.0",
      id: init.id,
      result: {
        protocol_version: "3.2",
        server: { name: "mare", version: "1.1.0" },
        capabilities: { methods: [], callbacks: { callbacks: false, ui: true, approvals: true, elicitation: true } },
      },
    });
    await Bun.sleep(0);
    expect(client.getState()).toBe("connected");

    // Token revocation (4001) pauses reconnect loop in auth_required
    ws1.emitClose(4001, "token rotated");
    await Bun.sleep(10);
    expect(client.getState()).toBe("auth_required");
    expect(sockets.length).toBe(1);
    states.length = 0;

    // Browser offline then online must NOT clear auth_required or wake reconnect loop
    client.setNetworkAvailable(false);
    await Bun.sleep(10);
    expect(client.getState()).toBe("auth_required");
    expect(sockets.length).toBe(1);

    client.setNetworkAvailable(true);
    await Bun.sleep(20);
    expect(client.getState()).toBe("auth_required");
    expect(states).toEqual([]);
    expect(sockets.length).toBe(1);

    // Explicit manual reconnect still resumes cleanly
    client.reconnect();
    await Bun.sleep(10);
    expect(sockets.length).toBe(2);

    client.stop();
  });
});
