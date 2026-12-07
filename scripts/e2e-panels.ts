import { existsSync, readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { chromium } from "playwright";
import { buildCiFixturePanelHtml } from "../packages/panel-sdk/fixtures/ci-panel/build";
import { scaleTimeout } from "./mare-harness";

const REPO_ROOT = resolve(import.meta.dir, "..");
const DIST_DIR = join(REPO_ROOT, "plugins/web-ui/dist");
const DIST_INDEX = join(DIST_DIR, "index.html");

if (!existsSync(DIST_INDEX)) {
  throw new Error(`Missing built UI at ${DIST_INDEX}; run 'bun run build' first.`);
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

const MIME_MAP: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
};

const DIGEST_1 = `sha256:${"1".repeat(64)}`;
const DIGEST_2 = `sha256:${"2".repeat(64)}`;
const COMMIT_A = "1111111111111111111111111111111111111111";
const SOURCE_COMMIT = "abcdef0123456789abcdef0123456789abcdef01";

const fixtureHtml = await buildCiFixturePanelHtml();

interface ServerState {
  revision: number;
  assetEpoch: string;
  distDigest: string;
  ready: boolean;
  unavailableReason?: string;
  cancelledIds: Array<string | number>;
  calledRpcs: Array<{ method: string; params: unknown }>;
}

const state: ServerState = {
  revision: 1,
  assetEpoch: "s1-ep-1",
  distDigest: DIGEST_1,
  ready: true,
  cancelledIds: [],
  calledRpcs: [],
};

let activeWs: { send(data: string): void } | null = null;

function currentSessionPanels(sessionId: string) {
  const epoch = state.assetEpoch.replace(/^s\d+-/, `${sessionId}-`);
  return [
    {
      plugin: "ci-fixture-panel",
      panel_id: "overview",
      title: "CI Fixture Panel",
      icon: "chart",
      slot: "main",
      entry_url: state.ready ? "/panels/ci-fixture.html" : undefined,
      scope: "session",
      requires_services: [{ service: "usage", methods: ["get"] }],
      order: 10,
      asset_epoch: epoch,
      dist_digest: state.distDigest,
      provenance: {
        status: "release_verified",
        release_tag: "v0.1.0",
        source_commit: SOURCE_COMMIT,
        commit: COMMIT_A,
        locked_commit: COMMIT_A,
        dirty: false,
        local: false,
      },
      ready: state.ready,
      ...(state.ready ? {} : { unavailable_reason: state.unavailableReason }),
    },
    {
      plugin: "gated-plugin",
      panel_id: "admin",
      title: "Admin Controls",
      icon: "shield",
      slot: "inspector",
      scope: "session",
      requires_remote_admin: true,
      order: 30,
      asset_epoch: "gated-ep-1",
      dist_digest: state.distDigest,
      ready: false,
      unavailable_reason: "requires remote_admin privilege",
    },
  ];
}

function currentHostPanels() {
  return [
    {
      plugin: "host-fixture",
      panel_id: "diag",
      title: "Host Diagnostics",
      icon: "activity",
      slot: "inspector",
      entry_url: "/panels/ci-fixture.html",
      scope: "host",
      requires_services: [{ service: "webserver", methods: ["get"] }],
      order: 20,
      asset_epoch: "host-ep-1",
      dist_digest: DIGEST_1,
      provenance: {
        status: "commit_pin",
        commit: COMMIT_A,
        locked_commit: COMMIT_A,
        dirty: false,
        local: false,
      },
      ready: true,
    },
  ];
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req, srv) {
    const url = new URL(req.url);
    if (url.pathname === "/rpc") {
      if (srv.upgrade(req)) return undefined;
      return new Response("Upgrade failed", { status: 400 });
    }
    if (url.pathname === "/panels/ci-fixture.html") {
      return new Response(fixtureHtml, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "content-security-policy": "sandbox allow-scripts;",
        },
      });
    }
    if (url.pathname === "/ui" || url.pathname === "/ui/") {
      return new Response(readFileSync(DIST_INDEX), {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        },
      });
    }
    if (url.pathname.startsWith("/ui/")) {
      const rel = url.pathname.slice("/ui/".length);
      const abs = resolve(DIST_DIR, rel);
      if (abs.startsWith(DIST_DIR) && existsSync(abs)) {
        const ext = extname(abs);
        return new Response(readFileSync(abs), {
          headers: {
            "content-type": MIME_MAP[ext] ?? "application/octet-stream",
            "x-content-type-options": "nosniff",
          },
        });
      }
      return new Response(readFileSync(DIST_INDEX), {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        },
      });
    }
    return new Response("Not found", { status: 404 });
  },
  websocket: {
    open(ws) {
      activeWs = ws;
    },
    close() {
      activeWs = null;
    },
    message(ws, raw) {
      const msg = JSON.parse(String(raw)) as {
        id?: string | number;
        method?: string;
        params?: Record<string, any>;
      };

      if (!msg.method) return;
      if (msg.id === undefined || msg.id === null) {
        if (msg.method === "$/cancel_request") {
          const cid = msg.params?.id;
          if (cid !== undefined) state.cancelledIds.push(cid);
        }
        return;
      }

      const reply = (result: unknown) => {
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
      };

      switch (msg.method) {
        case "initialize":
          reply({
            protocol_version: "3.2",
            server: { name: "mare", version: "1.1.0" },
            capabilities: {
              methods: [
                "services.list",
                "session.list",
                "session.load",
                "ui.attach",
                "events.subscribe",
                "theme.get",
                "webserver.list_panels",
                "webserver.list_assets",
                "usage.get",
                "webserver.get",
              ],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: {
              session_id: "s1",
              session_epoch: "ep1",
              name: "Session One",
              cwd: "/workspace/demo",
              loaded: true,
              created_at_ms: 1000,
              updated_at_ms: 2000,
            },
          });
          break;
        case "session.list":
          reply({
            data: [
              {
                session_id: "s1",
                session_epoch: "ep1",
                name: "Session One",
                cwd: "/workspace/demo",
                loaded: true,
                created_at_ms: 1000,
                updated_at_ms: 2000,
              },
              {
                session_id: "s2",
                session_epoch: "ep2",
                name: "Session Two",
                cwd: "/workspace/demo",
                loaded: false,
                created_at_ms: 1000,
                updated_at_ms: 3000,
              },
            ],
            next_cursor: null,
          });
          break;
        case "session.load": {
          const sid = String(msg.params?.session_id ?? "s1");
          reply({
            session_id: sid,
            session_epoch: sid === "s2" ? "ep2" : "ep1",
            name: sid === "s2" ? "Session Two" : "Session One",
            cwd: "/workspace/demo",
            loaded: true,
            created_at_ms: 1000,
            updated_at_ms: 3000,
          });
          break;
        }
        case "ui.attach": {
          const sid = String(msg.params?.session_id ?? "s1");
          reply({
            session_id: sid,
            session_epoch: sid === "s2" ? "ep2" : "ep1",
            responder: true,
            takeover: [],
            snapshot: { widgets: [], statuses: [], overlays: [] },
          });
          break;
        }
        case "events.subscribe":
          reply({
            mode: "live",
            session_epoch: msg.params?.session_id === "s2" ? "ep2" : "ep1",
            seq: 1,
          });
          break;
        case "session.list_items":
          reply({ data: [] });
          break;
        case "theme.get":
          reply({
            active: "mare-dark",
            appearance: "dark",
            revision: 1,
            styles: {
              MarePanel: { bg: "#141824" },
              MareText: { fg: "#e2e8f0" },
              MareAccent: { fg: "#7aa2f7" },
              MareBorder: { fg: "#2a3347" },
            },
          });
          break;
        case "webserver.list_assets":
          reply({
            data: [
              {
                prefix: "/panels",
                plugin: "ci-fixture-panel",
                asset_epoch: state.assetEpoch,
                provenance_status: "release_verified",
                release_tag: "v0.1.0",
                source_commit: SOURCE_COMMIT,
                commit: COMMIT_A,
                locked_commit: COMMIT_A,
                dist_digest: state.distDigest,
                dirty: false,
                local: false,
              },
              {
                prefix: "/panels",
                plugin: "host-fixture",
                asset_epoch: "host-ep-1",
                provenance_status: "commit_pin",
                commit: COMMIT_A,
                locked_commit: COMMIT_A,
                dist_digest: DIGEST_1,
                dirty: false,
                local: false,
              },
            ],
          });
          break;
        case "webserver.list_panels": {
          // Enforce strict webserver.list_panels contract: { session_id?: string }, NO `target` field
          assert(msg.params?.target === undefined, `webserver.list_panels must not send target: ${JSON.stringify(msg.params)}`);
          const sid = typeof msg.params?.session_id === "string" ? msg.params.session_id : undefined;
          if (!sid) {
            reply({ data: currentHostPanels() });
          } else {
            reply({ data: [...currentHostPanels(), ...currentSessionPanels(sid)] });
          }
          break;
        }
        case "services.list":
          reply({
            data: [
              {
                name: "usage",
                methods: {
                  get: {
                    scope: "session",
                    parameters: {
                      type: "object",
                      properties: { session_id: { type: "string" }, expected_epoch: { type: "string" } },
                    },
                  },
                },
              },
              {
                name: "webserver",
                methods: {
                  get: { scope: "host", parameters: { type: "object", properties: {} } },
                },
              },
            ],
          });
          break;
        case "usage.get": {
          state.calledRpcs.push({ method: "usage.get", params: msg.params });
          if (msg.params?.slow) {
            // Leave pending until client sends $/cancel_request
            return;
          }
          reply({
            ok: true,
            method: "usage.get",
            session_id: msg.params?.session_id ?? null,
            context_tokens: 4200,
          });
          break;
        }
        case "webserver.get": {
          // Host-scoped methods must never receive unsolicited expected_epoch
          assert(
            msg.params?.expected_epoch === undefined,
            `Host-scoped webserver.get must not receive expected_epoch: ${JSON.stringify(msg.params)}`,
          );
          state.calledRpcs.push({ method: "webserver.get", params: msg.params });
          reply({ ok: true, method: "webserver.get" });
          break;
        }
        default:
          reply({});
      }
    },
  },
});

