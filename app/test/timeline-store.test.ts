import { describe, expect, test } from "bun:test";
import {
  applyTimelineEvent,
  applyTimelineEventImmutable,
  buildTimelineFromBaseline,
  buildTimelineFromSessionItems,
  extractUserMessageContent,
  mergeActiveItemsIntoTimeline,
  parseUserAttachedFiles,
  type TimelineEntry,
} from "../src/state/timeline";
import { formatSessionPreviewText, resolveSessionDisplayTitle } from "../src/state/composerDrafts";
import { formatSessionMutationError } from "../src/state/storeHelpers";
import { RpcCallError } from "../src/rpc/client";
import { isProtocolAtLeast, isWebAvailableCommand } from "../src/lib/utils";
import { inListOrder, olderMareReply } from "./list-items-mock";

describe("timeline state reducer", () => {
  test("reconstructs user, assistant, reasoning, and tool_call results from baseline entries", () => {
    const entries = buildTimelineFromBaseline(
      [
        {
          type: "message",
          entry_id: "e1",
          message: { role: "user", content: [{ type: "text", text: "Check main.rs" }] },
        },
        {
          type: "message",
          entry_id: "e2",
          message: {
            role: "assistant",
            model_id: "gpt-6.1",
            content: [
              { type: "reasoning", text: "Let me inspect the file." },
              { type: "text", text: "Reading file..." },
              { type: "tool_call", id: "c1", name: "read", arguments: { path: "src/main.rs" } },
            ],
          },
        },
        {
          type: "message",
          entry_id: "e3",
          message: {
            role: "tool_result",
            tool_call_id: "c1",
            tool_name: "read",
            is_error: false,
            content: [{ type: "text", text: "fn main() {}" }],
            details: { version: 2, diff: "--- a/src/main.rs\n+++ b/src/main.rs\n@@ -1 +1 @@\n-old\n+new" },
          },
        },
      ],
      [],
    );

    expect(entries.length).toBe(2);
    expect(entries[0]!.kind).toBe("user");
    const assistant = entries[1]!;
    expect(assistant.kind).toBe("assistant");
    if (assistant.kind === "assistant") {
      expect(assistant.blocks.length).toBe(3);
      expect(assistant.blocks[0]!.type).toBe("reasoning");
      expect(assistant.blocks[1]!.type).toBe("text");
      const tool = assistant.blocks[2]!;
      expect(tool.type).toBe("tool_call");
      if (tool.type === "tool_call") {
        expect(tool.resultText).toBe("fn main() {}");
        expect(tool.status).toBe("completed");
        expect(tool.details?.version).toBe(2);
      }
    }
  });

  test("handles UTF-8 byte offsets during item/delta streaming and detects offset gaps", () => {
    const timeline: TimelineEntry[] = [];
    applyTimelineEvent(timeline, {
      type: "item/started",
      seq: 1,
      turn_id: "t1",
      data: {
        turn_id: "t1",
        item_id: "m1",
        item: { type: "assistant_message", message: { role: "assistant" } },
      },
    });

    // "你好" is 6 UTF-8 bytes
    const r1 = applyTimelineEvent(timeline, {
      type: "item/delta",
      seq: 2,
      turn_id: "t1",
      data: { turn_id: "t1", item_id: "m1", kind: "text", delta: "你好", offset: 0 },
    });
    expect(r1.offsetMismatch).toBe(false);

    const r2 = applyTimelineEvent(timeline, {
      type: "item/delta",
      seq: 3,
      turn_id: "t1",
      data: { turn_id: "t1", item_id: "m1", kind: "text", delta: "世界", offset: 6 },
    });
    expect(r2.offsetMismatch).toBe(false);

    const assistant = timeline[0]!;
    expect(assistant.kind).toBe("assistant");
    if (assistant.kind === "assistant") {
      expect(assistant.blocks[0]!.type).toBe("text");
      if (assistant.blocks[0]!.type === "text") {
        expect(assistant.blocks[0]!.text).toBe("你好世界");
      }
    }

    // Gap at offset 99 triggers mismatch for baseline resync
    const r3 = applyTimelineEvent(timeline, {
      type: "item/delta",
      seq: 4,
      turn_id: "t1",
      data: { turn_id: "t1", item_id: "m1", kind: "text", delta: "!", offset: 99 },
    });
    expect(r3.offsetMismatch).toBe(true);
  });

  test("hides context_disclosure and maps notification/turn_aborted like TUI", () => {
    const baseline = buildTimelineFromBaseline(
      [
        {
          type: "message",
          entry_id: "u1",
          message: { role: "user", content: [{ type: "text", text: "real prompt" }] },
        },
        {
          type: "message",
          entry_id: "d1",
          message: {
            role: "user",
            notification: true,
            context_disclosure: { namespace: "subagent", source: "subagent.models" },
            content: [{ type: "text", text: "<system-reminder>Available subagent models: faux/echo</system-reminder>" }],
          },
        },
        {
          type: "message",
          entry_id: "n1",
          message: {
            role: "user",
            notification: true,
            content: [{ type: "text", text: "Background job finished\nmore details" }],
          },
        },
        {
          type: "message",
          entry_id: "a1",
          message: {
            role: "user",
            turn_aborted: true,
            content: [{ type: "text", text: "<turn_aborted>aborted</turn_aborted>" }],
          },
        },
      ],
      [],
    );

    expect(baseline.length).toBe(3);
    expect(baseline[0]!.kind).toBe("user");
    expect(baseline[1]!).toEqual({
      kind: "notice",
      id: "n1",
      level: "info",
      text: "Background job finished",
    });
    expect(baseline[2]!).toEqual({
      kind: "notice",
      id: "a1",
      level: "warning",
      text: "Interrupted",
    });

    const live: TimelineEntry[] = [];
    applyTimelineEvent(live, {
      type: "item/started",
      seq: 1,
      data: {
        item_id: "d-live",
        item: {
          type: "user_message",
          message: {
            role: "user",
            notification: true,
            context_disclosure: { namespace: "subagent", source: "subagent.models" },
            content: [{ type: "text", text: "<system-reminder>hidden</system-reminder>" }],
          },
        },
      },
    });
    expect(live.length).toBe(0);
  });

  test("streams tool_output and finalizes tool_call on item/completed", () => {
    const timeline: TimelineEntry[] = [];
    applyTimelineEvent(timeline, {
      type: "item/started",
      seq: 1,
      data: {
        item_id: "m1",
        item: { type: "assistant_message", message: { role: "assistant" } },
      },
    });
    applyTimelineEvent(timeline, {
      type: "item/started",
      seq: 2,
      data: {
        item_id: "c1",
        item: {
          type: "tool_call",
          tool_call_id: "c1",
          name: "bash",
          arguments: { command: "echo hi" },
          status: "running",
        },
      },
    });
    applyTimelineEvent(timeline, {
      type: "item/delta",
      seq: 3,
      data: {
        item_id: "c1",
        tool_call_id: "c1",
        kind: "tool_output",
        delta: "hi\n",
        offset: 0,
      },
    });
    applyTimelineEvent(timeline, {
      type: "item/completed",
      seq: 4,
      data: {
        item_id: "c1",
        status: "completed",
        item: {
          type: "tool_call",
          tool_call_id: "c1",
          name: "bash",
          arguments: { command: "echo hi" },
          result_status: "success",
          message: {
            role: "tool_result",
            tool_call_id: "c1",
            tool_name: "bash",
            is_error: false,
            content: [{ type: "text", text: "hi\n" }],
          },
        },
      },
    });

    const assistant = timeline[0]!;
    expect(assistant.kind).toBe("assistant");
    if (assistant.kind === "assistant") {
      const tool = assistant.blocks[0]!;
      expect(tool.type).toBe("tool_call");
      if (tool.type === "tool_call") {
        expect(tool.status).toBe("completed");
        expect(tool.resultText).toBe("hi\n");
      }
    }
  });
});

import { createRoot } from "solid-js";
import { aggregateTimelineFileChanges } from "../src/components/tool-registry";
import { createMareStore } from "../src/state/store";
import { MAX_BUFFERED_HYDRATION_EVENTS } from "../src/state/timelineSyncSlice";
import type { WebSocketLike } from "../src/rpc/client";
import { addMockListener, removeMockListener, type MockListenerMap } from "./mock-listeners";

class StoreMockWs implements WebSocketLike {
  readyState = 1;
  sent: any[] = [];
  private listeners: MockListenerMap = new Map();
  addEventListener(type: string, fn: (ev: any) => void) {
    addMockListener(this.listeners, type, fn);
  }
  removeEventListener(type: string, fn: (ev: any) => void) {
    removeMockListener(this.listeners, type, fn);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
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
}

describe("createMareStore baseline + callbacks", () => {
  test("buffers post-cut events during baseline.read and replays them in order", async () => {
    let ws!: StoreMockWs;
    const dispose = createRoot(async (cleanup) => {
      const store = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => (ws = new StoreMockWs()),
      });
      store.start();
      await Bun.sleep(0);
      ws.emitOpen();
      await Bun.sleep(0);

      // Respond to initialize + initial hydration calls
      const sentAll: any[] = [];
      const responder = setInterval(() => {
        while (ws.sent.length > 0) {
          const msg = ws.sent.shift();
          sentAll.push(msg);
          if (!msg.method) continue;
          if (msg.method === "initialize") {
            ws.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.0",
                server: { name: "mare", version: "1.0.0" },
                capabilities: { methods: [], callbacks: { callbacks: false, ui: true, approvals: true, elicitation: true } },
                session: {
                  session_id: "s1",
                  session_epoch: "ep1",
                  cwd: "/repo",
                  loaded: true,
                  created_at_ms: 1,
                  updated_at_ms: 1,
                },
              },
            });
          } else if (
            msg.method === "session.list" ||
            msg.method === "llm.list_models" ||
            msg.method === "commands.list" ||
            msg.method === "ui.list_markdown_presenters"
          ) {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } });
          } else if (msg.method === "status.get") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { state: "idle", message: "", cwd: "/repo", seq: 1 } });
          } else if (msg.method === "theme.get") {
            ws.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { appearance: "dark", revision: 1, styles: { MareAccent: { fg: "#a0a4ff" } } },
            });
          } else if (msg.method === "llm.get_model") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { ref: "faux/echo", provider: "faux", model_id: "echo", available: true, ready: true, reasoning: false, efforts: [], images: false, defer_loading: false, parameters: [] } });
          } else if (msg.method === "usage.get") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { context_tokens: 10, totals: { input: 5, output: 5, cost: 0 }, rate_limits: {} } });
          } else if (msg.method === "agent.get") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { busy: false, queued: 0 } });
          } else if (msg.method === "options.get") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { "plugins.permissions.preset": "auto" } });
          } else if (msg.method === "permissions.get") {
            ws.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { preset: "auto", label: "AUTO", partial: false, like: "auto", level: "auto", rules: [], grants: {}, policy_revision: 1 },
            });
          } else if (msg.method === "permissions.list") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } });
          } else if (msg.method === "events.subscribe") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "baseline", session_epoch: "ep1", seq: 5 } });
            ws.emit({
              jsonrpc: "2.0",
              method: "snapshot",
              params: {
                session_id: "s1",
                session_epoch: "ep1",
                seq: 5,
                baseline_id: "bl-1",
                retained: {
                  state: "running",
                  active_turn: { turn_id: "t1" },
                  active_items: [
                    {
                      item_id: "m1",
                      item: { type: "assistant_message", message: { role: "assistant" } },
                      content: [{ kind: "text", text: "Hel", offset: 3 }],
                    },
                  ],
                  events: { "permission/changed": { preset: "read-only", label: "READ" } },
                },
                parts: ["entries"],
              },
            });
            // Event arrives while baseline.read is in flight
            ws.emit({
              jsonrpc: "2.0",
              method: "event",
              params: {
                type: "item/delta",
                session_id: "s1",
                session_epoch: "ep1",
                seq: 6,
                data: { item_id: "m1", kind: "text", delta: "lo", offset: 3 },
              },
            });
          } else if (olderMareReply(msg)) {
            ws.emit(olderMareReply(msg));
          } else if (msg.method === "baseline.read") {
            ws.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data: [
                  {
                    type: "message",
                    entry_id: "u1",
                    message: { role: "user", content: [{ type: "text", text: "hi" }] },
                  },
                ],
              },
            });
          }
        }
      }, 5);

      for (let i = 0; i < 200 && store.syncState() !== "live"; i += 1) await Bun.sleep(10);
      clearInterval(responder);

      expect(store.permission().preset).toBe("read-only");
      expect(store.theme()?.styles?.MareAccent?.fg).toBe("#a0a4ff");
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "theme/changed",
          session_id: "s1",
          session_epoch: "ep1",
          seq: 7,
          data: { appearance: "light", revision: 2, styles: { MareAccent: { fg: "#0969da" } } },
        },
      });
      await Bun.sleep(10);
      expect(store.theme()?.appearance).toBe("light");
      expect(store.theme()?.styles?.MareAccent?.fg).toBe("#0969da");
      expect(store.sessions().map((s) => s.session_id)).toEqual(["s1"]);

      // Plugin UI surfaces: ui.widget, ui.status (left & right), ui.overlay, ui/print, ui.component.update
      ws.emit({
        jsonrpc: "2.0",
        method: "ui.widget",
        params: { session_id: "s1", id: "plan", slot: "above-editor", order: 2, node: "Plan active" },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "ui.widget",
        params: { session_id: "s1", id: "todos", slot: "above-editor", order: 1, node: "Todos active" },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "ui.status",
        params: { session_id: "s1", id: "btw", align: "right", node: { type: "span", text: "btw:1" } },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "ui.status",
        params: { session_id: "s1", id: "left", align: "left", node: { type: "span", text: "FULL PARTIAL" } },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "ui.overlay",
        params: { session_id: "s1", title: "Panel", open: true, node: "Overlay body" },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "ui/print",
          session_id: "s1",
          session_epoch: "ep1",
          seq: 8,
          data: { text: "Printed line", node: { type: "span", text: "Printed Node" } },
        },
      });
      await Bun.sleep(15);

      expect(store.widgets().length).toBe(2);
      expect(store.widgets().map((w) => w.widget_id)).toEqual(["todos", "plan"]);
      expect(store.statusSegments().some((s) => s.status_id === "btw")).toBe(true);
      expect(store.permission().preset).toBe("full-access");
      expect(store.permission().partial).toBe(true);
      expect(store.overlay()?.title).toBe("Panel");
      expect(store.timeline().some((e) => e.kind === "print")).toBe(true);

      // Update widget via ui.component.update and clear overlay
      ws.emit({
        jsonrpc: "2.0",
        method: "ui.component.update",
        params: {
          session_id: "s1",
          component: "widget:plan",
          payload: { session_id: "s1", id: "plan", slot: "above-editor", order: 2, node: "Plan updated" },
        },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "ui.overlay",
        params: { session_id: "s1", title: "Panel", open: false, node: null },
      });
      await Bun.sleep(10);
      expect(store.widgets().find((w) => w.widget_id === "plan")?.node).toBe("Plan updated");
      expect(store.overlay()).toBeNull();
      expect(store.timeline().length).toBe(3);
      const assistant = store.timeline()[1]!;
      expect(assistant.kind).toBe("assistant");
      if (assistant.kind === "assistant") {
        expect(assistant.blocks[0]!.type).toBe("text");
        if (assistant.blocks[0]!.type === "text") {
          expect(assistant.blocks[0]!.text).toBe("Hello");
        }
      }

      // Test approval.request callback + answerApproval
      ws.emit({
        jsonrpc: "2.0",
        id: 777,
        method: "approval.request",
        params: { kind: "tool", tool: "bash", command: "ls", cwd: "/repo" },
      });
      await Bun.sleep(10);
      expect(store.pendingApprovals().length).toBe(1);
      store.answerApproval(777, "allow_session");
      await Bun.sleep(10);
      expect(store.pendingApprovals().length).toBe(0);
      expect(ws.sent.some((m) => m.id === 777 && m.result?.decision === "allow_session")).toBe(true);

      store.stop();
      cleanup();
    });
    await dispose;
  });

  test("hydrates timeline via session.list_items when switching back returns live mode", async () => {
    let ws!: StoreMockWs;
    const dispose = createRoot(async (cleanup) => {
      const store = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => (ws = new StoreMockWs()),
      });
      store.start();
      await Bun.sleep(0);
      ws.emitOpen();
      await Bun.sleep(0);

      const sentAll: any[] = [];
      const responder = setInterval(() => {
        while (ws.sent.length > 0) {
          const msg = ws.sent.shift();
          sentAll.push(msg);
          if (!msg.method) continue;
          if (msg.method === "initialize") {
            ws.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.0",
                server: { name: "mare", version: "1.0.0" },
                capabilities: { methods: [], callbacks: { callbacks: false, ui: true, approvals: true, elicitation: true } },
                session: { session_id: "s2", session_epoch: "ep2", cwd: "/repo", loaded: true, created_at_ms: 2, updated_at_ms: 2 },
              },
            });
          } else if (msg.method === "session.list") {
            ws.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { data: [{ session_id: "s1", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 }] },
            });
          } else if (msg.method === "llm.list_models" || msg.method === "commands.list") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } });
          } else if (msg.method === "status.get") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { state: "idle", message: "", cwd: "/repo", seq: 1 } });
          } else if (msg.method === "theme.get") {
            ws.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { appearance: "dark", revision: 1, styles: { MareAccent: { fg: "#a0a4ff" } } },
            });
          } else if (msg.method === "llm.get_model") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { ref: "faux/echo", provider: "faux", model_id: "echo", available: true, ready: true, reasoning: false, efforts: [], images: false, defer_loading: false, parameters: [] } });
          } else if (msg.method === "usage.get") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { context_tokens: 0, totals: { input: 0, output: 0, cost: 0 }, rate_limits: {} } });
          } else if (msg.method === "agent.get") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { busy: false, queued: 0 } });
          } else if (msg.method === "options.get") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { "plugins.permissions.preset": "auto" } });
          } else if (msg.method === "permissions.get") {
            ws.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { preset: "auto", label: "AUTO", partial: false, like: "auto", level: "auto", rules: [], grants: {}, policy_revision: 1 },
            });
          } else if (msg.method === "permissions.list") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } });
          } else if (msg.method === "session.load") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { session_id: "s1", session_epoch: "ep1", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 } });
          } else if (msg.method === "events.subscribe") {
            const sid = msg.params?.session_id;
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: sid === "s1" ? "live" : "baseline", session_epoch: sid === "s1" ? "ep1" : "ep2", seq: 5 } });
            if (sid === "s2") {
              ws.emit({ jsonrpc: "2.0", method: "snapshot", params: { session_id: "s2", session_epoch: "ep2", seq: 5, retained: {}, parts: [] } });
            }
          } else if (msg.method === "ui.attach") {
            ws.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                session_id: msg.params?.session_id,
                session_epoch: "ep1",
                responder: true,
                takeover: [],
                snapshot: {
                  widgets: [{ widget_id: "attached-w", slot: "above-editor", order: 1, node: "From snapshot" }],
                  statuses: [],
                  overlays: [],
                },
              },
            });
          } else if (msg.method === "ui.invalidate") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: {} });
          } else if (msg.method === "ui.list_markdown_presenters") {
            ws.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data: [{ language: "mermaid", preview: true, requires_artifact_images: false, timeout_ms: 3000 }],
              },
            });
          } else if (msg.method === "ui.render_markdown") {
            ws.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                document_id: msg.params?.document_id,
                source: msg.params?.source,
                revision: 1,
                render_seq: 1,
                pending: 0,
                enhanced: true,
                node: {
                  type: "presented_markdown",
                  text: msg.params?.source,
                  blocks: [
                    {
                      start: 7,
                      node: {
                        type: "image",
                        data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
                        image_id: 1,
                      },
                    },
                  ],
                },
              },
            });
          } else if (msg.method === "session.list_items") {
            ws.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { data: [{ type: "user_message", item_id: "u1", message: { role: "user", content: [{ type: "text", text: "restored history" }] } }] },
            });
          }
        }
      }, 5);

      await Bun.sleep(40);
      await store.switchSession("s1");
      await Bun.sleep(40);

      expect(store.activeSession()?.session_id).toBe("s1");
      expect(store.timeline().length).toBe(1);
      const restoredEntry = store.timeline()[0];
      expect(restoredEntry?.kind === "user" ? restoredEntry.text : "").toBe("restored history");
      expect(store.widgets().some((w) => w.widget_id === "attached-w")).toBe(true);

      // Verify first post-live-subscribe event at seq === subscribeResult.seq is accepted
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "ui/print",
          session_id: "s1",
          session_epoch: "ep1",
          seq: 5,
          data: { text: "post-live print" },
        },
      });
      await Bun.sleep(10);
      expect(store.timeline().some((e) => e.kind === "print" && e.text === "post-live print")).toBe(true);

      await store.setViewportAndInvalidate({
        width: 110,
        height: 40,
        supports_images: true,
        supports_artifact_images: false,
      });
      const mdSource = "Intro\n\n```mermaid\ngraph LR\nA-->B\n```";
      await store.requestMarkdownPresentation("doc-m1", mdSource);
      await Bun.sleep(15);
      clearInterval(responder);
      expect(sentAll.some((m) => m.method === "ui.invalidate" && m.params?.viewport?.width === 110)).toBe(true);
      expect(store.markdownPresentations()["doc-m1"]?.enhanced).toBe(true);
      ws.emit({
        jsonrpc: "2.0",
        method: "ui.markdown_changed",
        params: {
          document_id: "doc-m1",
          source: mdSource,
          revision: 2,
          render_seq: 2,
          pending: 0,
          enhanced: true,
          node: { type: "span", text: "Updated mermaid node" },
        },
      });
      await Bun.sleep(10);
      expect((store.markdownPresentations()["doc-m1"]?.node as any)?.text).toBe("Updated mermaid node");

      store.stop();
      cleanup();
    });
    await dispose;
  });

  test("preserves non-ui/card custom journal and session items as generic custom entries", () => {
    const fromBaseline = buildTimelineFromBaseline(
      [
        {
          type: "custom",
          entry_id: "c-hidden",
          custom_type: "internal/trace",
          display: false,
          data: { secret: true },
        },
        {
          type: "custom",
          entry_id: "c-engine-internal",
          kind: "agent/request",
          data: { attempt: 0, request_id: "req-internal" },
        },
        {
          type: "custom",
          entry_id: "c-note",
          custom_type: "plugin/metrics",
          title: "Benchmark run",
          snippet: "Completed in 42ms",
          data: { duration_ms: 42, ok: true },
        },
      ],
      [],
    );
    expect(fromBaseline.length).toBe(1);
    expect(fromBaseline[0]).toEqual({
      kind: "custom",
      id: "c-note",
      customType: "plugin/metrics",
      title: "Benchmark run",
      text: "Completed in 42ms",
      data: { duration_ms: 42, ok: true },
    });

    const liveEntries: TimelineEntry[] = [];
    applyTimelineEvent(liveEntries, {
      seq: 1,
      type: "item/completed",
      session_epoch: "ep1",
      data: {
        item_id: "item-c1",
        status: "completed",
        item: {
          item_id: "item-c1",
          type: "custom",
          custom_type: "workflow/summary",
          snippet: "Stage 1 finished",
          data: { stage: 1 },
        },
      },
    });
    expect(liveEntries.length).toBe(1);
    expect(liveEntries[0]?.kind).toBe("custom");
    if (liveEntries[0]?.kind === "custom") {
      expect(liveEntries[0].customType).toBe("workflow/summary");
      expect(liveEntries[0].text).toBe("Stage 1 finished");
    }
  });

  test("uses permissions.{get,list,set} RPC and passes session_id to commands.run", async () => {
    const sent: Array<{ method: string; params: any }> = [];
    let ws!: StoreMockWs;
    const dispose = createRoot(async (cleanup) => {
      const store = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => (ws = new StoreMockWs()),
      });
      store.start();
      await Bun.sleep(5);
      ws.emitOpen();
      await Bun.sleep(5);

      const responder = setInterval(() => {
        while (ws.sent.length > 0) {
          const msg = ws.sent.shift()!;
          sent.push({ method: msg.method, params: msg.params });
          if (msg.method === "initialize") {
            ws.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.0",
                server: { name: "mare", version: "1.0.0" },
                capabilities: { methods: [], callbacks: { callbacks: false, ui: true, approvals: true, elicitation: true } },
                session: { session_id: "s-perm", session_epoch: "ep-p", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 },
              },
            });
          } else if (msg.method === "permissions.get") {
            ws.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                preset: "read-only",
                label: "READ",
                partial: false,
                like: "read-only",
                level: "read",
                rules: [],
                grants: {},
                policy_revision: 1,
              },
            });
          } else if (msg.method === "permissions.list") {
            ws.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data: [
                  { name: "read-only", label: "READ", desc: "RO", like: "read-only", level: "read", current: true },
                  { name: "auto", label: "AUTO", desc: "Auto", like: "auto", level: "auto", current: false },
                ],
              },
            });
          } else if (msg.method === "permissions.set") {
            ws.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                preset: msg.params.name,
                label: "AUTO",
                partial: false,
                like: "auto",
                level: "auto",
                rules: [],
                grants: {},
                policy_revision: 2,
              },
            });
          } else if (msg.method === "session.list" || msg.method === "llm.list_models" || msg.method === "commands.list" || msg.method === "ui.list_markdown_presenters") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } });
          } else if (msg.method === "baseline.read") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { baseline_id: "b0", seq: 0, entries: [], active_items: [] } });
          } else if (msg.method === "events.subscribe") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { session_id: "s-perm", session_epoch: "ep-p", mode: "baseline", baseline_id: "b0" } });
          } else {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: {} });
          }
        }
      }, 5);

      await Bun.sleep(50);
      expect(store.permission().preset).toBe("read-only");
      expect(store.permissionPresets().map((p) => p.name)).toEqual(["read-only", "auto"]);

      await store.selectPermissionPreset("auto");
      await store.sendPrompt("/status");
      await Bun.sleep(10);
      clearInterval(responder);

      expect(
        sent.some(
          (c) =>
            c.method === "permissions.set" &&
            c.params?.session_id === "s-perm" &&
            c.params?.expected_epoch === "ep-p" &&
            c.params?.name === "auto" &&
            c.params?.confirm === true,
        ),
      ).toBe(true);
      expect(
        sent.some(
          (c) => c.method === "commands.run" && c.params?.line === "/status" && c.params?.session_id === "s-perm",
        ),
      ).toBe(true);
      expect(store.permission().preset).toBe("auto");

      store.stop();
      cleanup();
    });
    await dispose;
  });

  test("backfills streamed tool_arguments placeholder name on finalized assistant_message", () => {
    const entries: TimelineEntry[] = [];
    applyTimelineEvent(entries, {
      seq: 1,
      type: "item/started",
      session_epoch: "ep1",
      data: {
        item_id: "msg-1",
        item: { item_id: "msg-1", type: "assistant_message" },
      },
    });
    applyTimelineEvent(entries, {
      seq: 2,
      type: "item/delta",
      session_epoch: "ep1",
      data: {
        item_id: "msg-1",
        kind: "tool_arguments",
        tool_call_id: "tc-1",
        delta: '{"todos":[]}',
        offset: 0,
      },
    });
    applyTimelineEvent(entries, {
      seq: 3,
      type: "item/completed",
      session_epoch: "ep1",
      data: {
        item_id: "msg-1",
        status: "completed",
        item: {
          item_id: "msg-1",
          type: "assistant_message",
          message: {
            role: "assistant",
            content: [{ type: "tool_call", id: "tc-1", name: "todo_write", arguments: { todos: [] } }],
          },
        },
      },
    });
    const assistant = entries[0]!;
    expect(assistant.kind).toBe("assistant");
    if (assistant.kind === "assistant") {
      const tool = assistant.blocks[0]!;
      expect(tool.type).toBe("tool_call");
      if (tool.type === "tool_call") {
        expect(tool.name).toBe("todo_write");
      }
    }
  });

  test("applyTimelineEventImmutable uses structural sharing on 1000-turn timelines and reconnect preserves active session", async () => {
    const entries: TimelineEntry[] = [];
    for (let i = 0; i < 1000; i++) {
      entries.push({ kind: "user", id: `u-${i}`, text: `Prompt ${i}`, images: [] });
      entries.push({
        kind: "assistant",
        id: `a-${i}`,
        streaming: i === 999,
        blocks: [{ type: "text", text: `Reply ${i}`, byteOffset: 7 + String(i).length }],
      });
    }
    const { next } = applyTimelineEventImmutable(entries, {
      seq: 1,
      type: "item/delta",
      session_epoch: "ep1",
      data: { item_id: "a-999", kind: "text", delta: "!", offset: entries[1999]!.kind === "assistant" ? (entries[1999]!.blocks[0] as any).byteOffset : 0 },
    });
    expect(next.length).toBe(2000);
    // Unmodified entries keep exact object reference
    expect(next[0]).toBe(entries[0]);
    expect(next[1997]).toBe(entries[1997]);
    // Mutated tail entry gets new identity
    expect(next[1999]).not.toBe(entries[1999]);

    // Verify reconnect restores previous active session when init.session is null
    let ws!: StoreMockWs;
    const loadedIds: string[] = [];
    const dispose = createRoot(async (cleanup) => {
      const store = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => (ws = new StoreMockWs()),
      });
      store.start();
      let gen = 0;
      const timer = setInterval(() => {
        while (ws?.sent.length > 0) {
          const msg = ws.sent.shift()!;
          if (msg.method === "initialize") {
            gen += 1;
            ws.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.0",
                server: { name: "mare", version: "1.0.0" },
                capabilities: { methods: [], callbacks: { callbacks: false, ui: true, approvals: true, elicitation: true } },
                session:
                  gen === 1
                    ? { session_id: "s-target", session_epoch: "ep-t", cwd: "/repo", loaded: true, created_at_ms: 2, updated_at_ms: 2 }
                    : null,
              },
            });
          } else if (msg.method === "session.list") {
            ws.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data: [
                  { session_id: "s-other", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 10 },
                  { session_id: "s-target", cwd: "/repo", loaded: true, created_at_ms: 2, updated_at_ms: 5 },
                ],
              },
            });
          } else if (msg.method === "session.load") {
            loadedIds.push(msg.params.session_id);
            ws.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { session_id: msg.params.session_id, session_epoch: "ep-t2", cwd: "/repo", loaded: true, created_at_ms: 2, updated_at_ms: 5 },
            });
          } else if (msg.method === "events.subscribe") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "live", session_epoch: "ep-t2", seq: 1 } });
          } else if (msg.method === "session.list_items" || msg.method === "llm.list_models" || msg.method === "commands.list" || msg.method === "ui.list_markdown_presenters" || msg.method === "permissions.list") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } });
          } else if (msg.method === "permissions.get") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { preset: "auto", label: "AUTO", partial: false, rules: [], grants: {}, policy_revision: 1 } });
          } else {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: {} });
          }
        }
      }, 5);

      await Bun.sleep(5);
      ws.emitOpen();
      await Bun.sleep(60);
      expect(store.activeSession()?.session_id).toBe("s-target");

      store.reconnect();
      await Bun.sleep(20);
      ws.emitOpen();
      await Bun.sleep(80);
      clearInterval(timer);

      expect(loadedIds).toContain("s-target");
      expect(store.activeSession()?.session_id).toBe("s-target");
      store.stop();
      cleanup();
    });
    await dispose;
  });

  test("preserves real entryId on item/completed and omits synthetic entryId on journal entries", () => {
    const fromJournal = buildTimelineFromBaseline(
      [{ type: "message", message: { role: "user", content: [{ type: "text", text: "no id" }] } }],
      [],
    );
    expect(fromJournal[0]?.kind).toBe("user");
    if (fromJournal[0]?.kind === "user") {
      expect(fromJournal[0].entryId).toBeUndefined();
    }

    const entries: TimelineEntry[] = [];
    applyTimelineEvent(entries, {
      type: "item/started",
      seq: 1,
      data: {
        item_id: "item-1",
        item: {
          type: "user_message",
          message: { role: "user", content: [{ type: "text", text: "hi" }] },
        },
      },
    });
    applyTimelineEvent(entries, {
      type: "item/completed",
      seq: 2,
      data: {
        item_id: "item-1",
        item: {
          type: "user_message",
          entry_id: "real-entry-1",
          message: { role: "user", content: [{ type: "text", text: "hi" }] },
        },
      },
    });
    expect(entries[0]?.kind).toBe("user");
    if (entries[0]?.kind === "user") {
      expect(entries[0].entryId).toBe("real-entry-1");
    }
  });

  test("applyTimelineEventImmutable preserves untouched sibling block object identity during deltas", () => {
    const initial: TimelineEntry[] = [
      {
        kind: "assistant",
        id: "a1",
        streaming: true,
        blocks: [
          { type: "reasoning", text: "thought", byteOffset: 7 },
          {
            type: "tool_call",
            toolCallId: "tc1",
            name: "read",
            argumentsText: "{}",
            status: "completed",
            output: "ok",
            outputByteOffset: 2,
          },
          { type: "text", text: "Hi", byteOffset: 2 },
        ],
      },
    ];
    const { next } = applyTimelineEventImmutable(initial, {
      type: "item/delta",
      seq: 1,
      data: { item_id: "a1", kind: "text", delta: " there", offset: 2 },
    });
    const prevAssistant = initial[0] as Extract<TimelineEntry, { kind: "assistant" }>;
    const nextAssistant = next[0] as Extract<TimelineEntry, { kind: "assistant" }>;
    expect(nextAssistant.blocks[0]).toBe(prevAssistant.blocks[0]);
    expect(nextAssistant.blocks[1]).toBe(prevAssistant.blocks[1]);
    expect(nextAssistant.blocks[2]).not.toBe(prevAssistant.blocks[2]);
    expect((nextAssistant.blocks[2] as { text: string }).text).toBe("Hi there");
    expect((prevAssistant.blocks[2] as { text: string }).text).toBe("Hi");
  });

  test("handles ui.select.{update,close}, editor state/hint/config, keymap-changed, snapshot fields, pagination, and disconnect teardown", async () => {
    let ws!: StoreMockWs;
    let attachShouldFail = false;
    const dispose = createRoot(async (cleanup) => {
      const store = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => (ws = new StoreMockWs()),
      });
      // Initial uiResponder before attach is false
      expect(store.uiResponder()).toBe(false);

      store.start();
      await Bun.sleep(0);
      ws.emitOpen();
      await Bun.sleep(0);

      const responder = setInterval(() => {
        while (ws.sent.length > 0) {
          const msg = ws.sent.shift()!;
          if (!msg.method) continue;
          if (msg.method === "initialize") {
            ws.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.0",
                server: { name: "mare", version: "1.0.0" },
                capabilities: { methods: [], callbacks: { callbacks: false, ui: true, approvals: true, elicitation: true } },
                session: { session_id: "s-wire", session_epoch: "ep-w", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 },
              },
            });
          } else if (msg.method === "session.list") {
            if (msg.params?.cursor === "cur-2") {
              ws.emit({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  data: [{ session_id: "s-page2", cwd: "/repo", loaded: false, created_at_ms: 0, updated_at_ms: 0 }],
                },
              });
            } else {
              ws.emit({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  data: [{ session_id: "s-wire", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 }],
                  next_cursor: "cur-2",
                },
              });
            }
          } else if (msg.method === "ui.attach") {
            if (attachShouldFail) {
              ws.emit({
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32000, message: "denied", data: { code: "denied" } },
              });
            } else {
              ws.emit({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  session_id: "s-wire",
                  session_epoch: "ep-w",
                  responder: true,
                  takeover: [],
                  snapshot: {
                    widgets: [
                      { id: "w1", slot: "above-editor", order: 1, node: "Widget 1" },
                      { id: "w2", slot: "below-editor", order: 2, node: "Widget 2" },
                    ],
                    statuses: [
                      { id: "st1", align: "left", order: 1, node: "L1" },
                      { id: "st2", align: "right", order: 2, node: "R2" },
                    ],
                    working: { label: "Indexing", detail: "42 files", background: false },
                    editor_config: { placeholder: "Custom placeholder", busy_placeholder: "Busy…" },
                    editor_hint: "Press Tab to complete",
                    editor_state: { text: "draft text", cursor: 10, revision: 1 },
                    flags: { safe_mode: true },
                    overlays: [],
                  },
                },
              });
            }
          } else if (msg.method === "events.subscribe") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "live", session_epoch: "ep-w", seq: 1 } });
          } else if (msg.method === "session.list_items" || msg.method === "llm.list_models" || msg.method === "commands.list" || msg.method === "ui.list_markdown_presenters" || msg.method === "permissions.list") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } });
          } else if (msg.method === "permissions.get") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { preset: "auto", label: "AUTO", partial: false } });
          } else if (msg.method === "status.get") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { state: "idle", message: "", cwd: "/repo", seq: 1 } });
          } else if (msg.method === "theme.get") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { appearance: "dark", revision: 1, styles: {} } });
          } else if (msg.method === "session.load") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { session_id: msg.params.session_id, session_epoch: "ep-w2", cwd: "/repo", loaded: true, created_at_ms: 2, updated_at_ms: 2 } });
          } else if (msg.method === "ui.get_select_preview") {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { preview: `preview:${String(msg.params?.session_id)}` } });
          } else {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: {} });
          }
        }
      }, 5);

      await Bun.sleep(60);

      // Snapshot fields applied cleanly
      expect(store.protocolVersion()).toBe("3.0");
      expect(store.uiResponder()).toBe(true);
      expect(store.widgets().map((w) => w.widget_id)).toEqual(["w1", "w2"]);
      expect(store.statusSegments().map((s) => s.status_id)).toEqual(["st1", "st2"]);
      expect(store.workingLabel()).toBe("Indexing");
      expect(store.workingDetail()).toBe("42 files");
      expect(store.editorConfig()?.placeholder).toBe("Custom placeholder");
      expect(store.editorHint()).toBe("Press Tab to complete");
      expect(store.editorState()?.text).toBe("draft text");
      expect(store.flags()).toEqual({ safe_mode: true });

      // Session pagination beyond 50
      expect(store.hasMoreSessions()).toBe(true);
      await store.loadMoreSessions();
      expect(store.sessions().map((s) => s.session_id)).toEqual(["s-wire", "s-page2"]);
      expect(store.hasMoreSessions()).toBe(false);

      // ui.editor_state, ui.set_editor, ui.editor_hint, ui.editor_config, ui/keymap-changed
      ws.emit({ jsonrpc: "2.0", method: "ui.editor_hint", params: { session_id: "s-wire", text: "New hint" } });
      ws.emit({ jsonrpc: "2.0", method: "ui.editor_config", params: { session_id: "s-wire", placeholder: "Updated PH" } });
      ws.emit({ jsonrpc: "2.0", method: "ui.set_editor", params: { session_id: "s-wire", text: "prefix", prepend: true } });
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: { type: "ui/keymap-changed", session_id: "s-wire", session_epoch: "ep-w", seq: 2, data: { context: "overlay", key: "esc" } },
      });
      await Bun.sleep(10);
      expect(store.editorHint()).toBe("New hint");
      expect(store.editorConfig()?.placeholder).toBe("Updated PH");
      expect(store.editorState()?.text).toBe("prefix\n\ndraft text");
      expect(store.keymapRevision()).toBe(1);

      ws.emit({
        jsonrpc: "2.0",
        method: "ui.editor_state",
        params: { session_id: "s-wire", text: "authoritative", cursor: 13, revision: 9 },
      });
      await Bun.sleep(10);
      expect(store.editorState()?.text).toBe("authoritative");
      expect(store.editorState()?.revision).toBe(9);

      // RPC 3.0: ui.select + ui.select.update + ui.select.close
      ws.emit({
        jsonrpc: "2.0",
        id: 88,
        method: "ui.select",
        params: { session_id: "s-wire", select_id: "sel-upd", title: "Pick", items: [{ label: "One" }] },
      });
      await Bun.sleep(10);
      expect(store.pendingDialogs().length).toBe(1);

      ws.emit({
        jsonrpc: "2.0",
        method: "ui.select.update",
        params: { select_id: "sel-upd", items: [{ label: "Updated A" }, { label: "Updated B" }] },
      });
      await Bun.sleep(10);
      const selDialog = store.pendingDialogs()[0];
      expect(selDialog?.kind === "select" ? selDialog.params.items.map((i) => i.label) : []).toEqual([
        "Updated A",
        "Updated B",
      ]);

      ws.emit({ jsonrpc: "2.0", method: "ui.select.close", params: { select_id: "sel-upd" } });
      await Bun.sleep(10);
      expect(store.pendingDialogs().length).toBe(0);

      // RPC 3.1 compatibility: ui/component-updated, ui/select-updated, ui/select-closed, widget_id, status_id
      ws.emit({
        jsonrpc: "2.0",
        method: "ui/component-updated",
        params: {
          session_id: "s-wire",
          component: "widget:w1",
          payload: { session_id: "s-wire", widget_id: "w1", slot: "above-editor", order: 1, node: "Widget 1 v3.1" },
        },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "ui/component-updated",
        params: {
          session_id: "s-wire",
          component: "status",
          payload: { session_id: "s-wire", status_id: "st2", align: "right", order: 2, node: "R2 v3.1" },
        },
      });
      ws.emit({
        jsonrpc: "2.0",
        id: 89,
        method: "ui.select",
        params: { session_id: "s-wire", select_id: "sel-31", title: "Pick 3.1", items: [{ label: "Old" }] },
      });
      await Bun.sleep(10);
      ws.emit({
        jsonrpc: "2.0",
        method: "ui/select-updated",
        params: { select_id: "sel-31", items: [{ label: "New 3.1" }] },
      });
      await Bun.sleep(10);
      expect(store.widgets().find((w) => w.widget_id === "w1")?.node).toBe("Widget 1 v3.1");
      expect(store.statusSegments().find((s) => s.status_id === "st2")?.node).toBe("R2 v3.1");
      const dlg1 = store.pendingDialogs()[0];
      expect(
        dlg1?.kind === "select"
          ? dlg1.params.items.map((i) => i.label)
          : [],
      ).toEqual(["New 3.1"]);
      // wire-omitted empty array { select_id } clears stale items/tabs instead of keeping "New 3.1"
      ws.emit({
        jsonrpc: "2.0",
        method: "ui/select-updated",
        params: { select_id: "sel-31" },
      });
      await Bun.sleep(10);
      const dlg2 = store.pendingDialogs()[0];
      expect(
        dlg2?.kind === "select"
          ? dlg2.params.items
          : ["not-empty"],
      ).toEqual([]);
      // preview routing prefers originating dialog's session_id
      const previewRes = await store.fetchSelectPreview("sel-31", 0, undefined, "s-origin-other");
      expect(previewRes).toBe("preview:s-origin-other");
      ws.emit({ jsonrpc: "2.0", method: "ui/select-closed", params: { select_id: "sel-31" } });
      await Bun.sleep(10);
      expect(store.pendingDialogs().length).toBe(0);

      // Disconnect clears uiResponder and all stale surfaces
      ws.emit({ jsonrpc: "2.0", method: "ui.overlay", params: { session_id: "s-wire", title: "Ov", open: true, node: "hi" } });
      await Bun.sleep(10);
      expect(store.overlay()).not.toBeNull();
      // Trigger disconnect via WebSocket close
      (ws as any).listeners.get("close")?.forEach((fn: any) => fn({ code: 1006, reason: "drop" }));
      await Bun.sleep(10);
      expect(store.uiResponder()).toBe(false);
      expect(store.widgets().length).toBe(0);
      expect(store.statusSegments().length).toBe(0);
      expect(store.overlay()).toBeNull();
      expect(store.workingLabel()).toBeNull();
      expect(store.workingDetail()).toBeNull();
      expect(store.pendingDialogs().length).toBe(0);
      expect(store.pendingApprovals().length).toBe(0);

      // Reconnect where ui.attach fails -> uiResponder stays false
      attachShouldFail = true;
      store.reconnect();
      await Bun.sleep(10);
      ws.emitOpen();
      await Bun.sleep(50);
      clearInterval(responder);
      expect(store.uiResponder()).toBe(false);

      store.stop();
      cleanup();
    });
    await dispose;
  });

  test("normalizes RPC 3.0 & 3.1 timeline/event/session variants, generation guards, and disconnect protocol retention", async () => {
    // 1. Timeline reducer: 3.0 "thinking" delta, call_id, persist-failed, string & object TurnCompleted errors
    const timeline: TimelineEntry[] = [];
    applyTimelineEvent(timeline, { type: "turn/started", seq: 1, turn_id: "t30", data: {} });
    applyTimelineEvent(timeline, {
      type: "item/started",
      seq: 2,
      turn_id: "t30",
      data: { turn_id: "t30", item_id: "m30", item: { type: "assistant_message", message: { role: "assistant" } } },
    });
    applyTimelineEvent(timeline, {
      type: "item/delta",
      seq: 3,
      turn_id: "t30",
      data: { turn_id: "t30", item_id: "m30", kind: "thinking", delta: "considering...", byte_offset: 0 },
    });
    applyTimelineEvent(timeline, {
      type: "item/delta",
      seq: 4,
      turn_id: "t30",
      data: {
        turn_id: "t30",
        item_id: "m30",
        kind: "tool_arguments",
        call_id: "c30",
        name: "bash",
        delta: '{"cmd":"ls"}',
        byte_offset: 0,
      },
    });
    applyTimelineEvent(timeline, {
      type: "item/delta",
      seq: 5,
      turn_id: "t30",
      data: {
        turn_id: "t30",
        item_id: "m30",
        kind: "tool_output",
        call_id: "c30",
        delta: "partial out",
        byte_offset: 0,
      },
    });
    applyTimelineEvent(timeline, {
      type: "item/completed",
      seq: 6,
      turn_id: "t30",
      data: {
        turn_id: "t30",
        item_id: "m30",
        item: { type: "tool_call", call_id: "c30", name: "bash", result_status: "persist-failed" },
        status: "persist-failed",
      },
    });
    applyTimelineEvent(timeline, {
      type: "turn/completed",
      seq: 7,
      turn_id: "t30",
      data: { turn_id: "t30", status: "failed", error: "RPC 3.0 string error" },
    });
    applyTimelineEvent(timeline, {
      type: "turn/completed",
      seq: 8,
      turn_id: "t31",
      data: { turn_id: "t31", status: "failed", error: { message: "RPC 3.1 object error" } },
    });

    const msgEntry = timeline.find((e) => e.id === "m30");
    expect(msgEntry?.kind).toBe("assistant");
    if (msgEntry?.kind === "assistant") {
      expect(msgEntry.blocks.find((b) => b.type === "reasoning")?.text).toBe("considering...");
      const tc = msgEntry.blocks.find((b) => b.type === "tool_call");
      expect(tc?.type === "tool_call" ? tc.toolCallId : "").toBe("c30");
      expect(tc?.type === "tool_call" ? tc.status : "").toBe("error");
      expect(tc?.type === "tool_call" ? tc.resultStatus : "").toBe("persist-failed");
      expect(tc?.type === "tool_call" ? tc.isError : false).toBe(true);
    }
    const notices = timeline.filter((e) => e.kind === "notice");
    expect(notices.map((n) => (n.kind === "notice" ? n.text : ""))).toEqual([
      "RPC 3.0 string error",
      "RPC 3.1 object error",
    ]);

    // 2. Store: SessionSummary normalization, "notice" + "host/notice", session/changed id vs session_id,
    //    refreshSessions generation guard vs stale loadMoreSessions, eager transient UI clear on switch,
    //    and lastKnownProtocolVersion persistence across 4001.
    let resolveLoadMore!: (v: unknown) => void;
    let sessionListCalls = 0;

    class MockWs {
      static OPEN = 1;
      readyState = 1;
      listeners = new Map<string, Set<(ev: any) => void>>();
      addEventListener(type: string, fn: (ev: any) => void) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type)!.add(fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        this.listeners.get(type)?.delete(fn);
      }
      send(raw: string) {
        const req = JSON.parse(raw);
        if (!req.method) return;
        let result: unknown = {};
        if (req.method === "initialize") {
          result = {
            protocol_version: "3.0",
            server: { name: "mare", version: "1.0.2" },
            capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
            session: {
              session_id: "s-init",
              session_epoch: "ep-init",
              name: "Initial 3.0",
              cwd: "/repo",
              loaded: true,
              created_at_ms: 1_700_000_000_000,
              updated_at_ms: 1_700_000_123_000,
            },
          };
        } else if (req.method === "session.list") {
          sessionListCalls += 1;
          if (req.params?.cursor === "cur-page-1") {
            // Delay page 2 so refreshSessions overtakes it
            void new Promise((resolve) => {
              resolveLoadMore = resolve;
            }).then((delayed) => {
              this.emit({ jsonrpc: "2.0", id: req.id, result: delayed });
            });
            return;
          }
          result = {
            data: [
              {
                session_id: "s-init",
                name: "Initial 3.0",
                cwd: "/repo",
                loaded: true,
                created_at_ms: 1_700_000_000_000,
                updated_at_ms: 1_700_000_123_000,
              },
              {
                session_id: "s-other",
                name: "Other",
                cwd: "/repo",
                loaded: true,
                created_at_ms: 1_700_000_000_000,
                updated_at_ms: 1_700_000_200_000,
              },
            ],
            next_cursor: sessionListCalls === 1 ? "cur-page-1" : null,
          };
        } else if (req.method === "session.load" || req.method === "session.switch") {
          const sid = req.params?.session_id ?? "s-init";
          result = { session_id: sid, session_epoch: "ep-sw", name: sid, cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 };
        } else if (req.method === "events.subscribe") {
          result = { mode: "live", session_epoch: "ep1", seq: 1 };
        } else if (req.method === "status.get") {
          result = { state: "idle", message: "", cwd: "/repo", seq: 1 };
        } else if (req.method === "theme.get") {
          result = { appearance: "dark", revision: 1, styles: {} };
        } else if (req.method === "ui.attach") {
          result = { responder: true, snapshot: { flags: { web_v2: true } } };
        } else {
          result = { data: [] };
        }
        queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: req.id, result }));
      }
      close() {}
      emitOpen() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emit(payload: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(payload) }));
      }
    }

    let ws!: MockWs;
    const dispose = createRoot(async (cleanup) => {
      const store = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => (ws = new MockWs()),
      });
      store.start();
      await Bun.sleep(0);
      ws.emitOpen();
      await Bun.sleep(40);

      // 3.0 SessionSummary normalization
      expect(store.sessions().find((s) => s.session_id === "s-init")?.updated_at_ms).toBe(1_700_000_123_000);
      expect(store.lastKnownProtocolVersion()).toBe("3.0");
      expect(store.flags().web_v2).toBe(true);

      // Generation guard: start loadMoreSessions, then trigger refreshSessions before it resolves
      const loadMorePromise = store.loadMoreSessions();
      await Bun.sleep(5);
      await store.refreshSessions();
      resolveLoadMore({
        data: [
          { session_id: "s-stale", name: "Stale", cwd: "/repo", loaded: false, created_at_ms: 1, updated_at_ms: 1 },
        ],
        next_cursor: "stale-cursor",
      });
      await loadMorePromise;
      expect(store.sessions().some((s) => s.session_id === "s-stale")).toBe(false);

      // Both 3.0 "notice" and 3.1 "host/notice" produce toasts
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: { type: "notice", seq: 2, session_id: "s-init", data: { level: "info", text: "v3.0 notice" } },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: { type: "host/notice", seq: 3, session_id: "s-init", data: { level: "warning", text: "v3.1 notice" } },
      });
      await Bun.sleep(10);
      expect(store.toasts().some((t) => t.text === "v3.0 notice")).toBe(true);
      expect(store.toasts().some((t) => t.text === "v3.1 notice")).toBe(true);

      // Eagerly clear transient UI surfaces on switchSession
      ws.emit({ jsonrpc: "2.0", method: "ui.overlay", params: { session_id: "s-init", title: "Old", open: true, node: "x" } });
      await Bun.sleep(10);
      expect(store.overlay()?.open).toBe(true);
      await store.switchSession("s-other");
      expect(store.overlay()).toBeNull();

      // 4001 close retains lastKnownProtocolVersion while resetting protocolVersion
      (ws as any).listeners.get("close")?.forEach((fn: any) => fn({ code: 4001, reason: "auth" }));
      await Bun.sleep(10);
      expect(store.protocolVersion()).toBeNull();
      expect(store.lastKnownProtocolVersion()).toBe("3.0");

      store.stop();
      expect(store.lastKnownProtocolVersion()).toBeNull();
      cleanup();
    });
    await dispose;
  });

  test("handles multi-chunk RPC 3.0 byte_offset > 0 deltas and BaselineActiveBlock.byte_offset", () => {
    const entries = buildTimelineFromBaseline([], [
      {
        item_id: "m-base",
        item: { item_id: "m-base", type: "assistant_message", message: { role: "assistant", content: [] } },
        content: [
          { kind: "thinking", text: "Plan", byte_offset: 4 },
          { kind: "text", text: "Hello ", byte_offset: 6 },
        ],
      },
      {
        item_id: "tc-base",
        item: { item_id: "tc-base", type: "tool_call", call_id: "c-base", name: "bash" },
        content: [{ kind: "tool_output", text: "line1\n", byte_offset: 6 }],
      },
    ]);

    // Multi-chunk 3.0 deltas using `byte_offset` instead of `offset`
    const r1 = applyTimelineEvent(entries, {
      type: "item/delta",
      seq: 1,
      turn_id: "t1",
      data: { turn_id: "t1", item_id: "m-base", kind: "thinking", delta: " ok", byte_offset: 4 },
    });
    const r2 = applyTimelineEvent(entries, {
      type: "item/delta",
      seq: 2,
      turn_id: "t1",
      data: { turn_id: "t1", item_id: "m-base", kind: "text", delta: "world", byte_offset: 6 },
    });
    const r3 = applyTimelineEvent(entries, {
      type: "item/delta",
      seq: 3,
      turn_id: "t1",
      data: { turn_id: "t1", item_id: "m-base", kind: "text", delta: "!", byte_offset: 11 },
    });
    const r4 = applyTimelineEvent(entries, {
      type: "item/delta",
      seq: 4,
      turn_id: "t1",
      data: { turn_id: "t1", item_id: "tc-base", kind: "tool_output", call_id: "c-base", delta: "line2", byte_offset: 6 },
    });

    expect(r1.offsetMismatch).toBe(false);
    expect(r2.offsetMismatch).toBe(false);
    expect(r3.offsetMismatch).toBe(false);
    expect(r4.offsetMismatch).toBe(false);

    const msg = entries.find((e) => e.id === "m-base");
    expect(msg?.kind).toBe("assistant");
    if (msg?.kind === "assistant") {
      expect(
        msg.blocks
          .filter((b): b is Extract<(typeof msg.blocks)[number], { type: "reasoning" }> => b.type === "reasoning")
          .map((b) => b.text)
          .join(""),
      ).toBe("Plan ok");
      expect(
        msg.blocks
          .filter((b): b is Extract<(typeof msg.blocks)[number], { type: "text" }> => b.type === "text")
          .map((b) => b.text)
          .join(""),
      ).toBe("Hello world!");
      expect(
        msg.blocks.map((b) => (b.type === "text" || b.type === "reasoning" ? `${b.type}:${b.text}` : b.type)),
      ).toEqual(["reasoning:Plan", "text:Hello ", "reasoning: ok", "text:world!"]);
    }
    const tc = entries.find((e) => e.id === "tc-base");
    expect(tc?.kind).toBe("tool_call");
    if (tc?.kind === "tool_call") {
      expect(tc.tool.output).toBe("line1\nline2");
      expect(tc.tool.outputByteOffset).toBe(11);
    }
  });

  test("applyTimelineEventImmutable preserves non-trailing block immutability, clones trailing block, and clones tool_call falling back to itemId", () => {
    const toolBlock = {
      type: "tool_call" as const,
      toolCallId: "tc-only-item-id",
      name: "bash",
      argumentsText: "{}",
      status: "running" as const,
      output: "",
      outputByteOffset: 0,
    };
    const textBlock = { type: "text" as const, text: "Hello", byteOffset: 5 };
    const initial: TimelineEntry[] = [
      {
        kind: "assistant",
        id: "a-nontrail",
        streaming: true,
        blocks: [textBlock, toolBlock],
      },
    ];

    // Interleaved text delta after toolBlock appends a new trailing text block without mutating earlier blocks
    const rText = applyTimelineEventImmutable(initial, {
      type: "item/delta",
      seq: 1,
      data: { item_id: "a-nontrail", kind: "text", delta: "!", offset: 5 },
    });
    const nextA = rText.next[0] as Extract<TimelineEntry, { kind: "assistant" }>;
    expect(nextA.blocks[0]).toBe(textBlock);
    expect(nextA.blocks[1]).toBe(toolBlock);
    expect(nextA.blocks[2]).toEqual({ type: "text", text: "!", byteOffset: 1 });
    expect(textBlock.text).toBe("Hello");

    // Contiguous delta on trailing text block clones blocks[2] without mutating previous snapshot
    const trailingBlock = nextA.blocks[2] as { type: "text"; text: string; byteOffset: number };
    const rText2 = applyTimelineEventImmutable(rText.next, {
      type: "item/delta",
      seq: 2,
      data: { item_id: "a-nontrail", kind: "text", delta: "?", offset: 6 },
    });
    const nextA2 = rText2.next[0] as Extract<TimelineEntry, { kind: "assistant" }>;
    expect(nextA2.blocks[2]).not.toBe(trailingBlock);
    expect((nextA2.blocks[2] as { text: string }).text).toBe("!?");
    expect(trailingBlock.text).toBe("!");

    // item/completed tool_call with no tool_call_id/call_id (falls back to item_id) must clone toolBlock
    const rComp = applyTimelineEventImmutable(rText2.next, {
      type: "item/completed",
      seq: 3,
      data: {
        item_id: "tc-only-item-id",
        status: "completed",
        item: {
          type: "tool_call",
          name: "bash",
          message: { role: "tool_result", content: [{ type: "text", text: "done" }] },
        },
      },
    });
    const compA = rComp.next[0] as Extract<TimelineEntry, { kind: "assistant" }>;
    expect(compA.blocks[1]).not.toBe(toolBlock);
    expect((compA.blocks[1] as { status: string }).status).toBe("completed");
    expect(toolBlock.status).toBe("running");
  });

  class ScriptedStoreWs implements WebSocketLike {
    readyState = 1;
    sent: any[] = [];
    onSend?: (msg: any) => void;
    private listeners: MockListenerMap = new Map();
    addEventListener(type: string, fn: (ev: any) => void) {
      addMockListener(this.listeners, type, fn);
    }
    removeEventListener(type: string, fn: (ev: any) => void) {
      removeMockListener(this.listeners, type, fn);
    }
    send(data: string) {
      const msg = JSON.parse(data);
      this.sent.push(msg);
      this.onSend?.(msg);
    }
    close(code?: number, reason?: string) {
      this.readyState = 3;
      this.listeners.get("close")?.forEach((fn) => fn({ code: code ?? 1000, reason: reason ?? "" }));
    }
    open() {
      this.listeners.get("open")?.forEach((fn) => fn({}));
    }
    emit(msg: unknown) {
      const data = JSON.stringify(msg);
      this.listeners.get("message")?.forEach((fn) => fn({ data }));
    }
  }

  test("attachSessionUi failure cancels pending callbacks on a still-open connection", async () => {
    const ws = new ScriptedStoreWs();
    const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => ws });
    let rawAborted = false;
    store.rpc.onCallback("ui.custom_test", (_params, { signal }) => {
      return new Promise((resolve) => {
        signal.addEventListener("abort", () => {
          rawAborted = true;
          resolve({ cancelled: true });
        });
      });
    });

    const attachDeferred: Array<(ok: boolean) => void> = [];
    ws.onSend = (msg) => {
      if (msg.method === "initialize") {
        queueMicrotask(() => {
          ws.emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              protocol_version: "3.1",
              server: { name: "mare", version: "1.0.0" },
              capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
              session: { session_id: "s1", session_epoch: "ep1", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 },
            },
          });
        });
        return;
      }
      if (msg.method === "ui.attach") {
        attachDeferred.push((ok) => {
          if (ok) {
            ws.emit({ jsonrpc: "2.0", id: msg.id, result: { session_id: "s1", session_epoch: "ep1", responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } } });
          } else {
            ws.emit({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "attach failed" } });
          }
        });
        return;
      }
      if (msg.method === "events.subscribe") {
        queueMicrotask(() => ws.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "live", session_epoch: "ep1", seq: 1 } }));
        return;
      }
      if (msg.method === "status.get") {
        queueMicrotask(() => ws.emit({ jsonrpc: "2.0", id: msg.id, result: { state: "idle", message: "", cwd: "/repo", seq: 1 } }));
        return;
      }
      if (msg.method === "theme.get") {
        queueMicrotask(() => ws.emit({ jsonrpc: "2.0", id: msg.id, result: { appearance: "dark", revision: 1, styles: {} } }));
        return;
      }
      queueMicrotask(() => ws.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
    };

    store.start();
    await Bun.sleep(0);
    ws.open();
    await Bun.sleep(25);
    expect(attachDeferred.length).toBe(1);

    // Interleave pending callbacks while ui.attach is still in flight on the live socket.
    ws.emit({
      jsonrpc: "2.0",
      id: 801,
      method: "approval.request",
      params: { kind: "tool", cwd: "/repo", tool: "bash", command: "ls" },
    });
    ws.emit({
      jsonrpc: "2.0",
      id: 802,
      method: "ui.confirm",
      params: { title: "Confirm", prompt: "Continue?" },
    });
    ws.emit({
      jsonrpc: "2.0",
      id: 803,
      method: "ui.custom_test",
      params: {},
    });
    await Bun.sleep(10);
    expect(store.pendingApprovals().length).toBe(1);
    expect(store.pendingDialogs().length).toBe(1);

    // Fail ui.attach -> connection stays open, UI clears, and all pending callbacks settle/abort.
    attachDeferred[0]!(false);
    await Bun.sleep(25);

    expect(store.connectionState()).toBe("connected");
    expect(store.uiResponder()).toBe(false);
    expect(store.pendingApprovals()).toEqual([]);
    expect(store.pendingDialogs()).toEqual([]);
    expect(rawAborted).toBe(true);
    expect(ws.sent.find((m) => m.id === 801)?.result).toEqual({ decision: "deny", reason: "cancelled" });
    expect(ws.sent.find((m) => m.id === 802)?.result).toEqual({ confirmed: null });

    store.stop();
  });

  test("clears and isolates subagents across session switches, failed subagent.list, and disconnects", async () => {
    const ws = new ScriptedStoreWs();
    const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => ws });
    let s1SubagentsDelayResolve: (() => void) | null = null;
    let failS2Subagents = false;

    ws.onSend = (msg) => {
      if (msg.method === "initialize") {
        queueMicrotask(() => {
          ws.emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              protocol_version: "3.1",
              server: { name: "mare", version: "1.0.0" },
              capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
              session: { session_id: "s1", session_epoch: "ep1", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 },
            },
          });
        });
        return;
      }
      if (msg.method === "session.load") {
        const sid = (msg.params as { session_id: string }).session_id;
        queueMicrotask(() => {
          ws.emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: { session_id: sid, session_epoch: `ep-${sid}`, cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 2 },
          });
        });
        return;
      }
      if (msg.method === "subagent.list") {
        const sid = (msg.params as { session_id: string }).session_id;
        if (sid === "s1" && s1SubagentsDelayResolve) {
          const resolveDelay = s1SubagentsDelayResolve;
          s1SubagentsDelayResolve = null;
          setTimeout(() => {
            ws.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { data: [{ subagent_id: "sa-stale", status: "running", name: "Stale worker" }] },
            });
            resolveDelay();
          }, 30);
          return;
        }
        if (sid === "s2" && failS2Subagents) {
          queueMicrotask(() => {
            ws.emit({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "subagent.list unsupported" } });
          });
          return;
        }
        queueMicrotask(() => {
          ws.emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              data: sid === "s1" ? [{ subagent_id: "sa-1", status: "running", name: "Worker 1" }] : [],
            },
          });
        });
        return;
      }
      if (msg.method === "ui.attach") {
        const sid = (msg.params as { session_id: string }).session_id;
        queueMicrotask(() => {
          ws.emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: { session_id: sid, session_epoch: `ep-${sid}`, responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } },
          });
        });
        return;
      }
      if (msg.method === "events.subscribe") {
        const sid = (msg.params as { session_id: string }).session_id;
        queueMicrotask(() => ws.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "live", session_epoch: `ep-${sid}`, seq: 1 } }));
        return;
      }
      if (msg.method === "status.get") {
        queueMicrotask(() => ws.emit({ jsonrpc: "2.0", id: msg.id, result: { state: "idle", message: "", cwd: "/repo", seq: 1 } }));
        return;
      }
      if (msg.method === "theme.get") {
        queueMicrotask(() => ws.emit({ jsonrpc: "2.0", id: msg.id, result: { appearance: "dark", revision: 1, styles: {} } }));
        return;
      }
      queueMicrotask(() => ws.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
    };

    store.start();
    await Bun.sleep(0);
    ws.open();
    await Bun.sleep(40);
    expect(store.subagents().map((s) => s.subagent_id)).toEqual(["sa-1"]);

    // Kick off a slow s1 subagent.list, then switch to s2 where subagent.list fails -> must clear to [] and ignore late s1 response
    let delayedResolved!: Promise<void>;
    delayedResolved = new Promise((r) => {
      s1SubagentsDelayResolve = r;
    });
    void store.refreshSubagents("s1");
    failS2Subagents = true;
    await store.switchSession("s2");
    await Bun.sleep(20);
    expect(store.subagents()).toEqual([]);
    await delayedResolved;
    await Bun.sleep(10);
    expect(store.subagents()).toEqual([]);

    // Repopulate on s1 and verify disconnect clears subagents
    failS2Subagents = false;
    await store.switchSession("s1");
    await Bun.sleep(30);
    expect(store.subagents().map((s) => s.subagent_id)).toEqual(["sa-1"]);

    ws.close(1006, "drop");
    await Bun.sleep(20);
    expect(store.subagents()).toEqual([]);

    store.stop();
  });

  test("paginates session.list_items with stale_session retry, replays buffered events, and recovers live mode across pages", async () => {
    class PagedWs {
      static OPEN = 1;
      readyState = 1;
      sent: any[] = [];
      listItemsCalls: Array<{ sid: string; cursor?: string; limit?: number }> = [];
      private listeners: MockListenerMap = new Map();
      private staleOnce = true;

      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      close() {}
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emit(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        this.sent.push(msg);
        if (!msg.method) return;
        const older = olderMareReply(msg);
        if (older) return queueMicrotask(() => this.emit(older));

        if (msg.method === "initialize") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.1",
                server: { name: "mare", version: "1.2.0" },
                capabilities: {
                  methods: ["session.list", "session.list_items", "session.load", "events.subscribe", "ui.attach"],
                  callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
                },
                session: { session_id: "s-snap", session_epoch: "ep-s", name: "Snap", cwd: "/repo", loaded: true },
              },
            }),
          );
          return;
        }
        if (msg.method === "session.list") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data: [
                  { session_id: "s-snap", name: "Snap", cwd: "/repo", loaded: true, updated_at_ms: 10 },
                  { session_id: "s-live", name: "Live", cwd: "/repo", loaded: false, updated_at_ms: 20 },
                ],
                next_cursor: null,
              },
            }),
          );
          return;
        }
        if (msg.method === "session.load") {
          const sid = msg.params.session_id;
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { session_id: sid, session_epoch: `ep-${sid}`, name: sid, cwd: "/repo", loaded: true },
            }),
          );
          return;
        }
        if (msg.method === "events.subscribe") {
          const sid = msg.params.session_id;
          if (sid === "s-snap") {
            queueMicrotask(() => {
              this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "snapshot", session_epoch: "ep-s", seq: 40 } });
              this.emit({
                jsonrpc: "2.0",
                method: "snapshot",
                params: { session_id: "s-snap", session_epoch: "ep-s", seq: 40, retained: { state: "idle" }, parts: [] },
              });
            });
          } else {
            queueMicrotask(() =>
              this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "live", session_epoch: "ep-s-live", seq: 51 } }),
            );
          }
          return;
        }
        if (msg.method === "session.list_items") {
          const sid = msg.params.session_id as string;
          const cursor = msg.params.cursor as string | undefined;
          const limit = msg.params.limit as number | undefined;
          this.listItemsCalls.push({ sid, cursor, limit });

          if (sid === "s-snap") {
            if (cursor === "page-2" && this.staleOnce) {
              this.staleOnce = false;
              queueMicrotask(() =>
                this.emit({
                  jsonrpc: "2.0",
                  id: msg.id,
                  error: { code: -32000, message: "session changed", data: { code: "stale_session" } },
                }),
              );
              return;
            }
            if (!cursor) {
              // Emit a post-cut event while snapshot fallback is mid-pagination
              this.emit({
                jsonrpc: "2.0",
                method: "event",
                params: { type: "host/notice", seq: 41, session_id: "s-snap", data: { level: "info", text: "Buffered snap notice" } },
              });
              const page1 = Array.from({ length: 22 }, (_, idx) => ({
                item_id: `snap-u-${idx}`,
                type: "user_message",
                message: { role: "user", content: [{ type: "text", text: `Snap item ${idx}` }] },
              }));
              queueMicrotask(() =>
                this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: page1, next_cursor: "page-2" } }),
              );
              return;
            }
            const page2 = Array.from({ length: 5 }, (_, idx) => ({
              item_id: `snap-u-${22 + idx}`,
              type: "user_message",
              message: { role: "user", content: [{ type: "text", text: `Snap item ${22 + idx}` }] },
            }));
            queueMicrotask(() =>
              this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: page2, next_cursor: null } }),
            );
            return;
          }

          if (sid === "s-live") {
            if (!cursor) {
              // Post-cut notice emitted during live-mode list_items pagination (cutSeq = seq - 1 = 50)
              this.emit({
                jsonrpc: "2.0",
                method: "event",
                params: { type: "host/notice", seq: 51, session_id: "s-live", data: { level: "info", text: "Buffered live notice" } },
              });
              const p1 = Array.from({ length: 24 }, (_, idx) => ({
                item_id: `live-u-${idx}`,
                type: "user_message",
                message: { role: "user", content: [{ type: "text", text: `Live item ${idx}` }] },
              }));
              queueMicrotask(() =>
                this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: p1, next_cursor: "live-p2" } }),
              );
              return;
            }
            const p2 = [
              {
                item_id: "live-u-24",
                type: "user_message",
                message: { role: "user", content: [{ type: "text", text: "Live item 24" }] },
              },
            ];
            queueMicrotask(() =>
              this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: p2, next_cursor: null } }),
            );
            return;
          }
        }
        queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
      }
    }

    let ws!: PagedWs;
    const dispose = createRoot(async (cleanup) => {
      const store = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => (ws = new PagedWs()),
      });
      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(50);

      // Recovered all 27 snapshot-fallback items (>20 default!) with explicit limit: 200 and stale_session retry
      expect(store.timeline().length).toBe(27);
      const snapLast = store.timeline()[26];
      expect(snapLast?.kind === "user" && snapLast.text).toBe("Snap item 26");
      expect(ws.listItemsCalls[0]?.limit).toBe(200);
      expect(ws.listItemsCalls.some((c) => c.cursor === "page-2")).toBe(true);
      expect(store.toasts().some((t) => t.text === "Buffered snap notice")).toBe(true);

      // Switch to live-mode session and verify full pagination (>20) + buffered event replay
      await store.switchSession("s-live");
      await Bun.sleep(40);
      expect(store.timeline().length).toBe(25);
      const liveLast = store.timeline()[24];
      expect(liveLast?.kind === "user" && liveLast.text).toBe("Live item 24");
      expect(store.toasts().some((t) => t.text === "Buffered live notice")).toBe(true);

      store.stop();
      cleanup();
    });
    await dispose;
  });

  test("rapid switchSession invalidates older session.load, baseline.read, llm.get_model, and usage.get results", async () => {
    let releaseA: (() => void) | null = null;
    let releaseABaseline: (() => void) | null = null;
    let releaseAModel: (() => void) | null = null;

    class RaceWs {
      static OPEN = 1;
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      close() {}
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emit(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        if (!msg.method) return;
        const older = olderMareReply(msg);
        if (older) return queueMicrotask(() => this.emit(older));
        if (msg.method === "initialize") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.1",
                server: { name: "mare", version: "1.2.0" },
                capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
                session: { session_id: "s0", session_epoch: "ep0", name: "S0", cwd: "/repo", loaded: true },
              },
            }),
          );
          return;
        }
        if (msg.method === "session.list") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data: [
                  { session_id: "s0", name: "S0", cwd: "/repo", loaded: true },
                  { session_id: "sA", name: "SA", cwd: "/repo", loaded: false },
                  { session_id: "sB", name: "SB", cwd: "/repo", loaded: false },
                ],
                next_cursor: null,
              },
            }),
          );
          return;
        }
        if (msg.method === "session.load") {
          const sid = msg.params.session_id;
          if (sid === "sA") {
            releaseA = () =>
              this.emit({
                jsonrpc: "2.0",
                id: msg.id,
                result: { session_id: "sA", session_epoch: "epA", name: "SA", cwd: "/repo", loaded: true },
              });
            return;
          }
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { session_id: sid, session_epoch: `ep-${sid}`, name: sid, cwd: "/repo", loaded: true },
            }),
          );
          return;
        }
        if (msg.method === "events.subscribe") {
          const sid = msg.params.session_id;
          if (sid === "s0") {
            queueMicrotask(() =>
              this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "snapshot", session_epoch: "ep0", seq: 1 } }),
            );
            queueMicrotask(() =>
              this.emit({
                jsonrpc: "2.0",
                method: "snapshot",
                params: { session_id: "s0", session_epoch: "ep0", seq: 1, baseline_id: "b0", retained: { state: "idle" }, parts: ["entries"] },
              }),
            );
            return;
          }
          queueMicrotask(() =>
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "live", session_epoch: `ep-${sid}`, seq: 10 } }),
          );
          return;
        }
        if (msg.method === "baseline.read") {
          if (msg.params.baseline_id === "b0") {
            releaseABaseline = () =>
              this.emit({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  data: [{ type: "message", entry_id: "stale-e", message: { role: "user", content: [{ type: "text", text: "Stale baseline A" }] } }],
                },
              });
            return;
          }
        }
        if (msg.method === "session.list_items") {
          const sid = msg.params.session_id;
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data:
                  sid === "sB"
                    ? [{ item_id: "b-1", type: "user_message", message: { role: "user", content: [{ type: "text", text: "Session B text" }] } }]
                    : [],
                next_cursor: null,
              },
            }),
          );
          return;
        }
        if (msg.method === "llm.get_model") {
          const sid = msg.params.session_id;
          if (sid === "s0") {
            releaseAModel = () =>
              this.emit({
                jsonrpc: "2.0",
                id: msg.id,
                result: { ref: "stale-model", provider: "x", model_id: "stale", available: true, ready: true, reasoning: false, efforts: [], images: false, defer_loading: false, parameters: [] },
              });
            return;
          }
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { ref: "model-b", provider: "x", model_id: "b", available: true, ready: true, reasoning: false, efforts: [], images: false, defer_loading: false, parameters: [] },
            }),
          );
          return;
        }
        queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
      }
    }

    let ws!: RaceWs;
    const dispose = createRoot(async (cleanup) => {
      const store = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => (ws = new RaceWs()),
      });
      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(20);

      // Start switching to sA (stalls on session.load), then rapidly switch to sB
      const pA = store.switchSession("sA");
      const pB = store.switchSession("sB");
      await pB;
      await Bun.sleep(20);
      expect(store.activeSession()?.session_id).toBe("sB");
      expect(store.sessionLoading()).toBe(false);
      expect(store.timeline().length).toBe(1);
      expect(store.currentModel()?.ref).toBe("model-b");

      // Release all stale A/0 async completions AFTER sB is live
      releaseA?.();
      releaseABaseline?.();
      releaseAModel?.();
      await pA;
      await Bun.sleep(20);

      expect(store.activeSession()?.session_id).toBe("sB");
      expect(store.sessionLoading()).toBe(false);
      expect(store.currentModel()?.ref).toBe("model-b");
      expect(store.timeline().length).toBe(1);
      const raceEntry = store.timeline()[0];
      expect(raceEntry?.kind === "user" && raceEntry.text).toBe("Session B text");

      store.stop();
      cleanup();
    });
    await dispose;
  });

  test("reconnect prefers previous session over init.session, passes last_seq=0 when !canResume, recovers queue on live, and toasts only if prev fails", async () => {
    let connCount = 0;
    let failPrevLoad = false;
    const sockets: any[] = [];

    class ReconnectOwnerWs {
      static OPEN = 1;
      readyState = 1;
      sent: any[] = [];
      private listeners: MockListenerMap = new Map();
      private idx: number;
      constructor() {
        this.idx = ++connCount;
      }
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      drop(code = 1006) {
        this.readyState = 3;
        this.listeners.get("close")?.forEach((fn) => fn({ code, reason: "drop" }));
      }
      close() {
        this.readyState = 3;
      }
      emit(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        this.sent.push(msg);
        if (!msg.method) return;

        if (msg.method === "initialize") {
          const initSid = this.idx === 1 ? "s-mine" : "s-other";
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.1",
                server: { name: "mare", version: "1.2.0" },
                capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
                session: { session_id: initSid, session_epoch: `ep-${initSid}`, name: initSid, cwd: "/repo", loaded: true },
              },
            }),
          );
          return;
        }
        if (msg.method === "session.list") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data: [
                  { session_id: "s-mine", name: "Mine", cwd: "/repo", loaded: true },
                  { session_id: "s-other", name: "Other", cwd: "/repo", loaded: true },
                ],
                next_cursor: null,
              },
            }),
          );
          return;
        }
        if (msg.method === "session.load") {
          const sid = msg.params.session_id;
          if (sid === "s-mine" && failPrevLoad) {
            queueMicrotask(() =>
              this.emit({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "gone" } }),
            );
            return;
          }
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { session_id: sid, session_epoch: `ep-${sid}-${this.idx}`, name: sid, cwd: "/repo", loaded: true },
            }),
          );
          return;
        }
        if (msg.method === "events.subscribe") {
          const sid = msg.params.session_id;
          queueMicrotask(() =>
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "live", session_epoch: `ep-${sid}-${this.idx}`, seq: 7 } }),
          );
          return;
        }
        if (msg.method === "session.list_items") {
          const sid = msg.params.session_id;
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data: [{ item_id: `${sid}-1`, type: "user_message", message: { role: "user", content: [{ type: "text", text: `Msg in ${sid}` }] } }],
                next_cursor: null,
              },
            }),
          );
          return;
        }
        if (msg.method === "agent.get") {
          queueMicrotask(() =>
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { busy: true, queued: 1, turn_id: "t1" } }),
          );
          return;
        }
        if (msg.method === "agent.list_queue") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { data: [{ input_id: "q-rec", lane: "follow_up", text: "Recovered follow up" }] },
            }),
          );
          return;
        }
        queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
      }
    }

    const dispose = createRoot(async (cleanup) => {
      const store = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => {
          const sock = new ReconnectOwnerWs();
          sockets.push(sock);
          return sock;
        },
        reconnect: { backoffBaseMs: 5, backoffMaxMs: 20 },
      });
      store.start();
      await Bun.sleep(0);
      sockets[0].open();
      await Bun.sleep(40);
      expect(store.activeSession()?.session_id).toBe("s-mine");
      const firstSub = sockets[0].sent.find((m: any) => m.method === "events.subscribe" && m.params?.session_id);
      expect(firstSub.params.last_seq).toBe(0);
      expect(store.queue().map((q) => q.text)).toEqual(["Recovered follow up"]);

      // Drop and reconnect when init.session reports s-other: MUST reclaim s-mine quietly via session.load("s-mine")
      sockets[0].drop(1006);
      await Bun.sleep(25);
      expect(sockets.length).toBeGreaterThanOrEqual(2);
      sockets[1].open();
      await Bun.sleep(45);
      expect(store.activeSession()?.session_id).toBe("s-mine");
      expect(sockets[1].sent.some((m: any) => m.method === "session.load" && m.params?.session_id === "s-mine")).toBe(true);
      const secondSub = sockets[1].sent.find((m: any) => m.method === "events.subscribe" && m.params?.session_id);
      expect(secondSub.params.session_id).toBe("s-mine");
      expect(secondSub.params.last_seq).toBe(0);
      expect(store.toasts().some((t) => /Previous thread/i.test(t.text))).toBe(false);

      // Drop again when s-mine disappears -> fallback to s-other WITH toast
      failPrevLoad = true;
      sockets[1].drop(1006);
      await Bun.sleep(25);
      sockets[sockets.length - 1].open();
      await Bun.sleep(45);
      expect(store.activeSession()?.session_id).toBe("s-other");
      expect(store.toasts().some((t) => /Previous thread/i.test(t.text))).toBe(true);

      store.stop();
      cleanup();
    });
    await dispose;
  });

  test("reuses prompt request_id across transport retry, invalidates on draft edit, and protects queued media in updateQueuedInput", async () => {
    let failFirstPrompt = true;
    const promptsSent: any[] = [];
    const updatesSent: any[] = [];

    class PromptQueueWs {
      static OPEN = 1;
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      close() {}
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emit(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        if (!msg.method) return;
        if (msg.method === "initialize") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.1",
                server: { name: "mare", version: "1.2.0" },
                capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
                session: { session_id: "s-pq", session_epoch: "ep-pq", name: "PQ", cwd: "/repo", loaded: true },
              },
            }),
          );
          return;
        }
        if (msg.method === "session.list") {
          queueMicrotask(() =>
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [{ session_id: "s-pq", name: "PQ", cwd: "/repo", loaded: true }], next_cursor: null } }),
          );
          return;
        }
        if (msg.method === "events.subscribe") {
          queueMicrotask(() =>
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "live", session_epoch: "ep-pq", seq: 1 } }),
          );
          return;
        }
        if (msg.method === "agent.prompt") {
          promptsSent.push(msg.params);
          if (failFirstPrompt) {
            failFirstPrompt = false;
            queueMicrotask(() =>
              this.emit({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "WebSocket closed" } }),
            );
            return;
          }
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { queued: true, input_id: `q-${promptsSent.length}` },
            }),
          );
          return;
        }
        if (msg.method === "agent.update_queued") {
          updatesSent.push(msg.params);
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { input_id: msg.params.input_id, lane: msg.params.lane ?? "follow_up", text: "Updated" },
            }),
          );
          return;
        }
        queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
      }
    }

    let ws!: PromptQueueWs;
    const dispose = createRoot(async (cleanup) => {
      const store = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => (ws = new PromptQueueWs()),
      });
      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(40);

      const att = [{ id: "att-1", kind: "image" as const, name: "pic.png", mime: "image/png", size: 120, data: "QUJD" }];
      let threw = false;
      try {
        await store.sendPrompt("Retry me", "prompt", att);
      } catch {
        threw = true;
      }
      expect(threw).toBe(true);

      // Immediate retry with identical content reuses request_id
      await store.sendPrompt("Retry me", "prompt", att);
      expect(promptsSent.length).toBe(2);
      expect(promptsSent[0].request_id).toBe(promptsSent[1].request_id);

      // User edits draft -> invalidatePromptRetry forces a brand-new request_id
      store.invalidatePromptRetry();
      await store.sendPrompt("Retry me", "prompt", att);
      expect(promptsSent[2].request_id).not.toBe(promptsSent[1].request_id);

      // Queue item with local attachments supports text editing while preserving image parts
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "queue/changed",
          seq: 2,
          session_id: "s-pq",
          data: { items: [{ input_id: "q-2", lane: "follow_up", text: "Retry me", images: [{ mime: "image/png" }] }] },
        },
      });
      await Bun.sleep(10);
      expect(store.canEditQueuedItem(store.queue()[0])).toBe(true);
      await store.updateQueuedInput("q-2", { text: "Edited text" });
      expect(Array.isArray(updatesSent[0]?.input)).toBe(true);
      expect(updatesSent[0].input).toEqual([
        { type: "text", text: "Edited text" },
        { type: "image", mime: "image/png", data: "QUJD" },
      ]);

      // Queue item from server after reload (images without bytes/path) blocks text overwrite while allowing lane promote
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "queue/changed",
          seq: 3,
          session_id: "s-pq",
          data: { items: [{ input_id: "q-srv", lane: "follow_up", text: "Server item", images: [{ mime: "image/png" }] }] },
        },
      });
      await Bun.sleep(10);
      expect(store.canEditQueuedItem(store.queue()[0])).toBe(false);
      await store.updateQueuedInput("q-srv", { lane: "steer" });
      expect(updatesSent[1]).toEqual({
        session_id: "s-pq",
        expected_epoch: "ep-pq",
        input_id: "q-srv",
        lane: "steer",
      });

      let blockedTextEdit = false;
      try {
        await store.updateQueuedInput("q-srv", { text: "Should reject" });
      } catch {
        blockedTextEdit = true;
      }
      expect(blockedTextEdit).toBe(true);
      expect(updatesSent.length).toBe(2);

      store.stop();
      cleanup();
    });
    await dispose;
  });

  test("bounds repeated baseline.stale recovery retries to MAX_RECOVERY_RETRIES instead of looping forever", async () => {
    let subscribeCalls = 0;

    class StaleLoopWs {
      static OPEN = 1;
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      close() {}
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emit(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        if (!msg.method) return;
        const older = olderMareReply(msg);
        if (older) return queueMicrotask(() => this.emit(older));
        if (msg.method === "initialize") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.1",
                server: { name: "mare", version: "1.2.0" },
                capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
                session: { session_id: "s-stale", session_epoch: "ep-s", name: "Stale", cwd: "/repo", loaded: true },
              },
            }),
          );
          return;
        }
        if (msg.method === "session.list") {
          queueMicrotask(() =>
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [{ session_id: "s-stale", name: "Stale", cwd: "/repo", loaded: true }], next_cursor: null } }),
          );
          return;
        }
        if (msg.method === "events.subscribe" && msg.params?.session_id === "s-stale") {
          subscribeCalls += 1;
          queueMicrotask(() => {
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "snapshot", session_epoch: "ep-s", seq: 1 } });
            this.emit({
              jsonrpc: "2.0",
              method: "snapshot",
              params: {
                session_id: "s-stale",
                session_epoch: "ep-s",
                seq: 1,
                baseline_id: `b-${subscribeCalls}`,
                retained: { state: "idle" },
                parts: ["entries"],
              },
            });
          });
          return;
        }
        if (msg.method === "baseline.read") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              error: { code: -32000, message: "baseline stale", data: { code: "baseline.stale" } },
            }),
          );
          return;
        }
        queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
      }
    }

    let ws!: StaleLoopWs;
    const dispose = createRoot(async (cleanup) => {
      const store = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => (ws = new StaleLoopWs()),
      });
      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(100);

      // Initial subscribe + MAX_RECOVERY_RETRIES = 4 total session subscribes, then halts cleanly
      expect(subscribeCalls).toBe(4);
      expect(store.syncState()).toBe("error");
      expect(store.toasts().some((t) => /repeated retries/i.test(t.text))).toBe(true);

      store.stop();
      cleanup();
    });
    await dispose;
  });

  test("resets hydratingSnapshot across superseded snapshot + switchSession so agent.list_queue stays unlocked", async () => {
    const queueCalls: string[] = [];
    let pendingBaselineReadMsgId: any = null;

    class SupersededSnapWs {
      static OPEN = 1;
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      close() {}
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emit(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        if (!msg.method) return;
        const older = olderMareReply(msg);
        if (older) return queueMicrotask(() => this.emit(older));
        if (msg.method === "initialize") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.1",
                server: { name: "mare", version: "1.2.0" },
                capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
                session: { session_id: "s-1", session_epoch: "ep-1", name: "One", cwd: "/repo", loaded: true },
              },
            }),
          );
          return;
        }
        if (msg.method === "session.list") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data: [
                  { session_id: "s-1", name: "One", cwd: "/repo", loaded: true },
                  { session_id: "s-2", name: "Two", cwd: "/repo", loaded: false },
                ],
                next_cursor: null,
              },
            }),
          );
          return;
        }
        if (msg.method === "events.subscribe") {
          const sid = msg.params?.session_id;
          queueMicrotask(() => {
            if (sid === "s-1") {
              this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "snapshot", session_epoch: "ep-1", seq: 1 } });
              this.emit({
                jsonrpc: "2.0",
                method: "snapshot",
                params: {
                  session_id: "s-1",
                  session_epoch: "ep-1",
                  seq: 1,
                  baseline_id: "b-1",
                  retained: { state: "idle" },
                  parts: ["entries"],
                },
              });
            } else if (sid === "s-2") {
              this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "live", session_epoch: "ep-2", seq: 5 } });
            } else {
              this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "live", seq: 0 } });
            }
          });
          return;
        }
        if (msg.method === "baseline.read") {
          // Intentionally hang s-1 baseline read so handleSnapshot is mid-flight when switchSession fires
          pendingBaselineReadMsgId = msg.id;
          return;
        }
        if (msg.method === "session.load") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { session_id: "s-2", session_epoch: "ep-2", name: "Two", cwd: "/repo", loaded: true },
            }),
          );
          return;
        }
        if (msg.method === "agent.get") {
          const sid = msg.params?.session_id;
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: sid === "s-2" ? { busy: true, queued: 1 } : { busy: false, queued: 0 },
            }),
          );
          return;
        }
        if (msg.method === "agent.list_queue") {
          queueCalls.push(msg.params?.session_id);
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { data: [{ input_id: "q-s2", lane: "follow_up", text: "Hydrated queued message" }] },
            }),
          );
          return;
        }
        queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
      }
    }

    let ws!: SupersededSnapWs;
    const dispose = createRoot(async (cleanup) => {
      const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => (ws = new SupersededSnapWs()) });
      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(25);
      expect(pendingBaselineReadMsgId).not.toBeNull();

      await store.switchSession("s-2");
      await Bun.sleep(25);
      expect(queueCalls).toContain("s-2");
      expect(store.queue().map((q) => q.text)).toEqual(["Hydrated queued message"]);

      store.stop();
      cleanup();
    });
    await dispose;
  });

  test("ignores mismatched snapshots while switching, merges active_items in baseline-less fallback, and marks syncState error on subscribe/stale failure", async () => {
    let subscribeFailMode: "none" | "reject" | "stale_items" = "none";
    let releaseSessionLoad: (() => void) | null = null;
    let s2ActiveSnapshotPending = true;

    class SnapFallbackWs {
      static OPEN = 1;
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      close() {}
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emit(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        if (!msg.method) return;
        if (msg.method === "initialize") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.1",
                server: { name: "mare", version: "1.2.0" },
                capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
                session: { session_id: "s-one", session_epoch: "ep-1", name: "One", cwd: "/repo", loaded: true },
              },
            }),
          );
          return;
        }
        if (msg.method === "session.list") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { data: [{ session_id: "s-one", name: "One", cwd: "/repo", loaded: true }], next_cursor: null },
            }),
          );
          return;
        }
        if (msg.method === "session.load") {
          releaseSessionLoad = () =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { session_id: "s-two", session_epoch: "ep-2", name: "Two", cwd: "/repo", loaded: true },
            });
          return;
        }
        if (msg.method === "events.subscribe") {
          const sid = msg.params?.session_id;
          if (!sid) {
            queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "live" } }));
            return;
          }
          if (subscribeFailMode === "reject") {
            queueMicrotask(() =>
              this.emit({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "subscribe failed" } }),
            );
            return;
          }
          if (sid === "s-two" && s2ActiveSnapshotPending) {
            s2ActiveSnapshotPending = false;
            queueMicrotask(() => {
              this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "snapshot", session_epoch: "ep-2", seq: 4 } });
              this.emit({
                jsonrpc: "2.0",
                method: "snapshot",
                params: {
                  session_id: "s-two",
                  session_epoch: "ep-2",
                  seq: 4,
                  retained: {
                    state: "running",
                    active_items: [
                      {
                        item_id: "a-stream",
                        item: { type: "assistant_message" },
                        content: [{ kind: "text", text: "In-flight answer" }],
                      },
                    ],
                  },
                },
              });
            });
            return;
          }
          queueMicrotask(() =>
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "live", session_epoch: "ep-2", seq: 5 } }),
          );
          return;
        }
        if (msg.method === "session.list_items") {
          if (subscribeFailMode === "stale_items") {
            queueMicrotask(() =>
              this.emit({
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32000, message: "stale session", data: { code: "stale_session" } },
              }),
            );
            return;
          }
          const sid = msg.params?.session_id;
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data:
                  sid === "s-two"
                    ? [{ item_id: "u-2", type: "user_message", message: { role: "user", content: [{ type: "text", text: "Committed question" }] } }]
                    : [{ item_id: "u-1", type: "user_message", message: { role: "user", content: [{ type: "text", text: "Session one" }] } }],
                next_cursor: null,
              },
            }),
          );
          return;
        }
        queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
      }
    }

    let ws!: SnapFallbackWs;
    const dispose = createRoot(async (cleanup) => {
      const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => (ws = new SnapFallbackWs()) });
      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(25);
      expect(store.timeline().length).toBe(1);

      // Start switchSession("s-two") while load is in flight; outgoing/anonymous snapshot must be ignored
      const switchPromise = store.switchSession("s-two");
      await Bun.sleep(5);
      ws.emit({
        jsonrpc: "2.0",
        method: "snapshot",
        params: { session_id: "s-one", session_epoch: "ep-1", seq: 9, retained: { state: "idle" } },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "snapshot",
        params: { session_epoch: "ep-1", seq: 10, retained: { state: "idle" } },
      });
      await Bun.sleep(10);
      expect(store.syncState()).toBe("live");

      releaseSessionLoad?.();
      await switchPromise;
      await Bun.sleep(30);
      // Baseline-less fallback merged both committed user message and active_items streaming assistant entry
      expect(store.timeline().some((e) => e.kind === "user" && e.text === "Committed question")).toBe(true);
      expect(
        store.timeline().some((e) => e.kind === "assistant" && e.blocks.some((b) => b.type === "text" && b.text === "In-flight answer")),
      ).toBe(true);

      // events.subscribe failure transitions syncState to "error"
      subscribeFailMode = "reject";
      ws.emit({ jsonrpc: "2.0", method: "stream.failed", params: { error: "drop" } });
      await Bun.sleep(20);
      expect(store.syncState()).toBe("error");

      // Exhausted stale_session pagination retries also transitions syncState to "error"
      subscribeFailMode = "stale_items";
      ws.emit({ jsonrpc: "2.0", method: "stream.failed", params: { error: "stale" } });
      await Bun.sleep(35);
      expect(store.syncState()).toBe("error");

      store.stop();
      cleanup();
    });
    await dispose;
  });

  test("local queue attachment enrichment works regardless of queue/changed ordering and avoids duplicating <attached_file>", async () => {
    const updatesSent: any[] = [];
    let releasePrompt: (() => void) | null = null;

    class QueueRaceWs {
      static OPEN = 1;
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      close() {}
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emit(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        if (!msg.method) return;
        if (msg.method === "initialize") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.1",
                server: { name: "mare", version: "1.2.0" },
                capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
                session: { session_id: "s-qr", session_epoch: "ep-qr", name: "Race", cwd: "/repo", loaded: true },
              },
            }),
          );
          return;
        }
        if (msg.method === "session.list") {
          queueMicrotask(() =>
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [{ session_id: "s-qr", name: "Race", cwd: "/repo", loaded: true }], next_cursor: null } }),
          );
          return;
        }
        if (msg.method === "events.subscribe") {
          queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "live", session_epoch: "ep-qr", seq: 1 } }));
          return;
        }
        if (msg.method === "agent.prompt") {
          releasePrompt = () =>
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { status: "queued", input_id: msg.params?.input && typeof msg.params.input !== "string" && msg.params.input[0]?.text === "Race img" ? "q-race" : "q-txt" } });
          return;
        }
        if (msg.method === "agent.update_queued") {
          updatesSent.push(msg.params);
          queueMicrotask(() =>
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { input_id: msg.params.input_id, lane: "follow_up", text: "Updated" } }),
          );
          return;
        }
        queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
      }
    }

    let ws!: QueueRaceWs;
    const dispose = createRoot(async (cleanup) => {
      const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => (ws = new QueueRaceWs()) });
      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(25);

      const imgAtt = [{ id: "att-r", kind: "image" as const, name: "pic.png", mime: "image/png", size: 90, data: "QUJD" }];
      const p1 = store.sendPrompt("Race img", "prompt", imgAtt);
      await Bun.sleep(5);
      // Server sends queue/changed with byte-less image stub BEFORE agent.prompt RPC returns
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "queue/changed",
          seq: 2,
          session_id: "s-qr",
          data: { items: [{ input_id: "q-race", lane: "follow_up", text: "Race img", images: [{ mime: "image/png", size: 90 }] }] },
        },
      });
      await Bun.sleep(10);
      expect(store.canEditQueuedItem(store.queue()[0])).toBe(false);

      releasePrompt?.();
      await p1;
      expect(store.queue()[0]?.images?.[0]?.data).toBe("QUJD");
      expect(store.canEditQueuedItem(store.queue()[0])).toBe(true);

      // Inline <attached_file> block is not duplicated when editing queued item text
      const txtAtt = [{ id: "att-t", kind: "file" as const, name: "notes.txt", mime: "text/plain", size: 5, textContent: "hello" }];
      const p2 = store.sendPrompt("Inspect", "prompt", txtAtt);
      await Bun.sleep(5);
      releasePrompt?.();
      await p2;
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "queue/changed",
          seq: 3,
          session_id: "s-qr",
          data: {
            items: [
              {
                input_id: "q-txt",
                lane: "follow_up",
                text: 'Inspect\n<attached_file name="notes.txt">\nhello\n</attached_file>',
              },
            ],
          },
        },
      });
      await Bun.sleep(10);
      await store.updateQueuedInput("q-txt", {
        text: 'Updated\n<attached_file name="notes.txt">\nhello\n</attached_file>',
      });
      const updated = updatesSent[0]?.input;
      const serialized = typeof updated === "string" ? updated : JSON.stringify(updated);
      const matches = serialized.match(/<attached_file name=\\?"notes\.txt\\?">/g) ?? [];
      expect(matches.length).toBe(1);

      store.stop();
      cleanup();
    });
    await dispose;
  });

  test("fetchSubagentDetail queries desc + reverses order, retryKey separates steer vs prompt, and presentation cache uses single-entry LRU eviction", async () => {
    const sent: any[] = [];
    let failSend = true;

    class DetailAndCacheWs {
      static OPEN = 1;
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      close() {}
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emit(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        sent.push(msg);
        if (!msg.method) return;
        if (msg.method === "initialize") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.1",
                server: { name: "mare", version: "1.2.0" },
                capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
                session: { session_id: "s-dc", session_epoch: "ep-dc", name: "Main", cwd: "/repo", loaded: true },
              },
            }),
          );
          return;
        }
        if (msg.method === "session.list") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data: [
                  { session_id: "s-dc", name: "Main", cwd: "/repo", loaded: true },
                  { session_id: "sub-1", parent_session_id: "s-dc", name: "Child", cwd: "/repo", loaded: false },
                ],
                next_cursor: null,
              },
            }),
          );
          return;
        }
        if (msg.method === "events.subscribe") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { mode: "snapshot", session_epoch: "ep-dc", seq: 1 },
            }),
          );
          if (msg.params?.session_id === "s-dc") {
            queueMicrotask(() =>
              this.emit({
                jsonrpc: "2.0",
                method: "snapshot",
                params: { session_id: "s-dc", session_epoch: "ep-dc", seq: 1, retained: { state: "running" } },
              }),
            );
          }
          return;
        }
        if (msg.method === "agent.get") {
          queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { busy: true, queued: 0 } }));
          return;
        }
        if (msg.method === "ui.list_markdown_presenters") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { data: [{ language: "mermaid", preview: true, requires_artifact_images: false, timeout_ms: 1000 }] },
            }),
          );
          return;
        }
        if (msg.method === "session.list_items" && msg.params?.session_id === "sub-1") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data: [
                  { item_id: "new-2", type: "assistant_message", message: { role: "assistant", content: [{ type: "text", text: "Newest" }] } },
                  { item_id: "old-1", type: "user_message", message: { role: "user", content: [{ type: "text", text: "Older" }] } },
                ],
              },
            }),
          );
          return;
        }
        if (msg.method === "agent.steer" || msg.method === "agent.prompt") {
          if (failSend) {
            queueMicrotask(() =>
              this.emit({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "timeout", data: { code: "timeout" } } }),
            );
          } else {
            queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { status: "started", input_id: "ok-1" } }));
          }
          return;
        }
        if (msg.method === "ui.render_markdown") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { document_id: msg.params.document_id, width: 80, lines: ["ok"] },
            }),
          );
          return;
        }
        queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
      }
    }

    let ws!: DetailAndCacheWs;
    const dispose = createRoot(async (cleanup) => {
      const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => (ws = new DetailAndCacheWs()) });
      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(35);

      // 1. fetchSubagentDetail uses direction: "desc" and reverses page for chronological ascending display
      const detail = await store.fetchSubagentDetail("sub-1");
      const subItemReq = sent.find((m) => m.method === "session.list_items" && m.params?.session_id === "sub-1");
      expect(subItemReq?.params?.direction).toBe("desc");
      expect(subItemReq?.params?.limit).toBe(40);
      expect(detail.items.map((x) => x.item_id)).toEqual(["old-1", "new-2"]);

      // 2. retryKey separates failed agent.steer (when busy) from agent.prompt (after turn finishes)
      expect(store.busy()).toBe(true);
      await expect(store.sendPrompt("Steer then prompt", "steer")).rejects.toThrow();
      ws.emit({ jsonrpc: "2.0", method: "event", params: { type: "turn/completed", seq: 2, session_id: "s-dc", data: {} } });
      await Bun.sleep(5);
      expect(store.busy()).toBe(false);
      failSend = false;
      await store.sendPrompt("Steer then prompt", "steer");
      const steerReq = sent.find((m) => m.method === "agent.steer");
      const promptReq = sent.find((m) => m.method === "agent.prompt");
      expect(steerReq).toBeDefined();
      expect(promptReq).toBeDefined();
      expect(promptReq.params.request_id).not.toBe(steerReq.params.request_id);

      // 3. Issue requesting 201 distinct docs evicts only oldest ("doc-1"), keeping "doc-200" cached
      const src = "```mermaid\ngraph TD;\n```";
      for (let i = 1; i <= 200; i++) {
        await store.requestMarkdownPresentation(`doc-${i}`, src);
      }
      const before201 = sent.filter((m) => m.method === "ui.render_markdown").length;
      expect(before201).toBe(200);

      await store.requestMarkdownPresentation("doc-201", src);
      expect(sent.filter((m) => m.method === "ui.render_markdown").length).toBe(201);

      // "doc-200" should still be cached (0 additional RPCs)
      await store.requestMarkdownPresentation("doc-200", src);
      expect(sent.filter((m) => m.method === "ui.render_markdown").length).toBe(201);

      // "doc-1" was evicted at 201 and re-requests
      await store.requestMarkdownPresentation("doc-1", src);
      expect(sent.filter((m) => m.method === "ui.render_markdown").length).toBe(202);

      store.stop();
      cleanup();
    });
    await dispose;
  });

  test("createSession, forkSession, and deleteSession update pendingSwitchSessionId so new snapshots hydrate while stale snapshots are ignored", async () => {
    let releaseCreate = null as (() => void) | null;
    let releaseFork: (() => void) | null = null;
    let sessionListMode: "initial" | "after_create" | "after_fork" | "after_delete" = "initial";

    class LifecycleSnapWs {
      static OPEN = 1;
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      close() {}
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emit(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        if (!msg.method) return;
        const older = olderMareReply(msg);
        if (older) return queueMicrotask(() => this.emit(older));
        if (msg.method === "initialize") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.1",
                server: { name: "mare", version: "1.2.0" },
                capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
                session: { session_id: "s-orig", session_epoch: "ep-0", name: "Origin", cwd: "/repo", loaded: true },
              },
            }),
          );
          return;
        }
        if (msg.method === "session.list") {
          const data =
            sessionListMode === "initial"
              ? [{ session_id: "s-orig", name: "Origin", cwd: "/repo", loaded: true }]
              : sessionListMode === "after_create"
                ? [
                    { session_id: "s-created", name: "Created", cwd: "/repo", loaded: true },
                    { session_id: "s-orig", name: "Origin", cwd: "/repo", loaded: false },
                  ]
                : sessionListMode === "after_fork"
                  ? [
                      { session_id: "s-forked", name: "Forked", cwd: "/repo", loaded: true },
                      { session_id: "s-created", name: "Created", cwd: "/repo", loaded: false },
                    ]
                  : [{ session_id: "s-created", name: "Created", cwd: "/repo", loaded: false }];
          queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { data, next_cursor: null } }));
          return;
        }
        if (msg.method === "session.create") {
          sessionListMode = "after_create";
          releaseCreate = () =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { session_id: "s-created", session_epoch: "ep-c", name: "Created", cwd: "/repo", loaded: true },
            });
          return;
        }
        if (msg.method === "session.fork") {
          sessionListMode = "after_fork";
          releaseFork = () =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { session_id: "s-forked", session_epoch: "ep-f", name: "Forked", cwd: "/repo", loaded: true },
            });
          return;
        }
        if (msg.method === "session.delete") {
          sessionListMode = "after_delete";
          queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { ok: true } }));
          return;
        }
        if (msg.method === "session.load") {
          const sid = msg.params.session_id;
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { session_id: sid, session_epoch: `ep-${sid}`, name: sid, cwd: "/repo", loaded: true },
            }),
          );
          return;
        }
        if (msg.method === "events.subscribe") {
          const sid = msg.params?.session_id;
          if (!sid) {
            queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "live" } }));
            return;
          }
          queueMicrotask(() => {
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "snapshot", session_epoch: `ep-${sid}`, seq: 2 } });
            // Simulate a late/stale snapshot from outgoing s-orig right before target snapshot arrives
            if (sid === "s-created" || sid === "s-forked") {
              this.emit({
                jsonrpc: "2.0",
                method: "snapshot",
                params: {
                  session_id: "s-orig",
                  session_epoch: "ep-0",
                  seq: 99,
                  retained: {
                    state: "idle",
                    active_items: [{ item_id: "stale-orig", item: { type: "assistant_message" }, content: [{ kind: "text", text: "STALE ORIG" }] }],
                  },
                },
              });
            }
            this.emit({
              jsonrpc: "2.0",
              method: "snapshot",
              params: {
                session_id: sid,
                session_epoch: `ep-${sid}`,
                seq: 2,
                baseline_id: `b-${sid}`,
                retained: { state: "idle" },
                parts: ["entries"],
              },
            });
          });
          return;
        }
        if (msg.method === "baseline.read") {
          const bid = msg.params?.baseline_id;
          const entries =
            bid === "b-s-created"
              ? [{ type: "message", entry_id: "e-c1", message: { role: "user", content: [{ type: "text", text: "Created hello" }] } }]
              : bid === "b-s-forked"
                ? [{ type: "message", entry_id: "e-f1", message: { role: "assistant", content: [{ type: "text", text: "Forked branch content" }] } }]
                : bid === "b-s-created-reload" || bid === "b-s-created"
                  ? [{ type: "message", entry_id: "e-c1", message: { role: "user", content: [{ type: "text", text: "Created hello" }] } }]
                  : [{ type: "message", entry_id: "e-o1", message: { role: "user", content: [{ type: "text", text: "Origin message" }] } }];
          queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: entries, next_cursor: null } }));
          return;
        }
        queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
      }
    }

    let ws!: LifecycleSnapWs;
    const dispose = createRoot(async (cleanup) => {
      const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => (ws = new LifecycleSnapWs()) });
      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(30);
      expect(store.timeline().some((e) => e.kind === "user" && e.text === "Origin message")).toBe(true);

      // 1. createSession accepts snapshot for s-created during hydrateSessionState and rejects outgoing s-orig
      const createP = store.createSession({ name: "Created" });
      await Bun.sleep(5);
      ws.emit({
        jsonrpc: "2.0",
        method: "snapshot",
        params: {
          session_id: "s-orig",
          session_epoch: "ep-0",
          seq: 5,
          retained: { state: "idle", active_items: [{ item_id: "x-stale", item: { type: "assistant_message" }, content: [{ kind: "text", text: "STALE" }] }] },
        },
      });
      await Bun.sleep(5);
      expect(store.timeline().length).toBe(0);
      releaseCreate?.();
      await createP;
      await Bun.sleep(25);
      expect(store.activeSession()?.session_id).toBe("s-created");
      expect(store.timeline().some((e) => e.kind === "user" && e.text === "Created hello")).toBe(true);
      expect(store.timeline().some((e) => e.kind === "assistant" && JSON.stringify(e).includes("STALE"))).toBe(false);

      // 2. forkSession accepts snapshot for s-forked during hydrateSessionState and rejects outgoing s-orig
      const forkP = store.forkSession("s-created");
      await Bun.sleep(5);
      releaseFork?.();
      await forkP;
      await Bun.sleep(25);
      expect(store.activeSession()?.session_id).toBe("s-forked");
      expect(
        store.timeline().some((e) => e.kind === "assistant" && e.blocks.some((b) => b.type === "text" && b.text === "Forked branch content")),
      ).toBe(true);
      expect(store.timeline().some((e) => JSON.stringify(e).includes("STALE ORIG"))).toBe(false);

      // 3. deleteSession transitions cleanly to fallback session and accepts its snapshot
      await store.deleteSession("s-forked");
      await Bun.sleep(30);
      expect(store.activeSession()?.session_id).toBe("s-created");
      expect(store.timeline().some((e) => e.kind === "user" && e.text === "Created hello")).toBe(true);

      store.stop();
      cleanup();
    });
    await dispose;
  });

  test("blocks editing bare queue/changed entries and path-only images, and reconciles queue sync generations", async () => {
    const sent: any[] = [];
    let listQueueMode: "fail" | "empty_images" | "real_image" = "fail";
    let deferListQueue: (() => void) | null = null;
    let releasePrompt: (() => void) | null = null;

    class CoreQueueWs {
      static OPEN = 1;
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      close() {}
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emit(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        sent.push(msg);
        if (!msg.method) return;
        if (msg.method === "initialize") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.1",
                server: { name: "mare", version: "1.2.0" },
                capabilities: {
                  methods: ["session.list", "events.subscribe", "agent.get", "agent.list_queue", "agent.prompt", "agent.steer", "agent.update_queued"],
                  callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
                },
                session: { session_id: "s-qcore", session_epoch: "ep-qc", name: "CoreQ", cwd: "/repo", loaded: true },
              },
            }),
          );
          return;
        }
        if (msg.method === "session.list") {
          queueMicrotask(() =>
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [{ session_id: "s-qcore", name: "CoreQ", cwd: "/repo", loaded: true }], next_cursor: null } }),
          );
          return;
        }
        if (msg.method === "events.subscribe") {
          queueMicrotask(() =>
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "live", session_epoch: "ep-qc", seq: 1 } }),
          );
          return;
        }
        if (msg.method === "agent.get") {
          queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { busy: true, queued: 0 } }));
          return;
        }
        if (msg.method === "agent.list_queue") {
          const respond = () => {
            if (listQueueMode === "fail") {
              this.emit({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "unavailable" } });
            } else if (listQueueMode === "empty_images") {
              this.emit({
                jsonrpc: "2.0",
                id: msg.id,
                result: { data: [{ input_id: "q-bare", client_id: "cli-1", lane: "follow_up", text: "Bare text", images: [] }] },
              });
            } else {
              this.emit({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  data: [
                    {
                      input_id: "q-img-path",
                      lane: "follow_up",
                      text: "Path only",
                      images: [{ mime: "image/png", path: "/tmp/img.png", size: 120 }],
                    },
                  ],
                },
              });
            }
          };
          if (deferListQueue) {
            const curResolve = deferListQueue;
            deferListQueue = () => {
              respond();
              curResolve();
            };
            return;
          }
          queueMicrotask(respond);
          return;
        }
        if (msg.method === "agent.prompt") {
          releasePrompt = () =>
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { status: "queued", input_id: "q-local-text" } });
          return;
        }
        if (msg.method === "agent.update_queued") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                input_id: msg.params.input_id,
                lane: msg.params.lane ?? "follow_up",
                text: "Updated",
                // Core strips bytes on update_queued response while retaining path
                images: msg.params.input_id === "q-retained" ? [{ mime: "image/png", path: "/tmp/kept.png", size: 99 }] : [],
              },
            }),
          );
          return;
        }
        queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
      }
    }

    let ws!: CoreQueueWs;
    const dispose = createRoot(async (cleanup) => {
      const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => (ws = new CoreQueueWs()) });
      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(30);

      // 1. Bare Core queue/changed { input_id, client_id, lane, text } with failed list_queue stays non-editable
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "queue/changed",
          seq: 2,
          session_id: "s-qcore",
          data: { items: [{ input_id: "q-bare", client_id: "cli-1", lane: "follow_up", text: "Bare text" }] },
        },
      });
      await Bun.sleep(20);
      expect(store.queue()[0]?.attachmentsKnown).toBe(false);
      expect(store.canEditQueuedItem(store.queue()[0])).toBe(false);
      await expect(store.updateQueuedInput("q-bare", { text: "Overwrite" })).rejects.toThrow(/metadata/i);
      // Lane promotion still works cleanly
      await store.updateQueuedInput("q-bare", { lane: "steer" });

      // 2. When list_queue returns images: [], editing unlocks cleanly; stale list_queue cannot resurrect cleared items
      listQueueMode = "empty_images";
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "queue/changed",
          seq: 3,
          session_id: "s-qcore",
          data: { items: [{ input_id: "q-bare", client_id: "cli-1", lane: "follow_up", text: "Bare text" }] },
        },
      });
      await Bun.sleep(20);
      expect(store.queue()[0]?.attachmentsKnown).toBe(true);
      expect(store.canEditQueuedItem(store.queue()[0])).toBe(true);

      // Concurrent consume while reconcile list_queue is in flight must NOT resurrect q-bare
      let listDoneResolve!: () => void;
      deferListQueue = () => listDoneResolve();
      const waited = new Promise<void>((r) => (listDoneResolve = r));
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "queue/changed",
          seq: 4,
          session_id: "s-qcore",
          data: { items: [{ input_id: "q-bare-2", client_id: "cli-1", lane: "follow_up", text: "Will finish" }] },
        },
      });
      await Bun.sleep(5);
      // Queue empties before deferred list_queue responds
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: { type: "queue/changed", seq: 5, session_id: "s-qcore", data: { items: [] } },
      });
      await Bun.sleep(5);
      expect(store.queue().length).toBe(0);
      deferListQueue?.();
      await waited;
      await Bun.sleep(15);
      expect(store.queue().length).toBe(0);

      // 3. Local text-only sendPrompt marks attachmentsKnown = true upon receiving input_id
      const pLocal = store.sendPrompt("Local plain");
      await Bun.sleep(5);
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "queue/changed",
          seq: 6,
          session_id: "s-qcore",
          data: { items: [{ input_id: "q-local-text", lane: "follow_up", text: "Local plain" }] },
        },
      });
      await Bun.sleep(5);
      expect(store.canEditQueuedItem(store.queue()[0])).toBe(false);
      releasePrompt?.();
      await pLocal;
      expect(store.canEditQueuedItem(store.queue()[0])).toBe(true);

      // 4. Path-only image stub { mime, path } WITHOUT data is never reconstructable; retained bytes beat path-only stubs
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "queue/changed",
          seq: 7,
          session_id: "s-qcore",
          data: { items: [{ input_id: "q-path-only", lane: "follow_up", text: "Img", images: [{ mime: "image/png", path: "/tmp/img.png" }] }] },
        },
      });
      await Bun.sleep(10);
      expect(store.canEditQueuedItem(store.queue()[0])).toBe(false);
      await expect(store.updateQueuedInput("q-path-only", { text: "Blocked" })).rejects.toThrow();

      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "queue/changed",
          seq: 8,
          session_id: "s-qcore",
          data: {
            items: [
              {
                input_id: "q-content-path",
                lane: "follow_up",
                text: "Block path",
                content: [{ type: "image", mime: "image/png", path: "/tmp/img.png" }],
              },
            ],
          },
        },
      });
      await Bun.sleep(10);
      expect(store.canEditQueuedItem(store.queue()[0])).toBe(false);

      // Bytes present -> path-only update_queued response preserves cached data bytes!
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "queue/changed",
          seq: 9,
          session_id: "s-qcore",
          data: {
            items: [
              {
                input_id: "q-retained",
                lane: "follow_up",
                text: "With bytes",
                images: [{ mime: "image/png", data: "QUJD", path: "/tmp/kept.png" }],
              },
            ],
          },
        },
      });
      await Bun.sleep(10);
      expect(store.canEditQueuedItem(store.queue()[0])).toBe(true);
      await store.updateQueuedInput("q-retained", { text: "Updated keep bytes" });
      expect(store.queue()[0]?.images?.[0]?.data).toBe("QUJD");
      expect(store.canEditQueuedItem(store.queue()[0])).toBe(true);

      store.stop();
      cleanup();
    });
    await dispose;
  });

  test("handles deleteSession overlap/failure, synchronous hydration under deferred startViewTransition, coherent presentation LRU + failure recovery, and stream.failed budget", async () => {
    const sent: any[] = [];
    let releaseDelete: (() => void) | null = null;
    let rejectDelete = false;
    let failDoc2Once = true;
    const origStartVT = (document as any).startViewTransition;
    const deferredVtCallbacks: Array<() => void> = [];
    (document as any).startViewTransition = (cb: () => void) => {
      deferredVtCallbacks.push(cb);
      return { finished: Promise.resolve(), ready: Promise.resolve(), updateCallbackDone: Promise.resolve() };
    };

    class AuditSuiteWs {
      static OPEN = 1;
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      close() {}
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emit(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        sent.push(msg);
        if (!msg.method) return;
        if (msg.method === "initialize") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.1",
                server: { name: "mare", version: "1.2.0" },
                capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
                session: { session_id: "s-a", session_epoch: "ep-a", name: "A", cwd: "/repo", loaded: true },
              },
            }),
          );
          return;
        }
        if (msg.method === "session.list") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data: [
                  { session_id: "s-a", name: "A", cwd: "/repo", loaded: true },
                  { session_id: "s-b", name: "B", cwd: "/repo", loaded: false },
                ],
                next_cursor: null,
              },
            }),
          );
          return;
        }
        if (msg.method === "session.load") {
          const sid = msg.params.session_id;
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { session_id: sid, session_epoch: `ep-${sid}`, name: sid, cwd: "/repo", loaded: true },
            }),
          );
          return;
        }
        if (msg.method === "session.delete") {
          releaseDelete = () => {
            if (rejectDelete) {
              this.emit({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "delete denied" } });
            } else {
              this.emit({ jsonrpc: "2.0", id: msg.id, result: { ok: true } });
            }
          };
          return;
        }
        if (msg.method === "events.subscribe") {
          const sid = msg.params?.session_id;
          if (!sid) {
            queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "live" } }));
            return;
          }
          if (sid === "s-b") {
            queueMicrotask(() => {
              this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "live", session_epoch: "ep-s-b", seq: 2 } });
            });
            return;
          }
          queueMicrotask(() => {
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "snapshot", session_epoch: `ep-${sid}`, seq: 1 } });
            this.emit({
              jsonrpc: "2.0",
              method: "snapshot",
              params: {
                session_id: sid,
                session_epoch: `ep-${sid}`,
                seq: 1,
                retained: {
                  state: "idle",
                  active_items: [{ item_id: "a-init", item: { type: "assistant_message" }, content: [{ kind: "text", text: "Session A content" }] }],
                },
              },
            });
          });
          return;
        }
        if (msg.method === "session.list_items") {
          const sid = msg.params?.session_id;
          queueMicrotask(() => {
            if (sid === "s-b") {
              // Post-cut buffered event arrives while session.list_items is in flight (hydratingBaseline === true)
              this.emit({
                jsonrpc: "2.0",
                method: "event",
                params: {
                  type: "item/started",
                  seq: 2,
                  session_id: "s-b",
                  session_epoch: "ep-s-b",
                  data: { item_id: "b-live-1", item: { type: "user_message", message: { role: "user", content: [{ type: "text", text: "Post-cut event B" }] } } },
                },
              });
            }
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data:
                  sid === "s-b"
                    ? [{ item_id: "b-base-1", type: "user_message", message: { role: "user", content: [{ type: "text", text: "Baseline B" }] } }]
                    : [],
                next_cursor: null,
              },
            });
          });
          return;
        }
        if (msg.method === "ui.list_markdown_presenters") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { data: [{ language: "mermaid", preview: true, requires_artifact_images: false, timeout_ms: 1000 }] },
            }),
          );
          return;
        }
        if (msg.method === "ui.render_markdown") {
          if (msg.params.document_id === "doc-fail" && failDoc2Once) {
            failDoc2Once = false;
            queueMicrotask(() =>
              this.emit({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "transient render fail" } }),
            );
            return;
          }
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { document_id: msg.params.document_id, width: 80, lines: [`rendered:${msg.params.document_id}`] },
            }),
          );
          return;
        }
        queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
      }
    }

    try {
      let ws!: AuditSuiteWs;
      const dispose = createRoot(async (cleanup) => {
        const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => (ws = new AuditSuiteWs()) });
        store.start();
        await Bun.sleep(0);
        ws.open();
        await Bun.sleep(30);
        expect(store.timeline().some((e) => e.id === "a-init")).toBe(true);

        // 1. Failure recovery: rejected delete preserves timeline and recovers active session A
        rejectDelete = true;
        const failedDel = store.deleteSession("s-a");
        await Bun.sleep(5);
        releaseDelete?.();
        await failedDel;
        await Bun.sleep(25);
        expect(store.activeSession()?.session_id).toBe("s-a");
        expect(store.timeline().some((e) => e.id === "a-init")).toBe(true);
        expect(store.toasts().some((t) => /delete denied/i.test(t.text))).toBe(true);

        // 2. delete(s-a) overlaps switchSession(s-b) -> s-b wins, and baseline+buffered events commit SYNCHRONOUSLY even if startViewTransition never flushes
        rejectDelete = false;
        const overlapDel = store.deleteSession("s-a");
        await Bun.sleep(5);
        await store.switchSession("s-b");
        await Bun.sleep(30);
        // Synchronous commit BEFORE any startViewTransition callback has executed
        expect(store.activeSession()?.session_id).toBe("s-b");
        expect(store.syncState()).toBe("live");
        expect(store.timeline().some((e) => e.kind === "user" && e.text === "Baseline B")).toBe(true);
        expect(store.timeline().some((e) => e.kind === "user" && e.text === "Post-cut event B")).toBe(true);

        releaseDelete?.();
        await overlapDel;
        await Bun.sleep(20);
        expect(store.activeSession()?.session_id).toBe("s-b");
        expect(store.timeline().some((e) => e.kind === "user" && e.text === "Baseline B")).toBe(true);
        expect(deferredVtCallbacks.length).toBe(0);

        // 3. Coherent LRU & failure retry:
        const src = "```mermaid\ngraph TD;\n```";
        // Failed request does NOT poison cache -> retry succeeds
        await store.requestMarkdownPresentation("doc-fail", src);
        expect(store.markdownPresentations()["doc-fail"]).toBeUndefined();
        await store.requestMarkdownPresentation("doc-fail", src);
        expect((store.markdownPresentations()["doc-fail"] as { lines?: string[] } | undefined)?.lines?.[0]).toBe("rendered:doc-fail");

        // Fill up to 200 total entries (199 more + doc-fail = 200)
        for (let i = 1; i <= 199; i++) {
          await store.requestMarkdownPresentation(`doc-${i}`, src);
        }
        // Hit doc-fail -> promotes it to MRU cleanly so doc-1 becomes oldest!
        const beforeHit = sent.filter((m) => m.method === "ui.render_markdown").length;
        await store.requestMarkdownPresentation("doc-fail", src);
        expect(sent.filter((m) => m.method === "ui.render_markdown").length).toBe(beforeHit);

        // Adding doc-200 evicts doc-1 (oldest), KEEPING doc-fail in BOTH dedup cache and markdownPresentations
        await store.requestMarkdownPresentation("doc-200", src);
        expect((store.markdownPresentations()["doc-fail"] as { lines?: string[] } | undefined)?.lines?.[0]).toBe("rendered:doc-fail");
        expect(store.markdownPresentations()["doc-1"]).toBeUndefined();
        // Re-requesting doc-fail takes 0 RPCs; re-requesting evicted doc-1 takes 1 RPC
        const afterEvictCount = sent.filter((m) => m.method === "ui.render_markdown").length;
        await store.requestMarkdownPresentation("doc-fail", src);
        expect(sent.filter((m) => m.method === "ui.render_markdown").length).toBe(afterEvictCount);
        await store.requestMarkdownPresentation("doc-1", src);
        expect(sent.filter((m) => m.method === "ui.render_markdown").length).toBe(afterEvictCount + 1);

        // 4. Repeated stream.failed is bounded by MAX_RECOVERY_RETRIES
        while (store.toasts().length > 0) {
          store.dismissToast(store.toasts()[0]!.id);
        }
        const subBeforeStreamFail = sent.filter((m) => m.method === "events.subscribe" && m.params?.session_id === "s-b").length;
        for (let i = 0; i < 4; i++) {
          ws.emit({ jsonrpc: "2.0", method: "stream.failed", params: { error: `drop-${i}` } });
        }
        await Bun.sleep(20);
        const subAfterStreamFail = sent.filter((m) => m.method === "events.subscribe" && m.params?.session_id === "s-b").length;
        expect(subAfterStreamFail - subBeforeStreamFail).toBe(3);
        expect(store.syncState()).toBe("error");
        expect(store.toasts().some((t) => /repeated retries/i.test(t.text))).toBe(true);

      store.stop();
        cleanup();
      });
      await dispose;
    } finally {
      (document as any).startViewTransition = origStartVT;
    }
  });

  test("updateQueuedInput scopes trust to updated item only and bare queue/changed invalidates stale attachmentsKnown/localReceipts", async () => {
    const sent: any[] = [];
    const updatesSent: any[] = [];
    let listQueueMode:
      | "fail"
      | "sibling_recovery"
      | "q1_plain"
      | "q1_replaced_img"
      | "local_plain_replaced_img"
      | "local_img_cleared_plain" = "fail";

    class P1ScenariosWs {
      static OPEN = 1;
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      close() {}
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emit(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        sent.push(msg);
        if (!msg.method) return;
        if (msg.method === "initialize") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.1",
                server: { name: "mare", version: "1.2.0" },
                capabilities: {
                  methods: ["session.list", "events.subscribe", "agent.get", "agent.list_queue", "agent.prompt", "agent.steer", "agent.update_queued"],
                  callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
                },
                session: { session_id: "s-p1", session_epoch: "ep-p1", name: "P1", cwd: "/repo", loaded: true },
              },
            }),
          );
          return;
        }
        if (msg.method === "session.list") {
          queueMicrotask(() =>
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [{ session_id: "s-p1", name: "P1", cwd: "/repo", loaded: true }], next_cursor: null } }),
          );
          return;
        }
        if (msg.method === "events.subscribe") {
          queueMicrotask(() =>
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "live", session_epoch: "ep-p1", seq: 1 } }),
          );
          return;
        }
        if (msg.method === "agent.get") {
          queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { busy: true, queued: 0 } }));
          return;
        }
        if (msg.method === "agent.prompt") {
          const isImg = Array.isArray(msg.params?.input);
          const inputId = isImg ? "q-local-img" : "q-local-plain";
          queueMicrotask(() =>
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { status: "queued", input_id: inputId } }),
          );
          return;
        }
        if (msg.method === "agent.update_queued") {
          updatesSent.push(msg.params);
          queueMicrotask(() => {
            // Core emits bare queue/changed right before returning single queue_view_item
            if (msg.params.input_id === "q-a") {
              this.emit({
                jsonrpc: "2.0",
                method: "event",
                params: {
                  type: "queue/changed",
                  seq: 10,
                  session_id: "s-p1",
                  data: {
                    items: [
                      { input_id: "q-b", client_id: "cli-b", lane: "follow_up", text: "Sibling B" },
                      { input_id: "q-a", client_id: "cli-a", lane: msg.params.lane ?? "steer", text: "Item A" },
                    ],
                  },
                },
              });
            }
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                input_id: msg.params.input_id,
                lane: msg.params.lane ?? "follow_up",
                text: typeof msg.params.input === "string" ? msg.params.input : msg.params.input_id === "q-a" ? "Item A" : "Updated",
                images: [],
              },
            });
          });
          return;
        }
        if (msg.method === "agent.list_queue") {
          queueMicrotask(() => {
            if (listQueueMode === "fail") {
              this.emit({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "queue failed" } });
              return;
            }
            if (listQueueMode === "sibling_recovery") {
              this.emit({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  data: [
                    { input_id: "q-b", client_id: "cli-b", lane: "follow_up", text: "Sibling B", images: [{ mime: "image/png", path: "/b.png", size: 42 }] },
                    { input_id: "q-a", client_id: "cli-a", lane: "steer", text: "Item A", images: [] },
                  ],
                },
              });
              return;
            }
            if (listQueueMode === "q1_plain") {
              this.emit({
                jsonrpc: "2.0",
                id: msg.id,
                result: { data: [{ input_id: "q-1", client_id: "cli-1", lane: "follow_up", text: "Shared text", images: [] }] },
              });
              return;
            }
            if (listQueueMode === "q1_replaced_img") {
              this.emit({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  data: [
                    {
                      input_id: "q-1",
                      client_id: "cli-2",
                      lane: "follow_up",
                      text: "Shared text",
                      images: [{ mime: "image/png", path: "/ext.png", size: 320 }],
                    },
                  ],
                },
              });
              return;
            }
            if (listQueueMode === "local_plain_replaced_img") {
              this.emit({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  data: [
                    {
                      input_id: "q-local-plain",
                      client_id: "cli-2",
                      lane: "follow_up",
                      text: "Local plain",
                      images: [{ mime: "image/png", path: "/added.png", size: 512 }],
                    },
                  ],
                },
              });
              return;
            }
            if (listQueueMode === "local_img_cleared_plain") {
              this.emit({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  data: [
                    {
                      input_id: "q-local-img",
                      client_id: "cli-2",
                      lane: "follow_up",
                      text: "Local with img",
                      images: [],
                    },
                  ],
                },
              });
              return;
            }
          });
          return;
        }
        queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
      }
    }

    let ws!: P1ScenariosWs;
    const dispose = createRoot(async (cleanup) => {
      const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => (ws = new P1ScenariosWs()) });
      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(30);

      // --- Scenario A: promoting q-a MUST NOT mark unknown sibling q-b as attachmentsKnown: true ----
      listQueueMode = "fail";
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "queue/changed",
          seq: 2,
          session_id: "s-p1",
          data: {
            items: [
              { input_id: "q-a", client_id: "cli-a", lane: "follow_up", text: "Item A" },
              { input_id: "q-b", client_id: "cli-b", lane: "follow_up", text: "Sibling B" },
            ],
          },
        },
      });
      await Bun.sleep(20);
      expect(store.queue().every((q) => q.attachmentsKnown === false)).toBe(true);
      expect(store.canEditQueuedItem(store.queue().find((q) => q.input_id === "q-b"))).toBe(false);

      await store.updateQueuedInput("q-a", { lane: "steer" });
      await Bun.sleep(20);
      const siblingB = store.queue().find((q) => q.input_id === "q-b");
      expect(siblingB?.attachmentsKnown).toBe(false);
      expect(store.canEditQueuedItem(siblingB)).toBe(false);
      await expect(store.updateQueuedInput("q-b", { text: "Overwrite B" })).rejects.toThrow(/metadata/i);

      // Sibling q-b still reconciles cleanly when agent.list_queue recovers
      listQueueMode = "sibling_recovery";
      await store.updateQueuedInput("q-a", { text: "Edited A" });
      await Bun.sleep(20);
      const siblingBRecovered = store.queue().find((q) => q.input_id === "q-b");
      expect(siblingBRecovered?.attachmentsKnown).toBe(true);
      expect(store.canEditQueuedItem(siblingBRecovered)).toBe(false);
      expect(store.canEditQueuedItem(store.queue().find((q) => q.input_id === "q-a"))).toBe(true);

      // --- Scenario B (part 1): confirmed q-1 externally mutated via bare queue/changed ----
      listQueueMode = "q1_plain";
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "queue/changed",
          seq: 11,
          session_id: "s-p1",
          data: { items: [{ input_id: "q-1", client_id: "cli-1", lane: "follow_up", text: "Shared text" }] },
        },
      });
      await Bun.sleep(20);
      expect(store.queue()[0]?.attachmentsKnown).toBe(true);
      expect(store.canEditQueuedItem(store.queue()[0])).toBe(true);

      // Client 2 replaces q-1 with an image (same text!), Core emits bare queue/changed
      const listBeforeFail = sent.filter((m) => m.method === "agent.list_queue").length;
      listQueueMode = "fail";
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "queue/changed",
          seq: 12,
          session_id: "s-p1",
          data: { items: [{ input_id: "q-1", client_id: "cli-2", lane: "follow_up", text: "Shared text" }] },
        },
      });
      await Bun.sleep(20);
      expect(sent.filter((m) => m.method === "agent.list_queue").length).toBe(listBeforeFail + 1);
      expect(store.queue()[0]?.attachmentsKnown).toBe(false);
      expect(store.canEditQueuedItem(store.queue()[0])).toBe(false);
      await expect(store.updateQueuedInput("q-1", { text: "Would drop img" })).rejects.toThrow();

      // Reconcile succeeds with byte-stripped image -> attachmentsKnown true, canEditQueuedItem still false
      listQueueMode = "q1_replaced_img";
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "queue/changed",
          seq: 13,
          session_id: "s-p1",
          data: { items: [{ input_id: "q-1", client_id: "cli-2", lane: "follow_up", text: "Shared text" }] },
        },
      });
      await Bun.sleep(20);
      expect(sent.filter((m) => m.method === "agent.list_queue").length).toBe(listBeforeFail + 2);
      expect(store.queue()[0]?.attachmentsKnown).toBe(true);
      expect(store.canEditQueuedItem(store.queue()[0])).toBe(false);

      // Empty queue/changed emits ZERO agent.list_queue calls
      const listBeforeEmpty = sent.filter((m) => m.method === "agent.list_queue").length;
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: { type: "queue/changed", seq: 14, session_id: "s-p1", data: { items: [] } },
      });
      await Bun.sleep(15);
      expect(sent.filter((m) => m.method === "agent.list_queue").length).toBe(listBeforeEmpty);

      // --- Scenario B (part 2): stale local receipt invalidated on bare queue/changed + authoritative diff ----
      await store.sendPrompt("Local plain");
      // One-shot initial bare queue/changed works cleanly with 0 list_queue calls
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "queue/changed",
          seq: 15,
          session_id: "s-p1",
          data: { items: [{ input_id: "q-local-plain", client_id: "c1", lane: "follow_up", text: "Local plain" }] },
        },
      });
      await Bun.sleep(15);
      expect(sent.filter((m) => m.method === "agent.list_queue").length).toBe(listBeforeEmpty);
      expect(store.canEditQueuedItem(store.queue()[0])).toBe(true);

      // Client 2 adds an image externally on q-local-plain -> second bare queue/changed triggers list_queue & wipes stale receipt
      listQueueMode = "local_plain_replaced_img";
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "queue/changed",
          seq: 16,
          session_id: "s-p1",
          data: { items: [{ input_id: "q-local-plain", client_id: "c2", lane: "follow_up", text: "Local plain" }] },
        },
      });
      await Bun.sleep(20);
      expect(sent.filter((m) => m.method === "agent.list_queue").length).toBe(listBeforeEmpty + 1);
      expect(store.canEditQueuedItem(store.queue()[0])).toBe(false);

      // Client 1 sends image -> Client 2 clears image to plain text (images: []) -> stale local image is dropped completely!
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: { type: "queue/changed", seq: 17, session_id: "s-p1", data: { items: [] } },
      });
      await Bun.sleep(5);
      await store.sendPrompt("Local with img", "prompt", [
        { id: "att-1", kind: "image", name: "a.png", mime: "image/png", size: 4, data: "QUJD" },
      ]);
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "queue/changed",
          seq: 18,
          session_id: "s-p1",
          data: { items: [{ input_id: "q-local-img", client_id: "c1", lane: "follow_up", text: "Local with img" }] },
        },
      });
      await Bun.sleep(10);
      expect(store.queue()[0]?.images?.length).toBe(1);

      listQueueMode = "local_img_cleared_plain";
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "queue/changed",
          seq: 19,
          session_id: "s-p1",
          data: { items: [{ input_id: "q-local-img", client_id: "c2", lane: "follow_up", text: "Local with img" }] },
        },
      });
      await Bun.sleep(20);
      expect(store.queue()[0]?.images ?? []).toEqual([]);
      expect(store.canEditQueuedItem(store.queue()[0])).toBe(true);
      await store.updateQueuedInput("q-local-img", { text: "Plain edit now" });
      expect(updatesSent[updatesSent.length - 1]?.input).toBe("Plain edit now");

      store.stop();
      cleanup();
    });
    await dispose;
  });

  test("targetIds short-circuits siblings with display prev.images across updateQueuedInput and recordLocalQueueReceipt, and update_queued authoritativeIds invalidates stale local receipts", async () => {
    let failListQueue = false;
    let promptSeq = 0;

    class QueueWs {
      static OPEN = 1;
      readyState = 1;
      private listeners: MockListenerMap = new Map();
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      close() {}
      open() {
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emit(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        if (!msg.method) return;
        if (msg.method === "initialize") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.1",
                server: { name: "mare", version: "1.2.0" },
                capabilities: {
                  methods: ["session.list", "events.subscribe", "agent.get", "agent.list_queue", "agent.prompt", "agent.update_queued"],
                  callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
                },
                session: { session_id: "s-d2", session_epoch: "ep-d2", name: "D2", cwd: "/repo", loaded: true },
              },
            }),
          );
          return;
        }
        if (msg.method === "session.list") {
          queueMicrotask(() =>
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [{ session_id: "s-d2", name: "D2", cwd: "/repo", loaded: true }], next_cursor: null } }),
          );
          return;
        }
        if (msg.method === "events.subscribe") {
          queueMicrotask(() =>
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "live", session_epoch: "ep-d2", seq: 1 } }),
          );
          return;
        }
        if (msg.method === "agent.get") {
          queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { busy: true, queued: 0 } }));
          return;
        }
        if (msg.method === "agent.list_queue") {
          queueMicrotask(() => {
            if (failListQueue) {
              this.emit({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "list failed" } });
            } else {
              this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } });
            }
          });
          return;
        }
        if (msg.method === "agent.prompt") {
          promptSeq += 1;
          const id = promptSeq === 1 ? "q-c" : "q-lane-srv";
          queueMicrotask(() =>
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { status: "queued", input_id: id } }),
          );
          return;
        }
        if (msg.method === "agent.update_queued") {
          const iid = msg.params.input_id;
          queueMicrotask(() => {
            if (iid === "q-lane-srv") {
              this.emit({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  input_id: "q-lane-srv",
                  lane: msg.params.lane ?? "steer",
                  text: "Lane local",
                  images: [{ mime: "image/png", path: "/srv.png", size: 222 }],
                },
              });
              return;
            }
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                input_id: iid,
                lane: msg.params.lane ?? "steer",
                text: "Sibling A",
                images: [],
              },
            });
          });
          return;
        }
        queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
      }
    }

    let ws!: QueueWs;
    const dispose = createRoot(async (cleanup) => {
      const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => (ws = new QueueWs()) });
      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(30);

      // Seed q-a (plain) and q-b (with usable local/prev image bytes), then emit bare queue/changed while list_queue fails
      // so q-b enters attachmentsKnown: false while still retaining display-only prev.images!
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "queue/changed",
          seq: 2,
          session_id: "s-d2",
          data: {
            items: [
              { input_id: "q-a", lane: "follow_up", text: "Sibling A", images: [] },
              { input_id: "q-b", lane: "follow_up", text: "Sibling B", images: [{ mime: "image/png", data: "QUJD" }] },
            ],
          },
        },
      });
      await Bun.sleep(10);
      expect(store.queue().every((q) => q.attachmentsKnown === true)).toBe(true);

      failListQueue = true;
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "queue/changed",
          seq: 3,
          session_id: "s-d2",
          data: {
            items: [
              { input_id: "q-a", lane: "follow_up", text: "Sibling A" },
              { input_id: "q-b", lane: "follow_up", text: "Sibling B" },
            ],
          },
        },
      });
      await Bun.sleep(20);
      const qBDisplay = store.queue().find((q) => q.input_id === "q-b");
      expect(qBDisplay?.attachmentsKnown).toBe(false);
      expect(qBDisplay?.images?.length).toBe(1);
      expect(store.canEditQueuedItem(qBDisplay)).toBe(false);

      // Case 1: updateQueuedInput(q-a, { lane: "steer" }) MUST NOT promote sibling q-b carrying display-only prev.images!
      await store.updateQueuedInput("q-a", { lane: "steer" });
      await Bun.sleep(15);
      const qBAfterUpdateA = store.queue().find((q) => q.input_id === "q-b");
      expect(qBAfterUpdateA?.attachmentsKnown).toBe(false);
      expect(qBAfterUpdateA?.images?.length).toBe(1);
      expect(store.canEditQueuedItem(qBAfterUpdateA)).toBe(false);

      // Case 2: unrelated C receives a prompt receipt (recordLocalQueueReceipt) -> sibling q-b STILL untouched!
      await store.sendPrompt("Unrelated C");
      await Bun.sleep(15);
      const qBAfterReceiptC = store.queue().find((q) => q.input_id === "q-b");
      expect(qBAfterReceiptC?.attachmentsKnown).toBe(false);
      expect(qBAfterReceiptC?.images?.length).toBe(1);
      expect(store.canEditQueuedItem(qBAfterReceiptC)).toBe(false);

      // Case 3: lane-only update_queued returning byte-less server images invalidates stale empty local receipt
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: { type: "queue/changed", seq: 4, session_id: "s-d2", data: { items: [] } },
      });
      await Bun.sleep(5);
      await store.sendPrompt("Lane local");
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "queue/changed",
          seq: 5,
          session_id: "s-d2",
          data: { items: [{ input_id: "q-lane-srv", lane: "follow_up", text: "Lane local" }] },
        },
      });
      await Bun.sleep(10);
      expect(store.canEditQueuedItem(store.queue()[0])).toBe(true);

      await store.updateQueuedInput("q-lane-srv", { lane: "steer" });
      await Bun.sleep(10);
      expect(store.queue()[0]?.attachmentsKnown).toBe(true);
      expect(store.queue()[0]?.images?.[0]?.path).toBe("/srv.png");
      expect(store.canEditQueuedItem(store.queue()[0])).toBe(false);
      await expect(store.updateQueuedInput("q-lane-srv", { text: "Would drop srv img" })).rejects.toThrow();

      store.stop();
      cleanup();
    });
    await dispose;
  });

  test("blocks !/!! shell-mode submissions across idle, busy steer, attachments, and ui.send_editor presence", async () => {
    const sentRpcs: Array<{ method: string; params: Record<string, unknown> | undefined }> = [];
    class ShellBlockWs extends StoreMockWs {
      override send(data: string) {
        const msg = JSON.parse(data);
        sentRpcs.push({ method: msg.method, params: msg.params });
        if (!msg.method) return;
        if (msg.method === "initialize") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.1",
                server: { name: "mare", version: "1.2.0" },
                capabilities: {
                  // Presence of ui.send_editor must NOT trigger unguarded shell fallback.
                  methods: ["agent.prompt", "agent.steer", "ui.send_editor", "commands.run"],
                  callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
                },
                session: { session_id: "s-sh", session_epoch: "ep-sh", cwd: "/repo", loaded: true },
              },
            }),
          );
          return;
        }
        if (msg.method === "events.subscribe") {
          queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "live", session_epoch: "ep-sh", seq: 1 } }));
          return;
        }
        if (msg.method === "agent.get") {
          queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { busy: false } }));
          return;
        }
        if (msg.method === "ui.attach") {
          queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { responder: true, snapshot: {} } }));
          return;
        }
        queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
      }
    }

    let ws!: ShellBlockWs;
    const dispose = createRoot(async (cleanup) => {
      const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => (ws = new ShellBlockWs()) });
      store.start();
      await Bun.sleep(0);
      ws.emitOpen();
      await Bun.sleep(20);

      const beforeCount = sentRpcs.length;

      // 1. Idle `!!secret` and `!git status`
      await expect(store.sendPrompt("!!secret token", "prompt")).rejects.toThrow();
      await expect(store.sendPrompt("  !git status", "prompt")).rejects.toThrow();

      // 2. Busy steer `!ls`
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: { type: "turn/started", seq: 2, session_id: "s-sh", data: { turn_id: "t-sh" } },
      });
      await Bun.sleep(5);
      await expect(store.sendPrompt("!!private-cmd", "steer")).rejects.toThrow();

      // 3. Even with attachments, `!!...` must never dispatch prompt/steer/send_editor/commands.run
      await expect(
        store.sendPrompt("!rm -rf tmp", "prompt", [{ id: "a1", kind: "file", name: "n.txt", mime: "text/plain", size: 1, textContent: "x" }]),
      ).rejects.toThrow();

      const dispatched = sentRpcs.slice(beforeCount).map((r) => r.method);
      expect(dispatched).toEqual([]);
      expect(store.toasts().some((t) => t.text.includes("blocked"))).toBe(true);

      store.stop();
      cleanup();
    });
    await dispose;
  });

  test("projects baseline timeline to current branch across leaf markers, multi-page forks, root rewind, partial cuts, custom attachments, and Changes aggregation", async () => {
    const msgEntry = (id: string, parent: string | null, role: "user" | "assistant", text: string) => ({
      type: "message",
      entry_id: id,
      parent_entry_id: parent,
      message: { role, content: [{ type: "text", text }] },
    });

    // 1. Replayed leaf marker + fork with abandoned edit tool excluded from both timeline and Changes aggregation
    const abandonedEditJournal = [
      msgEntry("e-root", null, "user", "root prompt"),
      {
        type: "message",
        entry_id: "e-old-a",
        parent_entry_id: "e-root",
        message: {
          role: "assistant",
          content: [{ type: "tool_call", id: "tc-old", name: "write", arguments: { path: "abandoned.ts", content: "old" } }],
        },
      },
      {
        type: "message",
        entry_id: "e-old-r",
        parent_entry_id: "e-old-a",
        message: { role: "tool_result", tool_call_id: "tc-old", content: [{ type: "text", text: "wrote abandoned" }] },
      },
      { type: "custom", custom_type: "ui/card", at_entry_id: "e-old-r", display: true, data: { title: "Old Branch Card", markdown: "abandoned card" } },
      { type: "custom", custom_type: "ui/card", at_entry_id: "e-root", display: true, data: { title: "Kept Card", markdown: "root card" } },
      { type: "leaf", target_entry_id: "e-root" },
      {
        type: "message",
        entry_id: "e-new-a",
        parent_entry_id: "e-root",
        message: {
          role: "assistant",
          content: [{ type: "tool_call", id: "tc-new", name: "write", arguments: { path: "kept.ts", content: "new" } }],
        },
      },
      {
        type: "message",
        entry_id: "e-new-r",
        parent_entry_id: "e-new-a",
        message: { role: "tool_result", tool_call_id: "tc-new", content: [{ type: "text", text: "wrote kept" }] },
      },
    ];

    // Legacy host without retained.leaf_entry_id
    const legacyProjected = buildTimelineFromBaseline(abandonedEditJournal, []);
    expect(legacyProjected.some((e) => e.kind === "user" && e.text === "root prompt")).toBe(true);
    expect(legacyProjected.some((e) => e.kind === "notice" && e.title === "Kept Card")).toBe(true);
    expect(legacyProjected.some((e) => e.kind === "notice" && e.title === "Old Branch Card")).toBe(false);
    expect(aggregateTimelineFileChanges(legacyProjected).map((f) => f.path)).toEqual(["kept.ts"]);

    // 2. Explicit rewind to root (leaf_entry_id: null and legacy type:"leaf" target:null) yields empty active timeline
    expect(buildTimelineFromBaseline(abandonedEditJournal, [], { hasLeafEntryId: true, leafEntryId: null })).toEqual([]);
    expect(buildTimelineFromBaseline([...abandonedEditJournal, { type: "leaf", target_entry_id: null }], [])).toEqual([]);

    // 3. Partial tail cut with missing ancestor keeps reachable tail and excludes abandoned sibling in tail
    const partialTail = [
      msgEntry("e-sibling-abandoned", "e-pretail", "assistant", "abandoned sibling"),
      msgEntry("e-tail-1", "e-pretail", "user", "tail question"),
      msgEntry("e-tail-2", "e-tail-1", "assistant", "tail answer"),
    ];
    const partialRes = buildTimelineFromBaseline(partialTail, [], { hasLeafEntryId: true, leafEntryId: "e-tail-2" });
    expect(partialRes.map((e) => (e.kind === "user" ? e.text : e.kind === "assistant" ? (e.blocks[0] as any).text : ""))).toEqual([
      "tail question",
      "tail answer",
    ]);

    // 4. Multi-page store snapshot hydration respects retained.leaf_entry_id across baseline.read pages
    class MultiPageForkWs extends StoreMockWs {
      override send(data: string) {
        const msg = JSON.parse(data);
        if (!msg.method) return;
        if (msg.method === "initialize") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.1",
                server: { name: "mare", version: "1.2.0" },
                capabilities: { methods: ["baseline.read"], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
                session: { session_id: "s-mp", session_epoch: "ep-mp", cwd: "/repo", loaded: true },
              },
            }),
          );
          return;
        }
        if (msg.method === "events.subscribe") {
          queueMicrotask(() => {
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "snapshot", session_epoch: "ep-mp" } });
            this.emit({
              jsonrpc: "2.0",
              method: "snapshot",
              params: {
                session_id: "s-mp",
                session_epoch: "ep-mp",
                seq: 10,
                baseline_id: "b-mp",
                parts: ["entries"],
                retained: { state: "idle", leaf_entry_id: "m-branch2" },
              },
            });
          });
          return;
        }
        if (msg.method === "baseline.read") {
          const cursor = msg.params?.cursor;
          if (!cursor) {
            queueMicrotask(() =>
              this.emit({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  data: [msgEntry("m-root", null, "user", "start"), msgEntry("m-old", "m-root", "assistant", "rewound away")],
                  next_cursor: "p2",
                },
              }),
            );
          } else {
            queueMicrotask(() =>
              this.emit({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  data: [{ type: "leaf", target_entry_id: "m-root" }, msgEntry("m-branch2", "m-root", "assistant", "active fork answer")],
                  next_cursor: null,
                },
              }),
            );
          }
          return;
        }
        if (msg.method === "ui.attach") {
          queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { responder: true, snapshot: {} } }));
          return;
        }
        queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
      }
    }
    let ws!: MultiPageForkWs;
    const dispose = createRoot(async (cleanup) => {
      const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => (ws = new MultiPageForkWs()) });
      store.start();
      await Bun.sleep(0);
      ws.emitOpen();
      await Bun.sleep(30);
      const renderedText = JSON.stringify(store.timeline());
      expect(renderedText).toContain("active fork answer");
      expect(renderedText).not.toContain("rewound away");
      store.stop();
      cleanup();
    });
    await dispose;
  });

  test("handles dropped recovery, omitted/truncated completions, agent.get race guards, interleaved offsets, status/changed events, and presentation ordering", async () => {
    // 1. interleaved baseline active_items cumulative offset + omitted & truncated item/completed
    const entries = buildTimelineFromBaseline([], [
      {
        item_id: "m-int",
        item: { item_id: "m-int", type: "assistant_message", message: { role: "assistant", content: [] } },
        content: [
          { kind: "text", text: "A", offset: 1 },
          { kind: "tool_call", id: "tc-i", name: "bash" },
          { kind: "text", text: "B", offset: 1 },
        ],
      },
      {
        item_id: "tc-streamed",
        item: { item_id: "tc-streamed", type: "tool_call", call_id: "c-stream", name: "read" },
        content: [{ kind: "tool_output", text: "full streamed tool output exceeding bound", offset: 39 }],
      },
    ]);
    const rCont = applyTimelineEvent(entries, {
      type: "item/delta",
      seq: 1,
      data: { item_id: "m-int", kind: "text", delta: "C", offset: 2 },
    });
    expect(rCont.offsetMismatch).toBe(false);
    const rGap = applyTimelineEvent(entries, {
      type: "item/delta",
      seq: 2,
      data: { item_id: "m-int", kind: "text", delta: "Z", offset: 9 },
    });
    expect(rGap.offsetMismatch).toBe(true);

    // Truncated final completion must not overwrite longer streamed text or tool output
    applyTimelineEvent(entries, {
      type: "item/completed",
      seq: 3,
      data: {
        item_id: "m-int",
        status: "completed",
        truncated: true,
        item: {
          type: "assistant_message",
          message: { role: "assistant", content: [{ type: "text", text: "A", truncated: true }, { type: "text", text: "X", truncated: true }] },
        },
      },
    });
    const mInt = entries.find((e) => e.id === "m-int");
    expect(mInt?.kind === "assistant" && !mInt.streaming).toBe(true);
    expect(mInt?.kind === "assistant" && mInt.blocks.filter((b) => b.type === "text").map((b: any) => b.text)).toEqual(["A", "BC"]);

    // item_omitted: true (missing item) finalizes tool_call cleanly without wiping streamed output
    applyTimelineEvent(entries, {
      type: "item/completed",
      seq: 4,
      data: { item_id: "tc-streamed", status: "completed", item_omitted: true },
    });
    const tcStream = entries.find((e) => e.id === "tc-streamed");
    expect(tcStream?.kind === "tool_call" && tcStream.tool.status).toBe("completed");
    expect(tcStream?.kind === "tool_call" && tcStream.tool.output).toBe("full streamed tool output exceeding bound");

    // 2. Store: dropped recovery, agent.get race vs turn/started + selectEffort + queue/changed, status/changed event, ui.markdown_changed vs ui.render_markdown
    let releaseAgentGet: (() => void) | null = null;
    let releaseSetEffort: (() => void) | null = null;
    let releaseRenderMarkdown: (() => void) | null = null;
    let subscribeCalls = 0;
    let renderMarkdownCalls = 0;

    class ReconcileWs extends StoreMockWs {
      override send(data: string) {
        const msg = JSON.parse(data);
        if (!msg.method) return;
        if (msg.method === "initialize") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.1",
                server: { name: "mare", version: "1.2.0" },
                capabilities: { methods: ["ui.render_markdown", "llm.set_effort"], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
                session: { session_id: "s-rec", session_epoch: "ep-rec", cwd: "/repo", loaded: true },
              },
            }),
          );
          return;
        }
        if (msg.method === "events.subscribe") {
          subscribeCalls += 1;
          queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "live", session_epoch: "ep-rec", seq: 1 } }));
          return;
        }
        if (msg.method === "agent.get") {
          releaseAgentGet = () =>
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { busy: false, effort: "low", queued: 0 } });
          return;
        }
        if (msg.method === "llm.set_effort") {
          releaseSetEffort = () => this.emit({ jsonrpc: "2.0", id: msg.id, result: {} });
          return;
        }
        if (msg.method === "ui.list_markdown_presenters") {
          queueMicrotask(() =>
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [{ language: "mermaid" }] } }),
          );
          return;
        }
        if (msg.method === "ui.render_markdown") {
          renderMarkdownCalls += 1;
          releaseRenderMarkdown = () =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                document_id: msg.params.document_id,
                source: msg.params.source,
                session_id: "s-rec",
                session_epoch: "ep-rec",
                render_seq: 1,
                revision: 1,
                enhanced: false,
                pending: 1,
                node: { type: "text", text: "initial" },
                expanded_node: null,
              },
            });
          return;
        }
        if (msg.method === "ui.attach") {
          queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { responder: true, snapshot: {} } }));
          return;
        }
        queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
      }
    }

    let ws!: ReconcileWs;
    const dispose = createRoot(async (cleanup) => {
      const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => (ws = new ReconcileWs()) });
      store.start();
      await Bun.sleep(0);
      ws.emitOpen();
      await Bun.sleep(15);

      // Deliver live turn/started, queue/changed, and effort change WHILE agent.get is still in flight
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: { type: "turn/started", seq: 2, session_id: "s-rec", data: { turn_id: "t-live" } },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: { type: "queue/changed", seq: 3, session_id: "s-rec", data: { items: [{ input_id: "q-live", lane: "steer", text: "queued" }] } },
      });
      const effP = store.selectEffort("high", "session");
      releaseSetEffort!();
      await effP;

      // Resolve stale agent.get(busy: false, effort: low, queued: 0) -> must NOT clobber newer state
      releaseAgentGet!();
      await Bun.sleep(10);
      expect(store.busy()).toBe(true);
      expect(store.activeTurnId()).toBe("t-live");
      expect(store.currentEffort()).toBe("high");
      expect(store.queue().map((q) => q.input_id)).toEqual(["q-live"]);

      // status/changed inside event envelope updates hostStatus
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: { type: "status/changed", seq: 4, session_id: "s-rec", data: { state: "busy", message: "Working", cwd: "/repo" } },
      });
      await Bun.sleep(5);
      expect(store.hostStatus()?.state as string).toBe("busy");
      expect(store.hostStatus()?.message).toBe("Working");

      // ui.markdown_changed (enhanced: true, pending: 0) arrives BEFORE in-flight ui.render_markdown reply (enhanced: false, pending: 1)
      const mdReq = store.requestMarkdownPresentation("doc-1", "```mermaid\ngraph TD;\nA-->B\n```");
      await Bun.sleep(5);
      ws.emit({
        jsonrpc: "2.0",
        method: "ui.markdown_changed",
        params: {
          document_id: "doc-1",
          source: "```mermaid\ngraph TD;\nA-->B\n```",
          session_id: "s-rec",
          session_epoch: "ep-rec",
          render_seq: 1,
          revision: 1,
          enhanced: true,
          pending: 0,
          node: { type: "text", text: "enhanced-svg" },
          expanded_node: null,
        },
      });
      releaseRenderMarkdown!();
      await mdReq;
      expect(store.markdownPresentations()["doc-1"]?.enhanced).toBe(true);
      expect(store.markdownPresentations()["doc-1"]?.pending).toBe(0);
      // Cache hit preserves key without re-fetching initial unenhanced presentation
      await store.requestMarkdownPresentation("doc-1", "```mermaid\ngraph TD;\nA-->B\n```");
      expect(renderMarkdownCalls).toBe(1);

      // dropped notification triggers recovery events.subscribe
      const subsBeforeDrop = subscribeCalls;
      ws.emit({ jsonrpc: "2.0", method: "dropped", params: { count: 3, session_id: "s-rec", session_epoch: "ep-rec" } });
      await Bun.sleep(15);
      expect(subscribeCalls).toBeGreaterThan(subsBeforeDrop);

      store.stop();
      cleanup();
    });
    await dispose;
  });

  test("recovers failed switchSession, clears UI on reconnect target change, prunes deleted session when session.list fails, and sends epoch/turn guards", async () => {
    const rpcs: Array<{ method: string; params: Record<string, unknown> | undefined }> = [];
    let holdS1BaselineRead: (() => void) | null = null;
    let failLoadS2 = true;
    let failLoadS1OnReconnect = false;
    let failListAfterDelete = false;
    let sessionLoadS1Calls = 0;

    class TransitionGuardWs extends StoreMockWs {
      override send(data: string) {
        const msg = JSON.parse(data);
        if (msg.method) rpcs.push({ method: msg.method, params: msg.params });
        if (!msg.method) return;
        const older = olderMareReply(msg);
        if (older) return queueMicrotask(() => this.emit(older));
        if (msg.method === "initialize") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.1",
                server: { name: "mare", version: "1.2.0" },
                capabilities: {
                  methods: ["session.list_items", "baseline.read", "agent.steer", "agent.update_queued"],
                  callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
                },
                session: failLoadS1OnReconnect
                  ? { session_id: "s2", session_epoch: "ep2", cwd: "/repo", loaded: true }
                  : { session_id: "s1", session_epoch: "ep1", cwd: "/repo", loaded: true },
              },
            }),
          );
          return;
        }
        if (msg.method === "session.list") {
          if (failListAfterDelete) {
            queueMicrotask(() =>
              this.emit({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "list failed" } }),
            );
            return;
          }
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data: [
                  { session_id: "s1", session_epoch: "ep1", cwd: "/repo", loaded: true },
                  { session_id: "s2", session_epoch: "ep2", cwd: "/repo", loaded: false },
                ],
                next_cursor: null,
              },
            }),
          );
          return;
        }
        if (msg.method === "session.load") {
          const sid = msg.params?.session_id;
          if (sid === "s1") {
            sessionLoadS1Calls += 1;
            if (failLoadS1OnReconnect) {
              queueMicrotask(() =>
                this.emit({ jsonrpc: "2.0", id: msg.id, error: { code: -32001, message: "s1 missing" } }),
              );
              return;
            }
          }
          if (sid === "s2" && failLoadS2) {
            queueMicrotask(() =>
              this.emit({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "load s2 boom" } }),
            );
            return;
          }
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { session_id: sid, session_epoch: sid === "s2" ? "ep2" : "ep1", cwd: "/repo", loaded: true },
            }),
          );
          return;
        }
        if (msg.method === "events.subscribe") {
          const sid = msg.params?.session_id;
          const mode = sid === "s1" && !failLoadS1OnReconnect ? "snapshot" : "live";
          queueMicrotask(() => {
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode, session_epoch: sid === "s2" ? "ep2" : "ep1", seq: 1 } });
            if (mode === "snapshot") {
              this.emit({
                jsonrpc: "2.0",
                method: "snapshot",
                params: {
                  session_id: "s1",
                  session_epoch: "ep1",
                  seq: 5,
                  baseline_id: "b-s1",
                  parts: ["entries"],
                  retained: { state: "running", active_turn: { turn_id: "t-s1" } },
                },
              });
            }
          });
          return;
        }
        if (msg.method === "baseline.read") {
          const replyBaseline = () =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { data: [{ type: "message", entry_id: "e-s1", message: { role: "user", content: [{ type: "text", text: "S1 recovered text" }] } }], next_cursor: null },
            });
          if (!holdS1BaselineRead) {
            // Hold first s1 baseline.read so switchSession interrupts it
            holdS1BaselineRead = replyBaseline;
          } else {
            queueMicrotask(replyBaseline);
          }
          return;
        }
        if (msg.method === "session.list_items") {
          const sid = msg.params?.session_id;
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data: sid === "s2" ? [{ item_id: "i-s2", type: "user_message", message: { role: "user", content: [{ type: "text", text: "S2 clean item" }] } }] : [],
              },
            }),
          );
          return;
        }
        if (msg.method === "session.delete") {
          queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: {} }));
          return;
        }
        if (msg.method === "agent.steer") {
          queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { input_id: "st-1" } }));
          return;
        }
        if (msg.method === "agent.update_queued") {
          queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { input_id: msg.params.input_id, lane: msg.params.lane ?? "steer", text: "q" } }));
          return;
        }
        if (msg.method === "ui.attach") {
          queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { responder: true, snapshot: {} } }));
          return;
        }
        queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
      }
    }

    let ws!: TransitionGuardWs;
    const dispose = createRoot(async (cleanup) => {
      const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => (ws = new TransitionGuardWs()) });
      store.start();
      await Bun.sleep(0);
      ws.emitOpen();
      await Bun.sleep(20);

      // Interrupt s1's in-flight baseline.read with a failing switchSession("s2")
      expect(store.syncState()).toBe("syncing");
      await store.switchSession("s2");
      holdS1BaselineRead?.();
      await Bun.sleep(30);

      expect(store.activeSession()?.session_id).toBe("s1");
      expect(store.syncState()).toBe("live");
      expect(store.busy()).toBe(true);
      expect(store.activeTurnId()).toBe("t-s1");
      expect(store.timeline().some((e) => e.kind === "user" && e.text === "S1 recovered text")).toBe(true);

      // agent.steer carries expected_turn_id, agent.update_queued carries expected_epoch
      await store.sendPrompt("steer s1", "steer");
      const steerCall = [...rpcs].reverse().find((r) => r.method === "agent.steer");
      expect(steerCall?.params?.expected_turn_id).toBe("t-s1");
      expect(steerCall?.params?.expected_epoch).toBe("ep1");

      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: { type: "queue/changed", seq: 6, session_id: "s1", data: { items: [{ input_id: "q-ep", lane: "follow_up", text: "q" }] } },
      });
      await Bun.sleep(5);
      await store.updateQueuedInput("q-ep", { lane: "steer" });
      const updCall = [...rpcs].reverse().find((r) => r.method === "agent.update_queued");
      expect(updCall?.params?.expected_epoch).toBe("ep1");

      // reconnect cross-session leak: disconnect s1 -> reconnect where load(s1) fails -> s1 timeline cleared before s2 hydrates
      failLoadS2 = false;
      failLoadS1OnReconnect = true;
      (ws as any).listeners.get("close")?.forEach((fn: any) => fn({ code: 1006, reason: "drop" }));
      await Bun.sleep(15);
      store.reconnect();
      await Bun.sleep(5);
      ws.emitOpen();
      await Bun.sleep(40);
      expect(store.activeSession()?.session_id).toBe("s2");
      expect(sessionLoadS1Calls).toBeGreaterThanOrEqual(1);
      expect(store.timeline().some((e) => JSON.stringify(e).includes("S1 recovered text"))).toBe(false);
      expect(store.timeline().some((e) => JSON.stringify(e).includes("S2 clean item"))).toBe(true);

      // session.list_items passed expected_epoch: "ep2"
      const listItemsCall = [...rpcs].reverse().find((r) => r.method === "session.list_items");
      expect(listItemsCall?.params?.expected_epoch).toBe("ep2");

      // deleting s2 while session.list fails prunes s2 locally so fallback selects s1 instead of deleted s2
      failLoadS1OnReconnect = false;
      failListAfterDelete = true;
      await store.deleteSession("s2");
      await Bun.sleep(30);
      expect(store.activeSession()?.session_id).toBe("s1");

      store.stop();
      cleanup();
    });
    await dispose;
  });
});

describe("session switching, close-if-unused, overlays, and queued-turn fixes", () => {
  class SessionMockWs implements WebSocketLike {
    readyState = 1;
    sent: any[] = [];
    private listeners: MockListenerMap = new Map();
    onSend?: (msg: any, emit: (payload: unknown) => void) => void;
    addEventListener(type: string, fn: (ev: any) => void) {
      addMockListener(this.listeners, type, fn);
    }
    removeEventListener(type: string, fn: (ev: any) => void) {
      removeMockListener(this.listeners, type, fn);
    }
    open() {
      this.listeners.get("open")?.forEach((fn) => fn({}));
    }
    emit(msg: unknown) {
      this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
    }
    send(raw: string) {
      const msg = JSON.parse(raw);
      this.sent.push(msg);
      if (this.onSend) {
        this.onSend(msg, (p) => this.emit(p));
      }
    }
    close() {
      this.readyState = 3;
    }
  }

  test("closeOverlay sends ui.close_overlay with opening_id/title, filters stale open:false, and non-responder viewer dismisses locally", async () => {
    const ws = new SessionMockWs();
    let responderMode = true;
    let snapshotOverlays: any[] = [];
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => ws,
      persistTabSession: true,
    });
    try {
      sessionStorage.clear();
      ws.onSend = (msg, emit) => {
        if (!msg.method) return;
        const reply = (result: unknown) =>
          queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.3.0" },
            capabilities: {
              methods: [
                "ui.attach",
                "ui.close_overlay",
                "session.list",
                "session.load",
                "events.subscribe",
                "status.get",
                "theme.get",
                "llm.list_models",
                "llm.get_model",
                "commands.list",
                "usage.get",
                "permissions.get",
                "permissions.list",
                "options.get",
                "ui.list_markdown_presenters",
                "subagent.list",
                "agent.get",
                "agent.list_queue",
              ],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s1", session_epoch: "ep1", name: "One", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "ui.attach") {
          reply({
            session_id: msg.params.session_id,
            session_epoch: "ep1",
            responder: responderMode,
            takeover: [],
            snapshot: { widgets: [], statuses: [], overlays: snapshotOverlays },
          });
        } else if (msg.method === "ui.close_overlay") {
          reply({
            session_id: msg.params.session_id,
            closed: true,
            title: msg.params.title,
            opening_id: msg.params.opening_id,
          });
        } else if (msg.method === "session.load") {
          reply({ session_id: msg.params.session_id, session_epoch: "ep-s2", name: "Two", cwd: "/repo", loaded: true });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: "ep1", seq: 1 });
        } else if (msg.method === "status.get") {
          reply({ state: "idle", message: "", cwd: "/repo", seq: 1 });
        } else if (msg.method === "theme.get") {
          reply({ appearance: "dark", revision: 1, styles: {} });
        } else {
          reply({ data: [] });
        }
      };

      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(35);

      // 1. Open Help (ov-1) then replace with Status (ov-2); delayed open:false for ov-1 must NOT close ov-2
      ws.emit({
        jsonrpc: "2.0",
        method: "ui.overlay",
        params: { session_id: "s1", title: "Help", open: true, opening_id: "ov-1", node: { type: "text", text: "Help" } },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "ui.overlay",
        params: { session_id: "s1", title: "Status", open: true, opening_id: "ov-2", node: { type: "text", text: "Status" } },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "ui.overlay",
        params: { session_id: "s1", title: "Help", open: false, opening_id: "ov-1" },
      });
      await Bun.sleep(10);
      expect(store.overlay()?.opening_id).toBe("ov-2");
      expect(store.overlay()?.title).toBe("Status");

      // 2. Responder closeOverlay sends ui.close_overlay with exact session_id, title, opening_id
      store.closeOverlay({ session_id: "s1", title: "Status", opening_id: "ov-2" });
      await Bun.sleep(15);
      expect(store.overlay()).toBeNull();
      const closeReq = ws.sent.find((m) => m.method === "ui.close_overlay");
      expect(closeReq?.params).toEqual({
        session_id: "s1",
        title: "Status",
        opening_id: "ov-2",
      });
      expect(closeReq?.params?.expected_epoch).toBeUndefined();

      // 3. Non-responder viewer dismisses locally without calling ui.close_overlay, and same opening_id stays hidden on snapshot replay
      responderMode = false;
      snapshotOverlays = [
        { session_id: "s1", title: "Help", open: true, opening_id: "ov-3", node: { type: "text", text: "Viewer help" } },
      ];
      await store.switchSession("s1");
      await store.switchSession("s2");
      await store.switchSession("s1");
      await Bun.sleep(25);
      expect(store.uiResponder()).toBe(false);
      expect(store.overlay()?.opening_id).toBe("ov-3");

      const closeCallsBefore = ws.sent.filter((m) => m.method === "ui.close_overlay").length;
      store.closeOverlay();
      await Bun.sleep(10);
      expect(store.overlay()).toBeNull();
      expect(ws.sent.filter((m) => m.method === "ui.close_overlay").length).toBe(closeCallsBefore);

      // Re-attach snapshot with same ov-3 does NOT replay dismissed overlay
      await store.switchSession("s2");
      await store.switchSession("s1");
      await Bun.sleep(25);
      expect(store.overlay()).toBeNull();

      // New opening_id ov-4 opens cleanly even though title is still "Help"
      snapshotOverlays = [
        { session_id: "s1", title: "Help", open: true, opening_id: "ov-4", node: { type: "text", text: "New help" } },
      ];
      await store.switchSession("s2");
      await store.switchSession("s1");
      await Bun.sleep(25);
      expect(store.overlay()?.opening_id).toBe("ov-4");
    } finally {
      store.stop();
      sessionStorage.clear();
      localStorage.clear();
    }
  });

  test("failed ui.attach on s2 scopes callback cleanup strictly to s2 and preserves s1 open approval & callbacks", async () => {
    const ws = new SessionMockWs();
    const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => ws });
    let s1CustomAborted = false;
    let s2CustomAborted = false;
    store.rpc.onCallback("ui.custom_test", (params: { tag?: string }, { signal }) => {
      return new Promise((resolve) => {
        signal.addEventListener("abort", () => {
          if (params?.tag === "s1") s1CustomAborted = true;
          if (params?.tag === "s2") s2CustomAborted = true;
          resolve({ cancelled: true });
        });
      });
    });

    let failNextAttachFor: string | null = null;
    let releaseAttachS2 = null as (() => void) | null;
    ws.onSend = (msg, emit) => {
      if (!msg.method) return;
      const reply = (result: unknown) => queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
      if (msg.method === "initialize") {
        reply({
          protocol_version: "3.1",
          server: { name: "mare", version: "1.3.0" },
          capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
          session: { session_id: "s1", session_epoch: "ep1", cwd: "/repo", loaded: true },
        });
      } else if (msg.method === "ui.attach") {
        if (failNextAttachFor && msg.params?.session_id === failNextAttachFor) {
          releaseAttachS2 = () =>
            emit({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "attach denied on s2" } });
          return;
        }
        reply({ session_id: msg.params.session_id, session_epoch: "ep1", responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } });
      } else if (msg.method === "session.load") {
        reply({ session_id: msg.params.session_id, session_epoch: "ep2", cwd: "/repo", loaded: true });
      } else if (msg.method === "events.subscribe") {
        reply({ mode: "live", session_epoch: msg.params?.session_id === "s2" ? "ep2" : "ep1", seq: 1 });
      } else if (msg.method === "status.get") {
        reply({ state: "idle", message: "", cwd: "/repo", seq: 1 });
      } else if (msg.method === "theme.get") {
        reply({ appearance: "dark", revision: 1, styles: {} });
      } else {
        reply({ data: [] });
      }
    };

    store.start();
    await Bun.sleep(0);
    ws.open();
    await Bun.sleep(30);

    // Trigger pending approval, confirm, and custom callback belonging to s1
    ws.emit({
      jsonrpc: "2.0",
      id: 901,
      method: "approval.request",
      params: { session_id: "s1", kind: "tool", cwd: "/repo", tool: "bash", command: "ls" },
    });
    ws.emit({
      jsonrpc: "2.0",
      id: 902,
      method: "ui.confirm",
      params: { session_id: "s1", prompt: "Keep s1 open?" },
    });
    ws.emit({
      jsonrpc: "2.0",
      id: 903,
      method: "ui.custom_test",
      params: { session_id: "s1", tag: "s1" },
    });
    await Bun.sleep(10);
    expect(store.pendingApprovals().length).toBe(1);
    expect(store.pendingDialogs().length).toBe(1);

    // Switch to s2 where ui.attach fails AND s2 has its own callback in flight during attach
    failNextAttachFor = "s2";
    const sw = store.switchSession("s2");
    await Bun.sleep(10);
    ws.emit({
      jsonrpc: "2.0",
      id: 904,
      method: "ui.custom_test",
      params: { session_id: "s2", tag: "s2" },
    });
    await Bun.sleep(5);
    releaseAttachS2?.();
    await sw;
    await Bun.sleep(25);

    expect(store.pendingApprovals().map((a) => a.rpcId)).toEqual([901]);
    expect(store.pendingDialogs().map((d) => d.rpcId)).toEqual([902]);
    expect(s1CustomAborted).toBe(false);
    expect(s2CustomAborted).toBe(true);
    expect(ws.sent.some((m) => m.id === 901)).toBe(false);
    expect(ws.sent.some((m) => m.id === 902)).toBe(false);

    store.stop();
  });

  test("coalesces createSession, blocks in-flight prompt/rename bleed, handles /new & /clear, closes idle sessions, deletes unsaved & sanitizes lock errors, suppresses duplicate slash JSON toasts, and persists per-tab sessionStorage", async () => {
    const ws = new SessionMockWs();
    let releaseCreate = null as (() => void) | null;
    let createSeq = 0;
    let sessionDeleteMode: "ok" | "missing_unsaved" | "locked_path" = "ok";
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => ws,
      persistTabSession: true,
    });

    try {
      sessionStorage.clear();
      localStorage.clear();
      ws.onSend = (msg, emit) => {
        if (!msg.method) return;
        const reply = (result: unknown) => queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.3.0" },
            capabilities: {
              methods: [
                "session.create",
                "session.load",
                "session.close",
                "session.delete",
                "session.fork",
                "session.list",
                "session.update",
                "agent.prompt",
                "agent.cancel",
                "commands.run",
                "events.subscribe",
                "ui.attach",
                "ui.close_overlay",
              ],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s-init", session_epoch: "ep-init", name: "Initial", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "session.create") {
          createSeq += 1;
          const sid = `s-new-${createSeq}`;
          const doResolve = () =>
            emit({ jsonrpc: "2.0", id: msg.id, result: { session_id: sid, session_epoch: `ep-${sid}`, name: "", cwd: "/repo", loaded: true } });
          if (createSeq === 1) {
            releaseCreate = doResolve;
          } else {
            queueMicrotask(doResolve);
          }
        } else if (msg.method === "session.load") {
          const sid = msg.params.session_id;
          reply({ session_id: sid, session_epoch: `ep-${sid}`, name: sid, cwd: "/repo", loaded: true });
        } else if (msg.method === "session.fork") {
          reply({ session_id: "s-cloned", session_epoch: "ep-cloned", name: "Cloned", cwd: "/repo", loaded: true });
        } else if (msg.method === "session.close") {
          reply({ session_id: msg.params.session_id, closed: true });
        } else if (msg.method === "session.delete") {
          if (sessionDeleteMode === "missing_unsaved") {
            queueMicrotask(() =>
              emit({
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32000, message: `no session matches ${msg.params.session_id}`, data: { code: "unknown_session" } },
              }),
            );
          } else if (sessionDeleteMode === "locked_path") {
            queueMicrotask(() =>
              emit({
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32000, message: "session is already open in this process: /Users/alice/.mare/sessions/secret.jsonl" },
              }),
            );
          } else {
            reply({ ok: true });
          }
        } else if (msg.method === "session.list") {
          reply({
            data: [
              { session_id: "s-init", name: "Initial", cwd: "/repo", loaded: false, leaf_entry_id: "leaf-init" },
              { session_id: "s-other", name: "Other", cwd: "/repo", loaded: false, leaf_entry_id: "leaf-other" },
            ],
            next_cursor: null,
          });
        } else if (msg.method === "commands.run") {
          if (msg.params.line === "/status") {
            emit({
              jsonrpc: "2.0",
              method: "ui.overlay",
              params: { session_id: msg.params.session_id, title: "Status", open: true, opening_id: "ov-cmd", node: { type: "text", text: "ok" } },
            });
            reply({ result: { status: "completed", checks: [{ name: "raw-json-should-not-toast" }] } });
          } else if (msg.params.line === "/hooks list") {
            emit({
              jsonrpc: "2.0",
              method: "ui.notify",
              params: { text: "2 hooks registered", level: "info" },
            });
            reply({ result: "2 hooks registered" });
          } else {
            reply({ result: { ok: true, nested: [1, 2, 3] } });
          }
        } else if (msg.method === "agent.prompt") {
          reply({ status: "started", input_id: "in-1" });
        } else if (msg.method === "agent.cancel") {
          reply({ ok: true });
        } else if (msg.method === "ui.attach") {
          const ep = msg.params.session_id === "s-init" ? "ep-init" : `ep-${msg.params.session_id}`;
          reply({ session_id: msg.params.session_id, session_epoch: ep, responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } });
        } else if (msg.method === "events.subscribe") {
          const ep = msg.params.session_id === "s-init" ? "ep-init" : `ep-${msg.params.session_id}`;
          reply({ mode: "live", session_epoch: ep, seq: 1 });
        } else if (msg.method === "status.get") {
          reply({ state: "idle", message: "", cwd: "/repo", seq: 1 });
        } else if (msg.method === "theme.get") {
          reply({ appearance: "dark", revision: 1, styles: {} });
        } else {
          reply({ data: [] });
        }
      };

      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(35);
      expect(store.activeSession()?.session_id).toBe("s-init");
      expect(sessionStorage.getItem("mare:web:tab-session-id")).toBe("s-init");

      // Duplicate createSession coalesces; prompt & rename during createSession are rejected and never hit s-init
      const c1 = store.createSession();
      const c2 = store.createSession();
      expect(store.creatingSession()).toBe(true);
      await expect(store.sendPrompt("must not bleed to s-init")).rejects.toThrow();
      await expect(store.renameSession("s-init", "Stale rename")).rejects.toThrow();
      expect(ws.sent.filter((m) => m.method === "session.create").length).toBe(1);
      expect(ws.sent.filter((m) => m.method === "agent.prompt").length).toBe(0);
      expect(ws.sent.filter((m) => m.method === "session.update").length).toBe(0);

      releaseCreate?.();
      await Promise.all([c1, c2]);
      await Bun.sleep(25);
      expect(store.creatingSession()).toBe(false);
      expect(store.activeSession()?.session_id).toBe("s-new-1");
      expect(sessionStorage.getItem("mare:web:tab-session-id")).toBe("s-new-1");

      // Leaving idle s-init triggered session.close for s-init
      expect(ws.sent.some((m) => m.method === "session.close" && m.params?.session_id === "s-init")).toBe(true);

      // /new creates a new session and switches Web so next prompt goes to s-new-2
      await store.sendPrompt("/new");
      await Bun.sleep(25);
      expect(store.activeSession()?.session_id).toBe("s-new-2");
      expect(ws.sent.some((m) => m.method === "commands.run" && m.params?.line === "/new")).toBe(false);
      await store.sendPrompt("Hello in new thread");
      const sentPrompt = ws.sent.find((m) => m.method === "agent.prompt");
      expect(sentPrompt?.params?.session_id).toBe("s-new-2");

      // /clear also switches to a fresh session (s-new-3)
      await store.sendPrompt("/clear");
      await Bun.sleep(25);
      expect(store.activeSession()?.session_id).toBe("s-new-3");

      // slash commands suppress raw JSON & duplicate ui.notify toasts
      const toastLenBeforeStatus = store.toasts().length;
      await store.sendPrompt("/status");
      await Bun.sleep(10);
      expect(store.overlay()?.title).toBe("Status");
      expect(store.toasts().length).toBe(toastLenBeforeStatus);

      await store.sendPrompt("/hooks list");
      await Bun.sleep(10);
      expect(store.toasts().filter((t) => t.text === "2 hooks registered").length).toBe(1);

      await store.sendPrompt("/unknown-json-obj");
      await Bun.sleep(10);
      expect(store.toasts().some((t) => t.text.includes('"nested"'))).toBe(false);

      // Deleting fresh never-saved active session handles unknown_session cleanly without error toast
      sessionDeleteMode = "missing_unsaved";
      const errCountBefore = store.toasts().filter((t) => t.level === "error").length;
      await store.deleteSession("s-new-3");
      await Bun.sleep(25);
      expect(store.toasts().filter((t) => t.level === "error").length).toBe(errCountBefore);
      expect(store.activeSession()?.session_id).toBe("s-init");

      // Raw host filesystem paths are sanitized in already-open delete error
      sessionDeleteMode = "locked_path";
      await store.deleteSession("s-other");
      await Bun.sleep(15);
      const lockToast = store.toasts().find((t) => /another tab or client/i.test(t.text));
      expect(lockToast).toBeDefined();
      expect(store.toasts().some((t) => t.text.includes("/Users/alice") || t.text.includes("secret.jsonl"))).toBe(false);

      // / mareReload with persisted sessionStorage selects this tab's session over init.session
      sessionStorage.setItem("mare:web:tab-session-id", "s-other");
      store.stop();
      const ws2 = new SessionMockWs();
      ws2.onSend = (msg, emit) => {
        if (!msg.method) return;
        const reply = (result: unknown) => queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.3.0" },
            capabilities: { methods: ["session.load"], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
            session: { session_id: "s-init", session_epoch: "ep-init", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "session.load") {
          reply({ session_id: msg.params.session_id, session_epoch: "ep-reloaded", name: "Tab Two", cwd: "/repo", loaded: true });
        } else if (msg.method === "session.list") {
          reply({ data: [{ session_id: "s-other", cwd: "/repo", loaded: true }], next_cursor: null });
        } else if (msg.method === "ui.attach") {
          reply({ session_id: msg.params.session_id, session_epoch: "ep-reloaded", responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: "ep-reloaded", seq: 1 });
        } else {
          reply({ data: [] });
        }
      };
      const store2 = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => ws2,
        persistTabSession: true,
      });
      store2.start();
      await Bun.sleep(0);
      ws2.open();
      await Bun.sleep(35);
      expect(store2.activeSession()?.session_id).toBe("s-other");
      store2.stop();
    } finally {
      store.stop();
      sessionStorage.clear();
      localStorage.clear();
    }
  });

  test("closeSessionIfUnused & deleteSession use atomic if_unused:true when ui.close_overlay is supported, close orphaned loaded sessions on delete, and abort on closed:false", async () => {
    const ws = new SessionMockWs();
    const closeResponses = new Map<string, unknown>();
    let deleteErrFor: string | null = null;
    const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => ws });
    try {
      ws.onSend = (msg, emit) => {
        if (!msg.method) return;
        const reply = (result: unknown) => queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.3.0" },
            capabilities: {
              methods: [
                "session.load",
                "session.close",
                "session.delete",
                "session.list",
                "events.subscribe",
                "ui.attach",
                "ui.close_overlay",
              ],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s-init", session_epoch: "ep-init", name: "Init", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "session.list") {
          reply({
            data: [
              { session_id: "s-init", name: "Init", cwd: "/repo", loaded: true, leaf_entry_id: "l1" },
              { session_id: "s-visited", name: "Visited", cwd: "/repo", loaded: false, leaf_entry_id: "l2" },
              { session_id: "s-foreign-loaded", name: "Foreign", cwd: "/repo", loaded: true, leaf_entry_id: "l3" },
            ],
            next_cursor: null,
          });
        } else if (msg.method === "session.load") {
          const sid = msg.params.session_id;
          reply({ session_id: sid, session_epoch: `ep-${sid}`, name: sid, cwd: "/repo", loaded: true });
        } else if (msg.method === "session.close") {
          const resp = closeResponses.get(msg.params.session_id) ?? { closed: true };
          reply(resp);
        } else if (msg.method === "session.delete") {
          if (deleteErrFor === msg.params.session_id) {
            queueMicrotask(() =>
              emit({
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32000, message: "session is already open in another client" },
              }),
            );
          } else {
            reply({ ok: true });
          }
        } else if (msg.method === "ui.attach") {
          const ep = msg.params.session_id === "s-init" ? "ep-init" : `ep-${msg.params.session_id}`;
          reply({ session_id: msg.params.session_id, session_epoch: ep, responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } });
        } else if (msg.method === "events.subscribe") {
          const ep = msg.params.session_id === "s-init" ? "ep-init" : `ep-${msg.params.session_id}`;
          reply({ mode: "live", session_epoch: ep, seq: 1 });
        } else {
          reply({ data: [] });
        }
      };

      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(35);

      // 1. Switch s-init -> s-visited while s-init reports closed:false (in use elsewhere).
      // closeSessionIfUnused sends if_unused:true and keeps s-init visited when closed:false.
      closeResponses.set("s-init", { closed: false, reason: "other_attachments" });
      await store.switchSession("s-visited");
      await Bun.sleep(20);
      const closeInitReq = ws.sent.find((m) => m.method === "session.close" && m.params?.session_id === "s-init");
      expect(closeInitReq?.params).toEqual({
        session_id: "s-init",
        expected_epoch: "ep-init",
        if_unused: true,
      });

      // 2. Switch s-visited -> s-init when mocked close returns {} (backward-compatible closed !== false)
      closeResponses.set("s-visited", {});
      await store.switchSession("s-init");
      await Bun.sleep(20);
      const closeVisitedReq = ws.sent.find((m) => m.method === "session.close" && m.params?.session_id === "s-visited");
      expect(closeVisitedReq?.params?.if_unused).toBe(true);

      // 3. Delete s-foreign-loaded (targetSummary.loaded === true, orphaned from another closed tab):
      // when ui.close_overlay is supported, attempts session.close({ if_unused: true }) first;
      // if in_use, aborts delete and surfaces human-readable reason; if closed: true, deletes cleanly.
      closeResponses.set("s-foreign-loaded", { closed: false, reason: "in_use" });
      await store.deleteSession("s-foreign-loaded");
      await Bun.sleep(15);
      expect(
        ws.sent.some(
          (m) =>
            m.method === "session.close" &&
            m.params?.session_id === "s-foreign-loaded" &&
            m.params?.if_unused === true,
        ),
      ).toBe(true);
      expect(ws.sent.some((m) => m.method === "session.delete" && m.params?.session_id === "s-foreign-loaded")).toBe(false);
      expect(
        store
          .toasts()
          .some((t) => t.level === "error" && t.text === "Session is in use by another tab, client, or active task."),
      ).toBe(true);

      // Now simulate orphaned loaded session (not held by any active client): close succeeds and session.delete runs
      closeResponses.set("s-foreign-loaded", { closed: true });
      deleteErrFor = null;
      await store.deleteSession("s-foreign-loaded");
      await Bun.sleep(15);
      expect(ws.sent.some((m) => m.method === "session.delete" && m.params?.session_id === "s-foreign-loaded")).toBe(true);
      expect(store.sessions().some((s) => s.session_id === "s-foreign-loaded")).toBe(false);

      // 4. Delete active s-init while session.close returns { closed: false, reason: "background_jobs" }:
      // sends if_unused:true, aborts session.delete, keeps s-init active, and shows "Session is in use..." error toast.
      closeResponses.set("s-init", { closed: false, reason: "background_jobs" });
      await store.deleteSession("s-init");
      await Bun.sleep(20);
      expect(ws.sent.some((m) => m.method === "session.delete" && m.params?.session_id === "s-init")).toBe(false);
      expect(store.activeSession()?.session_id).toBe("s-init");
      expect(store.toasts().some((t) => t.level === "error" && /^Session is in use/i.test(t.text))).toBe(true);

      // 5. Delete active s-init while session.close returns { closed: false, reason: "in_use" }:
      // aborts session.delete and shows friendly in-use error toast (never raw "in_use").
      closeResponses.set("s-init", { closed: false, reason: "in_use" });
      await store.deleteSession("s-init");
      await Bun.sleep(20);
      expect(ws.sent.some((m) => m.method === "session.delete" && m.params?.session_id === "s-init")).toBe(false);
      expect(store.activeSession()?.session_id).toBe("s-init");
      expect(
        store
          .toasts()
          .some((t) => t.level === "error" && t.text === "Session is in use by another tab, client, or active task."),
      ).toBe(true);
      expect(store.toasts().some((t) => /\(in_use\)/i.test(t.text))).toBe(false);

      // 6. Delete visited s-visited while session.close returns { closed: false } without a reason
      // (already-unloaded saved thread): proceeds to session.delete and removes s-visited from sessions.
      closeResponses.set("s-visited", { closed: false });
      await store.deleteSession("s-visited");
      await Bun.sleep(20);
      expect(ws.sent.some((m) => m.method === "session.delete" && m.params?.session_id === "s-visited")).toBe(true);
      expect(store.sessions().some((s) => s.session_id === "s-visited")).toBe(false);
    } finally {
      store.stop();
    }
  });

  function createDeferredCloseHarness() {
    sessionStorage.clear();
    const ws = new SessionMockWs();
    const state = {
      s1Status: "busy" as "busy" | "idle",
      s1Listed: true,
      closeReplies: [] as unknown[],
    };
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => ws,
      persistTabSession: true,
    });
    ws.onSend = (msg, emit) => {
      if (!msg.method) return;
      const reply = (result: unknown) => queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
      if (msg.method === "initialize") {
        reply({
          protocol_version: "3.1",
          server: { name: "mare", version: "1.3.0" },
          capabilities: {
            methods: [
              "session.load",
              "session.close",
              "session.list",
              "events.subscribe",
              "ui.attach",
              "ui.detach",
              "ui.close_overlay",
            ],
            callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
          },
          session: { session_id: "s1", session_epoch: "ep-s1", name: "One", cwd: "/repo", loaded: true },
        });
      } else if (msg.method === "session.list") {
        reply({
          data: [
            ...(state.s1Listed
              ? [{ session_id: "s1", name: "One", cwd: "/repo", loaded: true, status: state.s1Status, leaf_entry_id: "l1" }]
              : []),
            { session_id: "s2", name: "Two", cwd: "/repo", loaded: true, status: "idle", leaf_entry_id: "l2" },
          ],
          next_cursor: null,
        });
      } else if (msg.method === "session.load") {
        const sid = msg.params.session_id;
        reply({ session_id: sid, session_epoch: `ep-${sid}`, name: sid, cwd: "/repo", loaded: true });
      } else if (msg.method === "session.close") {
        reply(msg.params.session_id === "s1" ? (state.closeReplies.shift() ?? { closed: true }) : { closed: true });
      } else if (msg.method === "ui.attach") {
        const sid = msg.params.session_id;
        reply({ session_id: sid, session_epoch: `ep-${sid}`, responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } });
      } else if (msg.method === "events.subscribe") {
        reply({ mode: "live", session_epoch: `ep-${msg.params.session_id ?? "s1"}`, seq: 1 });
      } else {
        reply({ data: [] });
      }
    };
    const s1Closes = () => ws.sent.filter((m) => m.method === "session.close" && m.params?.session_id === "s1");
    const focus = async () => {
      window.dispatchEvent(new Event("focus"));
      await Bun.sleep(20);
    };
    const startBusyOnS1 = async () => {
      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(35);
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: { type: "turn/started", session_id: "s1", session_epoch: "ep-s1", seq: 2, data: { turn_id: "t1" } },
      });
      await Bun.sleep(10);
      expect(store.busy()).toBe(true);
    };
    return { ws, store, state, s1Closes, focus, startBusyOnS1 };
  }

  test("retries session.close {if_unused} for a session left while busy once session.list reports it idle", async () => {
    const { store, state, s1Closes, focus, startBusyOnS1 } = createDeferredCloseHarness();
    try {
      await startBusyOnS1();

      // Leaving s1 mid-turn must not close it right away.
      await store.switchSession("s2");
      await Bun.sleep(20);
      expect(store.activeSession()?.session_id).toBe("s2");
      expect(s1Closes()).toHaveLength(0);

      // Still busy on the next refresh: no RPC that would surely fail.
      await focus();
      expect(s1Closes()).toHaveLength(0);

      // s1 went idle in the background: the next refresh closes it with the guarded form.
      state.s1Status = "idle";
      state.closeReplies.push({ closed: false, reason: "in_use" });
      await focus();
      expect(s1Closes()).toHaveLength(1);
      expect(s1Closes()[0]?.params).toEqual({ session_id: "s1", expected_epoch: "ep-s1", if_unused: true });

      // The core kept it (in_use): the web keeps retrying on later refreshes.
      await focus();
      expect(s1Closes()).toHaveLength(2);

      // Closed: nothing further is sent for s1.
      await focus();
      await focus();
      expect(s1Closes()).toHaveLength(2);
    } finally {
      store.stop();
      sessionStorage.clear();
    }
  });

  test("still retries a deferred close when the session is beyond the first session.list page", async () => {
    const { store, state, s1Closes, focus, startBusyOnS1 } = createDeferredCloseHarness();
    try {
      await startBusyOnS1();
      await store.switchSession("s2");
      await Bun.sleep(20);
      expect(s1Closes()).toHaveLength(0);

      // The paged list no longer includes s1; the core still decides whether it is unused.
      state.s1Listed = false;
      await focus();
      expect(s1Closes()).toHaveLength(1);
      expect(s1Closes()[0]?.params?.if_unused).toBe(true);
    } finally {
      store.stop();
      sessionStorage.clear();
    }
  });

  test("never closes a deferred session once the user switches back to it", async () => {
    const { store, state, s1Closes, focus, startBusyOnS1 } = createDeferredCloseHarness();
    try {
      await startBusyOnS1();
      await store.switchSession("s2");
      await Bun.sleep(20);
      await store.switchSession("s1");
      await Bun.sleep(20);
      expect(store.activeSession()?.session_id).toBe("s1");

      state.s1Status = "idle";
      await focus();
      await focus();
      expect(s1Closes()).toHaveLength(0);
    } finally {
      store.stop();
      sessionStorage.clear();
    }
  });

  test("handles ui.responder_changed, session-scoped overlayMatchesTarget, and per-incarnation overlay dismissals", async () => {
    const ws = new SessionMockWs();
    let snapshotOverlays: any[] = [];
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => ws,
      persistTabSession: true,
    });
    try {
      sessionStorage.clear();
      ws.onSend = (msg, emit) => {
        if (!msg.method) return;
        const reply = (result: unknown) => queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.3.0" },
            capabilities: {
              methods: ["ui.attach", "ui.close_overlay", "session.load", "events.subscribe"],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s1", session_epoch: "ep1", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "ui.attach") {
          reply({
            session_id: msg.params.session_id,
            session_epoch: "ep1",
            responder: true,
            takeover: [],
            snapshot: { widgets: [], statuses: [], overlays: snapshotOverlays },
          });
        } else if (msg.method === "session.load") {
          reply({ session_id: msg.params.session_id, session_epoch: `ep-${msg.params.session_id}`, cwd: "/repo", loaded: true });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: "ep1", seq: 1 });
        } else {
          reply({ data: [] });
        }
      };

      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(35);

      // ui.responder_changed updates active session's uiResponder in real time and ignores other sessions
      expect(store.uiResponder()).toBe(true);
      ws.emit({ jsonrpc: "2.0", method: "ui.responder_changed", params: { session_id: "s2", responder: false } });
      await Bun.sleep(5);
      expect(store.uiResponder()).toBe(true);
      ws.emit({ jsonrpc: "2.0", method: "ui.responder_changed", params: { session_id: "s1", responder: false } });
      await Bun.sleep(5);
      expect(store.uiResponder()).toBe(false);

      // session-scoped closeOverlay never clears a same-title overlay in s2
      ws.emit({
        jsonrpc: "2.0",
        method: "ui.overlay",
        params: { session_id: "s1", title: "Help", open: true, opening_id: "ov-inc1-1", node: "S1 Help" },
      });
      await Bun.sleep(5);
      expect(store.overlay()?.title).toBe("Help");

      // Dismiss ov-inc1-1 as viewer on s1
      store.closeOverlay({ session_id: "s1", title: "Help", opening_id: "ov-inc1-1" });
      expect(store.overlay()).toBeNull();

      // Switch to s2 with same-title Help overlay (even without opening_id)
      await store.switchSession("s2");
      await Bun.sleep(20);
      ws.emit({
        jsonrpc: "2.0",
        method: "ui.overlay",
        params: { session_id: "s2", title: "Help", open: true, node: "S2 Help" },
      });
      await Bun.sleep(5);
      expect(store.overlay()?.session_id).toBe("s2");

      // Delayed close targeting s1 with same title MUST NOT close s2's overlay or call ui.close_overlay
      const closeRpcCountBefore = ws.sent.filter((m) => m.method === "ui.close_overlay").length;
      store.closeOverlay({ session_id: "s1", title: "Help" });
      await Bun.sleep(10);
      expect(store.overlay()?.title).toBe("Help");
      expect(store.overlay()?.session_id).toBe("s2");
      expect(ws.sent.filter((m) => m.method === "ui.close_overlay").length).toBe(closeRpcCountBefore);

      // Re-open s1 after reload: persisted ov-inc1-1 stays suppressed, ov-inc1-2 also persists without wiping ov-inc1-1,
      // and new incarnation ov-inc2-1 opens cleanly.
      store.stop();
      snapshotOverlays = [
        { session_id: "s1", title: "Help", open: true, opening_id: "ov-inc1-1", node: "Old inc" },
      ];
      const wsReload = new SessionMockWs();
      wsReload.onSend = ws.onSend;
      const storeReload = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => wsReload,
        persistTabSession: true,
      });
      sessionStorage.setItem("mare:web:tab-session-id", "s1");
      storeReload.start();
      await Bun.sleep(0);
      wsReload.open();
      await Bun.sleep(35);
      expect(storeReload.overlay()).toBeNull();

      // Dismiss a second opening in inc1 and verify ov-inc1-1 stays dismissed while ov-inc2-1 opens
      wsReload.emit({
        jsonrpc: "2.0",
        method: "ui.overlay",
        params: { session_id: "s1", title: "Help", open: true, opening_id: "ov-inc1-2", node: "Inc1 second" },
      });
      await Bun.sleep(5);
      storeReload.closeOverlay({ session_id: "s1", title: "Help", opening_id: "ov-inc1-2" });
      wsReload.emit({
        jsonrpc: "2.0",
        method: "ui.overlay",
        params: { session_id: "s1", title: "Help", open: true, opening_id: "ov-inc1-1", node: "Old inc" },
      });
      await Bun.sleep(5);
      expect(storeReload.overlay()).toBeNull();
      wsReload.emit({
        jsonrpc: "2.0",
        method: "ui.overlay",
        params: { session_id: "s1", title: "Help", open: true, opening_id: "ov-inc2-1", node: "New inc" },
      });
      await Bun.sleep(5);
      expect(storeReload.overlay()?.opening_id).toBe("ov-inc2-1");
      storeReload.stop();
    } finally {
      store.stop();
      sessionStorage.clear();
      localStorage.clear();
    }
  });

  test("busy /new & /clear require observed turnId, verify agent.cancel ack, and abort on error/mismatch; fast switch-back awaits inflight session.close", async () => {
    const ws = new SessionMockWs();
    let cancelMode: "reject" | "empty" | "unmatched" | "cancelled_false" | "wrong_turn" | "ack" = "reject";
    let releaseCloseS1 = null as (() => void) | null;
    const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => ws });
    try {
      ws.onSend = (msg, emit) => {
        if (!msg.method) return;
        const reply = (result: unknown) => queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.3.0" },
            capabilities: {
              methods: [
                "session.create",
                "session.load",
                "session.close",
                "agent.cancel",
                "events.subscribe",
                "ui.attach",
                "ui.close_overlay",
              ],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s1", session_epoch: "ep-s1", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "agent.cancel") {
          if (cancelMode === "reject") {
            queueMicrotask(() =>
              emit({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "cancel rejected" } }),
            );
          } else if (cancelMode === "empty") {
            reply({});
          } else if (cancelMode === "unmatched") {
            reply({ removed: [] });
          } else if (cancelMode === "cancelled_false") {
            reply({ cancelled: false, turn_id: msg.params.turn_id });
          } else if (cancelMode === "wrong_turn") {
            reply({ removed: [], turn_id: "turn-other" });
          } else {
            reply({ removed: [], turn_id: msg.params.turn_id });
          }
        } else if (msg.method === "session.create") {
          reply({ session_id: "s-fresh", session_epoch: "ep-fresh", cwd: "/repo", loaded: true });
        } else if (msg.method === "session.load") {
          const sid = msg.params.session_id;
          reply({ session_id: sid, session_epoch: `ep-${sid}`, cwd: "/repo", loaded: true });
        } else if (msg.method === "session.close") {
          if (msg.params.session_id === "s1") {
            releaseCloseS1 = () => emit({ jsonrpc: "2.0", id: msg.id, result: { closed: true } });
            return;
          }
          reply({ closed: true });
        } else if (msg.method === "ui.attach") {
          reply({ session_id: msg.params.session_id, session_epoch: "ep-x", responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: `ep-${msg.params.session_id}`, seq: 1 });
        } else if (msg.method === "agent.get") {
          reply({ busy: false });
        } else {
          reply({ data: [] });
        }
      };

      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(35);

      // Busy without observed activeTurnId must warn and abort without sending unguarded agent.cancel or session.create
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "turn/started",
          session_id: "s1",
          session_epoch: "ep-s1",
          seq: 2,
          data: {},
        },
      });
      await Bun.sleep(10);
      expect(store.busy()).toBe(true);
      expect(store.activeTurnId()).toBeNull();
      await store.sendPrompt("/new");
      await store.sendPrompt("/clear");
      expect(ws.sent.some((m) => m.method === "agent.cancel")).toBe(false);
      expect(ws.sent.some((m) => m.method === "session.create")).toBe(false);
      expect(store.toasts().some((t) => t.level === "warning")).toBe(true);

      // Make s1 busy with turn_id
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "turn/started",
          session_id: "s1",
          session_epoch: "ep-s1",
          seq: 3,
          data: { turn_id: "turn-99" },
        },
      });
      await Bun.sleep(10);
      expect(store.busy()).toBe(true);
      expect(store.activeTurnId()).toBe("turn-99");

      // Busy /new sends expected_epoch, turn_id, clear_queue:true; rejection aborts session.create and surfaces toast
      await expect(store.sendPrompt("/new")).rejects.toThrow("cancel rejected");
      const cancelReq = ws.sent.find((m) => m.method === "agent.cancel");
      expect(cancelReq?.params).toEqual({
        session_id: "s1",
        expected_epoch: "ep-s1",
        turn_id: "turn-99",
        clear_queue: true,
      });
      expect(ws.sent.some((m) => m.method === "session.create")).toBe(false);
      expect(store.toasts().some((t) => t.level === "error" && t.text.includes("cancel rejected"))).toBe(true);

      // Empty {}, Core turn_mismatch { removed: [] }, cancelled:false, or mismatched turn_id abort session.create
      for (const mode of ["empty", "unmatched", "cancelled_false", "wrong_turn"] as const) {
        cancelMode = mode;
        const lastToastId = store.toasts().at(-1)?.id ?? 0;
        await store.sendPrompt("/new");
        expect(ws.sent.some((m) => m.method === "session.create")).toBe(false);
        expect(store.toasts().some((t) => t.id > lastToastId && t.level === "warning")).toBe(true);
      }

      // Same guard on /clear when cancel returns acknowledged turn_id -> creates session
      cancelMode = "ack";
      await store.sendPrompt("/clear");
      await Bun.sleep(25);
      expect(ws.sent.filter((m) => m.method === "agent.cancel").length).toBe(6);
      expect(store.activeSession()?.session_id).toBe("s-fresh");

      // Fast session switch-back awaits inflight session.close before dispatching session.load
      await store.switchSession("s1");
      await Bun.sleep(20);
      // Now switch s1 -> s2 (idle), which starts inflight session.close for s1
      await store.switchSession("s2");
      await Bun.sleep(10);
      expect(releaseCloseS1).not.toBeNull();
      const loadS1Before = ws.sent.filter((m) => m.method === "session.load" && m.params?.session_id === "s1").length;

      // Immediately switch back to s1 while s1's close is still in flight
      const switchBack = store.switchSession("s1");
      await Bun.sleep(15);
      expect(ws.sent.filter((m) => m.method === "session.load" && m.params?.session_id === "s1").length).toBe(loadS1Before);

      // Supersede with s3 while s1 close is still pending, then resolve s1 close:
      // s1 load MUST NOT fire because myTransGen !== sessionTransitionGen!
      const switchS3 = store.switchSession("s3");
      await Bun.sleep(10);
      releaseCloseS1?.();
      await Promise.all([switchBack, switchS3]);
      await Bun.sleep(25);
      expect(ws.sent.filter((m) => m.method === "session.load" && m.params?.session_id === "s1").length).toBe(loadS1Before);
      expect(store.activeSession()?.session_id).toBe("s3");
    } finally {
      store.stop();
    }
  });

  test("parseUserAttachedFiles extracts attachments containing fenced code blocks while preserving standalone top-level fences", () => {
    const input = [
      "Please inspect",
      '<attached_file name="README.md">',
      "# Heading",
      "```ts",
      "const x = 1;",
      "```",
      "Unclosed trailing fence inside attachment:",
      "```bash",
      "echo ok",
      "</attached_file>",
      '<file path="docs/guide.md">',
      "```json",
      '{"ok": true}',
      "```",
      "</file>",
      "````markdown",
      "```xml",
      '<attached_file name="example.md">',
      "demo",
      "</attached_file>",
      '<file path="example.ts"></file>',
      "```",
      "````",
    ].join("\n");

    const parsed = parseUserAttachedFiles(input);
    expect(parsed.files).toEqual([
      { label: "README.md", kind: "attached_file" },
      { label: "docs/guide.md", kind: "file" },
    ]);
    expect(parsed.displayText).toContain("Please inspect");
    expect(parsed.displayText).toContain('<attached_file name="example.md">');
    expect(parsed.displayText).toContain('<file path="example.ts"></file>');
    expect(parsed.displayText).not.toContain("const x = 1;");
    expect(parsed.displayText).not.toContain('{"ok": true}');
  });

  test("parseUserAttachedFiles keeps fenced closing tags inside attached files inside a single chip", () => {
    const input = [
      "Summarize this guide",
      '<attached_file name="attachment-guide.md">',
      "# Attachment format",
      "```xml",
      '<attached_file name="nested.md">',
      "nested body",
      "</attached_file>",
      "```",
      "Trailing section after fence.",
      "~~~xml",
      "```",
      "</attached_file>",
      "~~~",
      "````markdown",
      "```",
      "</attached_file>",
      "```",
      "````",
      "Final line of guide.",
      "</attached_file>",
      '<file path="docs/raw.md">',
      "```xml",
      "</file>",
      "```",
      "After inner file tag.",
      "</file>",
    ].join("\n");

    const parsed = parseUserAttachedFiles(input);
    expect(parsed.files).toEqual([
      { label: "attachment-guide.md", kind: "attached_file" },
      { label: "docs/raw.md", kind: "file" },
    ]);
    expect(parsed.displayText).toBe("Summarize this guide");
    expect(parsed.displayText).not.toContain("Trailing section after fence.");
    expect(parsed.displayText).not.toContain("Final line of guide.");
    expect(parsed.displayText).not.toContain("After inner file tag.");
    expect(parsed.displayText).not.toContain("</attached_file>");
    expect(parsed.displayText).not.toContain("</file>");
  });

  test("busy /new rejects { cancelled: true } without turn_id and aborts if switchSession occurs while agent.cancel is awaiting", async () => {
    const ws = new SessionMockWs();
    let releaseCancel = null as ((result: unknown) => void) | null;
    let deferCancel = false;
    const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => ws });
    try {
      ws.onSend = (msg, emit) => {
        if (!msg.method) return;
        const reply = (result: unknown) => queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.3.0" },
            capabilities: {
              methods: [
                "session.create",
                "session.load",
                "session.close",
                "agent.cancel",
                "events.subscribe",
                "ui.attach",
                "ui.close_overlay",
              ],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s1", session_epoch: "ep-s1", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "agent.cancel") {
          if (deferCancel) {
            releaseCancel = (result: unknown) => emit({ jsonrpc: "2.0", id: msg.id, result });
            return;
          }
          reply({ cancelled: true });
        } else if (msg.method === "session.create") {
          reply({ session_id: "s-fresh", session_epoch: "ep-fresh", cwd: "/repo", loaded: true });
        } else if (msg.method === "session.load") {
          const sid = msg.params.session_id;
          reply({ session_id: sid, session_epoch: `ep-${sid}`, cwd: "/repo", loaded: true });
        } else if (msg.method === "session.close") {
          reply({ closed: true });
        } else if (msg.method === "ui.attach") {
          reply({
            session_id: msg.params.session_id,
            session_epoch: "ep-x",
            responder: true,
            takeover: [],
            snapshot: { widgets: [], statuses: [], overlays: [] },
          });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: `ep-${msg.params.session_id}`, seq: 1 });
        } else if (msg.method === "agent.get") {
          reply({ busy: false });
        } else {
          reply({ data: [] });
        }
      };

      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(35);

      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "turn/started",
          session_id: "s1",
          session_epoch: "ep-s1",
          seq: 2,
          data: { turn_id: "turn-100" },
        },
      });
      await Bun.sleep(10);

      // Bare { cancelled: true } without matching turn_id must be rejected
      const lastToastId = store.toasts().at(-1)?.id ?? 0;
      await store.sendPrompt("/new");
      expect(ws.sent.some((m) => m.method === "session.create")).toBe(false);
      expect(store.toasts().some((t) => t.id > lastToastId && t.level === "warning")).toBe(true);

      // If user switches sessions while agent.cancel is in flight, /new must abort without calling session.create
      deferCancel = true;
      const pendingNew = store.sendPrompt("/new");
      await Bun.sleep(10);
      expect(releaseCancel).not.toBeNull();
      await store.switchSession("s2");
      await Bun.sleep(10);
      releaseCancel?.({ cancelled: true, turn_id: "turn-100" });
      await pendingNew;
      await Bun.sleep(20);
      expect(ws.sent.some((m) => m.method === "session.create")).toBe(false);
      expect(store.activeSession()?.session_id).toBe("s2");
    } finally {
      store.stop();
    }
  });

  test("unclosed fence with literal closing tag inside attachment 1 does not swallow attachment 2", () => {
    const input = [
      '<attached_file name="first.md">',
      "```markdown",
      "Literal tag inside unclosed markdown:",
      "</attached_file>",
      "Still inside first.md",
      "</attached_file>",
      "compare with",
      '<attached_file name="second.md">',
      "```ts",
      "const y = 2;",
      "```",
      "</attached_file>",
      "and",
      '<file path="third.ts">',
      "export const z = 3;",
      "</file>",
    ].join("\n");

    const parsed = parseUserAttachedFiles(input);
    expect(parsed.files).toEqual([
      { label: "first.md", kind: "attached_file" },
      { label: "second.md", kind: "attached_file" },
      { label: "third.ts", kind: "file" },
    ]);
    expect(parsed.displayText).toBe("compare with\n\nand");
    expect(parsed.displayText).not.toContain("</attached_file>");
    expect(parsed.displayText).not.toContain("</file>");
    expect(parsed.displayText).not.toContain("Still inside first.md");
    expect(parsed.displayText).not.toContain("const y = 2;");

    const balancedWithInnerFileTag = [
      "question",
      '<attached_file name="README.md">',
      "```xml",
      "</attached_file>",
      '<file path="example">hello</file>',
      "```",
      "</attached_file>",
    ].join("\n");
    const parsedBalanced = parseUserAttachedFiles(balancedWithInnerFileTag);
    expect(parsedBalanced.files).toEqual([{ label: "README.md", kind: "attached_file" }]);
    expect(parsedBalanced.displayText).toBe("question");
  });

  test("unclosed fence in <attached_file> followed by <file> containing fenced </attached_file> emits two chips", () => {
    const input = [
      '<attached_file name="first.md">',
      "```markdown",
      "Literal tag inside unclosed markdown:",
      "</attached_file>",
      "Still inside first.md",
      "</attached_file>",
      "compare with",
      '<file path="second.md">',
      "```xml",
      "</attached_file>",
      "```",
      "</file>",
    ].join("\n");

    const parsed = parseUserAttachedFiles(input);
    expect(parsed.files).toEqual([
      { label: "first.md", kind: "attached_file" },
      { label: "second.md", kind: "file" },
    ]);
    expect(parsed.displayText).toBe("compare with");
    expect(parsed.displayText).not.toContain("</attached_file>");
    expect(parsed.displayText).not.toContain("</file>");
    expect(parsed.displayText).not.toContain("Still inside first.md");
  });

  test("balanced fence with unmatched </attached_file> followed by same-tag <attached_file name=\"example\"> stays a single chip", () => {
    const input = [
      "question",
      '<attached_file name="README.md">',
      "```xml",
      "</attached_file>",
      '<attached_file name="example">hello</attached_file>',
      "```",
      "</attached_file>",
    ].join("\n");

    const parsed = parseUserAttachedFiles(input);
    expect(parsed.files).toEqual([{ label: "README.md", kind: "attached_file" }]);
    expect(parsed.displayText).toBe("question");
    expect(parsed.displayText).not.toContain("```");
    expect(parsed.displayText).not.toContain("</attached_file>");

    const nestedFenceInput = [
      "question",
      '<attached_file name="guide.md">',
      "````markdown",
      "</attached_file>",
      '<attached_file name="example">',
      "```xml",
      "</attached_file>",
      "```",
      "````",
      "</attached_file>",
    ].join("\n");

    const parsedNested = parseUserAttachedFiles(nestedFenceInput);
    expect(parsedNested.files).toEqual([{ label: "guide.md", kind: "attached_file" }]);
    expect(parsedNested.displayText).toBe("question");
  });

  test("balanced fence with <file> tag after unmatched close tag preserves single outer attachment", () => {
    const attachedWithInnerFile = [
      "summary",
      '<attached_file name="notes.md">',
      "```xml",
      "</attached_file>",
      '<file path="example.ts">',
      "export const x = 1;",
      "```",
      "</attached_file>",
    ].join("\n");

    const parsedAttached = parseUserAttachedFiles(attachedWithInnerFile);
    expect(parsedAttached.files).toEqual([{ label: "notes.md", kind: "attached_file" }]);
    expect(parsedAttached.displayText).toBe("summary");

    const fileWithInnerFile = [
      "summary",
      '<file path="docs/guide.md">',
      "```xml",
      "</file>",
      '<file path="example.md">hello</file>',
      "```",
      "</file>",
    ].join("\n");

    const parsedFile = parseUserAttachedFiles(fileWithInnerFile);
    expect(parsedFile.files).toEqual([{ label: "docs/guide.md", kind: "file" }]);
    expect(parsedFile.displayText).toBe("summary");
  });

  test("unclosed fence in <attached_file> followed by same-tag <attached_file> with fenced XML emits two chips", () => {
    const input = [
      '<attached_file name="first.md">',
      "```markdown",
      "Literal tag inside unclosed markdown:",
      "</attached_file>",
      "Still inside first.md",
      "</attached_file>",
      "compare with",
      '<attached_file name="second.md">',
      "```xml",
      "</attached_file>",
      "```",
      "</attached_file>",
      "and",
      '<file path="third.ts">',
      "export const z = 3;",
      "</file>",
    ].join("\n");

    const parsed = parseUserAttachedFiles(input);
    expect(parsed.files).toEqual([
      { label: "first.md", kind: "attached_file" },
      { label: "second.md", kind: "attached_file" },
      { label: "third.ts", kind: "file" },
    ]);
    expect(parsed.displayText).toBe("compare with\n\nand");
    expect(parsed.displayText).not.toContain("</attached_file>");
    expect(parsed.displayText).not.toContain("</file>");
    expect(parsed.displayText).not.toContain("Still inside first.md");
  });

  test("unclosed fence in <attached_file> followed by same-tag <attached_file> with bare opening fence emits two chips", () => {
    const input = [
      '<attached_file name="first.md">',
      "```markdown",
      "Literal tag inside unclosed markdown:",
      "</attached_file>",
      "Still inside first.md",
      "</attached_file>",
      "compare with",
      '<attached_file name="second.md">',
      "```",
      "</attached_file>",
      "```",
      "</attached_file>",
    ].join("\n");

    const parsed = parseUserAttachedFiles(input);
    expect(parsed.files).toEqual([
      { label: "first.md", kind: "attached_file" },
      { label: "second.md", kind: "attached_file" },
    ]);
    expect(parsed.displayText).toBe("compare with");
    expect(parsed.displayText).not.toContain("```");
    expect(parsed.displayText).not.toContain("</attached_file>");
    expect(parsed.displayText).not.toContain("Still inside first.md");

    const bareWithFollowingBalancedFence = [
      '<attached_file name="first.md">',
      "```markdown",
      "unclosed prose",
      "</attached_file>",
      "</attached_file>",
      "compare with",
      '<attached_file name="second.md">',
      "```",
      "</attached_file>",
      "```",
      "```ts",
      "const y = 2;",
      "```",
      "</attached_file>",
      "trailing",
      "```",
      '<attached_file name="ignored-in-fence.md"></attached_file>',
      "```",
    ].join("\n");

    const parsedWithBalancedAfter = parseUserAttachedFiles(bareWithFollowingBalancedFence);
    expect(parsedWithBalancedAfter.files).toEqual([
      { label: "first.md", kind: "attached_file" },
      { label: "second.md", kind: "attached_file" },
    ]);
    expect(parsedWithBalancedAfter.displayText).toBe(
      [
        "compare with",
        "",
        "trailing",
        "```",
        '<attached_file name="ignored-in-fence.md"></attached_file>',
        "```",
      ].join("\n"),
    );

    const singleCloseFirstThenBareSecond = [
      '<attached_file name="first.md">',
      "```markdown",
      "unclosed prose",
      "</attached_file>",
      "compare with",
      '<attached_file name="second.md">',
      "```",
      "inside second",
      "</attached_file>",
      "```",
      "</attached_file>",
    ].join("\n");

    const parsedSingleFirst = parseUserAttachedFiles(singleCloseFirstThenBareSecond);
    expect(parsedSingleFirst.files).toEqual([
      { label: "first.md", kind: "attached_file" },
      { label: "second.md", kind: "attached_file" },
    ]);
    expect(parsedSingleFirst.displayText).toBe("compare with");

    const sameKindFileTagsBare = [
      '<file path="a.md">',
      "```markdown",
      "</file>",
      "</file>",
      "compare with",
      '<file path="b.md">',
      "```",
      "</file>",
      "```",
      "</file>",
    ].join("\n");

    const parsedFilePair = parseUserAttachedFiles(sameKindFileTagsBare);
    expect(parsedFilePair.files).toEqual([
      { label: "a.md", kind: "file" },
      { label: "b.md", kind: "file" },
    ]);
    expect(parsedFilePair.displayText).toBe("compare with");

    const bareTildeSecond = [
      '<attached_file name="first.md">',
      "```markdown",
      "</attached_file>",
      "</attached_file>",
      "compare with",
      '<attached_file name="second.md">',
      "~~~",
      "```",
      "</attached_file>",
      "```",
      "~~~",
      "</attached_file>",
    ].join("\n");

    const parsedTilde = parseUserAttachedFiles(bareTildeSecond);
    expect(parsedTilde.files).toEqual([
      { label: "first.md", kind: "attached_file" },
      { label: "second.md", kind: "attached_file" },
    ]);
    expect(parsedTilde.displayText).toBe("compare with");
    expect(parsedTilde.displayText).not.toContain("~~~");
    expect(parsedTilde.displayText).not.toContain("</attached_file>");
  });

  test("balanced fence with same-tag <attached_file name=\"example\"> still emits single chip even when followed by another attachment with unclosed info fence", () => {
    const singleBalanced = [
      "question",
      '<attached_file name="README.md">',
      "```",
      "</attached_file>",
      '<attached_file name="example">hello</attached_file>',
      "```",
      "</attached_file>",
    ].join("\n");

    const parsedSingle = parseUserAttachedFiles(singleBalanced);
    expect(parsedSingle.files).toEqual([{ label: "README.md", kind: "attached_file" }]);
    expect(parsedSingle.displayText).toBe("question");

    const balancedFollowedByUnclosed = [
      "question",
      '<attached_file name="README.md">',
      "```xml",
      "</attached_file>",
      '<attached_file name="example">hello</attached_file>',
      "```",
      "</attached_file>",
      '<attached_file name="second.md">',
      "```markdown",
      "unclosed in second",
      "</attached_file>",
    ].join("\n");

    const parsedTwo = parseUserAttachedFiles(balancedFollowedByUnclosed);
    expect(parsedTwo.files).toEqual([
      { label: "README.md", kind: "attached_file" },
      { label: "second.md", kind: "attached_file" },
    ]);
    expect(parsedTwo.displayText).toBe("question");
  });

  test("balanced attachment with inner same-tag example ignores backtick fences inside trailing tilde blocks", () => {
    const bareTildeTrailing = [
      '<attached_file name="README.md">',
      "```xml",
      "</attached_file>",
      '<attached_file name="example">literal</attached_file>',
      "```",
      "</attached_file>",
      "trailing",
      "~~~",
      "```",
      "~~~",
    ].join("\n");

    const parsedBare = parseUserAttachedFiles(bareTildeTrailing);
    expect(parsedBare.files).toEqual([{ label: "README.md", kind: "attached_file" }]);
    expect(parsedBare.displayText).toBe(["trailing", "~~~", "```", "~~~"].join("\n"));

    const infoTildeTrailing = [
      '<attached_file name="README.md">',
      "```xml",
      "</attached_file>",
      '<attached_file name="example">literal</attached_file>',
      "```",
      "</attached_file>",
      "trailing",
      "~~~txt",
      "```",
      "~~~",
    ].join("\n");

    const parsedInfo = parseUserAttachedFiles(infoTildeTrailing);
    expect(parsedInfo.files).toEqual([{ label: "README.md", kind: "attached_file" }]);
    expect(parsedInfo.displayText).toBe(["trailing", "~~~txt", "```", "~~~"].join("\n"));

    const trailingBacktickInsideTildeOuter = [
      '<attached_file name="README.md">',
      "~~~xml",
      "</attached_file>",
      '<attached_file name="example">literal</attached_file>',
      "~~~",
      "</attached_file>",
      "trailing",
      "```",
      "~~~",
      "```",
    ].join("\n");

    const parsedTildeOuter = parseUserAttachedFiles(trailingBacktickInsideTildeOuter);
    expect(parsedTildeOuter.files).toEqual([{ label: "README.md", kind: "attached_file" }]);
    expect(parsedTildeOuter.displayText).toBe(["trailing", "```", "~~~", "```"].join("\n"));
  });

  test("parseUserAttachedFiles uses line-based top-level fence rules for tildes, inline triple backticks, and closing fences", () => {
    // 1. Tilde fence at top level protects <file>/<attached_file> samples while extracting trailing real attachments
    const tildeSample = [
      "~~~xml",
      '<file path="fake.ts">ignore</file>',
      '<attached_file name="fake.md">ignore</attached_file>',
      "~~~",
      "",
      '<attached_file name="real.txt">ok</attached_file>',
      "actual request",
    ].join("\n");
    const parsedTilde = parseUserAttachedFiles(tildeSample);
    expect(parsedTilde.files).toEqual([{ label: "real.txt", kind: "attached_file" }]);
    expect(parsedTilde.displayText).toContain("~~~xml");
    expect(parsedTilde.displayText).toContain('<file path="fake.ts">ignore</file>');
    expect(parsedTilde.displayText).toContain("actual request");

    // 2. Inline triple backticks mid-line do not start or close top-level fenced code blocks
    const inlineAndNested = [
      "Check ```inline``` then ```unclosed-inline and read:",
      "```markdown",
      "Inside block with inline ``` backticks mid-line",
      '<file path="nested.ts">inside fence</file>',
      "```",
      '<file path="outside.ts">real file</file>',
      "done",
    ].join("\n");
    const parsedInline = parseUserAttachedFiles(inlineAndNested);
    expect(parsedInline.files).toEqual([{ label: "outside.ts", kind: "file" }]);
    expect(parsedInline.displayText).toContain("Check ```inline```");
    expect(parsedInline.displayText).toContain('<file path="nested.ts">inside fence</file>');
    expect(parsedInline.displayText).toContain("done");
  });

  test("gates if_unused:true and foreign loaded close on ui.close_overlay capability", async () => {
    const ws = new SessionMockWs();
    const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => ws });
    try {
      ws.onSend = (msg, emit) => {
        if (!msg.method) return;
        const reply = (result: unknown) => queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.0.2" },
            capabilities: {
              // Older Core v1.0.x advertises session.close without ui.close_overlay
              methods: [
                "session.create",
                "session.load",
                "session.close",
                "session.delete",
                "session.list",
                "events.subscribe",
                "ui.attach",
              ],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s-init", session_epoch: "ep-init", name: "Init", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "session.list") {
          reply({
            data: [
              { session_id: "s-init", name: "Init", cwd: "/repo", loaded: true, leaf_entry_id: "l1" },
              { session_id: "s-other", name: "Other", cwd: "/repo", loaded: true, leaf_entry_id: "l2" },
              { session_id: "s-next", name: "Next", cwd: "/repo", loaded: false, leaf_entry_id: "l3" },
            ],
            next_cursor: null,
          });
        } else if (msg.method === "session.load") {
          const sid = msg.params.session_id;
          reply({ session_id: sid, session_epoch: `ep-${sid}`, cwd: "/repo", loaded: true });
        } else if (msg.method === "session.create") {
          reply({ session_id: "s-new", session_epoch: "ep-new", cwd: "/repo", loaded: true });
        } else if (msg.method === "session.close") {
          reply({ session_id: msg.params.session_id, closed: true });
        } else if (msg.method === "session.delete") {
          reply({ ok: true });
        } else if (msg.method === "ui.attach") {
          reply({
            session_id: msg.params.session_id,
            session_epoch: `ep-${msg.params.session_id}`,
            responder: true,
            takeover: [],
            snapshot: { widgets: [], statuses: [], overlays: [] },
          });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: `ep-${msg.params.session_id ?? "init"}`, seq: 1 });
        } else {
          reply({ data: [] });
        }
      };

      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(30);

      // Switching away without ui.close_overlay skips closeSessionIfUnused and never sends if_unused:true
      await store.switchSession("s-next");
      await Bun.sleep(20);
      expect(ws.sent.some((m) => m.method === "session.close")).toBe(false);

      // Deleting inactive loaded s-other without ui.close_overlay avoids cross-tab session.close
      await store.deleteSession("s-other");
      await Bun.sleep(20);
      expect(ws.sent.some((m) => m.method === "session.close")).toBe(false);
      expect(ws.sent.some((m) => m.method === "session.delete" && m.params?.session_id === "s-other")).toBe(true);

      // Deleting currently active s-next calls session.close WITHOUT unsupported if_unused:true
      await store.deleteSession("s-next");
      await Bun.sleep(20);
      const activeClose = ws.sent.find((m) => m.method === "session.close" && m.params?.session_id === "s-next");
      expect(activeClose).toBeDefined();
      expect(activeClose?.params?.if_unused).toBeUndefined();
    } finally {
      store.stop();
    }
  });

  test("deleteSession and archiveSession hit server without client tab-lease blocking and surface server in_use/busy errors cleanly", async () => {
    const ws = new SessionMockWs();
    let closeMode: "ok" | "in_use" = "ok";
    let mutationErrMode: "none" | "busy" = "none";
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => ws,
      persistTabSession: true,
    });
    try {
      ws.onSend = (msg, emit) => {
        if (!msg.method) return;
        const reply = (result: unknown) => queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.2",
            server: { name: "mare", version: "1.4.0" },
            capabilities: {
              methods: [
                "session.load",
                "session.close",
                "session.delete",
                "session.archive",
                "session.list",
                "events.subscribe",
                "ui.attach",
                "ui.close_overlay",
              ],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s-init", session_epoch: "ep-init", name: "Init", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "session.list") {
          reply({
            data: [
              { session_id: "s-init", name: "Init", cwd: "/repo", loaded: true, leaf_entry_id: "l-init" },
              { session_id: "s-other", name: "Other", cwd: "/repo", loaded: true, leaf_entry_id: "l-other" },
            ],
            next_cursor: null,
          });
        } else if (msg.method === "session.close") {
          reply(closeMode === "in_use" ? { closed: false, reason: "in_use" } : { closed: true });
        } else if (msg.method === "session.archive" || msg.method === "session.delete") {
          if (mutationErrMode === "busy") {
            queueMicrotask(() =>
              emit({
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32000, message: "session is already open in this process", data: { code: "busy" } },
              }),
            );
            return;
          }
          reply({ ok: true });
        } else if (msg.method === "ui.attach") {
          reply({ session_id: msg.params.session_id, session_epoch: "ep-init", responder: true, takeover: [], snapshot: {} });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: "ep-init", seq: 1 });
        } else {
          reply({ data: [] });
        }
      };

      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(35);

      // 1. Archive when server session.close returns { closed: false, reason: "in_use" } surfaces toast
      closeMode = "in_use";
      await store.archiveSession("s-other");
      await Bun.sleep(15);
      expect(ws.sent.some((m) => m.method === "session.close" && m.params?.session_id === "s-other")).toBe(true);
      expect(ws.sent.some((m) => m.method === "session.archive" && m.params?.session_id === "s-other")).toBe(false);
      expect(
        store.toasts().some((t) => t.level === "error" && t.text === "Session is in use by another tab, client, or active task."),
      ).toBe(true);

      // 2. Server busy error on session.archive surfaces friendly toast
      closeMode = "ok";
      mutationErrMode = "busy";
      await store.archiveSession("s-other");
      await Bun.sleep(15);
      expect(ws.sent.some((m) => m.method === "session.archive" && m.params?.session_id === "s-other")).toBe(true);
      expect(
        store.toasts().some((t) => t.level === "error" && t.text === "Cannot archive this thread while it is open in another tab or client."),
      ).toBe(true);

      // 3. Server busy error on session.delete surfaces friendly toast
      await store.deleteSession("s-other");
      await Bun.sleep(15);
      expect(ws.sent.some((m) => m.method === "session.delete" && m.params?.session_id === "s-other")).toBe(true);
      expect(
        store.toasts().some((t) => t.level === "error" && t.text === "Cannot delete this thread while it is open in another tab or client."),
      ).toBe(true);
    } finally {
      store.stop();
      localStorage.clear();
      sessionStorage.clear();
    }
  });

  test("archiveSession treats session.partial_failure as archived and shows the server's child failure message", async () => {
    const ws = new SessionMockWs();
    const partialMessage =
      "archived parent, but 1 child session(s) failed: child-1 (session is locked by another process)";
    let parentArchived = false;
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => ws,
      persistTabSession: true,
    });
    try {
      ws.onSend = (msg, emit) => {
        if (!msg.method) return;
        const reply = (result: unknown) => queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.2",
            server: { name: "mare", version: "1.4.0" },
            capabilities: {
              methods: ["session.load", "session.close", "session.archive", "session.list", "events.subscribe", "ui.attach"],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s-init", session_epoch: "ep-init", name: "Init", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "session.list") {
          reply({
            data: [
              { session_id: "s-init", name: "Init", cwd: "/repo", loaded: true, leaf_entry_id: "l-init" },
              ...(parentArchived
                ? []
                : [{ session_id: "s-parent", name: "Parent", cwd: "/repo", loaded: false, leaf_entry_id: "l-parent" }]),
            ],
            next_cursor: null,
          });
        } else if (msg.method === "session.close") {
          reply({ closed: true });
        } else if (msg.method === "session.archive") {
          parentArchived = true;
          queueMicrotask(() =>
            emit({
              jsonrpc: "2.0",
              id: msg.id,
              error: {
                code: -32000,
                message: partialMessage,
                data: { code: "session.partial_failure", data: { failed_children: [{ session_id: "child-1" }] } },
              },
            }),
          );
        } else if (msg.method === "ui.attach") {
          reply({ session_id: msg.params.session_id, session_epoch: "ep-init", responder: true, takeover: [], snapshot: {} });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: "ep-init", seq: 1 });
        } else {
          reply({ data: [] });
        }
      };

      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(35);

      await store.archiveSession("s-parent");
      await Bun.sleep(15);
      expect(ws.sent.some((m) => m.method === "session.archive" && m.params?.session_id === "s-parent")).toBe(true);
      expect(store.toasts().some((t) => t.level === "warning" && t.text === partialMessage)).toBe(true);
      expect(store.toasts().some((t) => t.text.includes("another tab or client"))).toBe(false);
      expect(store.sessions().some((s) => s.session_id === "s-parent")).toBe(false);
    } finally {
      store.stop();
      localStorage.clear();
      sessionStorage.clear();
    }
  });

  test("unarchiveSession treats session.partial_failure as unarchived and shows the server's child failure message", async () => {
    const ws = new SessionMockWs();
    const partialMessage =
      "unarchived parent, but 1 child session(s) failed: child-1 (session is locked by another process)";
    let parentUnarchived = false;
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => ws,
      persistTabSession: true,
    });
    try {
      ws.onSend = (msg, emit) => {
        if (!msg.method) return;
        const reply = (result: unknown) => queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.2",
            server: { name: "mare", version: "1.4.0" },
            capabilities: {
              methods: ["session.load", "session.unarchive", "session.list", "events.subscribe", "ui.attach"],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s-init", session_epoch: "ep-init", name: "Init", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "session.list") {
          if (msg.params?.archived) {
            reply({
              data: parentUnarchived
                ? []
                : [{ session_id: "s-archived", name: "Archived Parent", cwd: "/repo", loaded: false, archived: true, leaf_entry_id: "l-arch" }],
              next_cursor: null,
            });
          } else {
            reply({
              data: [
                { session_id: "s-init", name: "Init", cwd: "/repo", loaded: true, leaf_entry_id: "l-init" },
                ...(parentUnarchived
                  ? [{ session_id: "s-archived", name: "Archived Parent", cwd: "/repo", loaded: false, leaf_entry_id: "l-arch" }]
                  : []),
              ],
              next_cursor: null,
            });
          }
        } else if (msg.method === "session.unarchive") {
          parentUnarchived = true;
          queueMicrotask(() =>
            emit({
              jsonrpc: "2.0",
              id: msg.id,
              error: {
                code: -32000,
                message: partialMessage,
                data: { code: "session.partial_failure", data: { failed_children: [{ session_id: "child-1" }] } },
              },
            }),
          );
        } else if (msg.method === "ui.attach") {
          reply({ session_id: msg.params.session_id, session_epoch: "ep-init", responder: true, takeover: [], snapshot: {} });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: "ep-init", seq: 1 });
        } else {
          reply({ data: [] });
        }
      };

      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(35);

      await store.refreshArchivedSessions();
      expect(store.archivedSessions().map((s) => s.session_id)).toEqual(["s-archived"]);

      await store.unarchiveSession("s-archived");
      await Bun.sleep(15);
      expect(ws.sent.some((m) => m.method === "session.unarchive" && m.params?.session_id === "s-archived")).toBe(true);
      expect(store.toasts().some((t) => t.level === "warning" && t.text === partialMessage)).toBe(true);
      expect(store.toasts().some((t) => t.level === "error")).toBe(false);
      expect(store.toasts().some((t) => t.text.includes("another tab or client"))).toBe(false);
      expect(store.archivedSessions().some((s) => s.session_id === "s-archived")).toBe(false);
      expect(store.sessions().some((s) => s.session_id === "s-archived")).toBe(true);
    } finally {
      store.stop();
      localStorage.clear();
      sessionStorage.clear();
    }
  });

  test("switchSession, createSession, and forkSession detach ui.detach and reset subscription even when server reports session in_use", async () => {
    const ws = new SessionMockWs();
    let createSeq = 0;
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => ws,
      persistTabSession: true,
    });
    try {
      ws.onSend = (msg, emit) => {
        if (!msg.method) return;
        const reply = (result: unknown) => queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.2",
            server: { name: "mare", version: "1.4.0" },
            capabilities: {
              methods: [
                "session.create",
                "session.load",
                "session.fork",
                "session.close",
                "session.list",
                "session.list_items",
                "events.subscribe",
                "ui.attach",
                "ui.detach",
                "ui.close_overlay",
              ],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s1", session_epoch: "ep-s1", name: "Shared One", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "session.load") {
          const sid = msg.params.session_id;
          reply({ session_id: sid, session_epoch: `ep-${sid}`, cwd: "/repo", loaded: true });
        } else if (msg.method === "session.create") {
          createSeq += 1;
          const sid = `s-created-${createSeq}`;
          reply({ session_id: sid, session_epoch: `ep-${sid}`, cwd: "/repo", loaded: true });
        } else if (msg.method === "session.fork") {
          reply({ session_id: "s-forked", session_epoch: "ep-forked", cwd: "/repo", loaded: true });
        } else if (msg.method === "session.list") {
          reply({
            data: [
              { session_id: "s1", name: "Shared One", cwd: "/repo", loaded: true },
              { session_id: "s2", name: "Two", cwd: "/repo", loaded: false },
            ],
            next_cursor: null,
          });
        } else if (msg.method === "session.list_items") {
          const sid = msg.params.session_id;
          reply({
            data:
              sid === "s-created-1"
                ? [
                    { item_id: "u1", entry_id: "u1", type: "user_message", message: { role: "user", content: [{ type: "text", text: "first" }] } },
                    { item_id: "a1", entry_id: "a1", type: "assistant_message", message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "ok" }] } },
                    { item_id: "u2", entry_id: "u2", type: "user_message", message: { role: "user", content: [{ type: "text", text: "edit me" }] } },
                  ]
                : [],
            has_more: false,
          });
        } else if (msg.method === "ui.attach") {
          reply({
            session_id: msg.params.session_id,
            session_epoch: `ep-${msg.params.session_id}`,
            responder: true,
            takeover: [],
            snapshot: { widgets: [], statuses: [], overlays: [] },
          });
        } else if (msg.method === "ui.detach") {
          reply({ ok: true });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: `ep-${msg.params.session_id ?? "all"}`, seq: 1 });
        } else if (msg.method === "session.close") {
          reply({ closed: false, reason: "in_use" });
        } else {
          reply({ data: [] });
        }
      };

      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(30);

      // 1. Switch from s1 -> s2: sends ui.detach + scope:"all" before subscribing to s2, and lets server decide session.close(if_unused)
      await store.switchSession("s2");
      await Bun.sleep(25);
      expect(ws.sent.some((m) => m.method === "session.close" && m.params?.session_id === "s1" && m.params?.if_unused === true)).toBe(true);
      const detachS1Idx = ws.sent.findIndex((m) => m.method === "ui.detach" && m.params?.session_id === "s1");
      const resetSubIdx = ws.sent.findIndex(
        (m, idx) => idx > detachS1Idx - 5 && m.method === "events.subscribe" && m.params?.scope === "all",
      );
      const attachS2Idx = ws.sent.findIndex((m) => m.method === "ui.attach" && m.params?.session_id === "s2");
      expect(detachS1Idx).toBeGreaterThan(-1);
      expect(resetSubIdx).toBeGreaterThan(-1);
      expect(attachS2Idx).toBeGreaterThan(detachS1Idx);
      expect(attachS2Idx).toBeGreaterThan(resetSubIdx);

      // 2. createSession from s2 detaches s2 and resets subscription
      await store.createSession();
      await Bun.sleep(25);
      expect(ws.sent.some((m) => m.method === "ui.detach" && m.params?.session_id === "s2")).toBe(true);

      // 3. forkSession from s-created-1 detaches s-created-1
      await store.forkSession("s-created-1", "u2");
      await Bun.sleep(25);
      expect(ws.sent.some((m) => m.method === "ui.detach" && m.params?.session_id === "s-created-1")).toBe(true);
    } finally {
      store.stop();
      localStorage.clear();
      sessionStorage.clear();
    }
  });

  test("/resume disambiguates exact IDs, paginates prefix/name matches, and warns on ambiguous matches", async () => {
    const ws = new SessionMockWs();
    const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => ws });
    try {
      ws.onSend = (msg, emit) => {
        if (!msg.method) return;
        const reply = (result: unknown) => queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.4.0" },
            capabilities: {
              methods: ["session.list", "session.load", "events.subscribe", "ui.attach"],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s-start", session_epoch: "ep-start", name: "Start", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "session.list") {
          if (!msg.params?.cursor) {
            reply({
              data: [
                { session_id: "s-start", name: "Start", cwd: "/repo", loaded: true },
                { session_id: "feat-111", name: "Release Prep", cwd: "/repo", loaded: false },
                { session_id: "s-dup-1", name: "Sprint Planning", cwd: "/repo", loaded: false },
                { session_id: "alpha", name: "AlphaExact", cwd: "/repo", loaded: false },
                { session_id: "alpha-sub", name: "AlphaSub", cwd: "/repo", loaded: false },
              ],
              next_cursor: "page-2",
            });
          } else {
            reply({
              data: [
                { session_id: "s-dup-2", name: "sprint planning", cwd: "/repo", loaded: false },
                { session_id: "s-unique-p2", name: "Paginated Target", cwd: "/repo", loaded: false },
              ],
              next_cursor: null,
            });
          }
        } else if (msg.method === "session.load") {
          const sid = msg.params.session_id;
          reply({ session_id: sid, session_epoch: `ep-${sid}`, cwd: "/repo", loaded: true });
        } else if (msg.method === "ui.attach") {
          reply({
            session_id: msg.params.session_id,
            session_epoch: `ep-${msg.params.session_id}`,
            responder: true,
            takeover: [],
            snapshot: { widgets: [], statuses: [], overlays: [] },
          });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: `ep-${msg.params.session_id ?? "start"}`, seq: 1 });
        } else {
          reply({ data: [] });
        }
      };

      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(30);

      // 1. Exact session_id match takes strict precedence over sibling prefix ("alpha" vs "alpha-sub")
      await store.sendPrompt("/resume alpha");
      await Bun.sleep(25);
      expect(store.activeSession()?.session_id).toBe("alpha");

      // 2. Ambiguous case-insensitive name across paginated pages warns instead of switching silently
      await store.sendPrompt("/resume Sprint Planning");
      await Bun.sleep(30);
      expect(store.activeSession()?.session_id).toBe("alpha");
      expect(store.toasts().some((t) => t.level === "warning" && /ambiguous session match/i.test(t.text))).toBe(true);

      // 3. Ambiguous ID prefix warns without switching
      await store.sendPrompt("/resume s-dup-");
      await Bun.sleep(20);
      expect(store.activeSession()?.session_id).toBe("alpha");

      // 4. Unambiguous name match on page 2 resolves and switches cleanly
      await store.sendPrompt("/resume paginated target");
      await Bun.sleep(30);
      expect(store.activeSession()?.session_id).toBe("s-unique-p2");

      // 5. Unknown target warns cleanly
      await store.sendPrompt("/resume nonexistent-session");
      await Bun.sleep(20);
      expect(store.toasts().some((t) => t.level === "warning" && /no session matches/i.test(t.text))).toBe(true);
    } finally {
      store.stop();
    }
  });

  test("/fork captures the forked user prompt without attachment markup and restores it into editorState, while /schedule list formats structured items cleanly", async () => {
    const ws = new SessionMockWs();
    const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => ws });
    let activeSid = "s-main";
    try {
      ws.onSend = (msg, emit) => {
        if (!msg.method) return;
        const reply = (result: unknown) => queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.4.0" },
            capabilities: {
              methods: [
                "session.list",
                "session.list_items",
                "session.fork",
                "commands.run",
                "events.subscribe",
                "ui.attach",
              ],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s-main", session_epoch: "ep-main", name: "Main", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "session.list") {
          reply({ data: [{ session_id: activeSid, name: "Main", cwd: "/repo", loaded: true }], next_cursor: null });
        } else if (msg.method === "session.list_items") {
          if (msg.params.session_id === "s-main") {
            reply({
              data: inListOrder(msg, [
                { item_id: "u1", entry_id: "u1", type: "user_message", message: { role: "user", content: [{ type: "text", text: "Hello" }] } },
                { item_id: "a1", entry_id: "a1", type: "assistant_message", message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "Hi!" }] } },
                {
                  item_id: "u2",
                  entry_id: "u2",
                  type: "user_message",
                  message: {
                    role: "user",
                    content: [
                      {
                        type: "text",
                        text: '<attached_file name="notes.md">\nhello\n</attached_file>\nRefactor scheduler prompt cleanly',
                      },
                    ],
                  },
                },
              ]),
              has_more: false,
            });
          } else {
            reply({
              data: inListOrder(msg, [
                { item_id: "u1", entry_id: "u1", type: "user_message", message: { role: "user", content: [{ type: "text", text: "Hello" }] } },
                { item_id: "a1", entry_id: "a1", type: "assistant_message", message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "Hi!" }] } },
              ]),
              has_more: false,
            });
          }
        } else if (msg.method === "session.fork") {
          activeSid = "s-forked";
          reply({ session_id: "s-forked", session_epoch: "ep-forked", name: "Forked", cwd: "/repo", loaded: true });
        } else if (msg.method === "commands.run") {
          if (msg.params.line === "/schedule list") {
            reply({
              result: {
                items: [
                  { id: "sch-1", name: "Daily standup", cron: "0 9 * * *", enabled: true },
                  { id: "sch-2", prompt: "Nightly check", schedule: "0 2 * * *", paused: true },
                ],
              },
            });
          } else if (msg.params.line === "/schedule notify-empty") {
            queueMicrotask(() =>
              emit({
                jsonrpc: "2.0",
                method: "ui.notify",
                params: {
                  text: 'Definition/history data (inbox receipt is not execution completion):\n{"items":[]}',
                  level: "info",
                },
              }),
            );
            reply({ result: { status: "completed" } });
          } else if (msg.params.line === "/schedule notify-items") {
            queueMicrotask(() =>
              emit({
                jsonrpc: "2.0",
                method: "ui.notify",
                params: {
                  text: 'Definition/history data (inbox receipt is not execution completion):\n{"items":[{"record":{"id":"sch-9","title":"Hourly sync","kind":"every","scheduled_at":"2026-12-04T14:00:00Z"},"status":"active"}]}',
                  level: "info",
                },
              }),
            );
            reply({ result: { status: "completed" } });
          } else {
            reply({ result: { items: [] } });
          }
        } else if (msg.method === "ui.attach") {
          reply({
            session_id: msg.params.session_id,
            session_epoch: `ep-${msg.params.session_id}`,
            responder: true,
            takeover: [],
            snapshot: { widgets: [], statuses: [], overlays: [] },
          });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: `ep-${msg.params.session_id ?? "main"}`, seq: 1 });
        } else {
          reply({ data: [] });
        }
      };

      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(35);

      // 1. /schedule list formats structured items as human-readable text without raw JSON
      await store.sendPrompt("/schedule list");
      await Bun.sleep(15);
      const schedToast = store.toasts().find((t) => t.text.includes("Daily standup"));
      expect(schedToast).toBeDefined();
      expect(schedToast?.text).toContain("0 9 * * *");
      expect(schedToast?.text).toContain("Nightly check");
      expect(schedToast?.text).toContain("paused");
      expect(schedToast?.text).not.toContain('"items"');

      // Empty structured list prints friendly "No items."
      await store.sendPrompt("/schedule empty");
      await Bun.sleep(15);
      expect(store.toasts().some((t) => t.text === "No items.")).toBe(true);

      // 2. /fork restores the editable prompt text (without <attached_file> block) into editorState
      await store.sendPrompt("/fork");
      await Bun.sleep(35);
      expect(store.activeSession()?.session_id).toBe("s-forked");
      expect(store.editorState()?.text).toBe("Refactor scheduler prompt cleanly");
      expect((store.editorState()?.revision ?? 0) >= 1).toBe(true);

      // 3. ui.notify payloads carrying structured list JSON format cleanly without raw JSON
      await store.sendPrompt("/schedule notify-empty");
      await Bun.sleep(15);
      expect(store.toasts().some((t) => t.text === "No scheduled tasks.")).toBe(true);

      await store.sendPrompt("/schedule notify-items");
      await Bun.sleep(15);
      const notifyToast = store.toasts().find((t) => t.text.includes("Hourly sync"));
      expect(notifyToast).toBeDefined();
      expect(notifyToast?.text).toContain("active");
      expect(notifyToast?.text).not.toContain('"items"');
    } finally {
      store.stop();
    }
  });

  test("deleteSession clears locally dismissed overlays for deleted session from memory and sessionStorage", async () => {
    sessionStorage.clear();
    localStorage.clear();
    const ws = new SessionMockWs();
    let sessions = [
      { session_id: "s1", title: "First", updated_at_ms: 1000, active: false },
      { session_id: "s2", title: "Second", updated_at_ms: 2000, active: false },
    ];
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => ws,
      persistTabSession: true,
    });
    try {
      ws.onSend = (msg, emit) => {
        const reply = (result: unknown) =>
          queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            session_id: "s1",
            capabilities: { ui_overlay_close: true },
          });
        } else if (msg.method === "session.list") {
          reply({ sessions });
        } else if (msg.method === "session.attach") {
          reply({ session_id: msg.params.session_id, entries: [] });
        } else if (msg.method === "session.close") {
          reply({ closed: true });
        } else if (msg.method === "session.delete") {
          const sid = msg.params.session_id;
          sessions = sessions.filter((s) => s.session_id !== sid);
          reply({ deleted: true });
        } else if (msg.method === "ui.attach") {
          const sid = String(msg.params.session_id ?? "s1");
          reply({
            session_id: sid,
            session_epoch: `ep-${sid}`,
            responder: true,
            takeover: [],
            snapshot: { widgets: [], statuses: [], overlays: [] },
          });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: `ep-${msg.params.session_id ?? "s1"}`, seq: 1 });
        } else {
          reply({});
        }
      };

      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(35);

      ws.emit({
        jsonrpc: "2.0",
        method: "ui.overlay",
        params: { session_id: "s1", title: "Help", open: true, opening_id: "ov-del-1", node: "S1 Help" },
      });
      await Bun.sleep(5);
      store.closeOverlay({ session_id: "s1", title: "Help", opening_id: "ov-del-1" });
      expect(store.overlay()).toBeNull();

      await store.switchSession("s2");
      await Bun.sleep(20);
      ws.emit({
        jsonrpc: "2.0",
        method: "ui.overlay",
        params: { session_id: "s2", title: "Help", open: true, opening_id: "ov-keep-2", node: "S2 Help" },
      });
      await Bun.sleep(5);
      store.closeOverlay({ session_id: "s2", title: "Help", opening_id: "ov-keep-2" });

      const beforeDelete = JSON.parse(sessionStorage.getItem("mare:web:dismissed-overlays") ?? "{}") as Record<
        string,
        string[]
      >;
      expect(beforeDelete.s1).toEqual(["ov-del-1"]);
      expect(beforeDelete.s2).toEqual(["ov-keep-2"]);

      await store.deleteSession("s1");
      await Bun.sleep(20);

      const afterDeleteS1 = JSON.parse(sessionStorage.getItem("mare:web:dismissed-overlays") ?? "{}") as Record<
        string,
        string[]
      >;
      expect(afterDeleteS1.s1).toBeUndefined();
      expect(afterDeleteS1.s2).toEqual(["ov-keep-2"]);

      await store.deleteSession("s2");
      await Bun.sleep(20);
      expect(sessionStorage.getItem("mare:web:dismissed-overlays")).toBeNull();
    } finally {
      store.stop();
      sessionStorage.clear();
      localStorage.clear();
    }
  });

  test("mergeActiveItemsIntoTimeline restores active assistant items lacking type (role-only) and streams subsequent deltas", () => {
    const entries = buildTimelineFromBaseline([], [
      {
        item_id: "m-role-only",
        item: { message: undefined, role: "assistant" } as unknown as NonNullable<
          Parameters<typeof mergeActiveItemsIntoTimeline>[1][number]["item"]
        >,
        content: [
          { kind: "thinking", text: "Think", offset: 5 },
          { kind: "text", text: "Hello ", offset: 6 },
        ],
      },
    ]);

    expect(entries).toHaveLength(1);
    const assistant = entries[0];
    expect(assistant?.kind).toBe("assistant");
    if (assistant?.kind === "assistant") {
      expect(assistant.streaming).toBe(true);
      expect(assistant.blocks.find((b) => b.type === "text")?.text).toBe("Hello ");
    }

    const r = applyTimelineEvent(entries, {
      type: "item/delta",
      seq: 1,
      turn_id: "t1",
      data: { turn_id: "t1", item_id: "m-role-only", kind: "text", delta: "world!", offset: 6 },
    });
    expect(r.offsetMismatch).toBe(false);
    if (assistant?.kind === "assistant") {
      expect(assistant.blocks.find((b) => b.type === "text")?.text).toBe("Hello world!");
    }
  });

  test("unresolved tool_call during active turn or present in activeItems renders as pending/running rather than completed", () => {
    const rawEntries = [
      {
        type: "message",
        entry_id: "e-user",
        message: { role: "user", content: [{ type: "text", text: "write b.txt" }] },
      },
      {
        type: "message",
        entry_id: "e-asst",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "writing" },
            { type: "tool_call", id: "call-pending", name: "write", arguments: { path: "b.txt" } },
          ],
        },
      },
    ];

    const withActiveItem = buildTimelineFromBaseline(
      rawEntries,
      [
        {
          item_id: "call-pending",
          item: { item_id: "call-pending", type: "tool_call", tool_call_id: "call-pending", name: "write", arguments: { path: "b.txt" } },
          content: [],
        },
      ],
      { turnActive: true },
    );
    const asst = withActiveItem.find((e) => e.kind === "assistant");
    expect(asst?.kind).toBe("assistant");
    const tool = asst?.kind === "assistant" ? asst.blocks.find((b) => b.type === "tool_call") : undefined;
    expect(tool?.type).toBe("tool_call");
    if (tool?.type === "tool_call") {
      expect(tool.status).toBe("pending");
    }

    // Active output elevates pending tool call to running
    const runningEntries = buildTimelineFromBaseline(
      rawEntries,
      [
        {
          item_id: "call-pending",
          item: { item_id: "call-pending", type: "tool_call", tool_call_id: "call-pending", name: "write" },
          content: [{ kind: "tool_output", text: "working...", offset: 10 }],
        },
      ],
      { turnActive: true },
    );
    const runningAsst = runningEntries.find((e) => e.kind === "assistant");
    const runningTool =
      runningAsst?.kind === "assistant" ? runningAsst.blocks.find((b) => b.type === "tool_call") : undefined;
    expect(runningTool?.type === "tool_call" ? runningTool.status : "").toBe("running");

    // Journal fallback (SessionItem[]) during active turn keeps unresolved tool_call pending
    const sessionItems = buildTimelineFromSessionItems(
      [
        {
          item_id: "i-asst",
          type: "assistant_message",
          message: {
            role: "assistant",
            content: [{ type: "tool_call", id: "call-wait", name: "write", arguments: {} }],
          },
        },
      ],
      { turnActive: true },
    );
    const itemAsst = sessionItems[0];
    const itemTool =
      itemAsst?.kind === "assistant" ? itemAsst.blocks.find((b) => b.type === "tool_call") : undefined;
    expect(itemTool?.type === "tool_call" ? itemTool.status : "").toBe("pending");
  });

  test("parseUserAttachedFiles handles nested XML, quotes, prose, blockquotes, 4-space code, 3+ unclosed fences, and large docs in linear time", () => {
    const att = (name: string, body: string) =>
      `\n<attached_file name="${name.replace(/"/g, "&quot;")}">\n${body}\n</attached_file>`;

    // 1. Literal close tag, inline open+close pair, XML inner <file>, nested unfenced <attached_file>, and quote in filename
    const sourceAndXml = [
      "inspect",
      att("parser.ts", 'const closeTag = "</attached_file>";\nconst SECRET_REST = 1;'),
      att("timeline.ts", 'text: `\\n<attached_file name="${n}">\\n${c}\\n</attached_file>`,\nrest_of_file();'),
      att('we"ird.txt', "quoted name body"),
      '\n<file path="x.xml">\n<root><file>inner</file></root>\n</file>',
      att(
        "nested-unfenced.md",
        '<attached_file name="inner.txt">\ninner body\n</attached_file>\nouter tail',
      ),
      "\ntail",
    ].join("");
    const parsedSource = parseUserAttachedFiles(sourceAndXml);
    expect(parsedSource.files).toEqual([
      { label: "parser.ts", kind: "attached_file" },
      { label: "timeline.ts", kind: "attached_file" },
      { label: 'we"ird.txt', kind: "attached_file" },
      { label: "x.xml", kind: "file" },
      { label: "nested-unfenced.md", kind: "attached_file" },
    ]);
    expect(parsedSource.displayText).toBe("inspect\n\ntail");

    // 2. Prose, inline code, blockquote (with fenced XML example), and 4-space indented code/fence are NOT treated as attachments or fences
    const proseAndQuotes = [
      'How do I write a <file path="a.txt"> tag? Should I close it with </file> or not?',
      'Explain `<attached_file name="x">` and `</attached_file>` syntax.',
      '> ```xml\n> <attached_file name="quoted.xml">\n> body\n> </attached_file>\n> ```',
      '    <attached_file name="indented.txt">\n    code\n    </attached_file>',
      "    ```",
      '<attached_file name="real.txt">\nreal body\n</attached_file>',
    ].join("\n");
    const parsedProse = parseUserAttachedFiles(proseAndQuotes);
    expect(parsedProse.files).toEqual([{ label: "real.txt", kind: "attached_file" }]);
    expect(parsedProse.displayText).toContain('<file path="a.txt">');
    expect(parsedProse.displayText).toContain('`<attached_file name="x">`');
    expect(parsedProse.displayText).toContain('<attached_file name="quoted.xml">');
    expect(parsedProse.displayText).toContain('<attached_file name="indented.txt">');

    // 3. 3, 4, and 5 attachments each ending inside an unclosed fence preserve all pills
    for (const n of [3, 4, 5]) {
      const multi = "q" + Array.from({ length: n }, (_, i) => att(`f${i}.md`, "```\nunclosed " + i)).join("");
      const res = parseUserAttachedFiles(multi);
      expect(res.files.map((f) => f.label)).toEqual(Array.from({ length: n }, (_, i) => `f${i}.md`));
      expect(res.displayText).toBe("q");
    }

    // 4. Linear-time scaling on 5,000 fenced blocks after unclosed fence and 3,000 unclosed-fence attachments
    const doc = Array.from({ length: 5000 }, (_, i) => `## h${i}\n\ntext\n\n\`\`\`sh\ncmd ${i}\n\`\`\`\n`).join("");
    const largeDoc = "review" + att("truncated.md", doc + "```sh\ncut off here") + att("guide.md", doc);
    const t0 = performance.now();
    const resDoc = parseUserAttachedFiles(largeDoc);
    const docMs = performance.now() - t0;
    expect(resDoc.files.map((f) => f.label)).toEqual(["truncated.md", "guide.md"]);
    expect(resDoc.displayText).toBe("review");
    expect(docMs).toBeLessThan(250);

    const manyUnclosed = "q" + Array.from({ length: 3000 }, (_, i) => att(`u${i}.md`, "```\nunclosed " + i)).join("");
    const t1 = performance.now();
    const resMany = parseUserAttachedFiles(manyUnclosed);
    const manyMs = performance.now() - t1;
    expect(resMany.files).toHaveLength(3000);
    expect(resMany.displayText).toBe("q");
    expect(manyMs).toBeLessThan(250);
  });

  test("stale /resume pagination aborts when session changes during refresh and storage release reclaims uiResponder", async () => {
    const ws = new SessionMockWs();
    let releaseSecondList = null as (() => void) | null;
    let listCount = 0;
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => ws,
      persistTabSession: true,
    });
    try {
      localStorage.clear();
      ws.onSend = (msg, emit) => {
        if (!msg.method) return;
        const reply = (result: unknown) => queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.3.0" },
            capabilities: {
              methods: [
                "session.create",
                "session.load",
                "session.close",
                "session.list",
                "events.subscribe",
                "ui.attach",
              ],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s1", session_epoch: "ep-s1", name: "One", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "session.list") {
          listCount += 1;
          if (listCount >= 2 && !releaseSecondList) {
            releaseSecondList = () =>
              emit({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  data: [
                    { session_id: "s1", name: "One", cwd: "/repo", loaded: true },
                    { session_id: "alpha", name: "Alpha", cwd: "/repo", loaded: false },
                    { session_id: "target-late", name: "Target Late", cwd: "/repo", loaded: false },
                  ],
                  next_cursor: null,
                },
              });
            return;
          }
          reply({
            data: [
              { session_id: "s1", name: "One", cwd: "/repo", loaded: true },
              { session_id: "alpha", name: "Alpha", cwd: "/repo", loaded: false },
            ],
            next_cursor: null,
          });
        } else if (msg.method === "session.load") {
          const sid = msg.params.session_id;
          reply({ session_id: sid, session_epoch: `ep-${sid}`, cwd: "/repo", loaded: true });
        } else if (msg.method === "session.close") {
          reply({ closed: true });
        } else if (msg.method === "ui.attach") {
          const sid = msg.params.session_id;
          reply({
            session_id: sid,
            session_epoch: `ep-${sid}`,
            responder: true,
            takeover: [],
            snapshot: { widgets: [], statuses: [], overlays: [] },
          });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: `ep-${msg.params.session_id ?? "s1"}`, seq: 1 });
        } else {
          reply({ data: [] });
        }
      };

      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(35);

      // Start slow /resume target-late, switch to alpha while refreshSessions is in flight -> must not override alpha
      const pendingResume = store.sendPrompt("/resume target-late");
      await Bun.sleep(10);
      expect(releaseSecondList).not.toBeNull();
      await store.switchSession("alpha");
      await Bun.sleep(15);
      releaseSecondList?.();
      await pendingResume;
      await Bun.sleep(20);
      expect(store.activeSession()?.session_id).toBe("alpha");
      expect(ws.sent.some((m) => m.method === "session.load" && m.params?.session_id === "target-late")).toBe(false);
    } finally {
      store.stop();
      localStorage.clear();
      sessionStorage.clear();
    }
  });

  test("recovers from baseline.item_too_large via session.list_items/partial fallback and ignores cancelled permission preset", async () => {
    // 1. baseline.read fails with baseline.item_too_large -> falls back to session.list_items cleanly
    const bigOutput = Array.from({ length: 500 }, (_, i) => `line-${i}`).join("\n");
    class BigBaselineWs extends StoreMockWs {
      override send(raw: string) {
        this.sent.push(JSON.parse(raw));
        const msg = JSON.parse(raw);
        if (!msg.method) return;
        const older = olderMareReply(msg);
        if (older) return queueMicrotask(() => this.emit(older));
        const reply = (res: unknown) =>
          queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: res }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.2.0" },
            capabilities: {
              methods: ["baseline.read", "session.list_items", "permissions.set"],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s-big", session_epoch: "ep-big", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "events.subscribe") {
          queueMicrotask(() => {
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "snapshot", session_epoch: "ep-big" } });
            this.emit({
              jsonrpc: "2.0",
              method: "snapshot",
              params: {
                session_id: "s-big",
                session_epoch: "ep-big",
                seq: 10,
                baseline_id: "bl-big",
                parts: ["entries", "active_items"],
                retained: { state: "idle", leaf_entry_id: "a1" },
              },
            });
          });
        } else if (msg.method === "baseline.read") {
          if (msg.params?.part === "entries") {
            queueMicrotask(() =>
              this.emit({
                jsonrpc: "2.0",
                id: msg.id,
                error: {
                  code: -32000,
                  message: "one baseline item exceeds the page limit",
                  data: { code: "baseline.item_too_large" },
                },
              }),
            );
          } else {
            reply({ data: [], next_cursor: null });
          }
        } else if (msg.method === "session.list_items") {
          reply({
            data: [
              {
                item_id: "u1",
                entry_id: "u1",
                type: "user_message",
                message: { role: "user", content: [{ type: "text", text: "Run big seq" }] },
              },
              {
                item_id: "a1",
                entry_id: "a1",
                type: "assistant_message",
                message: {
                  role: "assistant",
                  content: [{ type: "tool_call", id: "tc-big", name: "bash", arguments: { command: "seq 1 500" } }],
                },
              },
              {
                item_id: "tc-big",
                entry_id: "a1",
                type: "tool_call",
                tool_call_id: "tc-big",
                name: "bash",
                arguments: { command: "seq 1 500" },
                message: {
                  role: "tool_result",
                  tool_call_id: "tc-big",
                  content: [{ type: "text", text: bigOutput }],
                },
              },
            ],
            next_cursor: null,
          });
        } else if (msg.method === "permissions.set") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              error: { code: -32000, message: "cancelled", data: { code: "cancelled" } },
            }),
          );
        } else {
          reply({ data: [] });
        }
      }
    }
    let ws!: BigBaselineWs;
    const dispose1 = createRoot(async (cleanup) => {
      const store = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => (ws = new BigBaselineWs()),
      });

      store.start();
      await Bun.sleep(0);
      ws.emitOpen();
      await Bun.sleep(50);

      expect(store.syncState()).toBe("live");
      expect(store.timeline().length).toBeGreaterThanOrEqual(2);
      expect(JSON.stringify(store.timeline())).toContain("Run big seq");
      expect(JSON.stringify(store.timeline())).toContain("line-499");

      // 2. declining confirmation returns rpcCode: "cancelled" -> no "cancelled" error toast
      await store.selectPermissionPreset("full-access");
      await Bun.sleep(10);
      expect(store.toasts().some((t) => t.text === "cancelled" && t.level === "error")).toBe(false);

      store.stop();
      cleanup();
    });
    await dispose1;

    // 3. fallback when session.list_items is unavailable after partial baseline pages -> partial timeline + notice
    class PartialBaselineWs extends StoreMockWs {
      override send(raw: string) {
        const msg = JSON.parse(raw);
        if (!msg.method) return;
        const reply = (res: unknown) =>
          queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: res }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.2.0" },
            capabilities: {
              methods: ["baseline.read"],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s-part", session_epoch: "ep-part", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "events.subscribe") {
          queueMicrotask(() => {
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "snapshot", session_epoch: "ep-part" } });
            this.emit({
              jsonrpc: "2.0",
              method: "snapshot",
              params: {
                session_id: "s-part",
                session_epoch: "ep-part",
                seq: 5,
                baseline_id: "bl-part",
                parts: ["entries"],
                retained: { state: "idle", leaf_entry_id: "m-unfetched-tail" },
              },
            });
          });
        } else if (msg.method === "baseline.read") {
          if (!msg.params?.cursor) {
            reply({
              data: [
                { type: "message", entry_id: "m1", message: { role: "user", content: [{ type: "text", text: "Earlier page" }] } },
              ],
              next_cursor: "p2",
            });
          } else {
            queueMicrotask(() =>
              this.emit({
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32000, message: "too large", data: { code: "baseline.item_too_large" } },
              }),
            );
          }
        } else {
          reply({ data: [] });
        }
      }
    }
    let ws2!: PartialBaselineWs;
    const dispose2 = createRoot(async (cleanup) => {
      const store = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => (ws2 = new PartialBaselineWs()),
      });

      store.start();
      await Bun.sleep(0);
      ws2.emitOpen();
      await Bun.sleep(50);

      expect(store.syncState()).toBe("live");
      expect(JSON.stringify(store.timeline())).toContain("Earlier page");
      expect(JSON.stringify(store.timeline())).toContain("Partial session history");
      store.stop();
      cleanup();
    });
    await dispose2;

    // 4. partial session.list_items pages retained on limit=1 failure, and first-page total failure still recovers into live partial notice
    class PartialItemsFallbackWs extends StoreMockWs {
      override send(raw: string) {
        const msg = JSON.parse(raw);
        if (!msg.method) return;
        const older = olderMareReply(msg);
        if (older) return queueMicrotask(() => this.emit(older));
        const reply = (res: unknown) =>
          queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: res }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.2.0" },
            capabilities: {
              methods: ["baseline.read", "session.list_items"],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s-pi", session_epoch: "ep-pi", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "events.subscribe") {
          queueMicrotask(() => {
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "snapshot", session_epoch: "ep-pi" } });
            this.emit({
              jsonrpc: "2.0",
              method: "snapshot",
              params: {
                session_id: "s-pi",
                session_epoch: "ep-pi",
                seq: 7,
                baseline_id: "bl-pi",
                parts: ["entries"],
                retained: { state: "idle", leaf_entry_id: "tail-unseen" },
              },
            });
          });
        } else if (msg.method === "baseline.read") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              error: { code: -32000, message: "too large", data: { code: "baseline.item_too_large" } },
            }),
          );
        } else if (msg.method === "session.list_items") {
          if (msg.params?.limit === 1 && !msg.params?.cursor) {
            reply({
              data: [
                {
                  item_id: "pi-1",
                  entry_id: "e-pi-1",
                  type: "user_message",
                  message: { role: "user", content: [{ type: "text", text: "Preserved page-1 item" }] },
                },
              ],
              next_cursor: "pi-c2",
            });
          } else {
            queueMicrotask(() =>
              this.emit({
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32000, message: "node overflow", data: { code: "baseline.item_too_large" } },
              }),
            );
          }
        } else {
          reply({ data: [] });
        }
      }
    }
    let ws3!: PartialItemsFallbackWs;
    const dispose3 = createRoot(async (cleanup) => {
      const store = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => (ws3 = new PartialItemsFallbackWs()),
      });
      store.start();
      await Bun.sleep(0);
      ws3.emitOpen();
      await Bun.sleep(60);

      expect(store.syncState()).toBe("live");
      expect(JSON.stringify(store.timeline())).toContain("Preserved page-1 item");
      expect(JSON.stringify(store.timeline())).toContain("Partial session history");
      store.stop();
      cleanup();
    });
    await dispose3;

    // 5. When page 1 item #1 fails across both baseline.read and session.list_items (idle, 0 entries), still enter live with Partial notice
    class FirstItemTooLargeWs extends StoreMockWs {
      override send(raw: string) {
        const msg = JSON.parse(raw);
        if (!msg.method) return;
        const older = olderMareReply(msg);
        if (older) return queueMicrotask(() => this.emit(older));
        const reply = (res: unknown) =>
          queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: res }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.2.0" },
            capabilities: {
              methods: ["baseline.read", "session.list_items"],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s-empty-ov", session_epoch: "ep-eo", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "events.subscribe") {
          queueMicrotask(() => {
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "snapshot", session_epoch: "ep-eo" } });
            this.emit({
              jsonrpc: "2.0",
              method: "snapshot",
              params: {
                session_id: "s-empty-ov",
                session_epoch: "ep-eo",
                seq: 9,
                baseline_id: "bl-eo",
                parts: ["entries"],
                retained: { state: "idle", leaf_entry_id: "only-huge" },
              },
            });
          });
        } else if (msg.method === "baseline.read" || msg.method === "session.list_items") {
          queueMicrotask(() =>
            this.emit({
              jsonrpc: "2.0",
              id: msg.id,
              error: { code: -32000, message: "item 1 too large", data: { code: "baseline.item_too_large" } },
            }),
          );
        } else {
          reply({ data: [] });
        }
      }
    }
    let ws4!: FirstItemTooLargeWs;
    const dispose4 = createRoot(async (cleanup) => {
      const store = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => (ws4 = new FirstItemTooLargeWs()),
      });
      store.start();
      await Bun.sleep(0);
      ws4.emitOpen();
      await Bun.sleep(60);

      expect(store.syncState()).toBe("live");
      expect(store.timeline().length).toBe(1);
      expect(store.timeline()[0]!.kind).toBe("notice");
      expect(JSON.stringify(store.timeline())).toContain("Partial session history");
      store.stop();
      cleanup();
    });
    await dispose4;

    // 6. buildTimelineFromSessionItems maps compaction tokens_before/tokens_after
    const compactedEntries = buildTimelineFromSessionItems([
      {
        item_id: "cmp-1",
        type: "compaction",
        summary: "Compacted 12k tokens",
        tokens_before: 12000,
        tokens_after: 1800,
      },
    ]);
    expect(compactedEntries.length).toBe(1);
    expect(compactedEntries[0]).toEqual({
      kind: "compaction",
      id: "cmp-1",
      summary: "Compacted 12k tokens",
      tokensBefore: 12000,
      tokensAfter: 1800,
    });
  });

  test("prefers partialListItems.length > 0 over stale baseline.read branch fallback", async () => {
    class PartialOverStaleWs extends StoreMockWs {
      override send(raw: string) {
        const msg = JSON.parse(raw);
        if (!msg.method) return;
        const older = olderMareReply(msg);
        if (older) return queueMicrotask(() => this.emit(older));
        const reply = (res: unknown) =>
          queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result: res }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.3.0" },
            capabilities: {
              methods: ["baseline.read", "session.list_items"],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s-partial", session_epoch: "ep-p", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "events.subscribe") {
          queueMicrotask(() => {
            this.emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "snapshot", session_epoch: "ep-p" } });
            this.emit({
              jsonrpc: "2.0",
              method: "snapshot",
              params: {
                session_id: "s-partial",
                session_epoch: "ep-p",
                seq: 1,
                baseline_id: "bl-p",
                parts: ["entries"],
                retained: { state: "idle", leaf_entry_id: "cur-2" },
              },
            });
          });
        } else if (msg.method === "baseline.read") {
          if (msg.params?.part === "entries" && !msg.params?.cursor) {
            reply({
              data: [
                {
                  type: "message",
                  entry_id: "abandoned-1",
                  message: { role: "user", content: [{ type: "text", text: "Abandoned branch prompt" }] },
                },
                {
                  type: "message",
                  entry_id: "cur-2",
                  message: { role: "assistant", content: [{ type: "text", text: "Abandoned reply" }] },
                },
              ],
              next_cursor: "b2",
            });
          } else {
            queueMicrotask(() =>
              this.emit({
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32000, message: "item too large", data: { code: "baseline.item_too_large" } },
              }),
            );
          }
        } else if (msg.method === "session.list_items") {
          if (msg.params?.limit === 1 && !msg.params?.cursor) {
            queueMicrotask(() =>
              this.emit({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  data: [
                    {
                      item_id: "cur-1",
                      entry_id: "cur-1",
                      type: "user_message",
                      message: { role: "user", content: [{ type: "text", text: "Current branch prompt" }] },
                    },
                  ],
                  next_cursor: "i2",
                },
              }),
            );
          } else {
            queueMicrotask(() =>
              this.emit({
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32000, message: "item too large", data: { code: "baseline.item_too_large" } },
              }),
            );
          }
        } else {
          reply({ data: [] });
        }
      }
    }

    let ws!: PartialOverStaleWs;
    const dispose = createRoot(async (cleanup) => {
      const store = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => (ws = new PartialOverStaleWs()),
      });
      store.start();
      await Bun.sleep(0);
      ws.emitOpen();
      await Bun.sleep(50);

      expect(store.syncState()).toBe("live");
      const texts = JSON.stringify(store.timeline());
      expect(texts).toContain("Current branch prompt");
      expect(texts).not.toContain("Abandoned branch prompt");
      store.stop();
      cleanup();
    });
    await dispose;
  });

  test("preserves literal <file> XML in user message while extracting host attachment/mention parts", () => {
    const literalPrompt = 'Question:\n<file path="a.txt">\nhello\n</file>\nwhy?';
    const literalOut = extractUserMessageContent([
      { type: "text", text: literalPrompt },
    ]);
    expect(literalOut.text).toBe(literalPrompt);
    expect(literalOut.attachedFiles).toEqual([]);

    const mixedWithHostPart = extractUserMessageContent([
      { type: "text", text: "Check @" + '"a.txt"' + ' and literal <file path="lit.txt">\nkeep\n</file>' },
      { type: "file", path: "a.txt", name: "a.txt" } as any,
      { type: "text", text: '<file path="notes.md">\nhost injected content\n</file>' },
    ]);
    expect(mixedWithHostPart.text).toContain('literal <file path="lit.txt">\nkeep\n</file>');
    expect(mixedWithHostPart.text).not.toContain("host injected content");
    expect(mixedWithHostPart.attachedFiles).toEqual([
      { label: "a.txt", kind: "file" },
      { label: "notes.md", kind: "file" },
    ]);

    const timelineFromItems = buildTimelineFromSessionItems([
      {
        item_id: "u-lit",
        type: "user_message",
        message: { role: "user", content: [{ type: "text", text: literalPrompt }] },
      },
    ]);
    expect(timelineFromItems.length).toBe(1);
    const u = timelineFromItems[0]!;
    expect(u.kind).toBe("user");
    if (u.kind === "user") {
      expect(u.text).toBe(literalPrompt);
      expect(u.attachedFiles).toEqual([]);
    }
  });

  test("handles /archive, /session, /clone, /name, archive/unarchive, previews, and cross-tab sync", async () => {
    localStorage.clear();
    sessionStorage.clear();
    const ws = new SessionMockWs();
    let sessions: Array<Record<string, unknown>> = [
      { session_id: "s1", name: undefined, cwd: "/repo", loaded: true, updated_at_ms: 200 },
      { session_id: "s2", name: "Second", cwd: "/repo", loaded: false, updated_at_ms: 100 },
      { session_id: "s-empty", name: "Empty", cwd: "/repo", loaded: false, updated_at_ms: 90 },
    ];
    let archived: Array<Record<string, unknown>> = [
      { session_id: "arch-1", name: "Old Archived", cwd: "/repo", archived: true, updated_at_ms: 50 },
    ];
    let loadedItems: Record<string, any[]> = {
      s1: [{ item_id: "u-s1", type: "user_message", message: { role: "user", content: [{ type: "text", text: "Investigate flaky CI" }] } }],
      s2: [],
      "s-empty": [],
    };
    let slowSwitchRelease = null as (() => void) | null;
    let loadCallsForS2 = 0;

    ws.onSend = (msg, emit) => {
      if (!msg.method) return;
      const reply = (result: unknown) => queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
      if (msg.method === "initialize") {
        reply({
          protocol_version: "3.1",
          server: { name: "mare", version: "1.3.0" },
          capabilities: {
            methods: [
              "session.create",
              "session.load",
              "session.close",
              "session.list",
              "session.archive",
              "session.unarchive",
              "session.list_items",
              "session.fork",
              "commands.run",
              "events.subscribe",
              "ui.attach",
            ],
            callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
          },
          session: { session_id: "s1", session_epoch: "ep-s1", cwd: "/repo", loaded: true },
        });
      } else if (msg.method === "session.list") {
        const wantsArchived = msg.params?.archived === true;
        reply({ data: wantsArchived ? [...archived] : [...sessions], next_cursor: null });
      } else if (msg.method === "session.list_items") {
        const sid = String(msg.params?.session_id ?? "s1");
        reply({ data: loadedItems[sid] ?? [], next_cursor: null });
      } else if (msg.method === "session.load") {
        const sid = String(msg.params?.session_id);
        if (sid === "s2") {
          loadCallsForS2 += 1;
          slowSwitchRelease = () =>
            emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { session_id: "s2", session_epoch: "ep-s2", name: "Second", cwd: "/repo", loaded: true },
            });
          return;
        }
        reply({ session_id: sid, session_epoch: `ep-${sid}`, cwd: "/repo", loaded: true });
      } else if (msg.method === "session.create") {
        const created = { session_id: "s-fresh", session_epoch: "ep-fresh", cwd: "/repo", loaded: true };
        sessions = [created, ...sessions];
        reply(created);
      } else if (msg.method === "session.fork") {
        const parentId = String(msg.params?.session_id ?? "s1");
        const forked = {
          session_id: `${parentId}-clone`,
          session_epoch: `ep-${parentId}-clone`,
          parent_session_id: parentId,
          cwd: "/repo",
          loaded: true,
        };
        loadedItems[forked.session_id] = loadedItems[parentId] ?? [];
        sessions = [forked, ...sessions];
        reply(forked);
      } else if (msg.method === "session.close") {
        reply({});
      } else if (msg.method === "session.archive") {
        const sid = String(msg.params?.session_id);
        const found = sessions.find((s) => s.session_id === sid);
        sessions = sessions.filter((s) => s.session_id !== sid);
        if (found) archived = [{ ...found, archived: true }, ...archived];
        reply({ archived: true });
      } else if (msg.method === "session.unarchive") {
        const sid = String(msg.params?.session_id);
        const found = archived.find((s) => s.session_id === sid);
        archived = archived.filter((s) => s.session_id !== sid);
        if (found) sessions = [{ ...found, archived: false }, ...sessions];
        reply({ session_id: sid, archived: false });
      } else if (msg.method === "commands.run") {
        const line = String(msg.params?.line ?? "").trim();
        if (line.startsWith("/name ")) {
          const newName = line.slice("/name ".length).trim();
          sessions = sessions.map((s) => (s.session_id === "s1" ? { ...s, name: newName } : s));
          reply({ result: `Session renamed to ${newName}` });
        } else if (line === "/archive") {
          const cur = sessions.find((s) => s.session_id === "s1");
          sessions = sessions.filter((s) => s.session_id !== "s1");
          if (cur) archived = [{ ...cur, archived: true }, ...archived];
          reply({ result: "Session archived" });
        } else if (line === "/session" || line.startsWith("/session ")) {
          reply({ result: `Active session info (${line})` });
        } else if (line === "/clone") {
          queueMicrotask(() =>
            emit({
              jsonrpc: "2.0",
              id: msg.id,
              error: { code: -32000, message: "session is not saved yet" },
            }),
          );
        } else {
          reply({ result: {} });
        }
      } else if (msg.method === "events.subscribe") {
        const sid = msg.params?.session_id ?? "s1";
        reply({ mode: "live", session_epoch: `ep-${sid}`, seq: 1 });
      } else {
        reply({});
      }
    };

    const store = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => ws, persistTabSession: true });
    try {
      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(40);

      // unnamed session captures first-prompt preview cleanly + disambiguates unnamed fallback
      expect(formatSessionPreviewText("Hello\n  world   from preview")).toBe("Hello world from preview");
      expect(
        resolveSessionDisplayTitle({ session_id: "s1", name: undefined }, { s1: "Investigate flaky CI" }),
      ).toBe("Investigate flaky CI");
      expect(resolveSessionDisplayTitle({ session_id: "abcd1234-ef", name: undefined }, {}, true)).toBe(
        "New thread · abcd12",
      );
      expect(store.sessionPreviews()["s1"]).toBe("Investigate flaky CI");

      // /session and /session <id> forward to commands.run instead of opening /resume
      await store.sendPrompt("/session");
      await store.sendPrompt("/session s2");
      expect(
        ws.sent.filter((m) => m.method === "commands.run").map((m) => m.params?.line),
      ).toEqual(["/session", "/session s2"]);

      // /name syncs session name locally + session/named updates sidebar even without extra list payload
      await store.sendPrompt("/name Auth Bug");
      await Bun.sleep(20);
      expect(store.sessions().find((s) => s.session_id === "s1")?.name).toBe("Auth Bug");
      sessions = sessions.map((s) => (s.session_id === "s1" ? { ...s, name: "Renamed Via Event" } : s));
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "session/named",
          seq: 10,
          session_id: "s1",
          data: { name: "Renamed Via Event" },
        },
      });
      await Bun.sleep(15);
      expect(store.activeSession()?.name).toBe("Renamed Via Event");

      // Cross-tab storage fallback sync triggers list refresh on catalog change
      const listBeforeBroadcast = ws.sent.filter((m) => m.method === "session.list").length;
      sessions = [...sessions, { session_id: "s-tab2", name: "From Tab 2", cwd: "/repo", loaded: false, updated_at_ms: 300 }];
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "mare:web:session-sync-event",
          newValue: JSON.stringify({ kind: "catalog-changed", sourceTabId: "other-tab", at: Date.now() }),
        }),
      );
      await Bun.sleep(30);
      expect(ws.sent.filter((m) => m.method === "session.list").length).toBeGreaterThan(listBeforeBroadcast);
      expect(store.sessions().some((s) => s.session_id === "s-tab2" && s.name === "From Tab 2")).toBe(true);

      // /clone on non-empty s1 forks to s1-clone and tracks forkedSessionIds + sessionCreatedSeq
      const forkSeqBefore = store.sessionCreatedSeq();
      await store.sendPrompt("/clone");
      await Bun.sleep(30);
      expect(store.activeSession()?.session_id).toBe("s1-clone");
      expect(store.forkedSessionIds().has("s1-clone")).toBe(true);
      expect(store.sessionCreatedSeq()).toBeGreaterThan(forkSeqBefore);

      // /clone on empty session shows clear user-friendly warning toast without calling session.fork
      const forkCallsBeforeEmpty = ws.sent.filter((m) => m.method === "session.fork").length;
      await store.switchSession("s-empty");
      await Bun.sleep(20);
      await store.sendPrompt("/clone");
      await Bun.sleep(20);
      expect(ws.sent.filter((m) => m.method === "session.fork").length).toBe(forkCallsBeforeEmpty);
      expect(
        store.toasts().some((t) => t.level === "warning" && t.text.toLowerCase().includes("send a message first")),
      ).toBe(true);
      await store.switchSession("s1");
      await Bun.sleep(20);

      // Archived list + unarchive restores archived session into active list
      await store.refreshArchivedSessions();
      expect(store.archivedSessions().map((s) => s.session_id)).toEqual(["arch-1"]);
      await store.unarchiveSession("arch-1");
      expect(store.archivedSessions().some((s) => s.session_id === "arch-1")).toBe(false);
      expect(store.sessions().some((s) => s.session_id === "arch-1")).toBe(true);

      // /archive on unsaved empty session where Core refuses ("Nothing saved to archive") stays on active session and does NOT broadcast session-archived
      while (store.toasts().length > 0) {
        store.dismissToast(store.toasts()[0]!.id);
      }
      await store.createSession();
      await Bun.sleep(20);
      const unsavedSid = store.activeSession()?.session_id ?? "";
      expect(unsavedSid).not.toBe("");
      const prevSyncVal = localStorage.getItem("mare:web:session-sync-event");
      const origOnSendUnsaved = ws.onSend;
      ws.onSend = (msg, emit) => {
        if (msg.method === "commands.run" && String(msg.params?.line ?? "").trim() === "/archive") {
          queueMicrotask(() => {
            emit({
              jsonrpc: "2.0",
              method: "event",
              params: { type: "ui.notify", session_id: unsavedSid, data: { message: "Nothing saved to archive", level: "info" } },
            });
            emit({ jsonrpc: "2.0", id: msg.id, result: { result: "Nothing saved to archive" } });
          });
          return;
        }
        origOnSendUnsaved?.(msg, emit);
      };
      await store.sendPrompt("/archive");
      await Bun.sleep(30);
      ws.onSend = origOnSendUnsaved;
      expect(store.activeSession()?.session_id).toBe(unsavedSid);
      expect(store.toasts().some((t) => t.text.includes("Nothing saved to archive"))).toBe(true);
      const afterSyncVal = localStorage.getItem("mare:web:session-sync-event");
      if (afterSyncVal && afterSyncVal !== prevSyncVal) {
        expect(JSON.parse(afterSyncVal).kind).not.toBe("session-archived");
      }
      await store.switchSession("s1");
      await Bun.sleep(20);

      // /archive on active session closes/switches smoothly to another active session and updates lists
      await store.sendPrompt("/archive");
      await Bun.sleep(30);
      expect(store.sessions().some((s) => s.session_id === "s1")).toBe(false);
      expect(store.archivedSessions().some((s) => s.session_id === "s1")).toBe(true);
      expect(store.activeSession()?.session_id).not.toBe("s1");

      // double/rapid switchSession to same target is deduplicated to 1 session.load RPC
      const p1 = store.switchSession("s2");
      const p2 = store.switchSession("s2");
      await Bun.sleep(10);
      expect(loadCallsForS2).toBe(1);
      expect(store.sessionLoading()).toBe(true);
      slowSwitchRelease?.();
      await Promise.all([p1, p2]);
      expect(store.activeSession()?.session_id).toBe("s2");
      expect(store.sessionLoading()).toBe(false);

      // normalizeSessionSummary clears stale local name when server omits name
      await store.sendPrompt("/name Temp Name");
      await Bun.sleep(20);
      sessions = sessions.map((s) =>
        s.session_id === "s2" ? { session_id: "s2", cwd: "/repo", loaded: true, updated_at_ms: 500 } : s,
      );
      await store.refreshSessions();
      await Bun.sleep(20);
      expect(store.activeSession()?.name).toBeUndefined();
      expect(store.sessions().find((s) => s.session_id === "s2")?.name).toBeUndefined();

      // cross-tab session-archived retires active session on Tab 2 and selects next active thread (retrying if target session is already loading concurrently)
      expect(store.activeSession()?.session_id).toBe("s2");
      sessions = sessions.filter((s) => s.session_id !== "s2");
      let injectAlreadyLoading = true;
      const origOnSend = ws.onSend;
      ws.onSend = (msg, emit) => {
        if (msg.method === "session.load" && injectAlreadyLoading) {
          injectAlreadyLoading = false;
          queueMicrotask(() =>
            emit({
              jsonrpc: "2.0",
              id: msg.id,
              error: { code: -32000, message: `session is already loading: ${msg.params?.session_id}` },
            }),
          );
          return;
        }
        origOnSend?.(msg, emit);
      };
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "mare:web:session-sync-event",
          newValue: JSON.stringify({
            kind: "session-archived",
            sessionId: "s2",
            sourceTabId: "other-tab",
            at: Date.now(),
          }),
        }),
      );
      await Bun.sleep(140);
      ws.onSend = origOnSend;
      expect(injectAlreadyLoading).toBe(false);
      expect(store.activeSession()?.session_id).not.toBe("s2");
      expect(store.activeSession()).not.toBeNull();
      expect(store.sessions().some((s) => s.session_id === "s2")).toBe(false);

      // getComposerDraft warns once on dropped >512 KB attachment after reload & sendPrompt guards hollow attachments
      const bigBody = "z".repeat(600 * 1024);
      store.saveComposerDraft("s-reload-big", {
        text: "",
        attachments: [
          { id: "a-big", kind: "file", name: "big-600k.log", mime: "text/plain", size: bigBody.length, textContent: bigBody },
        ],
        history: [],
      });
      // Simulate reload by clearing in-memory draft map via fresh store instance sharing localStorage
      const store2 = createMareStore({ url: "ws://localhost/rpc", socketFactory: () => new SessionMockWs(), persistTabSession: true });
      const restored = store2.getComposerDraft("s-reload-big");
      expect(restored).toBeNull();
      expect(
        store2.toasts().some((t) => t.level === "warning" && t.text.includes("big-600k.log")),
      ).toBe(true);
      store2.stop();

      let hollowErr = "";
      try {
        await store.sendPrompt("", "prompt", [
          { id: "hollow", kind: "file", name: "hollow.log", mime: "text/plain", size: 600_000 },
        ]);
      } catch (err) {
        hollowErr = err instanceof Error ? err.message : String(err);
      }
      expect(hollowErr.toLowerCase()).toContain("attachment");
    } finally {
      store.stop();
      localStorage.clear();
      sessionStorage.clear();
    }
  });

  test("retireSessionAndSelectNext prefers parent over empty New thread and retries concurrent session_already_loading past 3 attempts", async () => {
    localStorage.clear();
    sessionStorage.clear();
    const child = {
      session_id: "s-child",
      parent_session_id: "s-parent",
      session_epoch: "ep-c1",
      name: "Parent (fork)",
      cwd: "/repo",
      loaded: true,
      archived: false,
      leaf_entry_id: "leaf-c",
      created_at_ms: 20,
      updated_at_ms: 30,
    };
    const emptyNew = {
      session_id: "s-empty-new",
      session_epoch: "ep-e1",
      cwd: "/repo",
      loaded: true,
      archived: false,
      created_at_ms: 40,
      updated_at_ms: 50,
    };
    const otherSaved = {
      session_id: "s-other",
      session_epoch: "ep-o1",
      name: "Other saved",
      cwd: "/repo",
      loaded: false,
      archived: false,
      leaf_entry_id: "leaf-o",
      created_at_ms: 15,
      updated_at_ms: 25,
    };
    const parent = {
      session_id: "s-parent",
      session_epoch: "ep-p1",
      name: "Renamed From Tab1",
      cwd: "/repo",
      loaded: false,
      archived: false,
      leaf_entry_id: "leaf-p",
      created_at_ms: 10,
      updated_at_ms: 20,
    };

    let sessionsList: Array<Record<string, unknown>> = [child, parent];
    let createdCount = 0;
    let loadAttempts = 0;
    let ws!: SessionMockWs;

    const { store, cleanup } = createRoot((dispose) => {
      const s = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => (ws = new SessionMockWs()),
        persistTabSession: true,
      });
      return { store: s, cleanup: dispose };
    });

    try {
      store.start();
      await Bun.sleep(0);
      ws.onSend = (msg, emit) => {
        if (msg.method === "initialize") {
          queueMicrotask(() =>
            emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocol_version: "3.3",
                server: { name: "mare", version: "1.3.0" },
                capabilities: {
                  methods: ["session.list", "session.load", "session.create", "events.subscribe", "ui.attach", "commands.run"],
                  callbacks: { callbacks: false, ui: true, approvals: true, elicitation: true },
                },
                session: child,
              },
            }),
          );
        } else if (msg.method === "session.list") {
          queueMicrotask(() =>
            emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { data: msg.params?.archived ? [] : sessionsList },
            }),
          );
        } else if (msg.method === "session.load") {
          loadAttempts += 1;
          // Force 4 consecutive concurrent-load collisions (exceeds the old 3-retry / 510ms limit).
          if (msg.params?.session_id === "s-parent" && loadAttempts <= 4) {
            queueMicrotask(() =>
              emit({
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32000, message: "session is already loading: s-parent" },
              }),
            );
            return;
          }
          const found = sessionsList.find((x) => x.session_id === msg.params?.session_id) ?? parent;
          queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result: { ...found, loaded: true } }));
        } else if (msg.method === "session.create") {
          createdCount += 1;
          queueMicrotask(() =>
            emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { session_id: "s-spurious", session_epoch: "ep-s1", cwd: "/repo", loaded: true },
            }),
          );
        } else if (msg.method === "events.subscribe") {
          queueMicrotask(() =>
            emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { mode: "live", session_epoch: msg.params?.expected_epoch ?? "ep-c1", seq: 1 },
            }),
          );
        } else if (msg.method === "ui.attach") {
          queueMicrotask(() =>
            emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { session_id: msg.params?.session_id, responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } },
            }),
          );
        } else {
          queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }));
        }
      };

      ws.open();
      for (let i = 0; i < 60 && store.activeSession()?.session_id !== "s-child"; i += 1) {
        await Bun.sleep(10);
      }
      expect(store.activeSession()?.session_id).toBe("s-child");

      // After /archive, server lists an empty unnamed replacement thread FIRST,
      // another saved thread second, and the fork's parent last.
      sessionsList = [emptyNew, otherSaved, parent];
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "mare:web:session-sync-event",
          newValue: JSON.stringify({
            kind: "session-archived",
            sessionId: "s-child",
            sourceTabId: "other-tab",
            at: Date.now(),
          }),
        }),
      );

      for (let i = 0; i < 250 && store.activeSession()?.session_id !== "s-parent"; i += 1) {
        await Bun.sleep(10);
      }
      expect(loadAttempts).toBe(5);
      expect(createdCount).toBe(0);
      expect(store.activeSession()?.session_id).toBe("s-parent");
    } finally {
      store.stop();
      cleanup();
      localStorage.clear();
      sessionStorage.clear();
    }
  });

  test("toast dedup/queue/auto-expire, compact events, web slash fallbacks, /retry llm.get_model coalescing, and helpers", async () => {
    localStorage.clear();
    sessionStorage.clear();

    // Semantic protocol comparisons >= 3.1
    expect(isProtocolAtLeast("3.1", 3, 1)).toBe(true);
    expect(isProtocolAtLeast("3.2", 3, 1)).toBe(true);
    expect(isProtocolAtLeast("3.10", 3, 1)).toBe(true);
    expect(isProtocolAtLeast("4.0", 3, 1)).toBe(true);
    expect(isProtocolAtLeast("3.0", 3, 1)).toBe(false);

    // Web-available command filtering
    expect(isWebAvailableCommand({ availability: "tui" })).toBe(false);
    expect(isWebAvailableCommand({ availability: "always" })).toBe(true);
    expect(isWebAvailableCommand({ local_only: true })).toBe(false);

    const ws = new SessionMockWs();
    let getModelCount = 0;
    ws.onSend = (msg, emit) => {
      const reply = (result: unknown) => queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
      if (msg.method === "initialize") {
        reply({
          protocol_version: "3.2",
          server: { name: "mare", version: "1.0.0" },
          capabilities: {
            methods: [
              "session.list",
              "session.load",
              "ui.attach",
              "events.subscribe",
              "llm.get_model",
              "llm.list_models",
              "commands.run",
              "commands.list",
              "usage.get",
              "status.get",
            ],
            callbacks: { callbacks: true, ui: true, approvals: true },
          },
          session: { session_id: "s1", session_epoch: "ep-s1", name: "Primary Thread", cwd: "/repo", loaded: true },
        });
        return;
      }
      if (msg.method === "session.list") {
        reply({ data: [{ session_id: "s1", name: "Primary Thread", cwd: "/repo", loaded: true }] });
        return;
      }
      if (msg.method === "session.load") {
        reply({ session_id: "s1", session_epoch: "ep-s1", baseline: [], items: [] });
        return;
      }
      if (msg.method === "ui.attach") {
        reply({ session_id: "s1", session_epoch: "ep-s1", responder: true, snapshot: { widgets: [], statuses: [], overlays: [] } });
        return;
      }
      if (msg.method === "events.subscribe") {
        reply({ mode: "live", session_epoch: "ep-s1", seq: 1 });
        return;
      }
      if (msg.method === "llm.get_model") {
        getModelCount += 1;
        reply({ model: { ref: "openai/gpt-5", name: "GPT-5" }, effort: "medium" });
        return;
      }
      if (msg.method === "commands.run") {
        const line = String(msg.params?.line ?? "").trim();
        if (line === "/exit") {
          reply({ result: "" });
          return;
        }
        if (line === "/mermaid") {
          queueMicrotask(() =>
            emit({
              jsonrpc: "2.0",
              error: { code: -32602, message: "Usage: /mermaid <on|off>" },
              id: msg.id,
            }),
          );
          return;
        }
        if (line === "/retry") {
          queueMicrotask(() => {
            emit({ jsonrpc: "2.0", method: "event", params: { type: "model/changed", session_id: "s1", data: { ref: "openai/gpt-5" } } });
            emit({ jsonrpc: "2.0", method: "event", params: { type: "model/changed", session_id: "s1", data: { ref: "openai/gpt-5" } } });
            emit({ jsonrpc: "2.0", id: msg.id, result: { result: "Retried" } });
          });
          return;
        }
      }
      reply({ data: [] });
    };

    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => ws,
    });
    try {
      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(50);

      // Toast deduplication, ui.notify id in-place update, and overflow queue >5
      store.notify("Duplicate notice", "warning");
      store.notify("Duplicate notice", "warning");
      const dupToast = store.toasts().find((t) => t.text === "Duplicate notice");
      expect(dupToast?.count).toBe(2);

      ws.emit({
        jsonrpc: "2.0",
        method: "ui.notify",
        params: { id: "sync-status", text: "Step 1", level: "info" },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "ui.notify",
        params: { id: "sync-status", text: "Step 2", level: "success" },
      });
      await Bun.sleep(10);
      expect(store.toasts().some((t) => t.text === "Step 1")).toBe(false);
      expect(store.toasts().some((t) => t.text === "Step 2" && t.level === "success")).toBe(true);

      // Fill beyond 5 visible toasts -> overflow queue captures displaced items & restores on dismiss
      for (let i = 0; i < 6; i++) {
        store.notify(`Unique alert ${i}`, "info");
      }
      expect(store.toasts().length).toBe(5);
      expect(store.toastOverflowCount()).toBeGreaterThanOrEqual(2);
      const beforeOverflow = store.toastOverflowCount();
      store.dismissToast(store.toasts()[0]!.id);
      expect(store.toasts().length).toBe(5);
      expect(store.toastOverflowCount()).toBe(beforeOverflow - 1);

      // compact/started + compact/completed update timeline & trigger toast
      while (store.toasts().length > 0) {
        store.dismissToast(store.toasts()[0]!.id);
      }
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "compact/started",
          session_id: "s1",
          data: { compact_id: "cmp-1", reason: "manual", messages: 12 },
        },
      });
      await Bun.sleep(10);
      expect(
        store.timeline().some((e) => e.kind === "compaction" && e.summary.includes("Compacting conversation")),
      ).toBe(true);

      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "compact/completed",
          session_id: "s1",
          data: {
            compact_id: "cmp-1",
            status: "completed",
            summary: "Condensed history",
            tokens_before: 4200,
            tokens_after: 1100,
          },
        },
      });
      await Bun.sleep(15);
      expect(
        store.timeline().some((e) => e.kind === "compaction" && e.tokensBefore === 4200 && e.tokensAfter === 1100),
      ).toBe(true);
      expect(
        store.toasts().some((t) => t.text.includes("Compacted conversation")),
      ).toBe(true);

      // /archive cleans raw .jsonl + TUI shortcut text; /exit & bare /mermaid provide helpful web feedback
      ws.emit({
        jsonrpc: "2.0",
        method: "ui.notify",
        params: { text: "Archived s1.jsonl (/resume, Ctrl+A lists archived sessions)", level: "info" },
      });
      await Bun.sleep(10);
      const archToast = store.toasts().find((t) => t.text.startsWith("Archived "));
      expect(archToast?.text).not.toContain(".jsonl");
      expect(archToast?.text).not.toContain("Ctrl+A");

      await store.sendPrompt("/exit");
      expect(store.toasts().some((t) => t.text.toLowerCase().includes("close this browser tab"))).toBe(true);

      await store.sendPrompt("/mermaid").catch(() => {});
      expect(store.toasts().some((t) => t.text.includes("/mermaid <on|off>"))).toBe(true);

      // Rapid model/changed events during /retry coalesce llm.get_model into <= 1 RPC call
      const modelCallsBeforeRetry = getModelCount;
      await store.sendPrompt("/retry");
      await Bun.sleep(20);
      expect(getModelCount - modelCallsBeforeRetry).toBeLessThanOrEqual(1);
    } finally {
      store.stop();
      localStorage.clear();
      sessionStorage.clear();
    }
  });

  test("FIFO toast overflow order, error preemption, cross-level upgrade, and notice/host/notice id forwarding", async () => {
    const ws = new SessionMockWs();
    const origSetTimeout = globalThis.setTimeout;
    const recordedTimeouts: number[] = [];
    globalThis.setTimeout = ((fn: any, ms?: number, ...rest: any[]) => {
      if (typeof ms === "number" && ms >= 4000) recordedTimeouts.push(ms);
      return origSetTimeout(fn, ms, ...rest);
    }) as any;

    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => ws,
    });

    ws.onSend = (msg, emit) => {
      const reply = (result: unknown) => queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
      if (msg.method === "initialize") {
        reply({
          protocol_version: "3.2",
          server: { name: "mare", version: "1.4.0" },
          capabilities: { methods: ["session.list", "session.load", "session.list_items", "ui.attach", "events.subscribe", "commands.run"] },
          session: { session_id: "s-toast", session_epoch: "ep1", cwd: "/repo", loaded: true },
        });
        return;
      }
      if (msg.method === "session.list") return reply({ data: [{ session_id: "s-toast", cwd: "/repo", loaded: true }] });
      if (msg.method === "session.load") return reply({ session_id: "s-toast", session_epoch: "ep1", baseline: [], items: [] });
      if (msg.method === "ui.attach") return reply({ session_id: "s-toast", session_epoch: "ep1", responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } });
      if (msg.method === "events.subscribe") return reply({ mode: "live", session_epoch: "ep1", seq: 1 });
      if (msg.method === "commands.run" && String(msg.params?.line ?? "") === "/theme nonexistent_xyz") {
        queueMicrotask(() => {
          emit({
            jsonrpc: "2.0",
            method: "ui.notify",
            params: { text: "unknown theme: nonexistent_xyz", level: "warning" },
          });
          emit({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32000, message: "unknown theme: nonexistent_xyz" },
          });
        });
        return;
      }
      reply({ data: [] });
    };

    try {
      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(40);

      // 1. 8-toast info burst preserves strict chronological FIFO order (1..5 visible, then 6 -> 7 -> 8)
      for (let i = 1; i <= 8; i++) {
        store.notify(`burst toast ${i}`, "info");
      }
      expect(store.toasts().map((t) => t.text)).toEqual([
        "burst toast 1",
        "burst toast 2",
        "burst toast 3",
        "burst toast 4",
        "burst toast 5",
      ]);
      expect(store.toastOverflowCount()).toBe(3);
      const revealed: string[] = [];
      for (let i = 0; i < 3; i++) {
        store.dismissToast(store.toasts()[0]!.id);
        revealed.push(store.toasts()[store.toasts().length - 1]!.text);
      }
      expect(revealed).toEqual(["burst toast 6", "burst toast 7", "burst toast 8"]);
      expect(store.toastOverflowCount()).toBe(0);
      while (store.toasts().length > 0) store.dismissToast(store.toasts()[0]!.id);

      // 2. incoming error preempts newest non-error and unshifts it so FIFO order 1..4, err, 5, 6 holds
      for (let i = 1; i <= 5; i++) store.notify(`fifo ${i}`, "info");
      store.notify("urgent error", "error");
      store.notify("fifo 6", "info");
      expect(store.toasts().map((t) => t.text)).toEqual([
        "fifo 1",
        "fifo 2",
        "fifo 3",
        "fifo 4",
        "urgent error",
      ]);
      expect(store.toastOverflowCount()).toBe(2);
      store.dismissToast(store.toasts()[0]!.id);
      expect(store.toasts().map((t) => t.text)).toEqual([
        "fifo 2",
        "fifo 3",
        "fifo 4",
        "urgent error",
        "fifo 5",
      ]);
      store.dismissToast(store.toasts()[0]!.id);
      expect(store.toasts().map((t) => t.text)).toEqual([
        "fifo 3",
        "fifo 4",
        "urgent error",
        "fifo 5",
        "fifo 6",
      ]);
      while (store.toasts().length > 0) store.dismissToast(store.toasts()[0]!.id);

      // 3. /theme nonexistent_xyz warning + rejected RPC error upgrades in-place to 1 error toast with 10s timer
      recordedTimeouts.length = 0;
      await store.sendPrompt("/theme nonexistent_xyz").catch(() => {});
      await Bun.sleep(10);
      expect(store.toasts().length).toBe(1);
      expect(store.toasts()[0]!.text).toBe("unknown theme: nonexistent_xyz");
      expect(store.toasts()[0]!.level).toBe("error");
      expect(store.toasts()[0]!.count).toBeUndefined();
      expect(recordedTimeouts).toContain(5000);
      expect(recordedTimeouts).toContain(10000);

      // Info toast with identical text also upgrades to error in-place
      store.notify("same info error msg", "info");
      store.notify("same info error msg", "error");
      const infoUpgraded = store.toasts().filter((t) => t.text === "same info error msg");
      expect(infoUpgraded.length).toBe(1);
      expect(infoUpgraded[0]!.level).toBe("error");
      while (store.toasts().length > 0) store.dismissToast(store.toasts()[0]!.id);

      // 4. session stream notice & host/notice forward data.id for in-place replacement
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "notice",
          session_id: "s-toast",
          data: { id: "stream-prog-1", text: "Syncing 1/2", level: "info" },
        },
      });
      await Bun.sleep(10);
      expect(store.toasts().some((t) => t.text === "Syncing 1/2")).toBe(true);
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "host/notice",
          session_id: "s-toast",
          data: { id: "stream-prog-1", text: "Sync complete", level: "success" },
        },
      });
      await Bun.sleep(10);
      expect(store.toasts().some((t) => t.text === "Syncing 1/2")).toBe(false);
      expect(store.toasts().some((t) => t.text === "Sync complete" && t.level === "success")).toBe(true);

      // 5. error-then-warning and error-then-info dedupe into existing error toast (visible & queued)
      while (store.toasts().length > 0) store.dismissToast(store.toasts()[0]!.id);
      recordedTimeouts.length = 0;
      store.notify("Already failed once", "error");
      store.notify("Already failed once", "warning");
      store.notify("Already failed once", "info");
      const errOnly = store.toasts().filter((t) => t.text === "Already failed once");
      expect(errOnly.length).toBe(1);
      expect(errOnly[0]!.level).toBe("error");
      expect(recordedTimeouts.filter((ms) => ms === 10000).length).toBe(3);

      // Also test queued error absorbing subsequent warning/info
      while (store.toasts().length > 0) store.dismissToast(store.toasts()[0]!.id);
      for (let i = 1; i <= 5; i++) store.notify(`err fill ${i}`, "error");
      store.notify("Queued err text", "error");
      store.notify("Queued err text", "warning");
      store.notify("Queued err text", "info");
      expect(store.toastOverflowCount()).toBe(1);
      store.dismissToast(store.toasts()[0]!.id);
      const dequeued = store.toasts().find((t) => t.text === "Queued err text");
      expect(dequeued?.level).toBe("error");
      while (store.toasts().length > 0) store.dismissToast(store.toasts()[0]!.id);

      // 6. compact/completed no-op (not_compacted or !changed) and real error toast + bare /mermaid fallback
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "compact/completed",
          session_id: "s-toast",
          data: { compact_id: "c-noop-1", error: "not_compacted" },
        },
      });
      await Bun.sleep(10);
      expect(
        store.toasts().some((t) => t.text === "Nothing to compact right now." && t.level === "info"),
      ).toBe(true);
      while (store.toasts().length > 0) store.dismissToast(store.toasts()[0]!.id);

      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "compact/completed",
          session_id: "s-toast",
          data: { compact_id: "c-noop-2", status: "skipped", changed: false },
        },
      });
      await Bun.sleep(10);
      expect(
        store.toasts().some((t) => t.text === "Nothing to compact right now." && t.level === "info"),
      ).toBe(true);
      while (store.toasts().length > 0) store.dismissToast(store.toasts()[0]!.id);

      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "compact/completed",
          session_id: "s-toast",
          data: { compact_id: "c-err", error: { code: "compact_failed", message: "Backend error" } },
        },
      });
      await Bun.sleep(10);
      expect(
        store.toasts().some((t) => t.text.includes("Backend error") && t.level === "error"),
      ).toBe(true);
      while (store.toasts().length > 0) store.dismissToast(store.toasts()[0]!.id);

      // 7. Core ui.notify ("Compaction skipped: ...") + compact/completed emits ONLY 1 toast regardless of arrival order
      // Order A: ui.notify first, then compact/completed
      ws.emit({
        jsonrpc: "2.0",
        method: "ui.notify",
        params: { text: "Compaction skipped: nothing to compact", level: "warning" },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "compact/completed",
          session_id: "s-toast",
          data: {
            compact_id: "c-dup-a",
            status: "failed",
            changed: false,
            error: { code: "compact.not_compacted", message: "nothing to compact" },
          },
        },
      });
      await Bun.sleep(10);
      expect(store.toasts().map((t) => t.text)).toEqual(["Compaction skipped: nothing to compact"]);
      while (store.toasts().length > 0) store.dismissToast(store.toasts()[0]!.id);

      // Order B: compact/completed first, then ui.notify replaces fallback toast cleanly
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "compact/completed",
          session_id: "s-toast",
          data: {
            compact_id: "c-dup-b",
            status: "failed",
            changed: false,
            error: { code: "compact.not_compacted", message: "nothing to compact" },
          },
        },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "ui.notify",
        params: { text: "Compaction skipped: nothing to compact", level: "warning" },
      });
      await Bun.sleep(10);
      expect(store.toasts().map((t) => t.text)).toEqual(["Compaction skipped: nothing to compact"]);
      expect(store.toasts().some((t) => t.text === "Nothing to compact right now.")).toBe(false);
      while (store.toasts().length > 0) store.dismissToast(store.toasts()[0]!.id);

      // compact/started + status-only no-op compact/completed (status: "skipped", changed: false) removes "Compacting conversation..."
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "compact/started",
          session_id: "s-toast",
          data: { compact_id: "c-skip-tl" },
        },
      });
      await Bun.sleep(10);
      expect(
        store.timeline().some((e) => e.kind === "compaction" && e.id === "c-skip-tl"),
      ).toBe(true);
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "compact/completed",
          session_id: "s-toast",
          data: { compact_id: "c-skip-tl", status: "skipped", changed: false },
        },
      });
      await Bun.sleep(10);
      expect(
        store.timeline().some((e) => e.kind === "compaction" && e.id === "c-skip-tl"),
      ).toBe(false);
      while (store.toasts().length > 0) store.dismissToast(store.toasts()[0]!.id);

      await store.sendPrompt("/mermaid");
      expect(
        store.toasts().some(
          (t) =>
            t.text ===
            "Usage: /mermaid [view|on|off|toggle|prefs|copy [index]|zoom <50-200|in|out|reset|status>|status]",
        ),
      ).toBe(true);
    } finally {
      globalThis.setTimeout = origSetTimeout;
      store.stop();
      localStorage.clear();
      sessionStorage.clear();
    }
  });

  test("formatSessionMutationError preserves generic RPC busy messages and only rewrites lock/in_use cases", () => {
    const busyTurnErr = new RpcCallError({
      code: -32000,
      message: "Turn is active in editor (/tmp/secret/s1.jsonl)",
      data: { code: "busy" },
    });
    expect(formatSessionMutationError("delete", busyTurnErr)).toBe("Turn is active in editor");
    expect(formatSessionMutationError("archive", busyTurnErr)).not.toContain("another tab or client");

    const emptyBusyErr = new RpcCallError({
      code: -32000,
      message: "   ",
      data: { code: "busy" },
    });
    expect(formatSessionMutationError("delete", emptyBusyErr)).toBe(
      "Cannot delete this thread while it is busy.",
    );
    expect(formatSessionMutationError("archive", emptyBusyErr)).toBe(
      "Cannot archive this thread while it is busy.",
    );

    const lockedProcessErr = new RpcCallError({
      code: -32000,
      message: "Session is locked by another process",
      data: { code: "busy" },
    });
    expect(formatSessionMutationError("delete", lockedProcessErr)).toBe(
      "Cannot delete this thread while it is open in another tab or client.",
    );

    const inUseErr = new RpcCallError({
      code: -32000,
      message: "Busy",
      data: { code: "in_use" },
    });
    expect(formatSessionMutationError("archive", inUseErr)).toBe(
      "Cannot archive this thread while it is open in another tab or client.",
    );
    expect(formatSessionMutationError("unarchive", inUseErr)).toBe(
      "Cannot unarchive this thread while it is open in another tab or client.",
    );
    const partialErr = new RpcCallError({
      code: -32000,
      message: "archived parent, but 1 child session(s) failed: c1 (session is locked by another process)",
      data: { code: "session.partial_failure" },
    });
    expect(formatSessionMutationError("archive", partialErr)).toBe(
      "archived parent, but 1 child session(s) failed: c1 (session is locked by another process)",
    );
    const unarchivePartialErr = new RpcCallError({
      code: -32000,
      message: "unarchived parent, but 1 child session(s) failed: c1 (session is locked by another process)",
      data: { code: "session.partial_failure" },
    });
    expect(formatSessionMutationError("unarchive", unarchivePartialErr)).toBe(
      "unarchived parent, but 1 child session(s) failed: c1 (session is locked by another process)",
    );
  });

  test("streaming item/delta preserves interleaved text/reasoning block order and immutability", () => {
    let entries: TimelineEntry[] = [];
    const push = (ev: Parameters<typeof applyTimelineEventImmutable>[1]) => {
      const res = applyTimelineEventImmutable(entries, ev);
      entries = res.next;
      return res;
    };

    push({
      type: "item/started",
      seq: 1,
      data: {
        item_id: "a-interleaved",
        item: { type: "assistant_message", message: { role: "assistant", content: [] } },
      },
    });
    expect(
      push({
        type: "item/delta",
        seq: 2,
        data: { item_id: "a-interleaved", kind: "text", delta: "A", offset: 0 },
      }).offsetMismatch,
    ).toBe(false);

    const firstTextBlockRef =
      entries[0]?.kind === "assistant" ? entries[0].blocks[0] : undefined;

    expect(
      push({
        type: "item/delta",
        seq: 3,
        data: { item_id: "a-interleaved", kind: "reasoning", delta: "R1", offset: 0 },
      }).offsetMismatch,
    ).toBe(false);

    const firstReasoningBlockRef =
      entries[0]?.kind === "assistant" ? entries[0].blocks[1] : undefined;

    // Duplicate text delta at offset 0 while reasoning is trailing must be ignored without creating empty block
    expect(
      push({
        type: "item/delta",
        seq: 4,
        data: { item_id: "a-interleaved", kind: "text", delta: "A", offset: 0 },
      }).offsetMismatch,
    ).toBe(false);
    expect(entries[0]?.kind === "assistant" ? entries[0].blocks.length : 0).toBe(2);

    // Gap text delta while reasoning is trailing must report offsetMismatch without creating empty block
    expect(
      push({
        type: "item/delta",
        seq: 5,
        data: { item_id: "a-interleaved", kind: "text", delta: "X", offset: 5 },
      }).offsetMismatch,
    ).toBe(true);
    expect(entries[0]?.kind === "assistant" ? entries[0].blocks.length : 0).toBe(2);

    // Interleaved text("B") at cumulative offset 1 creates a new trailing text block
    expect(
      push({
        type: "item/delta",
        seq: 6,
        data: { item_id: "a-interleaved", kind: "text", delta: "B", offset: 1 },
      }).offsetMismatch,
    ).toBe(false);
    // Subsequent contiguous text("C") at offset 2 appends to the trailing text block
    expect(
      push({
        type: "item/delta",
        seq: 7,
        data: { item_id: "a-interleaved", kind: "text", delta: "C", offset: 2 },
      }).offsetMismatch,
    ).toBe(false);
    // Interleaved reasoning("R2") at cumulative offset 2 creates a new trailing reasoning block
    expect(
      push({
        type: "item/delta",
        seq: 8,
        data: { item_id: "a-interleaved", kind: "reasoning", delta: "R2", offset: 2 },
      }).offsetMismatch,
    ).toBe(false);

    const assistant = entries[0];
    expect(assistant?.kind).toBe("assistant");
    if (assistant?.kind === "assistant") {
      expect(
        assistant.blocks.map((b) =>
          b.type === "text" || b.type === "reasoning" ? { type: b.type, text: b.text } : { type: b.type },
        ),
      ).toEqual([
        { type: "text", text: "A" },
        { type: "reasoning", text: "R1" },
        { type: "text", text: "BC" },
        { type: "reasoning", text: "R2" },
      ]);
      // Earlier blocks kept referential identity and were not mutated
      expect(firstTextBlockRef).toBeDefined();
      expect(firstReasoningBlockRef).toBeDefined();
      expect(assistant.blocks[0]).toBe(firstTextBlockRef!);
      expect(assistant.blocks[1]).toBe(firstReasoningBlockRef!);
      expect(firstTextBlockRef?.type === "text" && firstTextBlockRef.text).toBe("A");
      expect(firstReasoningBlockRef?.type === "reasoning" && firstReasoningBlockRef.text).toBe("R1");
    }
  });

  test("canceling or failing mid tool_arguments clears unexecuted pending tools without blank cards while preserving truncation/omitted guards", () => {
    // 1. Cancelled mid tool_arguments -> unexecuted pending tool is removed and no empty assistant card remains
    let cancelEntries: TimelineEntry[] = [];
    const applyCancel = (ev: Parameters<typeof applyTimelineEventImmutable>[1]) => {
      cancelEntries = applyTimelineEventImmutable(cancelEntries, ev).next;
    };
    applyCancel({
      type: "item/started",
      seq: 1,
      data: {
        item_id: "a-cancel",
        item: { type: "assistant_message", message: { role: "assistant", model_id: "gpt-5" } },
      },
    });
    applyCancel({
      type: "item/delta",
      seq: 2,
      data: {
        item_id: "a-cancel",
        kind: "tool_arguments",
        tool_call_id: "tc-unexec-1",
        name: "bash",
        delta: '{"command":"ls',
        offset: 0,
      },
    });
    expect(
      cancelEntries[0]?.kind === "assistant" &&
        cancelEntries[0].blocks.some((b) => b.type === "tool_call" && b.status === "pending"),
    ).toBe(true);

    applyCancel({
      type: "item/completed",
      seq: 3,
      data: {
        item_id: "a-cancel",
        status: "cancelled",
        item: {
          type: "assistant_message",
          message: { role: "assistant", content: [], stop_reason: "aborted" },
        },
      },
    });
    expect(cancelEntries).toEqual([]);

    // 2. Failed mid tool_arguments with error -> pending tool is cleared, error preserved for retry card
    let failEntries: TimelineEntry[] = [];
    const applyFail = (ev: Parameters<typeof applyTimelineEventImmutable>[1]) => {
      failEntries = applyTimelineEventImmutable(failEntries, ev).next;
    };
    applyFail({
      type: "item/started",
      seq: 1,
      data: {
        item_id: "a-fail",
        item: { type: "assistant_message", message: { role: "assistant", model_id: "gpt-5" } },
      },
    });
    applyFail({
      type: "item/delta",
      seq: 2,
      data: {
        item_id: "a-fail",
        kind: "tool_arguments",
        tool_call_id: "tc-unexec-2",
        name: "edit",
        delta: '{"path":"a.ts"',
        offset: 0,
      },
    });
    applyFail({
      type: "item/completed",
      seq: 3,
      data: {
        item_id: "a-fail",
        status: "failed",
        item: {
          type: "assistant_message",
          message: { role: "assistant", content: [], stop_reason: "error", error: "upstream stream reset" },
        },
      },
    });
    expect(failEntries.length).toBe(1);
    const failedAssistant = failEntries[0];
    expect(failedAssistant?.kind).toBe("assistant");
    if (failedAssistant?.kind === "assistant") {
      expect(failedAssistant.streaming).toBe(false);
      expect(failedAssistant.blocks).toEqual([]);
      expect(failedAssistant.stopReason).toBe("error");
      expect(failedAssistant.error).toBe("upstream stream reset");
    }

    // 3. Preserves payloadTruncated and item_omitted guards on cancelled/failed completions
    let guardEntries: TimelineEntry[] = [];
    const applyGuard = (ev: Parameters<typeof applyTimelineEventImmutable>[1]) => {
      guardEntries = applyTimelineEventImmutable(guardEntries, ev).next;
    };
    applyGuard({
      type: "item/started",
      seq: 1,
      data: { item_id: "a-trunc", item: { type: "assistant_message", message: { role: "assistant" } } },
    });
    applyGuard({
      type: "item/delta",
      seq: 2,
      data: { item_id: "a-trunc", kind: "text", delta: "streamed before cancel", offset: 0 },
    });
    applyGuard({
      type: "item/completed",
      seq: 3,
      data: {
        item_id: "a-trunc",
        status: "cancelled",
        truncated: true,
        item: { type: "assistant_message", message: { role: "assistant", content: [], stop_reason: "aborted" } },
      },
    });
    const truncEntry = guardEntries.find((e) => e.id === "a-trunc");
    expect(truncEntry?.kind === "assistant" && truncEntry.blocks.length).toBe(1);

    applyGuard({
      type: "item/started",
      seq: 4,
      data: { item_id: "a-omit", item: { type: "assistant_message", message: { role: "assistant" } } },
    });
    applyGuard({
      type: "item/delta",
      seq: 5,
      data: { item_id: "a-omit", kind: "text", delta: "kept on omit", offset: 0 },
    });
    applyGuard({
      type: "item/completed",
      seq: 6,
      data: { item_id: "a-omit", status: "cancelled", item_omitted: true },
    });
    const omitEntry = guardEntries.find((e) => e.id === "a-omit");
    expect(omitEntry?.kind === "assistant" && !omitEntry.streaming && omitEntry.blocks.length).toBe(1);
  });

  test("model/changed event refreshes currentEffort via agent.get and respects effortChangeSeq guard", async () => {
    localStorage.clear();
    sessionStorage.clear();

    const ws = new SessionMockWs();
    let serverModel = { ref: "openai/gpt-5", id: "gpt-5", provider: "openai", name: "GPT-5" };
    let serverEffort = "high";
    let holdNextAgentGet: ((res: { busy: boolean; effort: string }) => void) | null = null;
    let deferNextAgentGet = false;

    ws.onSend = (msg, emit) => {
      const reply = (result: unknown) => queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
      if (msg.method === "initialize") {
        reply({
          protocol_version: "3.2",
          server: { name: "mare", version: "1.0.0" },
          capabilities: {
            methods: [
              "session.list",
              "session.load",
              "ui.attach",
              "events.subscribe",
              "llm.get_model",
              "llm.set_effort",
              "agent.get",
              "usage.get",
              "status.get",
            ],
            callbacks: { callbacks: true, ui: true, approvals: true },
          },
          session: { session_id: "s1", session_epoch: "ep-s1", name: "Primary", cwd: "/repo", loaded: true },
        });
        return;
      }
      if (msg.method === "session.list") {
        reply({ data: [{ session_id: "s1", name: "Primary", cwd: "/repo", loaded: true }] });
        return;
      }
      if (msg.method === "session.load") {
        reply({ session_id: "s1", session_epoch: "ep-s1", baseline: [], items: [] });
        return;
      }
      if (msg.method === "ui.attach") {
        reply({ session_id: "s1", session_epoch: "ep-s1", responder: true, snapshot: { widgets: [], statuses: [], overlays: [] } });
        return;
      }
      if (msg.method === "events.subscribe") {
        reply({ mode: "live", session_epoch: "ep-s1", seq: 1 });
        return;
      }
      if (msg.method === "llm.get_model") {
        reply(serverModel);
        return;
      }
      if (msg.method === "agent.get") {
        if (deferNextAgentGet) {
          deferNextAgentGet = false;
          holdNextAgentGet = (res) => reply(res);
          return;
        }
        reply({ busy: false, effort: serverEffort });
        return;
      }
      if (msg.method === "llm.set_effort") {
        serverEffort = String(msg.params?.effort ?? serverEffort);
        reply({ ok: true });
        return;
      }
      reply({ data: [] });
    };

    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => ws,
    });
    try {
      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(40);

      expect(store.currentModel()?.ref).toBe("openai/gpt-5");
      expect(store.currentEffort()).toBe("high");

      // Server switches model via /model and emits model/changed; effort resets to "medium"
      serverModel = { ref: "anthropic/claude-sonnet-4", id: "claude-sonnet-4", provider: "anthropic", name: "Sonnet 4" };
      serverEffort = "medium";
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          seq: 2,
          type: "model/changed",
          session_id: "s1",
          session_epoch: "ep-s1",
          data: { ref: "anthropic/claude-sonnet-4" },
        },
      });
      await Bun.sleep(30);

      expect(store.currentModel()?.ref).toBe("anthropic/claude-sonnet-4");
      expect(store.currentEffort()).toBe("medium");

      // Guard: concurrent selectEffort wins over stale in-flight agent.get from model/changed
      serverModel = { ref: "google/gemini-2.5-pro", id: "gemini-2.5-pro", provider: "google", name: "Gemini 2.5 Pro" };
      deferNextAgentGet = true;
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          seq: 3,
          type: "model/changed",
          session_id: "s1",
          session_epoch: "ep-s1",
          data: { ref: "google/gemini-2.5-pro" },
        },
      });
      await Bun.sleep(10);
      expect(holdNextAgentGet).not.toBeNull();

      await store.selectEffort("max");
      expect(store.currentEffort()).toBe("max");

      holdNextAgentGet!({ busy: false, effort: "low" });
      await Bun.sleep(20);
      expect(store.currentEffort()).toBe("max");
    } finally {
      store.stop();
      localStorage.clear();
      sessionStorage.clear();
    }
  });

  test("session/navigated resyncs active timeline to target branch (baseline snapshot), appends subsequent turn C, clears at root, and ignores other sessions", async () => {
    localStorage.clear();
    sessionStorage.clear();

    const ws = new SessionMockWs();
    let currentLeaf: string | null = "e-a2";
    let serverSeq = 5;
    let baselineSeq = 1;
    let sessionListCalls = 0;
    let subscribeCalls = 0;

    const journalEntries = () => [
      {
        type: "message",
        entry_id: "e-u1",
        message: { role: "user", content: [{ type: "text", text: "Turn A prompt" }] },
      },
      {
        type: "message",
        entry_id: "e-a1",
        parent_entry_id: "e-u1",
        message: { role: "assistant", content: [{ type: "text", text: "Turn A answer" }] },
      },
      {
        type: "message",
        entry_id: "e-u2",
        parent_entry_id: "e-a1",
        message: { role: "user", content: [{ type: "text", text: "Turn B prompt" }] },
      },
      {
        type: "message",
        entry_id: "e-a2",
        parent_entry_id: "e-u2",
        message: { role: "assistant", content: [{ type: "text", text: "Turn B answer" }] },
      },
    ];

    ws.onSend = (msg, emit) => {
      const reply = (result: unknown) => queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
      const older = olderMareReply(msg);
      if (older) return queueMicrotask(() => emit(older));
      if (msg.method === "initialize") {
        reply({
          protocol_version: "3.2",
          server: { name: "mare", version: "1.0.0" },
          capabilities: {
            methods: [
              "session.list",
              "session.load",
              "session.list_items",
              "baseline.read",
              "ui.attach",
              "events.subscribe",
              "llm.get_model",
              "agent.get",
              "usage.get",
              "status.get",
            ],
            callbacks: { callbacks: true, ui: true, approvals: true },
          },
          session: {
            session_id: "s1",
            session_epoch: "ep-s1",
            name: "Nav Session",
            cwd: "/repo",
            loaded: true,
            leaf_entry_id: currentLeaf ?? undefined,
          },
        });
        return;
      }
      if (msg.method === "session.list") {
        sessionListCalls += 1;
        reply({
          data: [
            {
              session_id: "s1",
              name: "Nav Session",
              cwd: "/repo",
              loaded: true,
              updated_at_ms: 1000 + sessionListCalls,
              ...(currentLeaf ? { leaf_entry_id: currentLeaf } : {}),
            },
          ],
        });
        return;
      }
      if (msg.method === "ui.attach") {
        reply({ session_id: "s1", session_epoch: "ep-s1", responder: true, snapshot: { widgets: [], statuses: [], overlays: [] } });
        return;
      }
      if (msg.method === "events.subscribe") {
        if (msg.params?.scope === "all") {
          reply({ mode: "live", session_epoch: "ep-s1", seq: serverSeq + 1 });
          return;
        }
        subscribeCalls += 1;
        const bId = `b-${baselineSeq++}`;
        const cutSeq = serverSeq;
        reply({ mode: "baseline", session_epoch: "ep-s1", seq: cutSeq + 1 });
        queueMicrotask(() => {
          emit({
            jsonrpc: "2.0",
            method: "snapshot",
            params: {
              session_id: "s1",
              session_epoch: "ep-s1",
              seq: cutSeq,
              baseline_id: bId,
              parts: ["entries", "active_items"],
              retained: {
                state: "idle",
                leaf_entry_id: currentLeaf,
                queue: { steer: [], follow_up: [] },
              },
            },
          });
        });
        return;
      }
      if (msg.method === "baseline.read") {
        if (msg.params?.part === "entries") {
          reply({ data: journalEntries() });
        } else {
          reply({ data: [] });
        }
        return;
      }
      reply({ data: [] });
    };

    const timelineSummary = (entries: TimelineEntry[]) =>
      entries.map((e) =>
        e.kind === "user"
          ? `u:${e.text}`
          : e.kind === "assistant"
            ? `a:${e.blocks.map((b) => (b.type === "text" ? b.text : b.type)).join("")}`
            : e.kind,
      );

    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => ws,
    });
    try {
      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(40);

      expect(store.syncState()).toBe("live");
      expect(timelineSummary(store.timeline())).toEqual([
        "u:Turn A prompt",
        "a:Turn A answer",
        "u:Turn B prompt",
        "a:Turn B answer",
      ]);
      expect(store.activeSession()?.leaf_entry_id).toBe("e-a2");

      // 1. session/navigated for an inactive session (with envelope session_id AND without envelope session_id) must NOT disturb s1
      const subBeforeOther = subscribeCalls;
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          seq: 900,
          type: "session/navigated",
          session_id: "s-other",
          session_epoch: "ep-other",
          data: { session_id: "s-other", leaf_entry_id: "e-other" },
        },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          seq: 901,
          type: "session/navigated",
          data: { session_id: "s-other", leaf_entry_id: "e-other-2" },
        },
      });
      await Bun.sleep(30);
      expect(subscribeCalls).toBe(subBeforeOther);
      expect(timelineSummary(store.timeline())).toEqual([
        "u:Turn A prompt",
        "a:Turn A answer",
        "u:Turn B prompt",
        "a:Turn B answer",
      ]);

      // 2. Active session navigates back to Turn A (e.g. /undo) -> drops Turn B, refreshes sessions
      const listCallsBeforeUndo = sessionListCalls;
      currentLeaf = "e-a1";
      serverSeq = 6;
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          seq: 6,
          type: "session/navigated",
          session_id: "s1",
          session_epoch: "ep-s1",
          data: { session_id: "s1", leaf_entry_id: "e-a1" },
        },
      });
      await Bun.sleep(40);

      expect(store.syncState()).toBe("live");
      expect(store.activeSession()?.leaf_entry_id).toBe("e-a1");
      expect(sessionListCalls).toBeGreaterThan(listCallsBeforeUndo);
      expect(timelineSummary(store.timeline())).toEqual([
        "u:Turn A prompt",
        "a:Turn A answer",
      ]);

      // 3. Subsequent Turn C streams cleanly on the new branch after Turn A
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          seq: 7,
          type: "turn/started",
          session_id: "s1",
          session_epoch: "ep-s1",
          data: { turn_id: "t-c" },
        },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          seq: 8,
          type: "item/completed",
          session_id: "s1",
          session_epoch: "ep-s1",
          data: {
            item_id: "e-u3",
            item: {
              type: "user_message",
              entry_id: "e-u3",
              message: { role: "user", content: [{ type: "text", text: "Turn C prompt" }] },
            },
          },
        },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          seq: 9,
          type: "item/started",
          session_id: "s1",
          session_epoch: "ep-s1",
          data: {
            item_id: "e-a3",
            item: { type: "assistant_message", entry_id: "e-a3", message: { role: "assistant", content: [] } },
          },
        },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          seq: 10,
          type: "item/delta",
          session_id: "s1",
          session_epoch: "ep-s1",
          data: { item_id: "e-a3", kind: "text", delta: "Turn C answer", offset: 0 },
        },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          seq: 11,
          type: "item/completed",
          session_id: "s1",
          session_epoch: "ep-s1",
          data: {
            item_id: "e-a3",
            item: {
              type: "assistant_message",
              entry_id: "e-a3",
              message: { role: "assistant", content: [{ type: "text", text: "Turn C answer" }] },
            },
          },
        },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          seq: 12,
          type: "turn/completed",
          session_id: "s1",
          session_epoch: "ep-s1",
          data: { turn_id: "t-c", status: "completed" },
        },
      });
      await Bun.sleep(20);

      expect(timelineSummary(store.timeline())).toEqual([
        "u:Turn A prompt",
        "a:Turn A answer",
        "u:Turn C prompt",
        "a:Turn C answer",
      ]);

      // 4. Navigating to root (leaf_entry_id omitted) clears the timeline to []
      currentLeaf = null;
      serverSeq = 13;
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          seq: 13,
          type: "session/navigated",
          session_id: "s1",
          session_epoch: "ep-s1",
          data: { session_id: "s1" },
        },
      });
      await Bun.sleep(40);

      expect(store.syncState()).toBe("live");
      expect(store.activeSession()?.leaf_entry_id).toBeUndefined();
      expect(store.timeline()).toEqual([]);
    } finally {
      store.stop();
      localStorage.clear();
      sessionStorage.clear();
    }
  });

  test("session/navigated over mode=live resyncs via session.list_items, buffers concurrent /retry turn events, and handles navigation buffered during hydration", async () => {
    localStorage.clear();
    sessionStorage.clear();

    const ws = new SessionMockWs();
    let serverSeq = 1;
    let currentItems = [
      {
        item_id: "u1",
        entry_id: "e-u1",
        type: "user_message",
        message: { role: "user", content: [{ type: "text", text: "A prompt" }] },
      },
      {
        item_id: "a1",
        entry_id: "e-a1",
        type: "assistant_message",
        message: { role: "assistant", content: [{ type: "text", text: "A reply" }] },
      },
      {
        item_id: "u2",
        entry_id: "e-u2",
        type: "user_message",
        message: { role: "user", content: [{ type: "text", text: "B prompt" }] },
      },
      {
        item_id: "a2",
        entry_id: "e-a2",
        type: "assistant_message",
        message: { role: "assistant", content: [{ type: "text", text: "B reply" }] },
      },
    ];
    let holdNextListItems = false;
    let releaseListItems: (() => void) | null = null;

    ws.onSend = (msg, emit) => {
      const reply = (result: unknown) => queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
      if (msg.method === "initialize") {
        reply({
          protocol_version: "3.2",
          server: { name: "mare", version: "1.0.0" },
          capabilities: {
            methods: [
              "session.list",
              "session.load",
              "session.list_items",
              "ui.attach",
              "events.subscribe",
              "llm.get_model",
              "agent.get",
              "usage.get",
              "status.get",
            ],
            callbacks: { callbacks: true, ui: true, approvals: true },
          },
          session: { session_id: "s1", session_epoch: "ep-s1", name: "Live Nav", cwd: "/repo", loaded: true },
        });
        return;
      }
      if (msg.method === "session.list") {
        reply({ data: [{ session_id: "s1", name: "Live Nav", cwd: "/repo", loaded: true }] });
        return;
      }
      if (msg.method === "ui.attach") {
        reply({ session_id: "s1", session_epoch: "ep-s1", responder: true, snapshot: { widgets: [], statuses: [], overlays: [] } });
        return;
      }
      if (msg.method === "events.subscribe") {
        reply({ mode: "live", session_epoch: "ep-s1", seq: serverSeq + 1 });
        return;
      }
      if (msg.method === "session.list_items") {
        const snapshotItems = inListOrder(msg, currentItems);
        if (holdNextListItems) {
          holdNextListItems = false;
          releaseListItems = () => reply({ data: snapshotItems });
          return;
        }
        reply({ data: snapshotItems });
        return;
      }
      reply({ data: [] });
    };

    const timelineSummary = (entries: TimelineEntry[]) =>
      entries.map((e) =>
        e.kind === "user"
          ? `u:${e.text}`
          : e.kind === "assistant"
            ? `a:${e.blocks.map((b) => (b.type === "text" ? b.text : b.type)).join("")}`
            : e.kind,
      );

    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => ws,
    });
    try {
      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(40);

      expect(timelineSummary(store.timeline())).toEqual([
        "u:A prompt",
        "a:A reply",
        "u:B prompt",
        "a:B reply",
      ]);

      // 1. Simulate /retry: session/navigated triggers resync, and while session.list_items is in flight,
      // Turn C begins streaming immediately. Buffered events must replay cleanly onto [A].
      currentItems = currentItems.slice(0, 2);
      holdNextListItems = true;
      serverSeq = 2;
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          seq: 2,
          type: "session/navigated",
          session_id: "s1",
          session_epoch: "ep-s1",
          data: { session_id: "s1", leaf_entry_id: "e-a1" },
        },
      });
      await Bun.sleep(20);
      expect(releaseListItems).not.toBeNull();
      expect(store.syncState()).toBe("syncing");

      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          seq: 3,
          type: "turn/started",
          session_id: "s1",
          session_epoch: "ep-s1",
          data: { turn_id: "t-retry" },
        },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          seq: 4,
          type: "item/completed",
          session_id: "s1",
          session_epoch: "ep-s1",
          data: {
            item_id: "u3",
            item: {
              type: "user_message",
              entry_id: "e-u3",
              message: { role: "user", content: [{ type: "text", text: "B prompt retried" }] },
            },
          },
        },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          seq: 5,
          type: "item/started",
          session_id: "s1",
          session_epoch: "ep-s1",
          data: {
            item_id: "a3",
            item: { type: "assistant_message", entry_id: "e-a3", message: { role: "assistant", content: [] } },
          },
        },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          seq: 6,
          type: "item/delta",
          session_id: "s1",
          session_epoch: "ep-s1",
          data: { item_id: "a3", kind: "text", delta: "Retried", offset: 0 },
        },
      });

      const releaseFirst = releaseListItems!;
      releaseListItems = null;
      releaseFirst();
      await Bun.sleep(30);

      expect(store.syncState()).toBe("live");
      expect(store.busy()).toBe(true);
      expect(timelineSummary(store.timeline())).toEqual([
        "u:A prompt",
        "a:A reply",
        "u:B prompt retried",
        "a:Retried",
      ]);

      // Subsequent delta continues streaming seamlessly after resync finishes
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          seq: 7,
          type: "item/delta",
          session_id: "s1",
          session_epoch: "ep-s1",
          data: { item_id: "a3", kind: "text", delta: " reply!", offset: 7 },
        },
      });
      await Bun.sleep(15);
      expect(timelineSummary(store.timeline())).toEqual([
        "u:A prompt",
        "a:A reply",
        "u:B prompt retried",
        "a:Retried reply!",
      ]);

      // 2. Rapid second session/navigated (to root) arriving WHILE first navigation resync is hydrating
      // must be replayed after commit and trigger a clean follow-up resync to [].
      holdNextListItems = true;
      serverSeq = 8;
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          seq: 8,
          type: "session/navigated",
          session_id: "s1",
          session_epoch: "ep-s1",
          data: { session_id: "s1", leaf_entry_id: "e-a1" },
        },
      });
      await Bun.sleep(20);
      expect(releaseListItems).not.toBeNull();

      // While resync #1 (for e-a1) is in flight, user undoes again to root!
      currentItems = [];
      serverSeq = 9;
      ws.emit({
        jsonrpc: "2.0",
        method: "event",
        params: {
          seq: 9,
          type: "session/navigated",
          session_id: "s1",
          session_epoch: "ep-s1",
          data: { session_id: "s1" },
        },
      });

      const releaseSecond = releaseListItems!;
      releaseListItems = null;
      releaseSecond();
      await Bun.sleep(40);

      expect(store.syncState()).toBe("live");
      expect(store.activeSession()?.leaf_entry_id).toBeUndefined();
      expect(store.timeline()).toEqual([]);
    } finally {
      store.stop();
      localStorage.clear();
      sessionStorage.clear();
    }
  });

  test("createSession passes request_id, reuses it across reconnect retry, and clears it on definitive completion or failure", async () => {
    class ReconnectableWs implements WebSocketLike {
      readyState = 0;
      sent: any[] = [];
      private listeners: MockListenerMap = new Map();
      onSend?: (msg: any, emit: (payload: unknown) => void) => void;
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      open() {
        this.readyState = 1;
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emit(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      emitClose(code = 1006, reason = "") {
        this.readyState = 3;
        this.listeners.get("close")?.forEach((fn) => fn({ code, reason }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        this.sent.push(msg);
        this.onSend?.(msg, (p) => this.emit(p));
      }
      close() {
        this.readyState = 3;
      }
    }

    const sockets: ReconnectableWs[] = [];
    const createCalls: Array<{ cwd?: string; name?: string; request_id?: string }> = [];
    let createMode: "hang" | "ok" | "invalid" = "ok";
    let createSeq = 0;

    const attachHandlers = (ws: ReconnectableWs) => {
      ws.onSend = (msg, emit) => {
        if (!msg.method) return;
        const reply = (result: unknown) =>
          queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.2",
            server: { name: "mare", version: "1.4.0" },
            capabilities: {
              methods: [
                "session.create",
                "session.load",
                "session.list",
                "events.subscribe",
                "ui.attach",
              ],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s-orig", session_epoch: "ep-orig", name: "Orig", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "session.create") {
          createCalls.push(msg.params ?? {});
          if (createMode === "hang") {
            return;
          }
          if (createMode === "invalid") {
            queueMicrotask(() =>
              emit({
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32602, message: "invalid name", data: { code: "invalid_arguments" } },
              }),
            );
            return;
          }
          createSeq += 1;
          reply({
            session_id: `s-created-${createSeq}`,
            session_epoch: `ep-c-${createSeq}`,
            name: msg.params?.name ?? "",
            cwd: msg.params?.cwd ?? "/repo",
            loaded: true,
          });
        } else if (msg.method === "session.load") {
          const sid = msg.params.session_id;
          reply({ session_id: sid, session_epoch: `ep-${sid}`, name: sid, cwd: "/repo", loaded: true });
        } else if (msg.method === "session.list") {
          reply({
            data: [{ session_id: "s-orig", name: "Orig", cwd: "/repo", loaded: true }],
            next_cursor: null,
          });
        } else if (msg.method === "ui.attach") {
          reply({
            session_id: msg.params.session_id,
            session_epoch: `ep-${msg.params.session_id}`,
            responder: true,
            takeover: [],
            snapshot: { widgets: [], statuses: [], overlays: [] },
          });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: `ep-${msg.params?.session_id ?? "all"}`, seq: 1 });
        } else {
          reply({ data: [] });
        }
      };
    };

    const store = createMareStore({
      url: "ws://localhost/rpc",
      reconnect: { backoffBaseMs: 5, backoffMaxMs: 10, stableResetMs: 50 },
      socketFactory: () => {
        const ws = new ReconnectableWs();
        attachHandlers(ws);
        sockets.push(ws);
        return ws;
      },
    });

    try {
      store.start();
      await Bun.sleep(0);
      sockets[0]!.open();
      await Bun.sleep(35);
      expect(store.activeSession()?.session_id).toBe("s-orig");

      // 1. Disconnect while session.create is in-flight -> reconnect -> retry reuses request_id
      createMode = "hang";
      const p1 = store.createSession({ cwd: "/repo/a", name: "Draft Thread" });
      await Bun.sleep(5);
      expect(createCalls.length).toBe(1);
      const firstReqId = createCalls[0]!.request_id;
      expect(typeof firstReqId === "string" && firstReqId.length > 0).toBe(true);

      sockets[0]!.emitClose(1006, "network drop");
      await p1;
      await Bun.sleep(30);
      expect(sockets.length).toBeGreaterThanOrEqual(2);

      createMode = "ok";
      sockets[1]!.open();
      await Bun.sleep(35);
      expect(store.activeSession()?.session_id).toBe("s-orig");

      await store.createSession({ cwd: "/repo/a", name: "Draft Thread" });
      await Bun.sleep(20);
      expect(createCalls.length).toBe(2);
      expect(createCalls[1]!.request_id).toBe(firstReqId);
      expect(store.activeSession()?.session_id).toBe("s-created-1");

      // 2. Subsequent createSession after definitive success generates a fresh request_id
      await store.createSession({ cwd: "/repo/a", name: "Draft Thread" });
      await Bun.sleep(20);
      expect(createCalls.length).toBe(3);
      expect(typeof createCalls[2]!.request_id === "string" && createCalls[2]!.request_id.length > 0).toBe(true);
      expect(createCalls[2]!.request_id).not.toBe(firstReqId);

      // 3. Definitive server failure (invalid_arguments) clears request_id
      createMode = "invalid";
      await store.createSession({ name: "Bad" });
      await Bun.sleep(10);
      expect(createCalls.length).toBe(4);
      const failedReqId = createCalls[3]!.request_id;
      expect(typeof failedReqId === "string" && failedReqId.length > 0).toBe(true);

      createMode = "ok";
      await store.createSession({ name: "Bad" });
      await Bun.sleep(20);
      expect(createCalls.length).toBe(5);
      expect(createCalls[4]!.request_id).not.toBe(failedReqId);

      // 4. Retrying with different { cwd, name } after disconnect uses a fresh request_id
      createMode = "hang";
      const pDiff = store.createSession({ cwd: "/repo/b", name: "One" });
      await Bun.sleep(5);
      expect(createCalls.length).toBe(6);
      const diffReqId = createCalls[5]!.request_id;

      sockets[1]!.emitClose(1006, "drop again");
      await pDiff;
      await Bun.sleep(30);
      expect(sockets.length).toBeGreaterThanOrEqual(3);
      createMode = "ok";
      sockets[2]!.open();
      await Bun.sleep(35);

      await store.createSession({ cwd: "/repo/c", name: "Two" });
      await Bun.sleep(20);
      expect(createCalls.length).toBe(7);
      expect(createCalls[6]!.request_id).not.toBe(diffReqId);
    } finally {
      store.stop();
      localStorage.clear();
      sessionStorage.clear();
    }
  });

  test("hydrateAfterConnect passes request_id on fallback session.create, reuses it across reconnect retry, and clears it on completion or stop or definitive failure", async () => {
    class HydrationWs implements WebSocketLike {
      readyState = 0;
      sent: any[] = [];
      private listeners: MockListenerMap = new Map();
      onSend?: (msg: any, emit: (payload: unknown) => void) => void;
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      open() {
        this.readyState = 1;
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emit(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      emitClose(code = 1006, reason = "") {
        this.readyState = 3;
        this.listeners.get("close")?.forEach((fn) => fn({ code, reason }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        this.sent.push(msg);
        this.onSend?.(msg, (p) => this.emit(p));
      }
      close() {
        this.readyState = 3;
      }
    }

    const sockets: HydrationWs[] = [];
    const createCalls: Array<{ cwd?: string; name?: string; request_id?: string }> = [];
    let createMode: "hang" | "ok" | "internal" = "hang";
    let createSeq = 0;

    const attachHandlers = (ws: HydrationWs) => {
      ws.onSend = (msg, emit) => {
        if (!msg.method) return;
        const reply = (result: unknown) =>
          queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.2",
            server: { name: "mare", version: "1.4.0" },
            capabilities: {
              methods: [
                "session.create",
                "session.load",
                "session.list",
                "events.subscribe",
                "ui.attach",
              ],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: null,
          });
        } else if (msg.method === "session.list") {
          reply({ data: [], next_cursor: null });
        } else if (msg.method === "session.create") {
          createCalls.push(msg.params ?? {});
          if (createMode === "hang") {
            return;
          }
          if (createMode === "internal") {
            queueMicrotask(() =>
              emit({
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32000, message: "internal failure", data: { code: "internal" } },
              }),
            );
            return;
          }
          createSeq += 1;
          reply({
            session_id: `s-hyd-${createSeq}`,
            session_epoch: `ep-h-${createSeq}`,
            name: "",
            cwd: "/repo",
            loaded: true,
          });
        } else if (msg.method === "ui.attach") {
          reply({
            session_id: msg.params.session_id,
            session_epoch: `ep-${msg.params.session_id}`,
            responder: true,
            takeover: [],
            snapshot: { widgets: [], statuses: [], overlays: [] },
          });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: `ep-${msg.params?.session_id ?? "all"}`, seq: 1 });
        } else {
          reply({ data: [] });
        }
      };
    };

    const store = createMareStore({
      url: "ws://localhost/rpc",
      reconnect: { backoffBaseMs: 5, backoffMaxMs: 10, stableResetMs: 50 },
      socketFactory: () => {
        const ws = new HydrationWs();
        attachHandlers(ws);
        sockets.push(ws);
        return ws;
      },
    });

    try {
      // 1. Initial hydrateAfterConnect falls back to session.create, disconnects mid-call,
      //    then reconnects and reuses the same request_id.
      store.start();
      await Bun.sleep(0);
      sockets[0]!.open();
      await Bun.sleep(25);
      expect(createCalls.length).toBe(1);
      const hydReqId = createCalls[0]!.request_id;
      expect(typeof hydReqId === "string" && hydReqId.length > 0).toBe(true);

      sockets[0]!.emitClose(1006, "drop during hydration create");
      await Bun.sleep(30);
      expect(sockets.length).toBeGreaterThanOrEqual(2);

      createMode = "ok";
      sockets[1]!.open();
      await Bun.sleep(40);
      expect(createCalls.length).toBe(2);
      expect(createCalls[1]!.request_id).toBe(hydReqId);
      expect(store.activeSession()?.session_id).toBe("s-hyd-1");

      // 2. store.stop() clears retained request_id when aborting an in-flight session.create
      createMode = "hang";
      const pHang = store.createSession();
      await Bun.sleep(10);
      expect(createCalls.length).toBe(3);
      const stoppedReqId = createCalls[2]!.request_id;
      store.stop();
      await pHang;
      await Bun.sleep(10);

      // 3. Definitive failure during hydrateAfterConnect clears request_id before reconnect retry
      const sockets2: HydrationWs[] = [];
      const createCalls2: Array<{ request_id?: string }> = [];
      let mode2: "internal" | "ok" = "internal";
      const store2 = createMareStore({
        url: "ws://localhost/rpc",
        reconnect: { backoffBaseMs: 5, backoffMaxMs: 10, stableResetMs: 50 },
        socketFactory: () => {
          const ws = new HydrationWs();
          attachHandlers(ws);
          const origOnSend = ws.onSend!;
          ws.onSend = (msg, emit) => {
            if (msg.method === "session.create") {
              createCalls2.push(msg.params ?? {});
              createMode = mode2;
            }
            origOnSend(msg, emit);
          };
          sockets2.push(ws);
          return ws;
        },
      });
      try {
        store2.start();
        await Bun.sleep(0);
        sockets2[0]!.open();
        await Bun.sleep(30);
        expect(createCalls2.length).toBe(1);
        const errReqId = createCalls2[0]!.request_id;
        expect(typeof errReqId === "string" && errReqId.length > 0).toBe(true);

        mode2 = "ok";
        store2.reconnect();
        await Bun.sleep(20);
        expect(sockets2.length).toBeGreaterThanOrEqual(2);
        sockets2[1]!.open();
        await Bun.sleep(35);
        expect(createCalls2.length).toBe(2);
        expect(createCalls2[1]!.request_id).not.toBe(errReqId);
      } finally {
        store2.stop();
      }

      // Verify store restart after stop() also uses a fresh request_id
      expect(stoppedReqId).toBeDefined();
      createMode = "ok";
      const socketsBeforeRestart = sockets.length;
      store.start();
      await Bun.sleep(0);
      expect(sockets.length).toBeGreaterThan(socketsBeforeRestart);
      sockets[sockets.length - 1]!.open();
      await Bun.sleep(35);
      // Note: store still had activeSession s-hyd-1 so it loads s-hyd-1; trigger createSession explicitly
      await store.createSession();
      await Bun.sleep(20);
      expect(createCalls[createCalls.length - 1]!.request_id).not.toBe(stoppedReqId);
    } finally {
      store.stop();
      localStorage.clear();
      sessionStorage.clear();
    }
  });

  test("pendingCreateRetry expires after 60s TTL, clears on second reconnect or moving on in prevSid, and resets across stopGen", async () => {
    class ScopedRetryWs implements WebSocketLike {
      readyState = 0;
      sent: any[] = [];
      private listeners: MockListenerMap = new Map();
      onSend?: (msg: any, emit: (payload: unknown) => void) => void;
      addEventListener(type: string, fn: (ev: any) => void) {
        addMockListener(this.listeners, type, fn);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        removeMockListener(this.listeners, type, fn);
      }
      open() {
        this.readyState = 1;
        this.listeners.get("open")?.forEach((fn) => fn({}));
      }
      emit(msg: unknown) {
        this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
      }
      emitClose(code = 1006, reason = "") {
        this.readyState = 3;
        this.listeners.get("close")?.forEach((fn) => fn({ code, reason }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        this.sent.push(msg);
        this.onSend?.(msg, (p) => this.emit(p));
      }
      close() {
        this.readyState = 3;
      }
    }

    const sockets: ScopedRetryWs[] = [];
    const createCalls: Array<{ cwd?: string; name?: string; request_id?: string }> = [];
    let createMode: "hang" | "ok" = "ok";
    let createSeq = 0;

    const attachHandlers = (ws: ScopedRetryWs) => {
      ws.onSend = (msg, emit) => {
        if (!msg.method) return;
        const reply = (result: unknown) =>
          queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.2",
            server: { name: "mare", version: "1.4.0" },
            capabilities: {
              methods: [
                "session.create",
                "session.load",
                "session.list",
                "session.fork",
                "events.subscribe",
                "ui.attach",
                "agent.prompt",
              ],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "s-orig", session_epoch: "ep-orig", name: "Orig", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "session.create") {
          createCalls.push(msg.params ?? {});
          if (createMode === "hang") return;
          createSeq += 1;
          reply({
            session_id: `s-created-${createSeq}`,
            session_epoch: `ep-c-${createSeq}`,
            name: msg.params?.name ?? "",
            cwd: msg.params?.cwd ?? "/repo",
            loaded: true,
          });
        } else if (msg.method === "session.load") {
          const sid = msg.params.session_id;
          reply({ session_id: sid, session_epoch: `ep-${sid}`, name: sid, cwd: "/repo", loaded: true });
        } else if (msg.method === "session.list") {
          reply({
            data: [
              { session_id: "s-orig", name: "Orig", cwd: "/repo", loaded: true },
              { session_id: "s-other", name: "Other", cwd: "/repo", loaded: true },
            ],
            next_cursor: null,
          });
        } else if (msg.method === "ui.attach") {
          reply({
            session_id: msg.params.session_id,
            session_epoch: `ep-${msg.params.session_id}`,
            responder: true,
            takeover: [],
            snapshot: { widgets: [], statuses: [], overlays: [] },
          });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: `ep-${msg.params?.session_id ?? "all"}`, seq: 1 });
        } else if (msg.method === "agent.prompt") {
          reply({ status: "queued", input_id: "inp-1" });
        } else {
          reply({ data: [] });
        }
      };
    };

    const origDateNow = Date.now;
    let fakeNow = 1_700_000_000_000;
    Date.now = () => fakeNow;

    const store = createMareStore({
      url: "ws://localhost/rpc",
      reconnect: { backoffBaseMs: 5, backoffMaxMs: 10, stableResetMs: 50 },
      socketFactory: () => {
        const ws = new ScopedRetryWs();
        attachHandlers(ws);
        sockets.push(ws);
        return ws;
      },
    });

    try {
      store.start();
      await Bun.sleep(0);
      sockets[0]!.open();
      await Bun.sleep(35);
      expect(store.activeSession()?.session_id).toBe("s-orig");

      // 1. TTL expiry (>60s) ignores stale pendingCreateRetry and uses a fresh request_id
      createMode = "hang";
      const pTtl = store.createSession({ cwd: "/repo/ttl", name: "TTL Thread" });
      await Bun.sleep(5);
      expect(createCalls.length).toBe(1);
      const ttlReqId = createCalls[0]!.request_id;
      sockets[0]!.emitClose(1006, "drop 1");
      await pTtl;
      await Bun.sleep(30);
      expect(sockets.length).toBeGreaterThanOrEqual(2);

      createMode = "ok";
      sockets[1]!.open();
      await Bun.sleep(35);
      expect(store.activeSession()?.session_id).toBe("s-orig");

      fakeNow += 61_000;
      await store.createSession({ cwd: "/repo/ttl", name: "TTL Thread" });
      await Bun.sleep(20);
      expect(createCalls.length).toBe(2);
      expect(createCalls[1]!.request_id).not.toBe(ttlReqId);

      // Reset back to s-orig for remaining scenarios
      await store.switchSession("s-orig");
      await Bun.sleep(20);
      expect(store.activeSession()?.session_id).toBe("s-orig");

      // 2. Second reconnect cycle onto prevSid clears pendingCreateRetry
      createMode = "hang";
      const pReconn = store.createSession({ cwd: "/repo/reconn", name: "Reconn Thread" });
      await Bun.sleep(5);
      expect(createCalls.length).toBe(3);
      const reconnReqId = createCalls[2]!.request_id;
      const wsBeforeFirstDrop = sockets[sockets.length - 1]!;
      wsBeforeFirstDrop.emitClose(1006, "drop A");
      await pReconn;
      await Bun.sleep(30);

      const wsFirstReconnect = sockets[sockets.length - 1]!;
      wsFirstReconnect.open();
      await Bun.sleep(35);
      expect(store.activeSession()?.session_id).toBe("s-orig");

      // Second disconnect + reconnect onto prevSid without retrying createSession
      wsFirstReconnect.emitClose(1006, "drop B");
      await Bun.sleep(30);
      const wsSecondReconnect = sockets[sockets.length - 1]!;
      expect(wsSecondReconnect).not.toBe(wsFirstReconnect);
      createMode = "ok";
      wsSecondReconnect.open();
      await Bun.sleep(35);
      expect(store.activeSession()?.session_id).toBe("s-orig");

      await store.createSession({ cwd: "/repo/reconn", name: "Reconn Thread" });
      await Bun.sleep(20);
      expect(createCalls.length).toBe(4);
      expect(createCalls[3]!.request_id).not.toBe(reconnReqId);

      await store.switchSession("s-orig");
      await Bun.sleep(20);

      // 3. Moving on in recovered prevSid (sendPrompt) clears pendingCreateRetry
      createMode = "hang";
      const pPrompt = store.createSession({ cwd: "/repo/prompt", name: "Prompt Thread" });
      await Bun.sleep(5);
      expect(createCalls.length).toBe(5);
      const promptMoveReqId = createCalls[4]!.request_id;
      sockets[sockets.length - 1]!.emitClose(1006, "drop C");
      await pPrompt;
      await Bun.sleep(30);

      createMode = "ok";
      sockets[sockets.length - 1]!.open();
      await Bun.sleep(35);
      expect(store.activeSession()?.session_id).toBe("s-orig");

      await store.sendPrompt("continue working in s-orig");
      await Bun.sleep(10);

      await store.createSession({ cwd: "/repo/prompt", name: "Prompt Thread" });
      await Bun.sleep(20);
      expect(createCalls.length).toBe(6);
      expect(createCalls[5]!.request_id).not.toBe(promptMoveReqId);

      await store.switchSession("s-orig");
      await Bun.sleep(20);

      // 4. Moving on via switchSession clears pendingCreateRetry even after switching back
      createMode = "hang";
      const pSwitch = store.createSession({ cwd: "/repo/sw", name: "Switch Thread" });
      await Bun.sleep(5);
      expect(createCalls.length).toBe(7);
      const switchMoveReqId = createCalls[6]!.request_id;
      sockets[sockets.length - 1]!.emitClose(1006, "drop D");
      await pSwitch;
      await Bun.sleep(30);

      createMode = "ok";
      sockets[sockets.length - 1]!.open();
      await Bun.sleep(35);
      expect(store.activeSession()?.session_id).toBe("s-orig");

      await store.switchSession("s-other");
      await Bun.sleep(20);
      expect(store.activeSession()?.session_id).toBe("s-other");

      await store.createSession({ cwd: "/repo/sw", name: "Switch Thread" });
      await Bun.sleep(20);
      expect(createCalls.length).toBe(8);
      expect(createCalls[7]!.request_id).not.toBe(switchMoveReqId);

      await store.switchSession("s-orig");
      await Bun.sleep(20);

      // 5. Changing stopGen via stop() + start() does not reuse prior request_id
      createMode = "hang";
      const pStop = store.createSession({ cwd: "/repo/stop", name: "Stop Thread" });
      await Bun.sleep(5);
      expect(createCalls.length).toBe(9);
      const stopReqId = createCalls[8]!.request_id;
      sockets[sockets.length - 1]!.emitClose(1006, "drop before stop");
      await pStop;
      await Bun.sleep(30);

      store.stop();
      createMode = "ok";
      const socketsBeforeRestart = sockets.length;
      store.start();
      await Bun.sleep(0);
      expect(sockets.length).toBeGreaterThan(socketsBeforeRestart);
      sockets[sockets.length - 1]!.open();
      await Bun.sleep(35);

      await store.createSession({ cwd: "/repo/stop", name: "Stop Thread" });
      await Bun.sleep(20);
      expect(createCalls.length).toBe(10);
      expect(createCalls[9]!.request_id).not.toBe(stopReqId);
    } finally {
      Date.now = origDateNow;
      store.stop();
      localStorage.clear();
      sessionStorage.clear();
    }
  });

  test("#146: resets recoveryRetryCount after clean snapshot recovery so 4 sequential dropped recoveries stay live", async () => {
    localStorage.clear();
    sessionStorage.clear();

    const ws = new SessionMockWs();
    let subscribeCalls = 0;
    let injectMismatchOnBaselineRead = false;

    ws.onSend = (msg, emit) => {
      const reply = (result: unknown) => queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
      const older = olderMareReply(msg);
      if (older) return queueMicrotask(() => emit(older));
      if (msg.method === "initialize") {
        reply({
          protocol_version: "3.2",
          server: { name: "mare", version: "1.0.0" },
          capabilities: { methods: ["session.list", "events.subscribe"], callbacks: { callbacks: true, ui: true, approvals: true } },
          session: { session_id: "s-drop", session_epoch: "ep-drop", name: "Drop Recovery", cwd: "/repo", loaded: true },
        });
        return;
      }
      if (msg.method === "session.list") {
        reply({ data: [{ session_id: "s-drop", name: "Drop Recovery", cwd: "/repo", loaded: true }] });
        return;
      }
      if (msg.method === "events.subscribe" && msg.params?.session_id === "s-drop") {
        subscribeCalls += 1;
        const n = subscribeCalls;
        queueMicrotask(() => {
          emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "snapshot", session_epoch: "ep-drop", seq: n } });
          emit({
            jsonrpc: "2.0",
            method: "snapshot",
            params: {
              session_id: "s-drop",
              session_epoch: "ep-drop",
              seq: n,
              baseline_id: `b-${n}`,
              retained: { state: "idle" },
              parts: ["entries"],
            },
          });
        });
        return;
      }
      if (msg.method === "baseline.read") {
        const baselineId = String(msg.params?.baseline_id ?? "");
        const seqNum = Number(baselineId.replace("b-", "")) || 1;
        if (injectMismatchOnBaselineRead) {
          queueMicrotask(() => {
            emit({
              jsonrpc: "2.0",
              method: "event",
              params: {
                seq: seqNum + 1,
                type: "item/delta",
                session_id: "s-drop",
                session_epoch: "ep-drop",
                data: { item_id: "a-shared", kind: "text", delta: "gap", offset: 99 },
              },
            });
            emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data: [
                  {
                    type: "message",
                    entry_id: "a-shared",
                    message: { role: "assistant", content: [{ type: "text", text: "partial" }] },
                  },
                ],
              },
            });
          });
          return;
        }
        reply({
          data: [
            {
              type: "message",
              entry_id: `u-${baselineId}`,
              message: { role: "user", content: [{ type: "text", text: `Recovered ${baselineId}` }] },
            },
          ],
        });
        return;
      }
      reply({ data: [] });
    };

    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => ws,
    });
    try {
      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(30);

      expect(subscribeCalls).toBe(1);
      expect(store.syncState()).toBe("live");

      // 4 sequential dropped notifications without any intervening live event
      for (let i = 1; i <= 4; i++) {
        ws.emit({
          jsonrpc: "2.0",
          method: "dropped",
          params: { count: 3, session_id: "s-drop", session_epoch: "ep-drop" },
        });
        await Bun.sleep(30);
        expect(subscribeCalls).toBe(1 + i);
        expect(store.syncState()).toBe("live");
      }

      expect(store.toasts().some((t) => /repeated retries/i.test(t.text))).toBe(false);
      expect(store.timeline().some((e) => e.kind === "user" && e.text === "Recovered b-5")).toBe(true);

      // Conversely, offsetMismatch during commitHydratedTimeline must NOT reset recoveryRetryCount
      injectMismatchOnBaselineRead = true;
      ws.emit({
        jsonrpc: "2.0",
        method: "dropped",
        params: { count: 1, session_id: "s-drop", session_epoch: "ep-drop" },
      });
      await Bun.sleep(60);
      expect(subscribeCalls).toBe(8);
      expect(store.syncState()).toBe("error");
      expect(store.toasts().some((t) => /repeated retries/i.test(t.text))).toBe(true);
    } finally {
      store.stop();
      localStorage.clear();
      sessionStorage.clear();
    }
  });

  test("#147: bounds bufferedEvents during baseline pagination, discards stalled hydration, and triggers coalesced resubscribe", async () => {
    localStorage.clear();
    sessionStorage.clear();

    const maxBuffered = MAX_BUFFERED_HYDRATION_EVENTS;
    expect(maxBuffered).toBe(2048);
    const ws = new SessionMockWs();
    let subscribeCalls = 0;
    const baselineReadCalls: Array<{ baseline_id?: string; cursor?: string }> = [];
    let releaseStalledPage1: (() => void) | null = null;

    ws.onSend = (msg, emit) => {
      const reply = (result: unknown) => queueMicrotask(() => emit({ jsonrpc: "2.0", id: msg.id, result }));
      const older = olderMareReply(msg);
      if (older) return queueMicrotask(() => emit(older));
      if (msg.method === "initialize") {
        reply({
          protocol_version: "3.2",
          server: { name: "mare", version: "1.0.0" },
          capabilities: { methods: ["session.list", "events.subscribe"], callbacks: { callbacks: true, ui: true, approvals: true } },
          session: { session_id: "s-buf", session_epoch: "ep-buf", name: "Buffered Overflow", cwd: "/repo", loaded: true },
        });
        return;
      }
      if (msg.method === "session.list") {
        reply({ data: [{ session_id: "s-buf", name: "Buffered Overflow", cwd: "/repo", loaded: true }] });
        return;
      }
      if (msg.method === "events.subscribe" && msg.params?.session_id === "s-buf") {
        subscribeCalls += 1;
        const subIndex = subscribeCalls;
        queueMicrotask(() => {
          const seq = subIndex === 1 ? 1 : 3000;
          const baselineId = subIndex === 1 ? "b-stalled" : `b-fresh-${subIndex}`;
          emit({ jsonrpc: "2.0", id: msg.id, result: { mode: "snapshot", session_epoch: "ep-buf", seq } });
          emit({
            jsonrpc: "2.0",
            method: "snapshot",
            params: {
              session_id: "s-buf",
              session_epoch: "ep-buf",
              seq,
              baseline_id: baselineId,
              retained: { state: "idle" },
              parts: ["entries"],
            },
          });
        });
        return;
      }
      if (msg.method === "baseline.read") {
        const baselineId = msg.params?.baseline_id;
        baselineReadCalls.push({ baseline_id: baselineId, cursor: msg.params?.cursor });
        if (baselineId === "b-stalled") {
          releaseStalledPage1 = () =>
            emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                data: [
                  {
                    type: "message",
                    entry_id: "u-stalled",
                    message: { role: "user", content: [{ type: "text", text: "Stale stalled entry" }] },
                  },
                ],
                next_cursor: "page-2",
              },
            });
          return;
        }
        reply({
          data: [
            {
              type: "message",
              entry_id: "u-fresh",
              message: { role: "user", content: [{ type: "text", text: "Fresh recovered entry" }] },
            },
          ],
        });
        return;
      }
      reply({ data: [] });
    };

    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => ws,
    });
    try {
      store.start();
      await Bun.sleep(0);
      ws.open();
      await Bun.sleep(20);

      expect(subscribeCalls).toBe(1);
      expect(releaseStalledPage1).not.toBeNull();
      expect(store.syncState()).toBe("syncing");

      // Emit up to MAX_BUFFERED_HYDRATION_EVENTS: still buffered without resubscribing
      for (let i = 1; i <= maxBuffered; i++) {
        ws.emit({
          jsonrpc: "2.0",
          method: "event",
          params: {
            seq: 1 + i,
            type: "item/completed",
            session_id: "s-buf",
            session_epoch: "ep-buf",
            data: {
              item_id: `buf-${i}`,
              item: {
                type: "user_message",
                entry_id: `e-buf-${i}`,
                message: { role: "user", content: [{ type: "text", text: `Buffered event ${i}` }] },
              },
            },
          },
        });
      }
      expect(subscribeCalls).toBe(1);

      // Exceeding MAX_BUFFERED_HYDRATION_EVENTS (plus extra trailing burst events) discards stalled hydration
      // and triggers a single coalesced recovery resubscribe (not one per trailing event).
      for (let extra = 1; extra <= 25; extra++) {
        ws.emit({
          jsonrpc: "2.0",
          method: "event",
          params: {
            seq: 1 + maxBuffered + extra,
            type: "item/completed",
            session_id: "s-buf",
            session_epoch: "ep-buf",
            data: {
              item_id: `buf-extra-${extra}`,
              item: {
                type: "user_message",
                entry_id: `e-buf-extra-${extra}`,
                message: { role: "user", content: [{ type: "text", text: `Buffered extra ${extra}` }] },
              },
            },
          },
        });
      }

      // Let the coalesced resubscribe + fresh snapshot hydration finish BEFORE stalled page 1 even resolves
      await Bun.sleep(30);
      expect(subscribeCalls).toBe(2);
      expect(store.syncState()).toBe("live");
      expect(store.timeline().some((e) => e.kind === "user" && e.text === "Fresh recovered entry")).toBe(true);
      expect(store.timeline().some((e) => e.kind === "user" && /Buffered/.test(e.text))).toBe(false);

      // Resolving the stale stalled baseline.read must NOT fetch page-2 or overwrite the recovered timeline
      releaseStalledPage1!();
      await Bun.sleep(20);
      expect(baselineReadCalls.filter((c) => c.baseline_id === "b-stalled").length).toBe(1);
      expect(store.syncState()).toBe("live");
      expect(store.timeline().some((e) => e.kind === "user" && e.text === "Stale stalled entry")).toBe(false);
      expect(store.timeline().some((e) => e.kind === "user" && e.text === "Fresh recovered entry")).toBe(true);
    } finally {
      store.stop();
      localStorage.clear();
      sessionStorage.clear();
    }
  });
});

