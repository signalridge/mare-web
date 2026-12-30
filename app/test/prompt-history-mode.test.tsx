import { afterEach, describe, expect, test } from "bun:test";
import { render } from "solid-js/web";
import { Composer } from "../src/components/Composer";
import type { WebSocketLike } from "../src/rpc/client";
import {
  consumeDroppedDraftAttachments,
  loadPersistedComposerDraft,
  savePersistedComposerDraft,
} from "../src/state/composerDrafts";
import { createMareStore, type ComposerAttachment } from "../src/state/store";
import { addMockListener, removeMockListener, type MockListenerMap } from "./mock-listeners";

const DRAFTS_KEY = "mare:web:composer-drafts:v1";
const PREVIEWS_KEY = "mare:web:session-previews:v1";
const SYNC_KEY = "mare:web:session-sync-event";

let cleanupFns: Array<() => void> = [];

afterEach(() => {
  for (const fn of cleanupFns.splice(0)) fn();
  document.body.innerHTML = "";
  localStorage.clear();
  sessionStorage.clear();
});

function mount(ui: () => any): HTMLDivElement {
  const root = document.createElement("div");
  document.body.appendChild(root);
  cleanupFns.push(render(ui, root));
  return root;
}

function allStorageText(): string {
  const parts: string[] = [];
  for (const storage of [localStorage, sessionStorage]) {
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k !== null) parts.push(`${k}=${storage.getItem(k) ?? ""}`);
    }
  }
  return parts.join("\n");
}

class MockWs implements WebSocketLike {
  readyState = 1;
  sent: Array<{ id?: number | string; method?: string; params?: Record<string, any> }> = [];
  private listeners: MockListenerMap = new Map();

  constructor(
    private handler: (
      msg: { id?: number | string; method?: string; params?: Record<string, any> },
      reply: (result: unknown) => void,
    ) => void,
  ) {}

  addEventListener(type: string, fn: (ev: any) => void) {
    addMockListener(this.listeners, type, fn);
  }
  removeEventListener(type: string, fn: (ev: any) => void) {
    removeMockListener(this.listeners, type, fn);
  }
  open() {
    this.listeners.get("open")?.forEach((fn) => fn({}));
  }
  emit(payload: unknown) {
    this.listeners.get("message")?.forEach((fn) => fn({ data: JSON.stringify(payload) }));
  }
  close() {
    this.readyState = 3;
  }
  send(raw: string) {
    const msg = JSON.parse(raw);
    this.sent.push(msg);
    if (!msg.method) return;
    const reply = (result: unknown) => {
      if (msg.id === undefined) return;
      queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, result }));
    };
    this.handler(msg, reply);
  }
}

function createConnectedStore(opts: {
  sessionId?: string;
  onOptionsGet: (reply: (result: Record<string, unknown>) => void, msg: any) => void;
}) {
  const sid = opts.sessionId ?? "s1";
  const session = {
    session_id: sid,
    session_epoch: "ep1",
    cwd: "/repo",
    loaded: true,
    created_at_ms: 1,
    updated_at_ms: 1,
  };
  let ws!: MockWs;
  const store = createMareStore({
    url: "ws://localhost/rpc",
    persistTabSession: true,
    socketFactory: () =>
      (ws = new MockWs((msg, reply) => {
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.3",
            server: { name: "mare", version: "1.4.0" },
            capabilities: {
              methods: [
                "session.list",
                "session.load",
                "ui.attach",
                "events.subscribe",
                "options.get",
                "agent.prompt",
                "status.get",
                "theme.get",
              ],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session,
          });
        } else if (msg.method === "session.list") {
          reply({ data: [session] });
        } else if (msg.method === "session.load") {
          reply(session);
        } else if (msg.method === "ui.attach") {
          reply({
            session_id: sid,
            session_epoch: "ep1",
            responder: true,
            takeover: [],
            snapshot: { widgets: [], statuses: [], overlays: [] },
          });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: "ep1", seq: 1 });
        } else if (msg.method === "options.get") {
          opts.onOptionsGet(reply, msg);
        } else if (msg.method === "agent.prompt") {
          reply({ status: "queued", input_id: `in-${Date.now()}` });
        } else if (msg.method === "status.get") {
          reply({ state: "idle", cwd: "/repo", seq: 1 });
        } else if (msg.method === "theme.get") {
          reply({ appearance: "dark", revision: 1, styles: {} });
        } else {
          reply({ data: [] });
        }
      })),
  });
  return { store, getWs: () => ws };
}

