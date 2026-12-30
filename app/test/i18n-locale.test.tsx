import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createRoot } from "solid-js";
import { render } from "solid-js/web";
import { App } from "../src/App";
import {
  loadLocaleCatalog,
  locale,
  localeOverride,
  LOCALE_STORAGE_KEY,
  matchSupportedLocale,
  recordHostLocale,
  resetI18nState,
  resolveNavigatorLocale,
  setLocaleOverride,
  t,
} from "../src/i18n";
import { en } from "../src/i18n/en";
import { ja } from "../src/i18n/ja";
import { zhCN } from "../src/i18n/zh-CN";
import type { WebSocketLike } from "../src/rpc/client";
import { createMareStore } from "../src/state/store";
import { LOCALE_STORAGE_KEY as STORE_LOCALE_STORAGE_KEY } from "../src/state/storeHelpers";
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
    case "session.list":
      return {
        result: {
          data: [
            {
              session_id: "s1",
              cwd: "/repo",
              created_at_ms: 1000,
              updated_at_ms: 1000,
              loaded: true,
              name: "Thread One",
            },
          ],
        },
      };
    case "events.subscribe":
      return { result: { mode: "live", session_epoch: "e1", seq: 1 } };
    default:
      return { result: { data: [] } };
  }
}

function initResult(methods: string[]) {
  return {
    protocol_version: "3.3",
    server: { name: "mare", version: "1.3.0" },
    session: {
      session_id: "s1",
      session_epoch: "e1",
      cwd: "/repo",
      created_at_ms: 1000,
      updated_at_ms: 1000,
      loaded: true,
      name: "Thread One",
    },
    capabilities: {
      methods,
      callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
    },
  };
}

function setNavigatorLanguages(langs: string[]) {
  Object.defineProperty(navigator, "languages", { value: langs, configurable: true });
  Object.defineProperty(navigator, "language", { value: langs[0] ?? "", configurable: true });
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
  }
}

beforeEach(() => {
  localStorage.removeItem(LOCALE_STORAGE_KEY);
  setNavigatorLanguages(["en-US", "en"]);
  resetI18nState();
});

afterEach(() => {
  localStorage.removeItem(LOCALE_STORAGE_KEY);
  setNavigatorLanguages(["en-US", "en"]);
  resetI18nState();
  document.documentElement.lang = "en";
});

