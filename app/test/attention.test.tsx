import { afterEach, describe, expect, test } from "bun:test";
import { render } from "solid-js/web";
import { App } from "../src/App";
import { SettingsView } from "../src/components/ManagementViews";
import { attentionStrings } from "../src/lib/strings/attention";
import type { WebSocketLike } from "../src/rpc/client";
import {
  enableBrowserNotifications,
  NOTIFY_STORAGE_KEY,
  readNotifyPreference,
} from "../src/state/attention";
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
let focused = true;
let secureContext: boolean | undefined = true;
let cleanupFns: Array<() => void> = [];
const originalNotification = (globalThis as Record<string, unknown>).Notification;
const originalWindowFocus = window.focus;
const originalIsSecureContext = Object.getOwnPropertyDescriptor(window, "isSecureContext");

Object.defineProperty(document, "visibilityState", {
  configurable: true,
  get: () => visibility,
});
Object.defineProperty(document, "hidden", {
  configurable: true,
  get: () => visibility === "hidden",
});
Object.defineProperty(document, "hasFocus", {
  configurable: true,
  value: () => focused,
});
Object.defineProperty(window, "isSecureContext", {
  configurable: true,
  get: () => secureContext,
});

interface FakeNotificationRecord {
  title: string;
  body?: string;
  tag?: string;
  closed: boolean;
  instance: FakeNotification;
}

let firedNotifications: FakeNotificationRecord[] = [];
let permissionResult: NotificationPermission = "granted";
let requestPermissionCalls = 0;

class FakeNotification {
  static permission: NotificationPermission = "granted";
  static async requestPermission(): Promise<NotificationPermission> {
    requestPermissionCalls += 1;
    FakeNotification.permission = permissionResult;
    return permissionResult;
  }

  onclick: ((ev: Event) => unknown) | null = null;
  readonly record: FakeNotificationRecord;

  constructor(title: string, opts?: NotificationOptions) {
    this.record = {
      title,
      body: opts?.body,
      tag: opts?.tag,
      closed: false,
      instance: this,
    };
    firedNotifications.push(this.record);
  }

  close() {
    this.record.closed = true;
  }
}

function installFakeNotification(perm: NotificationPermission = "granted") {
  FakeNotification.permission = perm;
  permissionResult = perm;
  requestPermissionCalls = 0;
  firedNotifications = [];
  (globalThis as Record<string, unknown>).Notification = FakeNotification;
}

function removeFakeNotification() {
  delete (globalThis as Record<string, unknown>).Notification;
}

function setVisibility(next: "visible" | "hidden"): void {
  visibility = next;
  document.dispatchEvent(new Event("visibilitychange"));
}

