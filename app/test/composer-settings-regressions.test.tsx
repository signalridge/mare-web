import { afterEach, describe, expect, test } from "bun:test";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { App } from "../src/App";
import { Composer } from "../src/components/Composer";
import { SettingsView } from "../src/components/ManagementViews";
import type { WebSocketLike } from "../src/rpc/client";
import { loadPersistedComposerDraft } from "../src/state/composerDrafts";
import { createMareStore, type ComposerAttachment } from "../src/state/store";
import { addMockListener, removeMockListener, type MockListenerMap } from "./mock-listeners";

let cleanupFns: Array<() => void> = [];

afterEach(() => {
  for (const fn of cleanupFns.splice(0)) fn();
  document.body.innerHTML = "";
  localStorage.clear();
  sessionStorage.clear();
  window.location.hash = "";
  window.history.replaceState({}, "", "/");
});

function mount(ui: () => any): HTMLDivElement {
  const root = document.createElement("div");
  document.body.appendChild(root);
  cleanupFns.push(render(ui, root));
  return root;
}

class ControlledMockWs implements WebSocketLike {
  readyState = 1;
  sent: Array<{ id?: number | string; method?: string; params?: Record<string, any> }> = [];
  private listeners: MockListenerMap = new Map();

  constructor(
    private handler: (
      msg: { id?: number | string; method?: string; params?: Record<string, any> },
      reply: (result: unknown) => void,
      replyError: (code: number, message: string, data?: unknown) => void,
      ws: ControlledMockWs,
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
    const replyError = (code: number, message: string, data?: unknown) => {
      if (msg.id === undefined) return;
      queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: msg.id, error: { code, message, data } }));
    };
    this.handler(msg, reply, replyError, this);
  }
}