function submitInComposer(root: HTMLElement, value: string): HTMLTextAreaElement {
  const ta = root.querySelector("textarea#composer-input") as HTMLTextAreaElement;
  ta.value = value;
  ta.dispatchEvent(new Event("input", { bubbles: true }));
  ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  return ta;
}

describe("prompt_history storage persistence", () => {
  test("persistHistory: false omits history from stored drafts and deletes history-only entries", () => {
    const att: ComposerAttachment = {
      id: "a1",
      kind: "file",
      name: "notes.txt",
      mime: "text/plain",
      size: 4,
      textContent: "body",
    };

    savePersistedComposerDraft("s-text", { text: "wip", attachments: [att], history: ["secret-1"] }, { persistHistory: false });
    const rawWithText = JSON.parse(localStorage.getItem(DRAFTS_KEY)!);
    expect("history" in rawWithText["s-text"]).toBe(false);
    expect(rawWithText["s-text"].text).toBe("wip");
    expect(loadPersistedComposerDraft("s-text")?.history).toEqual([]);

    savePersistedComposerDraft("s-hist-only", { text: "old", attachments: [], history: ["old-secret"] }, { persistHistory: true });
    expect(JSON.parse(localStorage.getItem(DRAFTS_KEY)!)["s-hist-only"].history).toEqual(["old-secret"]);

    savePersistedComposerDraft("s-hist-only", { text: "", attachments: [], history: ["new-secret"] }, { persistHistory: false });
    expect("s-hist-only" in JSON.parse(localStorage.getItem(DRAFTS_KEY)!)).toBe(false);

    localStorage.setItem(
      DRAFTS_KEY,
      JSON.stringify({
        "s-drop": {
          text: "kept",
          attachments: [],
          history: ["old-drop-history"],
          droppedLargeAttachments: ["huge.bin"],
          updatedAt: 100,
        },
        "s-drop-empty": {
          text: "",
          attachments: [],
          history: ["old-drop-only"],
          droppedQuotaAttachments: ["quota.png"],
          updatedAt: 100,
        },
      }),
    );
    expect(consumeDroppedDraftAttachments("s-drop", { persistHistory: false }).tooLarge).toEqual(["huge.bin"]);
    expect(consumeDroppedDraftAttachments("s-drop-empty", { persistHistory: false }).quota).toEqual(["quota.png"]);
    const afterDrop = JSON.parse(localStorage.getItem(DRAFTS_KEY)!);
    expect("history" in afterDrop["s-drop"]).toBe(false);
    expect("s-drop-empty" in afterDrop).toBe(false);
  });

  test("under prompt_history=memory recall works in memory while nothing submitted reaches browser storage", async () => {
    const origBc = globalThis.BroadcastChannel;
    // Force session-sync localStorage fallback path too.
    (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = undefined;
    try {
      // Seed an untouched session's history from an earlier "save" run.
      savePersistedComposerDraft("s-other", { text: "", attachments: [], history: ["previous-save-entry"] });

      const { store, getWs } = createConnectedStore({
        onOptionsGet: (reply) => reply({ reduce_motion: false, prompt_history: "memory" }),
      });
      const root = mount(() => (
        <Composer
          sessionId={store.activeSession()?.session_id}
          disabled={false}
          canSubmit={Boolean(store.activeSession())}
          busy={false}
          queue={[]}
          commands={[]}
          getSessionDraft={store.getComposerDraft}
          saveSessionDraft={store.saveComposerDraft}
          onSend={(text) => store.sendPrompt(text, "prompt")}
          onCancel={() => {}}
          onDeleteQueued={() => {}}
        />
      ));
      await Bun.sleep(0);
      store.start();
      await Bun.sleep(0);
      getWs().open();
      await Bun.sleep(40);

      expect(getWs().sent.some((m) => m.method === "options.get" && m.params?.keys?.includes("prompt_history"))).toBe(true);

      const secret = "secret-prompt-token-98765";
      const ta = submitInComposer(root, secret);
      await Bun.sleep(30);

      // In-memory recall still works.
      ta.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
      await Bun.sleep(10);
      expect(ta.value).toBe(secret);

      // Nothing submitted reaches localStorage or sessionStorage (drafts, previews, or sync fallback).
      const storageDump = allStorageText();
      expect(storageDump).not.toContain(secret);
      expect(localStorage.getItem(PREVIEWS_KEY)).toBeNull();
      expect(localStorage.getItem(SYNC_KEY)).toBeNull();
      const drafts = JSON.parse(localStorage.getItem(DRAFTS_KEY)!);
      expect("s1" in drafts).toBe(false);
      // Untouched history saved earlier stays readable.
      expect(drafts["s-other"].history).toEqual(["previous-save-entry"]);

      // A fresh store simulating reload does not see the in-memory history.
      const reloaded = createConnectedStore({
        onOptionsGet: (reply) => reply({ reduce_motion: false, prompt_history: "memory" }),
      });
      expect(reloaded.store.getComposerDraft("s1")).toBeNull();
      expect(reloaded.store.getComposerDraft("s-other")?.history).toEqual(["previous-save-entry"]);

      reloaded.store.stop();
      store.stop();
    } finally {
      globalThis.BroadcastChannel = origBc;
    }
  });

  test("missing prompt_history on an older host defaults to save", async () => {
    const { store, getWs } = createConnectedStore({
      onOptionsGet: (reply) => reply({ reduce_motion: false }),
    });
    const root = mount(() => (
      <Composer
        sessionId={store.activeSession()?.session_id}
        disabled={false}
        canSubmit={Boolean(store.activeSession())}
        busy={false}
        queue={[]}
        commands={[]}
        getSessionDraft={store.getComposerDraft}
        saveSessionDraft={store.saveComposerDraft}
        onSend={(text) => store.sendPrompt(text, "prompt")}
        onCancel={() => {}}
        onDeleteQueued={() => {}}
      />
    ));
    await Bun.sleep(0);
    store.start();
    await Bun.sleep(0);
    getWs().open();
    await Bun.sleep(40);

    submitInComposer(root, "legacy-host-prompt");
    await Bun.sleep(30);

    expect(loadPersistedComposerDraft("s1")?.history).toEqual(["legacy-host-prompt"]);
    store.stop();
  });

  test("live option/changed takes effect at once, beats a stale options.get, and switching back resumes saving", async () => {
    let resolveStaleOptionsGet!: (result: Record<string, unknown>) => void;
    let firstOptionsGet = true;
    const { store, getWs } = createConnectedStore({
      onOptionsGet: (reply) => {
        if (firstOptionsGet) {
          firstOptionsGet = false;
          resolveStaleOptionsGet = reply;
        } else {
          reply({ reduce_motion: false, prompt_history: "save" });
        }
      },
    });
    const root = mount(() => (
      <Composer
        sessionId={store.activeSession()?.session_id}
        disabled={false}
        canSubmit={Boolean(store.activeSession())}
        busy={false}
        queue={[]}
        commands={[]}
        getSessionDraft={store.getComposerDraft}
        saveSessionDraft={store.saveComposerDraft}
        onSend={(text) => store.sendPrompt(text, "prompt")}
        onCancel={() => {}}
        onDeleteQueued={() => {}}
      />
    ));
    await Bun.sleep(0);
    store.start();
    await Bun.sleep(0);
    getWs().open();
    await Bun.sleep(30);

    // Save an entry while still in default "save" mode.
    submitInComposer(root, "before-switch-entry");
    await Bun.sleep(20);
    expect(loadPersistedComposerDraft("s1")?.history).toEqual(["before-switch-entry"]);

    // Switch live to "memory" BEFORE the stale options.get("save") returns.
    getWs().emit({
      jsonrpc: "2.0",
      method: "event",
      params: { seq: 10, type: "option/changed", data: { name: "prompt_history", value: "memory" } },
    });
    resolveStaleOptionsGet({ reduce_motion: false, prompt_history: "save" });
    await Bun.sleep(20);

    const secret = "after-live-switch-secret";
    const ta = submitInComposer(root, secret);
    await Bun.sleep(20);

    // Both entries remain recallable in memory.
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    await Bun.sleep(5);
    expect(ta.value).toBe(secret);
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    await Bun.sleep(5);
    expect(ta.value).toBe("before-switch-entry");

    // Stored draft for s1 was cleared/rewritten without history, and secret never hit storage.
    expect(loadPersistedComposerDraft("s1")).toBeNull();
    expect(allStorageText()).not.toContain(secret);

    // Switch back to "save" and confirm persistence resumes.
    getWs().emit({
      jsonrpc: "2.0",
      method: "event",
      params: { seq: 11, type: "option/changed", data: { name: "prompt_history", value: "save" } },
    });
    await Bun.sleep(10);
    submitInComposer(root, "after-switch-back");
    await Bun.sleep(20);
    expect(loadPersistedComposerDraft("s1")?.history[0]).toBe("after-switch-back");

    store.stop();
  });

  test("two tabs both honour option/changed and memory mode skips preview-updated broadcasts", async () => {
    const broadcasts: unknown[] = [];
    const origBc = globalThis.BroadcastChannel;
    class CapturingBc {
      name: string;
      onmessage: ((ev: MessageEvent) => void) | null = null;
      constructor(name: string) {
        this.name = name;
      }
      postMessage(data: unknown) {
        broadcasts.push(data);
      }
      close() {}
    }
    globalThis.BroadcastChannel = CapturingBc as unknown as typeof BroadcastChannel;
    try {
      const tabA = createConnectedStore({
        sessionId: "sA",
        onOptionsGet: (reply) => reply({ reduce_motion: false, prompt_history: "save" }),
      });
      const tabB = createConnectedStore({
        sessionId: "sB",
        onOptionsGet: (reply) => reply({ reduce_motion: false, prompt_history: "save" }),
      });
      const rootA = mount(() => (
        <Composer
          sessionId={tabA.store.activeSession()?.session_id}
          disabled={false}
          canSubmit={Boolean(tabA.store.activeSession())}
          busy={false}
          queue={[]}
          commands={[]}
          getSessionDraft={tabA.store.getComposerDraft}
          saveSessionDraft={tabA.store.saveComposerDraft}
          onSend={(text) => tabA.store.sendPrompt(text, "prompt")}
          onCancel={() => {}}
          onDeleteQueued={() => {}}
        />
      ));
      const rootB = mount(() => (
        <Composer
          sessionId={tabB.store.activeSession()?.session_id}
          disabled={false}
          canSubmit={Boolean(tabB.store.activeSession())}
          busy={false}
          queue={[]}
          commands={[]}
          getSessionDraft={tabB.store.getComposerDraft}
          saveSessionDraft={tabB.store.saveComposerDraft}
          onSend={(text) => tabB.store.sendPrompt(text, "prompt")}
          onCancel={() => {}}
          onDeleteQueued={() => {}}
        />
      ));
      await Bun.sleep(0);
      tabA.store.start();
      tabB.store.start();
      await Bun.sleep(0);
      tabA.getWs().open();
      tabB.getWs().open();
      await Bun.sleep(40);

      for (const ws of [tabA.getWs(), tabB.getWs()]) {
        ws.emit({
          jsonrpc: "2.0",
          method: "event",
          params: { seq: 20, type: "option/changed", data: { name: "prompt_history", value: "memory" } },
        });
      }
      await Bun.sleep(10);

      submitInComposer(rootA, "tab-a-secret");
      submitInComposer(rootB, "tab-b-secret");
      await Bun.sleep(30);

      const dump = allStorageText();
      expect(dump).not.toContain("tab-a-secret");
      expect(dump).not.toContain("tab-b-secret");
      expect(broadcasts.filter((m) => (m as { kind?: string })?.kind === "preview-updated")).toEqual([]);

      tabA.store.stop();
      tabB.store.stop();
    } finally {
      globalThis.BroadcastChannel = origBc;
    }
  });
});