describe("i18n locale resolution and override reset", () => {
  test("LOCALE_STORAGE_KEY is re-exported from storeHelpers", () => {
    expect(STORE_LOCALE_STORAGE_KEY).toBe(LOCALE_STORAGE_KEY);
  });

  test("matches full tags, primary subtags, POSIX values, and rejects unsupported locales", () => {
    expect(matchSupportedLocale("en")).toBe("en");
    expect(matchSupportedLocale("en_US.UTF-8")).toBe("en");
    expect(matchSupportedLocale("zh-CN")).toBe("zh-CN");
    expect(matchSupportedLocale("zh_CN.UTF-8")).toBe("zh-CN");
    expect(matchSupportedLocale("zh-Hans")).toBe("zh-CN");
    expect(matchSupportedLocale("ja-JP")).toBe("ja");
    expect(matchSupportedLocale("ja_JP.UTF-8@mod")).toBe("ja");
    expect(matchSupportedLocale("C")).toBeNull();
    expect(matchSupportedLocale("POSIX")).toBeNull();
    expect(matchSupportedLocale("ko-KR")).toBeNull();
    expect(matchSupportedLocale("")).toBeNull();

    expect(resolveNavigatorLocale(["fr-FR", "ja-JP", "en-US"])).toBe("ja");
    expect(resolveNavigatorLocale(["ko-KR", "fr-FR"])).toBe("en");
  });

  test("localStorage override beats host locale and navigator, and <html lang> follows switches", () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, "ja");
    setNavigatorLanguages(["zh-CN"]);
    resetI18nState();

    expect(locale()).toBe("ja");
    expect(document.documentElement.lang).toBe("ja");

    recordHostLocale("en");
    expect(locale()).toBe("ja");
    expect(document.documentElement.lang).toBe("ja");
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("ja");

    setLocaleOverride(null);
    expect(locale()).toBe("en");
    expect(document.documentElement.lang).toBe("en");
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();
  });

  test("first host locale keeps override, replayed identical value keeps it, changed value clears override and storage", () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, "ja");
    setNavigatorLanguages(["en-US"]);
    resetI18nState();

    // First host value seen only records the baseline and keeps the local override.
    recordHostLocale("en");
    expect(localeOverride()).toBe("ja");
    expect(locale()).toBe("ja");
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("ja");

    // Replayed retained locale/changed with the same value does not clear it.
    recordHostLocale("en");
    expect(localeOverride()).toBe("ja");
    expect(locale()).toBe("ja");
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("ja");

    // A later different host value clears the override and LOCALE_STORAGE_KEY.
    recordHostLocale("zh-CN");
    expect(localeOverride()).toBeNull();
    expect(locale()).toBe("zh-CN");
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();
    expect(document.documentElement.lang).toBe("zh-CN");
  });

  test("unsupported host locale falls through to navigator, and switching to unsupported clears override", () => {
    setNavigatorLanguages(["ja-JP", "en-US"]);
    resetI18nState();

    recordHostLocale("ko");
    expect(locale()).toBe("ja");
    expect(document.documentElement.lang).toBe("ja");

    setLocaleOverride("en");
    expect(locale()).toBe("en");
    // Same unsupported value does not clear the override.
    recordHostLocale("ko");
    expect(localeOverride()).toBe("en");
    // Changing to a different unsupported host tag clears the override and falls back to navigator.
    recordHostLocale("fr");
    expect(localeOverride()).toBeNull();
    expect(locale()).toBe("ja");
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();
  });

  test("store reads locale.get over navigator and follows live locale/changed events", async () => {
    setNavigatorLanguages(["zh-CN"]);
    resetI18nState();
    expect(locale()).toBe("zh-CN");

    let ws!: MockServerWs;
    const dispose = createRoot((d) => {
      const store = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => {
          ws = new MockServerWs((msg) => {
            if (msg.method === "initialize") {
              return {
                result: initResult([
                  "session.list",
                  "locale.get",
                  "events.subscribe",
                  "ui.attach",
                  "status.get",
                  "agent.get",
                  "usage.get",
                ]),
              };
            }
            if (msg.method === "locale.get") {
              return { result: { locale: "ja", preference: "ja", source: "option" } };
            }
            return undefined;
          });
          return ws;
        },
      });
      store.start();
      return () => {
        store.stop();
        d();
      };
    });

    try {
      ws.emitOpen();
      await flushMicrotasks();

      expect(ws.sent.some((m) => m.method === "locale.get")).toBe(true);
      const subscribeCall = ws.sent.find(
        (m) => m.method === "events.subscribe" && m.params?.scope === "all",
      );
      expect(subscribeCall?.params?.include).toContain("locale/changed");
      expect(locale()).toBe("ja");
      expect(document.documentElement.lang).toBe("ja");

      // Replaying locale/changed with the same value keeps a newly set override.
      setLocaleOverride("en");
      ws.notify("event", {
        type: "locale/changed",
        scope: "host",
        seq: 10,
        data: { locale: "ja", chain: ["ja"], label: "日本語" },
      });
      await flushMicrotasks();
      expect(localeOverride()).toBe("en");
      expect(locale()).toBe("en");

      // A different host locale clears the override and switches live.
      ws.notify("event", {
        type: "locale/changed",
        scope: "host",
        seq: 11,
        data: { locale: "zh-CN", chain: ["zh-CN"], label: "简体中文" },
      });
      await flushMicrotasks();
      expect(localeOverride()).toBeNull();
      expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();
      expect(locale()).toBe("zh-CN");
      expect(document.documentElement.lang).toBe("zh-CN");
    } finally {
      dispose();
    }
  });

  test("older host without locale.get skips locale.get and locale/changed and falls back to navigator", async () => {
    setNavigatorLanguages(["ja-JP", "en-US"]);
    resetI18nState();

    let ws!: MockServerWs;
    const dispose = createRoot((d) => {
      const store = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => {
          ws = new MockServerWs((msg) => {
            if (msg.method === "initialize") {
              return {
                result: initResult([
                  "session.list",
                  "events.subscribe",
                  "ui.attach",
                  "status.get",
                  "agent.get",
                  "usage.get",
                ]),
              };
            }
            return undefined;
          });
          return ws;
        },
      });
      store.start();
      return () => {
        store.stop();
        d();
      };
    });

    try {
      ws.emitOpen();
      await flushMicrotasks();

      expect(ws.sent.some((m) => m.method === "locale.get")).toBe(false);
      const subscribeCall = ws.sent.find(
        (m) => m.method === "events.subscribe" && m.params?.scope === "all",
      );
      expect(subscribeCall?.params?.include ?? []).not.toContain("locale/changed");
      expect(locale()).toBe("ja");
      expect(document.documentElement.lang).toBe("ja");
    } finally {
      dispose();
    }
  });

  test("loads non-English catalogs on demand, interpolates placeholders, and keeps unknown ones intact", async () => {
    setLocaleOverride("zh-CN");
    await loadLocaleCatalog("zh-CN");
    expect(t("approval.allowOnce")).toBe(zhCN["approval.allowOnce"]);
    expect(t("toast.eventStreamFailed", { error: "boom" })).toBe(
      zhCN["toast.eventStreamFailed"].replace("{error}", "boom"),
    );
    // Missing params stay verbatim.
    expect(t("toast.eventStreamFailed")).toBe(zhCN["toast.eventStreamFailed"]);

    setLocaleOverride("ja");
    await loadLocaleCatalog("ja");
    expect(t("approval.allowOnce")).toBe(ja["approval.allowOnce"]);

    setLocaleOverride("en");
    expect(t("approval.allowOnce")).toBe(en["approval.allowOnce"]);
  });

  test("switching language live updates chrome and web toasts while keeping draft, focus, and open dialog, without translating host notices", async () => {
    await loadLocaleCatalog("ja");
    await loadLocaleCatalog("zh-CN");

    let ws!: MockServerWs;
    let store!: ReturnType<typeof createMareStore>;
    const host = document.createElement("div");
    document.body.appendChild(host);

    const unmount = render(() => {
      store = createMareStore({
        url: "ws://localhost/rpc",
        socketFactory: () => {
          ws = new MockServerWs((msg) => {
            if (msg.method === "initialize") {
              return {
                result: initResult([
                  "session.list",
                  "locale.get",
                  "events.subscribe",
                  "ui.attach",
                  "status.get",
                  "agent.get",
                  "usage.get",
                ]),
              };
            }
            if (msg.method === "locale.get") {
              return { result: { locale: "en", preference: "en", source: "option" } };
            }
            return undefined;
          });
          return ws;
        },
      });
      return <App store={store} />;
    }, host);

    try {
      store.start();
      ws.emitOpen();
      await flushMicrotasks();

      const ta = host.querySelector<HTMLTextAreaElement>("textarea.composer-textarea")!;
      expect(ta).toBeTruthy();
      ta.value = "Draft text preserved";
      ta.dispatchEvent(new Event("input", { bubbles: true }));
      ta.focus();
      expect(document.activeElement).toBe(ta);

      // Push one web-generated localized toast and one raw host notice toast.
      store.archiveSession("missing-non-saved-id");
      ws.notify("event", {
        type: "host/notice",
        scope: "host",
        seq: 20,
        data: { text: "Host prose stays verbatim", level: "info" },
      });
      await flushMicrotasks();

      // Open the model picker dialog before switching locale.
      const statusTriggers = host.querySelectorAll<HTMLButtonElement>(".status-trigger-btn");
      statusTriggers[0]?.click();
      await flushMicrotasks();
      const openDialog = document.querySelector('[role="dialog"]');
      expect(openDialog).toBeTruthy();

      // Switch language via remote locale/changed event.
      ws.notify("event", {
        type: "locale/changed",
        scope: "host",
        seq: 21,
        data: { locale: "ja", chain: ["ja"], label: "日本語" },
      });
      await flushMicrotasks();

      expect(locale()).toBe("ja");
      expect(document.documentElement.lang).toBe("ja");
      // Open dialog remains open and updates its title to the ja catalog.
      const dialogTitle = document.querySelector('[role="dialog"] h2, [role="dialog"] [data-slot="dialog-title"]');
      expect(dialogTitle?.textContent).toBe(ja["status.modelPickerTitle"]);
      // Draft text stays intact and composer placeholder updates to ja.
      expect(ta.value).toBe("Draft text preserved");
      expect(ta.placeholder).toBe(ja["composer.placeholderIdle"]);
      // Host notice text stays verbatim while web-generated toast updates to ja.
      const toastTexts = Array.from(host.querySelectorAll(".toast-text")).map((el) => el.textContent);
      expect(toastTexts).toContain("Host prose stays verbatim");
      expect(toastTexts).toContain(ja["toast.sessionArchived"]);

      // Close dialog and check focus stays usable on composer when switching directly.
      document.querySelector<HTMLButtonElement>(`[aria-label="${ja["status.closeModelPicker"]}"]`)?.click();
      await flushMicrotasks();
      ta.focus();
      setLocaleOverride("zh-CN");
      await flushMicrotasks();
      expect(document.activeElement).toBe(ta);
      expect(ta.value).toBe("Draft text preserved");
      expect(ta.placeholder).toBe(zhCN["composer.placeholderIdle"]);
      expect(document.documentElement.lang).toBe("zh-CN");
    } finally {
      store.stop();
      unmount();
      host.remove();
    }
  });
});
