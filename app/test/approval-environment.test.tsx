import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createRoot } from "solid-js";
import { render } from "solid-js/web";
import { ApprovalCard } from "../src/components/ApprovalCard";
import {
  loadLocaleCatalog,
  LOCALE_STORAGE_KEY,
  resetI18nState,
} from "../src/i18n";
import type { WebSocketLike } from "../src/rpc/client";
import { createMareStore } from "../src/state/store";
import {
  addMockListener,
  removeMockListener,
  type MockListenerMap,
} from "./mock-listeners";

let cleanupFns: Array<() => void> = [];

function mount(ui: () => any): HTMLDivElement {
  const root = document.createElement("div");
  document.body.appendChild(root);
  cleanupFns.push(render(ui, root));
  return root;
}

function setNavigatorLanguages(langs: string[]) {
  Object.defineProperty(navigator, "languages", { value: langs, configurable: true });
  Object.defineProperty(navigator, "language", { value: langs[0] ?? "", configurable: true });
}

beforeEach(() => {
  localStorage.removeItem(LOCALE_STORAGE_KEY);
  setNavigatorLanguages(["en-US", "en"]);
  resetI18nState();
});

afterEach(() => {
  for (const fn of cleanupFns.splice(0)) fn();
  document.body.innerHTML = "";
  localStorage.removeItem(LOCALE_STORAGE_KEY);
  setNavigatorLanguages(["en-US", "en"]);
  resetI18nState();
});

