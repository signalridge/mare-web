import { describe, expect, test } from "bun:test";
import {
  applyTimelineEvent,
  applyTimelineEventImmutable,
  buildTimelineFromBaseline,
  type TimelineEntry,
} from "../src/state/timeline";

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
import { createMareStore } from "../src/state/store";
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

      await Bun.sleep(60);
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

      // W3: ui.widget, ui.status (non-left), ui.overlay, ui/print, ui/component-updated
      ws.emit({
        jsonrpc: "2.0",
        method: "ui.widget",
        params: { session_id: "s1", widget_id: "plan", slot: "above-editor", order: 2, node: "Plan active" },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "ui.status",
        params: { session_id: "s1", status_id: "btw", align: "right", node: { type: "span", text: "btw:1" } },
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

      expect(store.widgets().length).toBe(1);
      expect(store.widgets()[0]!.widget_id).toBe("plan");
      expect(store.statusSegments().some((s) => s.status_id === "btw")).toBe(true);
      expect(store.overlay()?.title).toBe("Panel");
      expect(store.timeline().some((e) => e.kind === "print")).toBe(true);

      // Update widget via ui/component-updated and clear overlay
      ws.emit({
        jsonrpc: "2.0",
        method: "ui/component-updated",
        params: {
          session_id: "s1",
          component: "widget:plan",
          payload: { session_id: "s1", widget_id: "plan", slot: "above-editor", order: 2, node: "Plan updated" },
        },
      });
      ws.emit({
        jsonrpc: "2.0",
        method: "ui.overlay",
        params: { session_id: "s1", title: "Panel", open: false, node: null },
      });
      await Bun.sleep(10);
      expect(store.widgets()[0]!.node).toBe("Plan updated");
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
      expect(store.timeline()[0]?.kind === "user" ? store.timeline()[0]!.text : "").toBe("restored history");
      expect(store.widgets().some((w) => w.widget_id === "attached-w")).toBe(true);

      // Verify first post-live-subscribe event at seq === subscribeResult.seq (5) is accepted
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

  test("preserves non-ui/card custom journal and session items as generic custom entries (W7)", () => {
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
});

