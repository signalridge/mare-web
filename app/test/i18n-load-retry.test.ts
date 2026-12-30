import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";

const APP_DIR = resolve(import.meta.dir, "..");

const SUBPROCESS_SCRIPT = `
import { mock } from "bun:test";
import { createRoot } from "solid-js";

let failZhCnLoad = true;
let realZhCn = null;
const warns = [];
const unhandled = [];

const origWarn = console.warn;
console.warn = (...args) => { warns.push(args.map(String).join(" ")); };
process.on("unhandledRejection", (reason) => { unhandled.push(String(reason)); });

mock.module(${JSON.stringify(resolve(APP_DIR, "src/i18n/zh-CN.ts"))}, () => {
  if (failZhCnLoad) {
    failZhCnLoad = false;
    throw new Error("Failed to fetch dynamically imported module");
  }
  return { zhCN: realZhCn };
});

const { locale, LOCALE_STORAGE_KEY, resetI18nState, t } = await import("./src/i18n/index.ts");
const { en } = await import("./src/i18n/en.ts");
const { createMareStore } = await import("./src/state/store.ts");

class MockServerWs {
  readyState = 1;
  listeners = new Map();
  constructor(hostLocale) { this.hostLocale = hostLocale; }
  addEventListener(type, fn) {
    const s = this.listeners.get(type) ?? new Set();
    s.add(fn);
    this.listeners.set(type, s);
  }
  removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
  close() { this.readyState = 3; }
  emitOpen() { for (const fn of this.listeners.get("open") ?? []) fn({}); }
  emit(msg) {
    const data = JSON.stringify(msg);
    for (const fn of this.listeners.get("message") ?? []) fn({ data });
  }
  send(raw) {
    const msg = JSON.parse(raw);
    if (!msg.method || msg.id === undefined) return;
    queueMicrotask(() => {
      let result = { data: [] };
      if (msg.method === "initialize") {
        result = {
          protocol_version: "3.3",
          server: { name: "mare", version: "1.3.0" },
          session: { session_id: "s1", session_epoch: "e1", cwd: "/repo", created_at_ms: 1000, updated_at_ms: 1000, loaded: true },
          capabilities: {
            methods: ["session.list", "locale.get", "events.subscribe", "ui.attach", "status.get", "agent.get", "usage.get"],
            callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
          },
        };
      } else if (msg.method === "locale.get") {
        result = { locale: this.hostLocale, preference: this.hostLocale, source: "option" };
      } else if (msg.method === "events.subscribe") {
        result = { mode: "live", session_epoch: "e1", seq: 1 };
      } else if (msg.method === "ui.attach") {
        result = { session_id: "s1", responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } };
      } else if (msg.method === "status.get") {
        result = { state: "idle", message: "", cwd: "/repo", seq: 1 };
      } else if (msg.method === "agent.get") {
        result = { busy: false, queued: 0 };
      } else if (msg.method === "usage.get") {
        result = { context_tokens: 0, totals: { input: 0, output: 0, cost: 0 }, rate_limits: {} };
      } else if (msg.method === "session.list") {
        result = { data: [{ session_id: "s1", cwd: "/repo", created_at_ms: 1000, updated_at_ms: 1000, loaded: true }] };
      }
      this.emit({ jsonrpc: "2.0", id: msg.id, result });
    });
  }
}

const flush = async (rounds = 8) => {
  for (let i = 0; i < rounds; i += 1) await new Promise((r) => setTimeout(r, 0));
};

localStorage.removeItem(LOCALE_STORAGE_KEY);
Object.defineProperty(navigator, "languages", { value: ["en-US", "en"], configurable: true });
Object.defineProperty(navigator, "language", { value: "en-US", configurable: true });
resetI18nState();

let ws;
const ctx = createRoot((d) => {
  const store = createMareStore({
    url: "ws://localhost/rpc",
    socketFactory: () => (ws = new MockServerWs("zh-CN")),
  });
  store.start();
  return { store, dispose: () => { store.stop(); d(); } };
});

try {
  ws.emitOpen();
  await flush();
  const afterFail = {
    unhandled: unhandled.length,
    warnCount: warns.length,
    locale: locale(),
    htmlLang: document.documentElement.lang,
    text: t("approval.allowOnce"),
    enText: en["approval.allowOnce"],
  };

  realZhCn = (await import("./src/i18n/zh-CN.ts?real")).zhCN;
  ctx.store.reconnect();
  await flush();
  ws.emitOpen();
  await flush();
  const afterRetry = {
    unhandled: unhandled.length,
    warnCount: warns.length,
    locale: locale(),
    htmlLang: document.documentElement.lang,
    text: t("approval.allowOnce"),
    zhText: realZhCn["approval.allowOnce"],
  };

  console.warn = origWarn;
  console.log(JSON.stringify({ afterFail, afterRetry }));
} finally {
  ctx.dispose();
}
`;

describe("i18n catalog load failure and retry on reconnect", () => {
  test("catches a failed catalog load without unhandled rejection, keeps <html lang>='en', and retries on next connect", () => {
    const res = Bun.spawnSync(
      [
        process.execPath,
        "--conditions=browser",
        "--preload",
        "./test/solid-jsx.ts",
        "--preload",
        "./test/happydom.ts",
        "-e",
        SUBPROCESS_SCRIPT,
      ],
      { cwd: APP_DIR, stdout: "pipe", stderr: "pipe" },
    );
    const stdout = res.stdout.toString().trim();
    const stderr = res.stderr.toString().trim();
    expect(res.exitCode, `stderr: ${stderr}\nstdout: ${stdout}`).toBe(0);

    const { afterFail, afterRetry } = JSON.parse(stdout.split("\n").pop()!);
    expect(afterFail.unhandled).toBe(0);
    expect(afterFail.warnCount).toBe(1);
    expect(afterFail.locale).toBe("zh-CN");
    expect(afterFail.htmlLang).toBe("en");
    expect(afterFail.text).toBe(afterFail.enText);

    expect(afterRetry.unhandled).toBe(0);
    expect(afterRetry.locale).toBe("zh-CN");
    expect(afterRetry.htmlLang).toBe("zh-CN");
    expect(afterRetry.text).toBe(afterRetry.zhText);
  });
});