afterEach(() => {
  for (const fn of cleanupFns.splice(0)) fn();
  document.body.innerHTML = "";
  document.title = "mare";
  visibility = "visible";
  focused = true;
  secureContext = true;
  localStorage.removeItem(NOTIFY_STORAGE_KEY);
  firedNotifications = [];
  requestPermissionCalls = 0;
  window.focus = originalWindowFocus;
  if (originalNotification === undefined) {
    delete (globalThis as Record<string, unknown>).Notification;
  } else {
    (globalThis as Record<string, unknown>).Notification = originalNotification;
  }
  if (originalIsSecureContext) {
    Object.defineProperty(window, "isSecureContext", originalIsSecureContext);
  }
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
    private readonly initialStatus: ReturnType<typeof status> | null = status("idle", "", 1),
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
        return reply(this.initialStatus);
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

describe("opt-in browser notifications", () => {
  test("setting off fires nothing", async () => {
    installFakeNotification("granted");
    setVisibility("hidden");
    const { sockets } = await mountApp([new AttentionWs({ state: "idle" })]);
    const ws = sockets[0]!;

    ws.event(
      "status/changed",
      SNAP_SEQ + 1,
      status("blocked", "waiting: approve shell", 10),
    );
    ws.event("status/changed", SNAP_SEQ + 2, status("working", "running", 11));
    ws.event("turn/started", SNAP_SEQ + 3, { turn_id: "t-1", trigger: "prompt" });
    ws.event("turn/completed", SNAP_SEQ + 4, {
      turn_id: "t-1",
      status: "completed",
    });
    await Bun.sleep(10);
    expect(firedNotifications).toHaveLength(0);
  });

  test("visible and focused tab gets nothing even when enabled", async () => {
    installFakeNotification("granted");
    localStorage.setItem(NOTIFY_STORAGE_KEY, "1");
    setVisibility("visible");
    focused = true;
    const { sockets } = await mountApp([new AttentionWs({ state: "idle" })]);
    const ws = sockets[0]!;

    ws.event(
      "status/changed",
      SNAP_SEQ + 1,
      status("blocked", "waiting: approve shell", 10),
    );
    ws.event("status/changed", SNAP_SEQ + 2, status("working", "running", 11));
    ws.event("turn/started", SNAP_SEQ + 3, { turn_id: "t-1", trigger: "prompt" });
    ws.event("turn/completed", SNAP_SEQ + 4, {
      turn_id: "t-1",
      status: "completed",
    });
    await Bun.sleep(10);
    expect(firedNotifications).toHaveLength(0);
  });

  test("notifies once per blocked stretch, closes on end, and focuses window on click", async () => {
    installFakeNotification("granted");
    localStorage.setItem(NOTIFY_STORAGE_KEY, "1");
    setVisibility("hidden");
    let focusCalls = 0;
    window.focus = () => {
      focusCalls += 1;
    };
    const { sockets } = await mountApp([new AttentionWs({ state: "idle" })]);
    const ws = sockets[0]!;

    ws.event(
      "status/changed",
      SNAP_SEQ + 1,
      status("blocked", "waiting: approve shell", 10),
    );
    ws.event(
      "status/changed",
      SNAP_SEQ + 2,
      status("blocked", "waiting: approve shell", 11),
    );
    await Bun.sleep(10);
    expect(firedNotifications).toHaveLength(1);
    expect(firedNotifications[0]!.tag).toBe(`mare-${SID}-needs`);
    expect(firedNotifications[0]!.body).toBe("waiting: approve shell");

    // Clicking focuses the window and closes the notification.
    firedNotifications[0]!.instance.onclick?.(new Event("click"));
    expect(focusCalls).toBe(1);
    expect(firedNotifications[0]!.closed).toBe(true);

    // Leaving blocked closes the needs notification; a new stretch notifies again.
    ws.event("status/changed", SNAP_SEQ + 3, status("working", "shell", 12));
    ws.event(
      "status/changed",
      SNAP_SEQ + 4,
      status("blocked", "waiting: approve edit", 13),
    );
    await Bun.sleep(10);
    expect(firedNotifications).toHaveLength(2);
    expect(firedNotifications[1]!.tag).toBe(`mare-${SID}-needs`);
    expect(firedNotifications[1]!.body).toBe("waiting: approve edit");
    expect(firedNotifications[1]!.closed).toBe(false);

    ws.event("status/changed", SNAP_SEQ + 5, status("idle", "", 14));
    await Bun.sleep(5);
    expect(firedNotifications[1]!.closed).toBe(true);
  });

  test("a reconnect snapshot with blocked notifies exactly once; repeating it fires none", async () => {
    installFakeNotification("granted");
    localStorage.setItem(NOTIFY_STORAGE_KEY, "1");
    setVisibility("hidden");
    const blocked = status("blocked", "waiting: approve edit", 50);
    const { sockets } = await mountApp([
      new AttentionWs({ state: "idle" }),
      new AttentionWs({
        state: "running",
        events: { "status/changed": blocked },
      }),
    ]);
    expect(firedNotifications).toHaveLength(0);

    sockets[0]!.drop();
    await Bun.sleep(80);
    expect(sockets.length).toBe(2);
    expect(firedNotifications).toHaveLength(1);
    expect(firedNotifications[0]!.tag).toBe(`mare-${SID}-needs`);

    sockets[1]!.event("status/changed", SNAP_SEQ + 1, { ...blocked, seq: 51 });
    await Bun.sleep(10);
    expect(firedNotifications).toHaveLength(1);
  });

  test("the first status after page load sets the title but fires nothing", async () => {
    installFakeNotification("granted");
    localStorage.setItem(NOTIFY_STORAGE_KEY, "1");
    setVisibility("hidden");
    const blocked = status("blocked", "waiting: approve boot", 50);
    await mountApp([
      new AttentionWs(
        { state: "running", events: { "status/changed": blocked } },
        [],
        null,
      ),
    ]);
    expect(document.title).toBe(`waiting: approve boot · ${BASE_TITLE}`);
    expect(firedNotifications).toHaveLength(0);
  });

  test("two completed turns while hidden use the same done tag and leak no error text", async () => {
    installFakeNotification("granted");
    localStorage.setItem(NOTIFY_STORAGE_KEY, "1");
    setVisibility("hidden");
    const { sockets } = await mountApp([new AttentionWs({ state: "idle" })]);
    const ws = sockets[0]!;

    ws.event("turn/started", SNAP_SEQ + 1, { turn_id: "t-1", trigger: "prompt" });
    ws.event("turn/completed", SNAP_SEQ + 2, {
      turn_id: "t-1",
      status: "completed",
    });
    ws.event("turn/started", SNAP_SEQ + 3, { turn_id: "t-2", trigger: "prompt" });
    ws.event("turn/completed", SNAP_SEQ + 4, {
      turn_id: "t-2",
      status: "failed",
      error: "secret command output",
    });
    await Bun.sleep(10);

    expect(firedNotifications).toHaveLength(2);
    expect(firedNotifications[0]!.tag).toBe(`mare-${SID}-done`);
    expect(firedNotifications[1]!.tag).toBe(`mare-${SID}-done`);
    expect(firedNotifications[1]!.body).toBe("Fix tests");
    expect(firedNotifications[1]!.body).not.toContain("secret command output");
    expect(firedNotifications[1]!.title).not.toContain("secret command output");
  });

  test("enabling with permission denied, missing API, or insecure context keeps the setting off and says why", async () => {
    // 1. Permission denied on click from SettingsView
    installFakeNotification("default");
    permissionResult = "denied";
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => new AttentionWs({ state: "idle" }),
    });
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = render(
      () => <SettingsView store={store} onBack={() => {}} />,
      root,
    );
    cleanupFns.push(() => {
      dispose();
      store.stop();
    });

    const toggle = root.querySelector(
      `button[aria-label="${attentionStrings.notifyToggleLabel}"]`,
    ) as HTMLButtonElement;
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    toggle.click();
    await Bun.sleep(10);
    expect(requestPermissionCalls).toBe(1);
    expect(readNotifyPreference()).toBe(false);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(
      root.querySelector('[data-component="notify-unavailable-reason"]')?.textContent,
    ).toBe(attentionStrings.notifyPermissionDenied);

    // 2. Missing Notification API
    removeFakeNotification();
    const missing = await enableBrowserNotifications();
    expect(missing).toEqual({
      enabled: false,
      reason: attentionStrings.notifyUnsupported,
    });
    expect(readNotifyPreference()).toBe(false);

    // 3. Insecure context (plain HTTP)
    installFakeNotification("granted");
    secureContext = false;
    const insecure = await enableBrowserNotifications();
    expect(insecure).toEqual({
      enabled: false,
      reason: attentionStrings.notifyInsecureContext,
    });
    expect(readNotifyPreference()).toBe(false);
  });
});