const baseUrl = `http://127.0.0.1:${server.port}`;
const browser = await chromium.launch({ headless: true });

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  const page = await context.newPage();
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  console.log("[e2e:panels] 1. Opening workbench shell and verifying panels/provenance UI...");
  await page.goto(`${baseUrl}/ui/`);
  await page.waitForSelector('[data-component="mare-app"]');
  await page.waitForFunction(() => document.body.innerText.includes("Connected"), null, { timeout: scaleTimeout(10_000) });

  await page.locator('button[aria-label="Toggle workbench inspector"]').click();
  await page.locator("#inspector-tab-runtime").click();
  await page.waitForSelector('[data-panel-entry="ci-fixture-panel:overview"]', { timeout: scaleTimeout(8_000) });
  await page.waitForSelector('[data-panel-entry="gated-plugin:admin"]', { timeout: scaleTimeout(8_000) });

  const gatedEntry = page.locator('[data-panel-entry="gated-plugin:admin"]');
  assert(
    (await gatedEntry.innerText()).includes("remote_admin_required"),
    "Expected unavailable panel to display remote_admin_required",
  );
  assert(
    (await gatedEntry.locator('[data-action="open-panel-entry"]').count()) === 0,
    "Unavailable panel must not expose Open button",
  );
  assert((await page.locator("iframe").count()) === 0, "Expected zero iframes before launching a panel");

  const readyEntry = page.locator('[data-panel-entry="ci-fixture-panel:overview"]');
  assert(
    (await readyEntry.locator('[data-provenance-status="release_verified"]').innerText()).includes("v0.1.0"),
    "Expected release_verified provenance badge v0.1.0",
  );

  console.log("[e2e:panels] 2. Mounting sandboxed iframe panel and verifying opaque origin + nonce cleanup...");
  await readyEntry.locator('[data-action="open-panel-entry"]').click();
  const mainSlot = page.locator('[data-panel-slot="main"]');
  await mainSlot.waitFor({ state: "visible", timeout: scaleTimeout(8_000) });

  const iframeEl = mainSlot.locator("iframe");
  await iframeEl.waitFor({ state: "visible", timeout: scaleTimeout(8_000) });
  assert((await iframeEl.getAttribute("sandbox")) === "allow-scripts", "Expected sandbox='allow-scripts'");
  assert((await iframeEl.getAttribute("referrerpolicy")) === "no-referrer", "Expected referrerpolicy='no-referrer'");

  const frame = mainSlot.frameLocator("iframe");
  await frame.locator('[data-panel-mounted="true"]').waitFor({ state: "visible", timeout: scaleTimeout(10_000) });

  const iframeHandle = await iframeEl.elementHandle();
  const contentFrame = await iframeHandle!.contentFrame();
  assert(contentFrame !== null, "Expected Playwright contentFrame");
  const childChecks = await contentFrame.evaluate(() => {
    let parentBlocked = false;
    try {
      void window.parent.document;
    } catch {
      parentBlocked = true;
    }
    return {
      origin: window.origin,
      hash: window.location.hash,
      parentBlocked,
      sessionId: document.getElementById("panel-root")?.dataset.sessionId,
      sessionEpoch: document.getElementById("panel-root")?.dataset.sessionEpoch,
      mountGen: document.getElementById("panel-root")?.dataset.mountGeneration,
    };
  });
  assert(childChecks.origin === "null", `Expected opaque 'null' origin inside sandbox, got ${childChecks.origin}`);
  assert(childChecks.hash === "", `Expected fragment nonce to be cleared, got '${childChecks.hash}'`);
  assert(childChecks.parentBlocked, "Expected parent DOM access to be blocked by sandbox");
  assert(childChecks.sessionId === "s1" && childChecks.sessionEpoch === "ep1", "Expected S1 binding inside iframe");
  assert(childChecks.mountGen === "s1-ep-1", `Expected mountGen s1-ep-1, got ${childChecks.mountGen}`);

  console.log("[e2e:panels] 3. Testing ctx.call and AbortSignal ($/cancel_request) over MessageChannel...");
  await frame.getByTestId("panel-call-btn").click();
  await page.waitForFunction(
    () => {
      const f = document.querySelector<HTMLIFrameElement>('[data-panel-slot="main"] iframe');
      return Boolean(f);
    },
    null,
    { timeout: scaleTimeout(5_000) },
  );
  await frame.locator('[data-testid="panel-rpc-output"]').waitFor({ state: "visible" });
  await contentFrame.waitForFunction(
    () => (document.querySelector('[data-testid="panel-rpc-output"]')?.textContent ?? "").includes("4200"),
    null,
    { timeout: scaleTimeout(8_000) },
  );

  await frame.getByTestId("panel-cancel-btn").click();
  await contentFrame.waitForFunction(
    () => (document.querySelector('[data-testid="panel-rpc-output"]')?.textContent ?? "").includes("error:aborted:"),
    null,
    { timeout: scaleTimeout(8_000) },
  );
  assert(state.cancelledIds.length >= 1, "Expected $/cancel_request on WebSocket server after AbortSignal");

  console.log("[e2e:panels] 4. Testing live ThemeSnapshot push and releaseFocus...");
  activeWs!.send(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "event",
      params: {
        type: "theme/changed",
        seq: 2,
        data: {
          active: "mare-light",
          appearance: "light",
          revision: 2,
          styles: {
            MarePanel: { bg: "#f8fafc" },
            MareText: { fg: "#0f172a" },
            MareAccent: { fg: "#1d4ed8" },
          },
        },
      },
    }),
  );
  await contentFrame.waitForFunction(
    () => document.querySelector('[data-testid="panel-theme-badge"]')?.textContent?.includes("theme=light rev=2"),
    null,
    { timeout: scaleTimeout(8_000) },
  );

  // Focus button inside iframe, click releaseFocus -> persistent launcher button must receive focus
  await frame.getByTestId("panel-release-focus-btn").focus();
  await frame.getByTestId("panel-release-focus-btn").click();
  await page.waitForFunction(
    () =>
      document.activeElement?.tagName !== "IFRAME" &&
      document.activeElement?.closest("[data-panel-entry]")?.getAttribute("data-panel-entry") ===
        "ci-fixture-panel:overview" &&
      document.activeElement?.getAttribute("data-action") === "close-panel-entry",
    null,
    { timeout: scaleTimeout(5_000) },
  );

  console.log("[e2e:panels] 5. Testing unrelated panels-changed preserves iframe, then asset_epoch bump -> DISPOSE -> remount...");
  await contentFrame.evaluate(() => {
    (window as any).__stayMounted = "yes";
  });
  state.revision = 2;
  activeWs!.send(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "webserver/panels-changed",
      params: { revision: 2, session_id: "s1", reason: "unrelated_refresh", asset_epoch: "s1-ep-1" },
    }),
  );
  await Bun.sleep(150);
  const stayedMounted = await contentFrame.evaluate(() => (window as any).__stayMounted === "yes");
  assert(stayedMounted, "Unrelated webserver/panels-changed must NOT DISPOSE/remount active main panel");

  state.revision = 3;
  state.assetEpoch = "s1-ep-2";
  state.distDigest = DIGEST_2;
  activeWs!.send(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "webserver/panels-changed",
      params: { revision: 3, session_id: "s1", reason: "rebuild", asset_epoch: "s1-ep-2" },
    }),
  );
  await page.waitForFunction(
    () =>
      document.querySelector('[data-panel-slot="main"] [data-component="panel-host"]')?.getAttribute("data-mount-generation") ===
      "s1-ep-2",
    null,
    { timeout: scaleTimeout(8_000) },
  );
  const waitForActiveSlotIframe = async (slot: ReturnType<typeof page.locator>) => {
    const activeFrame = slot.locator('iframe:not([aria-hidden="true"])');
    await activeFrame.waitFor({ state: "visible", timeout: scaleTimeout(8_000) });
    await page.waitForFunction(
      (sel) => document.querySelectorAll(`${sel} iframe`).length === 1,
      '[data-panel-slot="main"]',
      { timeout: scaleTimeout(8_000) },
    );
    const handle = await activeFrame.elementHandle();
    return (await handle?.contentFrame()) ?? null;
  };

  const contentFrame2 = await waitForActiveSlotIframe(mainSlot);
  await contentFrame2!.waitForFunction(
    () => document.getElementById("panel-root")?.dataset.mountGeneration === "s1-ep-2",
    null,
    { timeout: scaleTimeout(8_000) },
  );

  console.log("[e2e:panels] 6. Testing session switch S1 -> S2 full unmount -> DISPOSE -> remount...");
  await page.locator(".session-item:not(.active) button.session-item-select").first().click();
  await page.waitForFunction(
    () =>
      document.querySelector('[data-panel-slot="main"] [data-component="panel-host"]')?.getAttribute("data-panel-state") ===
      "ready",
    null,
    { timeout: scaleTimeout(8_000) },
  );
  const contentFrame3 = await waitForActiveSlotIframe(mainSlot);
  await contentFrame3!.waitForFunction(
    () =>
      document.getElementById("panel-root")?.dataset.sessionId === "s2" &&
      document.getElementById("panel-root")?.dataset.sessionEpoch === "ep2",
    null,
    { timeout: scaleTimeout(8_000) },
  );

  console.log("[e2e:panels] 7. Testing ready: true -> false transition -> immediate unmount & fallback...");
  state.revision = 4;
  state.ready = false;
  state.unavailableReason = "missing active session kernel for required service 'usage'";
  activeWs!.send(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "webserver/panels-changed",
      params: { revision: 4, session_id: "s2", reason: "service_unloaded", asset_epoch: "s2-ep-2" },
    }),
  );
  await page.waitForSelector('[data-panel-slot="main"] [data-component="panel-unavailable"]', { timeout: scaleTimeout(8_000) });
  assert((await mainSlot.locator("iframe").count()) === 0, "Expected zero iframes after ready=false");
  assert(
    (await mainSlot.locator('[data-component="panel-unavailable"]').innerText()).includes("service_missing"),
    "Expected service_missing fallback badge",
  );

  console.log("[e2e:panels] 8. Testing host-scoped inspector slot panel open, RPC & close focus restore...");
  await page.locator('[data-action="close-main-panel"]').click();
  await mainSlot.waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
  const hostEntry = page.locator('[data-panel-entry="host-fixture:diag"]');
  await hostEntry.locator('[data-action="open-panel-entry"]').click();
  const inspectorSlot = page.locator('[data-panel-slot="inspector"]');
  await inspectorSlot.waitFor({ state: "visible", timeout: scaleTimeout(8_000) });
  const inspFrame = inspectorSlot.frameLocator("iframe");
  await inspFrame.locator('[data-panel-mounted="true"][data-panel-scope="host"]').waitFor({
    state: "visible",
    timeout: scaleTimeout(8_000),
  });
  await inspectorSlot.getByRole("button", { name: "Close inspector panel" }).click();
  await inspectorSlot.waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
  await page.waitForFunction(
    () =>
      document.activeElement?.closest("[data-panel-entry]")?.getAttribute("data-panel-entry") ===
      "host-fixture:diag",
    null,
    { timeout: scaleTimeout(5_000) },
  );

  assert(pageErrors.length === 0 && consoleErrors.length === 0, `Browser errors: ${[...pageErrors, ...consoleErrors].join("; ")}`);
  console.log("[e2e:panels] Playwright panels E2E passed (sandboxed MessageChannel, RPC + $/cancel_request, live theme, releaseFocus, generation bump, session switch, ready=false fallback)");
} finally {
  await browser.close();
  server.stop(true);
}