describe("Composer, Editor, Settings & UI takeover regressions", () => {
  test("deleting or archiving active session does not leak draft text/attachments into next session or re-persist deleted draft", async () => {
    const activeSessions = [
      { session_id: "s1", session_epoch: "ep1", name: "Session 1", cwd: "/repo", loaded: true, leaf_entry_id: "e1", created_at_ms: 1, updated_at_ms: 10 },
      { session_id: "s2", session_epoch: "ep2", name: "Session 2", cwd: "/repo", loaded: true, leaf_entry_id: "e2", created_at_ms: 2, updated_at_ms: 9 },
      { session_id: "s3", session_epoch: "ep3", name: "Session 3", cwd: "/repo", loaded: true, leaf_entry_id: "e3", created_at_ms: 3, updated_at_ms: 8 },
    ];
    let liveList = [...activeSessions];
    const archivedList: typeof activeSessions = [];

    let ws!: ControlledMockWs;
    const store = createMareStore({
      url: "ws://localhost/rpc",
      persistTabSession: true,
      socketFactory: () =>
        (ws = new ControlledMockWs((msg, reply) => {
          if (msg.method === "initialize") {
            reply({
              protocol_version: "3.2",
              server: { name: "mare", version: "1.4.0" },
              capabilities: {
                methods: [
                  "session.list",
                  "session.load",
                  "session.close",
                  "session.delete",
                  "session.archive",
                  "session.create",
                  "ui.attach",
                  "events.subscribe",
                  "status.get",
                  "theme.get",
                ],
                callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
              },
              session: liveList[0],
            });
          } else if (msg.method === "session.list") {
            reply({ data: msg.params?.archived ? archivedList : liveList });
          } else if (msg.method === "session.load") {
            const target = liveList.find((s) => s.session_id === msg.params?.session_id) ?? liveList[0];
            reply(target);
          } else if (msg.method === "session.close") {
            reply({ closed: true });
          } else if (msg.method === "session.delete") {
            liveList = liveList.filter((s) => s.session_id !== msg.params?.session_id);
            reply({});
          } else if (msg.method === "session.archive") {
            const idx = liveList.findIndex((s) => s.session_id === msg.params?.session_id);
            if (idx >= 0) {
              const [item] = liveList.splice(idx, 1);
              archivedList.push({ ...item!, loaded: false });
            }
            reply({});
          } else if (msg.method === "ui.attach") {
            reply({
              session_id: msg.params?.session_id,
              session_epoch: "ep",
              responder: true,
              takeover: msg.params?.takeover ?? [],
              snapshot: { widgets: [], statuses: [], overlays: [] },
            });
          } else if (msg.method === "events.subscribe") {
            reply({ mode: "live", session_epoch: "ep", seq: 1 });
          } else if (msg.method === "status.get") {
            reply({ state: "idle", cwd: "/repo", seq: 1 });
          } else if (msg.method === "theme.get") {
            reply({ appearance: "dark", revision: 1, styles: {} });
          } else {
            reply({ data: [] });
          }
        })),
    });

    const root = mount(() => <App store={store} />);
    await Bun.sleep(0);
    ws.open();
    await Bun.sleep(40);

    // Pre-populate a saved draft for s2 so we can verify s1's draft is NOT merged into s2
    store.saveComposerDraft("s2", { text: "s2 own draft", attachments: [], history: [] });

    const textarea = root.querySelector("textarea#composer-input") as HTMLTextAreaElement;
    const fileInput = root.querySelector('input[type="file"]') as HTMLInputElement;
    textarea.value = "secret s1 draft";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    Object.defineProperty(fileInput, "files", {
      value: [new File(["secret-file-1"], "secret-s1.txt", { type: "text/plain" })],
      configurable: true,
    });
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await Bun.sleep(25);
    expect(textarea.value).toBe("secret s1 draft");
    expect(root.textContent).toContain("secret-s1.txt");

    // 1. Delete active session s1 -> transitions s1 -> null -> s2
    await store.deleteSession("s1");
    await Bun.sleep(40);

    expect(store.activeSession()?.session_id).toBe("s2");
    expect(textarea.value).toBe("s2 own draft");
    expect(root.textContent).not.toContain("secret-s1.txt");
    expect(store.getComposerDraft("s1")).toBeNull();
    expect(loadPersistedComposerDraft("s1")).toBeNull();

    // 2. Archive active session s2 -> transitions s2 -> null -> s3
    textarea.value = "s2 archive draft";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    Object.defineProperty(fileInput, "files", {
      value: [new File(["archive-file-2"], "archive-s2.txt", { type: "text/plain" })],
      configurable: true,
    });
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await Bun.sleep(25);
    expect(root.textContent).toContain("archive-s2.txt");

    await store.archiveSession("s2");
    await Bun.sleep(40);

    expect(store.activeSession()?.session_id).toBe("s3");
    expect(textarea.value).toBe("");
    expect(root.textContent).not.toContain("archive-s2.txt");

    // 3. Standalone Composer: retiring bound session (A -> undefined) must not re-persist A's draft
    const savedCalls: Array<{ sid: string; text: string }> = [];
    const [standaloneSid, setStandaloneSid] = createSignal<string | undefined>("sa");
    const saRoot = mount(() => (
      <Composer
        sessionId={standaloneSid()}
        disabled={false}
        canSubmit={Boolean(standaloneSid())}
        busy={false}
        queue={[]}
        commands={[]}
        saveSessionDraft={(sid, draft) => savedCalls.push({ sid, text: draft.text })}
        onSend={async () => {}}
        onCancel={() => {}}
        onDeleteQueued={() => {}}
      />
    ));
    const saTa = saRoot.querySelector("textarea#composer-input") as HTMLTextAreaElement;
    saTa.value = "sa draft";
    saTa.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);
    const savesBeforeRetire = savedCalls.length;
    setStandaloneSid(undefined);
    await Bun.sleep(10);
    expect(savedCalls.length).toBe(savesBeforeRetire);
    expect(saTa.value).toBe("");

    setStandaloneSid("sb");
    await Bun.sleep(10);
    expect(saTa.value).toBe("");

    store.stop();
  });

  test("rejects submit while switching bound sessions (preserving draft) and never overwrites single pre-ready boot slot", async () => {
    // Part A: Switching sessions while sessionLoading=true (sessionId="s1", canSubmit=false)
    const sentA: string[] = [];
    const draftsA = new Map<string, { text: string; attachments: ComposerAttachment[]; history: string[] }>();
    const [sidA, setSidA] = createSignal<string | undefined>("s1");
    const [canSubmitA, setCanSubmitA] = createSignal(true);

    const rootA = mount(() => (
      <Composer
        sessionId={sidA()}
        disabled={false}
        canSubmit={canSubmitA()}
        busy={false}
        queue={[]}
        commands={[]}
        getSessionDraft={(sid) => draftsA.get(sid) ?? null}
        saveSessionDraft={(sid, draft) => draftsA.set(sid, draft)}
        onSend={async (text) => {
          sentA.push(text);
        }}
        onCancel={() => {}}
        onDeleteQueued={() => {}}
      />
    ));

    const taA = rootA.querySelector("textarea#composer-input") as HTMLTextAreaElement;
    const fileInputA = rootA.querySelector('input[type="file"]') as HTMLInputElement;
    taA.value = "unsent prompt for s1";
    taA.dispatchEvent(new Event("input", { bubbles: true }));
    Object.defineProperty(fileInputA, "files", {
      value: [new File(["att-body"], "keep.txt", { type: "text/plain" })],
      configurable: true,
    });
    fileInputA.dispatchEvent(new Event("change", { bubbles: true }));
    await Bun.sleep(25);

    // Begin switchSession("s2"): sessionLoading becomes true while activeSession is still "s1"
    setCanSubmitA(false);
    await Bun.sleep(10);

    const sendBtnA = rootA.querySelector('button[aria-label="Send"]') as HTMLButtonElement;
    expect(sendBtnA.disabled).toBe(true);

    // Pressing Enter must NOT clear the composer, overwrite s1's saved draft, or drop the prompt
    taA.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Bun.sleep(15);
    expect(taA.value).toBe("unsent prompt for s1");
    expect(rootA.textContent).toContain("keep.txt");
    expect(draftsA.get("s1")?.text).toBe("unsent prompt for s1");
    expect(sentA).toEqual([]);

    // Finish switchSession("s2"): s1's draft stays safely saved, nothing sent to s2
    setSidA("s2");
    setCanSubmitA(true);
    await Bun.sleep(20);
    expect(draftsA.get("s1")?.text).toBe("unsent prompt for s1");
    expect(draftsA.get("s1")?.attachments.map((a) => a.name)).toEqual(["keep.txt"]);
    expect(sentA).toEqual([]);

    // Part B: Initial unbound boot (sessionId=undefined, canSubmit=false) allows 1 pre-ready submit without overwrite
    const sentB: string[] = [];
    const [sidB, setSidB] = createSignal<string | undefined>(undefined);
    const [canSubmitB, setCanSubmitB] = createSignal(false);

    const rootB = mount(() => (
      <Composer
        sessionId={sidB()}
        disabled={false}
        canSubmit={canSubmitB()}
        busy={false}
        queue={[]}
        commands={[]}
        onSend={async (text) => {
          sentB.push(text);
        }}
        onCancel={() => {}}
        onDeleteQueued={() => {}}
      />
    ));

    const taB = rootB.querySelector("textarea#composer-input") as HTMLTextAreaElement;
    taB.value = "first boot message";
    taB.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);
    taB.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Bun.sleep(10);
    expect(taB.value).toBe("");

    // Second submit while still loading must be rejected (keeping draft intact and first queued message untouched)
    taB.value = "second boot message";
    taB.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);
    const sendBtnB = rootB.querySelector('button[aria-label="Send"]') as HTMLButtonElement;
    expect(sendBtnB.disabled).toBe(true);
    taB.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Bun.sleep(10);
    expect(taB.value).toBe("second boot message");

    // Once initial session binds and becomes ready, first message dispatches and second remains in composer
    setSidB("s-boot");
    setCanSubmitB(true);
    await Bun.sleep(20);
    expect(sentB).toEqual(["first boot message"]);
    expect(taB.value).toBe("second boot message");
  });

  test("ui.editor_state immediately following ui.set_editor does not clobber keep_draft or prepend local drafts", async () => {
    let ws!: ControlledMockWs;
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () =>
        (ws = new ControlledMockWs((msg, reply) => {
          if (msg.method === "initialize") {
            reply({
              protocol_version: "3.2",
              server: { name: "mare", version: "1.4.0" },
              capabilities: { methods: [], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
              session: { session_id: "s1", session_epoch: "ep1", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 },
            });
          } else if (msg.method === "ui.attach") {
            reply({
              session_id: "s1",
              session_epoch: "ep1",
              responder: true,
              takeover: msg.params?.takeover ?? [],
              snapshot: { widgets: [], statuses: [], overlays: [] },
            });
          } else if (msg.method === "events.subscribe") {
            reply({ mode: "live", session_epoch: "ep1", seq: 1 });
          } else if (msg.method === "status.get") {
            reply({ state: "idle", cwd: "/repo", seq: 1 });
          } else if (msg.method === "theme.get") {
            reply({ appearance: "dark", revision: 1, styles: {} });
          } else {
            reply({ data: [] });
          }
        })),
    });

    const root = mount(() => <App store={store} />);
    await Bun.sleep(0);
    ws.open();
    await Bun.sleep(40);

    const textarea = root.querySelector("textarea#composer-input") as HTMLTextAreaElement;
    textarea.value = "my local draft";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);

    // 1. Core broadcasts ui.set_editor(keep_draft=true) immediately followed by ui.editor_state
    ws.emit({
      jsonrpc: "2.0",
      method: "ui.set_editor",
      params: { session_id: "s1", text: "server template", keep_draft: true, prepend: false },
    });
    ws.emit({
      jsonrpc: "2.0",
      method: "ui.editor_state",
      params: { session_id: "s1", text: "server template", cursor: 15, revision: 1 },
    });
    await Bun.sleep(15);

    expect(textarea.value).toBe("my local draft");
    expect(store.editorState()?.text).toBe("my local draft");
    expect(store.editorState()?.revision).toBe(1);

    // 2. Core broadcasts ui.set_editor(prepend=true) immediately followed by ui.editor_state
    ws.emit({
      jsonrpc: "2.0",
      method: "ui.set_editor",
      params: { session_id: "s1", text: "Context:", keep_draft: false, prepend: true },
    });
    ws.emit({
      jsonrpc: "2.0",
      method: "ui.editor_state",
      params: { session_id: "s1", text: "Context:\n\nserver template", cursor: 25, revision: 2 },
    });
    await Bun.sleep(15);

    expect(textarea.value).toBe("Context:\n\nmy local draft");
    expect(store.editorState()?.text).toBe("Context:\n\nmy local draft");
    expect(store.editorState()?.revision).toBe(2);

    // 2b. Reset server state to empty, type fresh local draft, then prepend from empty Core buffer
    ws.emit({
      jsonrpc: "2.0",
      method: "ui.editor_state",
      params: { session_id: "s1", text: "", cursor: 0, revision: 3 },
    });
    await Bun.sleep(10);
    textarea.value = "fresh local draft";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);
    ws.emit({
      jsonrpc: "2.0",
      method: "ui.set_editor",
      params: { session_id: "s1", text: "Header:", keep_draft: false, prepend: true },
    });
    ws.emit({
      jsonrpc: "2.0",
      method: "ui.editor_state",
      params: { session_id: "s1", text: "Header:", cursor: 7, revision: 4 },
    });
    await Bun.sleep(15);
    expect(textarea.value).toBe("Header:\n\nfresh local draft");
    expect(store.editorState()?.text).toBe("Header:\n\nfresh local draft");
    expect(store.editorState()?.revision).toBe(4);

    // 3. Subsequent unrelated authoritative ui.editor_state still applies cleanly
    ws.emit({
      jsonrpc: "2.0",
      method: "ui.editor_state",
      params: { session_id: "s1", text: "authoritative text", cursor: 18, revision: 5 },
    });
    await Bun.sleep(15);
    expect(textarea.value).toBe("authoritative text");
    expect(store.editorState()?.revision).toBe(5);

    // Zero extra typing RPCs emitted
    expect(ws.sent.some((m) => m.method === "ui.update_editor" || m.method === "ui.send_editor")).toBe(false);

    store.stop();
  });

  test("send failure and disabled rollbacks preserve attachments added while submission is in flight", async () => {
    // Part A: dispatchSend failure rollback preserves attachments added while onSend is in flight
    let rejectSend!: (err: Error) => void;
    const savedDrafts = new Map<string, { text: string; attachments: ComposerAttachment[]; history: string[] }>();

    const rootA = mount(() => (
      <Composer
        sessionId="s1"
        disabled={false}
        canSubmit={true}
        busy={false}
        queue={[]}
        commands={[]}
        saveSessionDraft={(sid, draft) => savedDrafts.set(sid, draft)}
        onSend={() =>
          new Promise<void>((_resolve, reject) => {
            rejectSend = reject;
          })
        }
        onCancel={() => {}}
        onDeleteQueued={() => {}}
      />
    ));

    const taA = rootA.querySelector("textarea#composer-input") as HTMLTextAreaElement;
    const fileInputA = rootA.querySelector('input[type="file"]') as HTMLInputElement;

    Object.defineProperty(fileInputA, "files", {
      value: [new File(["original-content"], "orig.txt", { type: "text/plain" })],
      configurable: true,
    });
    fileInputA.dispatchEvent(new Event("change", { bubbles: true }));
    await Bun.sleep(25);

    taA.value = "failing prompt";
    taA.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(10);

    // Submit -> onSend is now in flight, composer text & attachments cleared
    taA.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Bun.sleep(15);
    expect(taA.value).toBe("");
    expect(rootA.textContent).not.toContain("orig.txt");

    // While onSend is in flight, user adds another attachment
    Object.defineProperty(fileInputA, "files", {
      value: [new File(["inflight-content"], "inflight.txt", { type: "text/plain" })],
      configurable: true,
    });
    fileInputA.dispatchEvent(new Event("change", { bubbles: true }));
    await Bun.sleep(25);
    expect(rootA.textContent).toContain("inflight.txt");

    // Send fails -> rollback must restore failing prompt + orig.txt AND keep inflight.txt
    rejectSend(new Error("RPC send failed"));
    await Bun.sleep(25);
    expect(taA.value).toBe("failing prompt");
    expect(rootA.textContent).toContain("orig.txt");
    expect(rootA.textContent).toContain("inflight.txt");
    expect(savedDrafts.get("s1")?.attachments.map((a) => a.name)).toEqual(["orig.txt", "inflight.txt"]);

    // Part B: disabled rollback of queuedSubmitBeforeReady preserves attachments added while waiting
    const [disabledB, setDisabledB] = createSignal(false);
    const rootB = mount(() => (
      <Composer
        sessionId={undefined}
        disabled={disabledB()}
        canSubmit={false}
        busy={false}
        queue={[]}
        commands={[]}
        onSend={async () => {}}
        onCancel={() => {}}
        onDeleteQueued={() => {}}
      />
    ));

    const taB = rootB.querySelector("textarea#composer-input") as HTMLTextAreaElement;
    const fileInputB = rootB.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(fileInputB, "files", {
      value: [new File(["boot-one"], "boot1.txt", { type: "text/plain" })],
      configurable: true,
    });
    fileInputB.dispatchEvent(new Event("change", { bubbles: true }));
    await Bun.sleep(25);
    taB.value = "queued boot prompt";
    taB.dispatchEvent(new Event("input", { bubbles: true }));
    taB.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Bun.sleep(15);

    // Attach another file before disconnect disables composer
    Object.defineProperty(fileInputB, "files", {
      value: [new File(["boot-two"], "boot2.txt", { type: "text/plain" })],
      configurable: true,
    });
    fileInputB.dispatchEvent(new Event("change", { bubbles: true }));
    await Bun.sleep(25);

    setDisabledB(true);
    await Bun.sleep(20);
    expect(taB.value).toBe("queued boot prompt");
    expect(rootB.textContent).toContain("boot1.txt");
    expect(rootB.textContent).toContain("boot2.txt");
  });

  test("SettingsView keeps unapplied edits across same-session metadata refresh and Command Palette honors unsaved confirmation", async () => {
    let s1UpdatedAt = 100;
    let s1Name = "Alpha";
    let optionsGetCalls = 0;

    let ws!: ControlledMockWs;
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () =>
        (ws = new ControlledMockWs((msg, reply) => {
          if (msg.method === "initialize") {
            reply({
              protocol_version: "3.2",
              server: { name: "mare", version: "1.4.0" },
              capabilities: {
                methods: [
                  "session.list",
                  "session.load",
                  "session.archive",
                  "ui.attach",
                  "events.subscribe",
                  "config.describe",
                  "options.get",
                  "options.set",
                  "webserver.list_panels",
                  "webserver.open_panel",
                  "status.get",
                  "theme.get",
                ],
                callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
              },
              session: {
                session_id: "s1",
                session_epoch: "ep1",
                name: s1Name,
                cwd: "/repo",
                loaded: true,
                leaf_entry_id: "leaf1",
                created_at_ms: 1,
                updated_at_ms: s1UpdatedAt,
              },
            });
          } else if (msg.method === "session.list") {
            reply({
              data: [
                {
                  session_id: "s1",
                  session_epoch: "ep1",
                  name: s1Name,
                  cwd: "/repo",
                  loaded: true,
                  leaf_entry_id: "leaf1",
                  created_at_ms: 1,
                  updated_at_ms: s1UpdatedAt,
                },
                {
                  session_id: "s2",
                  session_epoch: "ep2",
                  name: "Beta Session",
                  cwd: "/repo",
                  loaded: true,
                  leaf_entry_id: "leaf2",
                  created_at_ms: 2,
                  updated_at_ms: 50,
                },
              ],
            });
          } else if (msg.method === "session.load") {
            reply({
              session_id: msg.params?.session_id,
              session_epoch: "ep2",
              name: "Beta Session",
              cwd: "/repo",
              loaded: true,
              leaf_entry_id: "leaf2",
              created_at_ms: 2,
              updated_at_ms: 50,
            });
          } else if (msg.method === "session.archive") {
            reply({});
          } else if (msg.method === "config.describe") {
            reply({
              options: {
                "agent.max_steps": { effective: 12, type: "integer", description: "Max steps" },
              },
              warnings: [],
            });
          } else if (msg.method === "options.get") {
            optionsGetCalls += 1;
            reply(
              msg.params?.describe
                ? { "agent.max_steps": { effective: 12, type: "integer", description: "Max steps" } }
                : { "agent.max_steps": 12 },
            );
          } else if (msg.method === "webserver.list_panels") {
            reply({
              data: [
                {
                  plugin: "demo",
                  panel_id: "board",
                  title: "Project Board",
                  slot: "main",
                  scope: "host",
                  entry_url: "/panels/board.html",
                  ready: true,
                  order: 1,
                },
              ],
            });
          } else if (msg.method === "ui.attach") {
            reply({
              session_id: msg.params?.session_id,
              session_epoch: "ep1",
              responder: true,
              takeover: msg.params?.takeover ?? [],
              snapshot: { widgets: [], statuses: [], overlays: [] },
            });
          } else if (msg.method === "events.subscribe") {
            reply({ mode: "live", session_epoch: "ep1", seq: 1 });
          } else if (msg.method === "status.get") {
            reply({ state: "idle", cwd: "/repo", seq: 1 });
          } else if (msg.method === "theme.get") {
            reply({ appearance: "dark", revision: 1, styles: {} });
          } else {
            reply({ data: [] });
          }
        })),
    });

    window.location.hash = "#/settings";
    const root = mount(() => <App store={store} />);
    await Bun.sleep(0);
    ws.open();
    await Bun.sleep(60);

    const optInput = root.querySelector('input[aria-label="Option agent.max_steps"]') as HTMLInputElement;
    expect(optInput).not.toBeNull();
    optInput.value = "42";
    optInput.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(15);
    expect(optInput.value).toBe("42");

    // Part A: Same-session metadata refresh (updated_at_ms & name change) must NOT clear draftEdits or re-fetch
    const callsBeforeRefresh = optionsGetCalls;
    s1UpdatedAt = 200;
    s1Name = "Alpha Renamed";
    await store.refreshSessions();
    await Bun.sleep(30);

    expect(store.activeSession()?.name).toBe("Alpha Renamed");
    expect(optInput.value).toBe("42");
    expect(optionsGetCalls).toBe(callsBeforeRefresh);

    // Helper to open Command Palette and execute first match for query
    const runPaletteQuery = async (query: string) => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
      await Bun.sleep(15);
      const palInput = document.body.querySelector(
        'input[aria-label="Filter commands, actions, shortcuts, and sessions"]',
      ) as HTMLInputElement;
      expect(palInput).not.toBeNull();
      palInput.value = query;
      palInput.dispatchEvent(new Event("input", { bubbles: true }));
      await Bun.sleep(15);
      const firstItem = document.body.querySelector(".cmd-palette-item") as HTMLButtonElement;
      expect(firstItem).not.toBeNull();
      firstItem.click();
      await Bun.sleep(20);
    };

    const clickKeepEditing = async () => {
      const dlg = document.body.querySelector('[data-component="unsaved-settings-dialog"]') as HTMLElement;
      expect(dlg).not.toBeNull();
      const keepBtn = Array.from(dlg.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Keep editing"),
      ) as HTMLButtonElement;
      expect(keepBtn).not.toBeNull();
      keepBtn.click();
      await Bun.sleep(20);
    };

    // Part B1: Opening slot="main" panel via Command Palette triggers unsaved confirmation
    await runPaletteQuery("Project Board");
    expect(root.querySelector('[data-component="settings-view"]')).not.toBeNull();
    await clickKeepEditing();
    expect(optInput.value).toBe("42");

    // Part B2: Switching session via Command Palette triggers unsaved confirmation
    await runPaletteQuery("Beta Session");
    expect(store.activeSession()?.session_id).toBe("s1");
    expect(root.querySelector('[data-component="settings-view"]')).not.toBeNull();
    await clickKeepEditing();
    expect(optInput.value).toBe("42");

    // Part B3: Archiving current session via Command Palette triggers unsaved confirmation
    const archivesBefore = ws.sent.filter((m) => m.method === "session.archive").length;
    await runPaletteQuery("Archive current session");
    expect(ws.sent.filter((m) => m.method === "session.archive").length).toBe(archivesBefore);
    expect(root.querySelector('[data-component="settings-view"]')).not.toBeNull();
    await clickKeepEditing();
    expect(optInput.value).toBe("42");

    // Confirming "Discard changes" leaves Settings and proceeds with archive
    await runPaletteQuery("Archive current session");
    const discardDlg = document.body.querySelector('[data-component="unsaved-settings-dialog"]') as HTMLElement;
    expect(discardDlg).not.toBeNull();
    const discardBtn = Array.from(discardDlg.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Discard changes"),
    ) as HTMLButtonElement;
    expect(discardBtn).not.toBeNull();
    discardBtn.click();
    await Bun.sleep(30);
    expect(ws.sent.filter((m) => m.method === "session.archive").length).toBe(archivesBefore + 1);
    expect(root.querySelector('[data-component="settings-view"]')).toBeNull();

    store.stop();
  });

  test("SettingsView reads active session plugin options via options.get(describe: true) rather than anchor config.describe", async () => {
    let ws!: ControlledMockWs;
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () =>
        (ws = new ControlledMockWs((msg, reply) => {
          if (msg.method === "initialize") {
            reply({
              protocol_version: "3.2",
              server: { name: "mare", version: "1.4.0" },
              capabilities: {
                methods: ["session.list", "events.subscribe", "config.describe", "options.get", "options.set"],
                callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
              },
              session: { session_id: "s-active", session_epoch: "ep-a", name: "Active", cwd: "/repo-a", loaded: true },
            });
          } else if (msg.method === "config.describe") {
            // Simulates Core reading anchor session B (different value for dotted plugin option)
            reply({
              warnings: ["Host-level config warning"],
              options: {
                "plugins.compact.keep_recent_tokens": {
                  effective: 2000,
                  type: "integer",
                  source: { layer: "default" },
                  description: "Anchor session value",
                },
                model: {
                  effective: "anchor/model",
                  type: "string",
                  description: "Model",
                },
              },
            });
          } else if (msg.method === "options.get") {
            // Simulates real Core: without describe=true, returns top-level `plugins` table (no dotted key!);
            // with describe=true, returns flattened OptionDescriptors for the requested session_id.
            if (msg.params?.describe) {
              reply({
                "plugins.compact.keep_recent_tokens": {
                  effective: 8000,
                  type: "integer",
                  source: { layer: "session" },
                  description: "Active session value",
                },
                model: {
                  effective: "active/model",
                  type: "string",
                  source: { layer: "session" },
                  description: "Model",
                },
              });
            } else {
              reply({
                plugins: { compact: { keep_recent_tokens: 8000 } },
                model: "active/model",
              });
            }
          } else if (msg.method === "events.subscribe") {
            reply({ mode: "live", session_epoch: "ep-a", seq: 1 });
          } else {
            reply({ data: [] });
          }
        })),
    });

    const root = mount(() => <SettingsView store={store} onBack={() => {}} />);
    store.start();
    await Bun.sleep(0);
    ws.open();
    await Bun.sleep(40);

    // Must call options.get with describe: true targeting the active session
    const optCalls = ws.sent.filter((m) => m.method === "options.get");
    expect(optCalls.some((m) => m.params?.session_id === "s-active" && m.params?.describe === true)).toBe(true);

    // Dotted plugin option must display active session's 8000, NOT anchor session's 2000
    const compactInput = root.querySelector(
      'input[aria-label="Option plugins.compact.keep_recent_tokens"]',
    ) as HTMLInputElement;
    expect(compactInput).not.toBeNull();
    expect(compactInput.value).toBe("8000");

    // Host-level warnings from config.describe still render
    expect(root.querySelector('[data-component="settings-warnings"]')?.textContent).toContain(
      "Host-level config warning",
    );

    store.stop();

    // No-session fallback: uses config.describe without calling options.get
    let wsNoSess!: ControlledMockWs;
    const noSessStore = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () =>
        (wsNoSess = new ControlledMockWs((msg, reply, replyError) => {
          if (msg.method === "initialize") {
            reply({
              protocol_version: "3.2",
              server: { name: "mare", version: "1.4.0" },
              capabilities: {
                methods: ["session.list", "config.describe", "options.get"],
                callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
              },
            });
          } else if (msg.method === "session.list") {
            reply({ data: [] });
          } else if (msg.method === "session.create") {
            replyError(-32000, "session creation disabled");
          } else if (msg.method === "config.describe") {
            reply({
              warnings: ["Fallback warning"],
              options: {
                "plugins.compact.keep_recent_tokens": {
                  effective: 2000,
                  type: "integer",
                  description: "Fallback host descriptor",
                },
              },
            });
          } else {
            reply({ data: [] });
          }
        })),
    });
    const noSessRoot = mount(() => <SettingsView store={noSessStore} onBack={() => {}} />);
    noSessStore.start();
    await Bun.sleep(0);
    wsNoSess.open();
    await Bun.sleep(40);
    expect(noSessStore.activeSession()).toBeNull();
    expect(noSessRoot.textContent).toContain("plugins.compact.keep_recent_tokens");
    expect(noSessRoot.textContent).toContain("2000");
    expect(noSessRoot.textContent).toContain("Fallback warning");
    expect(wsNoSess.sent.some((m) => m.method === "options.get")).toBe(false);
    noSessStore.stop();
  });

  test("ui.attach sends takeover: ['working'], handles live ui/component-updated working updates/clears, and drops dead ui.working listener", async () => {
    let ws!: ControlledMockWs;
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () =>
        (ws = new ControlledMockWs((msg, reply) => {
          if (msg.method === "initialize") {
            reply({
              protocol_version: "3.2",
              server: { name: "mare", version: "1.4.0" },
              capabilities: {
                methods: ["session.list", "ui.attach", "events.subscribe"],
                callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
              },
              session: { session_id: "s-work", session_epoch: "ep1", cwd: "/repo", loaded: true },
            });
          } else if (msg.method === "ui.attach") {
            reply({
              session_id: "s-work",
              session_epoch: "ep1",
              responder: true,
              takeover: msg.params?.takeover ?? [],
              snapshot: {
                widgets: [],
                statuses: [],
                overlays: [],
                working: { label: "Initial snapshot work", detail: "step 1", background: false },
              },
            });
          } else if (msg.method === "events.subscribe") {
            reply({ mode: "live", session_epoch: "ep1", seq: 1 });
          } else {
            reply({ data: [] });
          }
        })),
    });

    store.start();
    await Bun.sleep(0);
    ws.open();
    await Bun.sleep(40);

    const attachMsg = ws.sent.find((m) => m.method === "ui.attach");
    expect(attachMsg?.params?.takeover).toEqual(["working"]);
    expect(store.workingLabel()).toBe("Initial snapshot work");
    expect(store.workingDetail()).toBe("step 1");

    // Live working update via ui/component-updated
    ws.emit({
      jsonrpc: "2.0",
      method: "ui/component-updated",
      params: {
        session_id: "s-work",
        component: "working",
        payload: { label: "Compacting conversation", detail: "24 messages", background: false },
      },
    });
    await Bun.sleep(10);
    expect(store.workingLabel()).toBe("Compacting conversation");
    expect(store.workingDetail()).toBe("24 messages");

    // Live working clear via ui/component-updated
    ws.emit({
      jsonrpc: "2.0",
      method: "ui/component-updated",
      params: {
        session_id: "s-work",
        component: "working",
        payload: { label: null, detail: null, background: false },
      },
    });
    await Bun.sleep(10);
    expect(store.workingLabel()).toBeNull();
    expect(store.workingDetail()).toBeNull();

    // Dead ui.working notification must NOT mutate state
    ws.emit({
      jsonrpc: "2.0",
      method: "ui.working",
      params: { session_id: "s-work", label: "Ghost label", detail: "Ghost detail" },
    });
    await Bun.sleep(10);
    expect(store.workingLabel()).toBeNull();
    expect(store.workingDetail()).toBeNull();

    store.stop();
  });

  test("SettingsView preserves option input DOM nodes and focus across metadata refreshes", async () => {
    let ws!: ControlledMockWs;
    let fetches = 0;
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () =>
        (ws = new ControlledMockWs((msg, reply) => {
          if (msg.method === "initialize") {
            reply({
              protocol_version: "3.2",
              server: { name: "mare", version: "1.4.0" },
              capabilities: {
                methods: ["session.list", "events.subscribe", "config.describe", "options.get", "options.set"],
                callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
              },
              session: { session_id: "s-keep", session_epoch: "ep-k", name: "Keep", cwd: "/repo", loaded: true },
            });
          } else if (msg.method === "events.subscribe") {
            reply({ mode: "live", session_epoch: "ep-k", seq: 1 });
          } else if (msg.method === "options.get" || msg.method === "config.describe") {
            fetches += 1;
            reply({
              options: {
                agents: {
                  effective: { max_active: 4 },
                  type: "json",
                  source: { layer: "default" },
                  description: `Refresh ${fetches}`,
                },
              },
              agents: {
                effective: { max_active: 4 },
                type: "json",
                source: { layer: "default" },
                description: `Refresh ${fetches}`,
              },
            });
          } else {
            reply({ data: [] });
          }
        })),
    });

    const root = mount(() => <SettingsView store={store} onBack={() => {}} />);
    store.start();
    await Bun.sleep(0);
    ws.open();
    await Bun.sleep(40);

    const inputBefore = root.querySelector('input[aria-label="Option agents"]') as HTMLInputElement;
    expect(inputBefore).not.toBeNull();
    inputBefore.focus();
    inputBefore.value = "42";
    inputBefore.dispatchEvent(new Event("input", { bubbles: true }));
    expect(document.activeElement).toBe(inputBefore);

    const fetchesBefore = fetches;
    const textBefore = root.textContent;
    // Trigger a non-clearing reload (same as reconnect or Refresh while unsaved dialog is open).
    const refreshBtn = root.querySelector('button[aria-label="Refresh Settings"]') as HTMLButtonElement;
    expect(refreshBtn).not.toBeNull();
    refreshBtn.click();
    await Bun.sleep(40);
    expect(fetches).toBeGreaterThan(fetchesBefore);
    expect(root.textContent).not.toBe(textBefore);

    const inputAfter = root.querySelector('input[aria-label="Option agents"]') as HTMLInputElement;
    expect(inputAfter).toBe(inputBefore);
    expect(inputBefore.isConnected).toBe(true);
    expect(inputAfter.value).toBe("42");
    expect(document.activeElement).toBe(inputBefore);

    store.stop();
  });
});