describe("ApprovalCard environment line", () => {
  test("renders emphasized environment line before cwd and command and links it as the card accessible description", () => {
    const root = mount(() => (
      <ApprovalCard
        approval={{
          rpcId: 101,
          params: {
            session_id: "s1",
            kind: "tool",
            tool: "bash",
            environment: "dev-box",
            cwd: "/home/me/proj",
            command: "ls -la",
          },
          resolve: () => {},
        }}
        onAnswer={() => {}}
      />
    ));

    const card = root.querySelector('[data-component="approval-card"]') as HTMLElement;
    const envRow = root.querySelector('[data-component="approval-environment"]') as HTMLElement;
    expect(envRow).not.toBeNull();
    expect(envRow.textContent?.trim()).toBe("Environment: dev-box");

    const strong = envRow.querySelector("strong") as HTMLElement;
    expect(strong).not.toBeNull();
    expect(strong.textContent).toBe("dev-box");
    expect(strong.className).toContain("truncate");
    expect(strong.getAttribute("title")).toBe("dev-box");

    expect(card.getAttribute("aria-describedby")).toBe(envRow.id);

    const cwdEl = Array.from(root.querySelectorAll(".approval-body > div")).find((el) =>
      el.textContent?.includes("cwd:"),
    )!;
    const cmdEl = Array.from(root.querySelectorAll(".approval-body > div")).find((el) =>
      el.textContent?.includes("Command"),
    )!;
    expect(envRow.compareDocumentPosition(cwdEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(envRow.compareDocumentPosition(cmdEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("omits environment row and accessible description when field is absent, null, empty, or whitespace", () => {
    const cases: Array<string | null | undefined> = [undefined, null, "", "   "];
    for (const [idx, environment] of cases.entries()) {
      const root = mount(() => (
        <ApprovalCard
          approval={{
            rpcId: 200 + idx,
            params: {
              session_id: "s1",
              kind: "tool",
              tool: "bash",
              cwd: "/repo",
              command: "pwd",
              ...(environment !== undefined ? { environment } : {}),
            },
            resolve: () => {},
          }}
          onAnswer={() => {}}
        />
      ));
      const card = root.querySelector('[data-component="approval-card"]') as HTMLElement;
      expect(root.querySelector('[data-component="approval-environment"]')).toBeNull();
      expect(card.textContent).not.toContain("Environment:");
      expect(card.textContent?.toLowerCase()).not.toContain("local");
      expect(card.getAttribute("aria-describedby")).toBeNull();
    }
  });

  test("renders config text safely, strips bidi controls, keeps full long name in tooltip, and follows subagent provenance", () => {
    const longName = "staging-eu-west-" + "node-".repeat(20) + "01";
    const unsafeName = "\u202e<img src=x onerror=alert(1)>dev";
    const root = mount(() => (
      <ApprovalCard
        approval={{
          rpcId: 301,
          params: {
            session_id: "s1",
            kind: "tool",
            tool: "read",
            environment: longName,
            cwd: "/work",
            origin: {
              subagent_id: "sub-7",
              label: "reviewer",
            },
          },
          resolve: () => {},
        }}
        onAnswer={() => {}}
      />
    ));
    const prov = root.querySelector('[data-component="approval-provenance"]')!;
    const envRow = root.querySelector('[data-component="approval-environment"]')!;
    expect(prov.compareDocumentPosition(envRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(envRow.querySelector("strong")?.getAttribute("title")).toBe(longName);

    const unsafeRoot = mount(() => (
      <ApprovalCard
        approval={{
          rpcId: 302,
          params: {
            session_id: "s1",
            kind: "tool",
            tool: "bash",
            environment: unsafeName,
            cwd: "/work",
          },
          resolve: () => {},
        }}
        onAnswer={() => {}}
      />
    ));
    const unsafeEnv = unsafeRoot.querySelector('[data-component="approval-environment"]')!;
    expect(unsafeEnv.querySelector("img")).toBeNull();
    const cleaned = "<img src=x onerror=alert(1)>dev";
    expect(unsafeEnv.querySelector("bdi")?.textContent).toBe(cleaned);
    expect(unsafeEnv.querySelector("strong")?.getAttribute("title")).toBe(cleaned);
  });

  test("translates the environment label in Simplified Chinese and Japanese", async () => {
    const checks: Array<{ lang: "zh-CN" | "ja"; label: string }> = [
      { lang: "zh-CN", label: "环境：" },
      { lang: "ja", label: "環境:" },
    ];
    for (const { lang, label } of checks) {
      await loadLocaleCatalog(lang);
      localStorage.setItem(LOCALE_STORAGE_KEY, lang);
      resetI18nState();
      const root = mount(() => (
        <ApprovalCard
          approval={{
            rpcId: 400,
            params: {
              session_id: "s1",
              kind: "tool",
              tool: "bash",
              environment: "dev-box",
              cwd: "/work",
            },
            resolve: () => {},
          }}
          onAnswer={() => {}}
        />
      ));
      const envRow = root.querySelector('[data-component="approval-environment"]')!;
      expect(envRow.textContent?.trim()).toBe(`${label} dev-box`);
    }
  });
});

class ReplayMockWs implements WebSocketLike {
  readyState = 1;
  sent: Array<{ id?: number; method?: string; result?: unknown }> = [];
  private listeners: MockListenerMap = new Map();
  constructor(private readonly onSend: (msg: any, ws: ReplayMockWs) => void) {}
  addEventListener(type: string, fn: (ev: any) => void) {
    addMockListener(this.listeners, type, fn);
  }
  removeEventListener(type: string, fn: (ev: any) => void) {
    removeMockListener(this.listeners, type, fn);
  }
  close() {
    this.readyState = 3;
    this.listeners.get("close")?.forEach((fn) => fn({ code: 1006, reason: "dropped" }));
  }
  emitOpen() {
    this.listeners.get("open")?.forEach((fn) => fn({}));
  }
  emit(msg: unknown) {
    this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
  }
  send(raw: string) {
    const msg = JSON.parse(raw);
    this.sent.push(msg);
    queueMicrotask(() => this.onSend(msg, this));
  }
}

describe("approval environment across reconnect replay", () => {
  test("preserves environment when mare replays a pending approval.request after reconnect", async () => {
    const sockets: ReplayMockWs[] = [];
    const reply = (ws: ReplayMockWs, id: number | undefined, result: unknown) => {
      if (id !== undefined) ws.emit({ jsonrpc: "2.0", id, result });
    };

    const handleSend = (msg: any, ws: ReplayMockWs) => {
      if (!msg.method) return;
      switch (msg.method) {
        case "initialize":
          reply(ws, msg.id, {
            protocol_version: "3.3",
            server: { name: "mare", version: "1.3.0" },
            session: {
              session_id: "s1",
              session_epoch: "e1",
              cwd: "/repo",
              created_at_ms: 1,
              updated_at_ms: 1,
              loaded: true,
              name: "Remote Session",
            },
            capabilities: {
              methods: [
                "session.list",
                "session.list_items",
                "ui.attach",
                "events.subscribe",
                "status.get",
                "agent.get",
                "usage.get",
              ],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
          });
          break;
        case "session.list":
          reply(ws, msg.id, {
            data: [{ session_id: "s1", cwd: "/repo", created_at_ms: 1, updated_at_ms: 1, loaded: true }],
          });
          break;
        case "session.list_items":
          reply(ws, msg.id, { data: [], next_cursor: null });
          break;
        case "ui.attach":
          reply(ws, msg.id, {
            session_id: "s1",
            responder: true,
            takeover: [],
            snapshot: { widgets: [], statuses: [], overlays: [] },
          });
          break;
        case "events.subscribe":
          reply(ws, msg.id, { mode: "live", session_epoch: "e1", seq: 1 });
          break;
        case "status.get":
          reply(ws, msg.id, { state: "blocked", message: "waiting: approve bash", cwd: "/repo", seq: 1 });
          break;
        case "agent.get":
          reply(ws, msg.id, { busy: true, queued: 0 });
          break;
        case "usage.get":
          reply(ws, msg.id, { context_tokens: 0, totals: { input: 0, output: 0, cost: 0 }, rate_limits: {} });
          break;
        default:
          reply(ws, msg.id, { data: [] });
      }
    };

    const dispose = createRoot(async (cleanup) => {
      const store = createMareStore({
        url: "ws://mock/rpc",
        socketFactory: () => {
          const ws = new ReplayMockWs(handleSend);
          sockets.push(ws);
          queueMicrotask(() => ws.emitOpen());
          return ws;
        },
        probeAuth: async () => true,
        reconnect: { backoffBaseMs: 20, backoffFactor: 1, backoffMaxMs: 20, stableResetMs: 5_000 },
      });
      store.start();
      await Bun.sleep(40);
      expect(sockets.length).toBe(1);

      const pendingParams = {
        session_id: "s1",
        kind: "tool" as const,
        tool: "bash",
        environment: "dev-box",
        cwd: "/home/me/proj",
        command: "cargo test",
      };
      sockets[0]!.emit({
        jsonrpc: "2.0",
        id: 801,
        method: "approval.request",
        params: pendingParams,
      });
      await Bun.sleep(15);
      expect(store.pendingApprovals().map((a) => a.params.environment)).toEqual(["dev-box"]);

      // Drop transport and let store reconnect; mare replays the pending approval.request.
      sockets[0]!.close();
      await Bun.sleep(80);
      expect(sockets.length).toBeGreaterThanOrEqual(2);
      expect(store.pendingApprovals()).toEqual([]);

      const reconnected = sockets[sockets.length - 1]!;
      reconnected.emit({
        jsonrpc: "2.0",
        id: 802,
        method: "approval.request",
        params: pendingParams,
      });
      await Bun.sleep(15);

      expect(store.pendingApprovals().length).toBe(1);
      expect(store.pendingApprovals()[0]!.params.environment).toBe("dev-box");
      const root = mount(() => (
        <ApprovalCard
          approval={store.pendingApprovals()[0]!}
          onAnswer={(d, a, r) => store.answerApproval(store.pendingApprovals()[0]!.rpcId, d, a, r)}
        />
      ));
      expect(root.querySelector('[data-component="approval-environment"]')?.textContent?.trim()).toBe(
        "Environment: dev-box",
      );

      store.stop();
      cleanup();
    });
    await dispose;
  });
});
