import type { WebSocket } from "ws";
import { buildCiFixturePanelHtml } from "../packages/panel-sdk/fixtures/ci-panel/build";
import {
  attachBrowserErrorCollector,
  delay,
  expect,
  scaleTimeout,
  startMockWebUiServer,
  test,
} from "./fixtures";

const DIGEST_1 = `sha256:${"1".repeat(64)}`;
const DIGEST_2 = `sha256:${"2".repeat(64)}`;
const COMMIT_A = "1111111111111111111111111111111111111111";
const SOURCE_COMMIT = "abcdef0123456789abcdef0123456789abcdef01";

interface ServerState {
  revision: number;
  assetEpoch: string;
  distDigest: string;
  ready: boolean;
  unavailableReason?: string;
  cancelledIds: Array<string | number>;
  calledRpcs: Array<{ method: string; params: unknown }>;
}

test("sandboxed PanelHost isolation, MessageChannel RPC/cancel, theme push, focus release, and lifecycle", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  const errors = attachBrowserErrorCollector(page);
  const fixtureHtml = await buildCiFixturePanelHtml();

  const state: ServerState = {
    revision: 1,
    assetEpoch: "s1-ep-1",
    distDigest: DIGEST_1,
    ready: true,
    cancelledIds: [],
    calledRpcs: [],
  };
  let activeWs: WebSocket | null = null;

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

  const server = await startMockWebUiServer({
    handleHttp(_req, res, url) {
      if (url.pathname === "/panels/ci-fixture.html") {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "content-security-policy": "sandbox allow-scripts;",
        });
        res.end(fixtureHtml);
        return true;
      }
      return false;
    },
    onWsOpen(ws) {
      activeWs = ws;
    },
    onWsClose(ws) {
      if (activeWs === ws) activeWs = null;
    },
    onWsMessage(ws, msg) {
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
          expect(msg.params?.target, "webserver.list_panels must not send target").toBeUndefined();
          const sid = typeof msg.params?.session_id === "string" ? msg.params.session_id : undefined;
          reply({ data: sid ? [...currentHostPanels(), ...currentSessionPanels(sid)] : currentHostPanels() });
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
        case "usage.get":
          state.calledRpcs.push({ method: "usage.get", params: msg.params });
          if (msg.params?.slow) return;
          reply({
            ok: true,
            method: "usage.get",
            session_id: msg.params?.session_id ?? null,
            context_tokens: 4200,
          });
          break;
        case "webserver.get":
          expect(
            msg.params?.expected_epoch,
            "Host-scoped webserver.get must not receive expected_epoch",
          ).toBeUndefined();
          state.calledRpcs.push({ method: "webserver.get", params: msg.params });
          reply({ ok: true, method: "webserver.get" });
          break;
        default:
          reply({});
      }
    },
  });

  try {
    await page.goto(`${server.baseUrl}/ui/`);
    await page.waitForSelector('[data-component="mare-app"]');
    await expect(page.locator("body")).toContainText("Connected");

    await page.locator('button[aria-label="Toggle workbench inspector"]').click();
    await page.locator("#inspector-tab-runtime").click();
    await page.waitForSelector('[data-panel-entry="ci-fixture-panel:overview"]', {
      timeout: scaleTimeout(8_000),
    });
    await page.waitForSelector('[data-panel-entry="gated-plugin:admin"]', {
      timeout: scaleTimeout(8_000),
    });

    const gatedEntry = page.locator('[data-panel-entry="gated-plugin:admin"]');
    await expect(gatedEntry).toContainText("remote_admin_required");
    await expect(gatedEntry.locator('[data-action="open-panel-entry"]')).toHaveCount(0);
    await expect(page.locator("iframe")).toHaveCount(0);

    const readyEntry = page.locator('[data-panel-entry="ci-fixture-panel:overview"]');
    await expect(readyEntry.locator('[data-provenance-status="release_verified"]')).toContainText("v0.1.0");

    // 2. Mount sandboxed iframe panel and verify opaque origin + bootstrap fragment cleanup
    await readyEntry.locator('[data-action="open-panel-entry"]').click();
    const mainSlot = page.locator('[data-panel-slot="main"]');
    await expect(mainSlot).toBeVisible({ timeout: scaleTimeout(8_000) });

    const iframeEl = mainSlot.locator("iframe");
    await expect(iframeEl).toBeVisible({ timeout: scaleTimeout(8_000) });
    await expect(iframeEl).toHaveAttribute("sandbox", "allow-scripts");
    await expect(iframeEl).toHaveAttribute("referrerpolicy", "no-referrer");

    const frame = mainSlot.frameLocator("iframe");
    await expect(frame.locator('[data-panel-mounted="true"]')).toBeVisible({
      timeout: scaleTimeout(10_000),
    });

    const iframeHandle = await iframeEl.elementHandle();
    const contentFrame = await iframeHandle!.contentFrame();
    expect(contentFrame).not.toBeNull();
    const childChecks = await contentFrame!.evaluate(() => {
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
    expect(childChecks.origin).toBe("null");
    expect(childChecks.hash).toBe("");
    expect(childChecks.parentBlocked).toBe(true);
    expect(childChecks.sessionId).toBe("s1");
    expect(childChecks.sessionEpoch).toBe("ep1");
    expect(childChecks.mountGen).toBe("s1-ep-1");

    // 3. ctx.call and AbortSignal ($/cancel_request) over MessageChannel
    await frame.getByTestId("panel-call-btn").click();
    await expect(frame.locator('[data-testid="panel-rpc-output"]')).toContainText("4200", {
      timeout: scaleTimeout(8_000),
    });

    await frame.getByTestId("panel-cancel-btn").click();
    await expect(frame.locator('[data-testid="panel-rpc-output"]')).toContainText("error:aborted:", {
      timeout: scaleTimeout(8_000),
    });
    await expect.poll(() => state.cancelledIds.length, { timeout: scaleTimeout(4_000) }).toBeGreaterThanOrEqual(1);

    // 4. Live ThemeSnapshot push and releaseFocus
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
    await expect(frame.locator('[data-testid="panel-theme-badge"]')).toContainText("theme=light rev=2", {
      timeout: scaleTimeout(8_000),
    });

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

    // 5. Unrelated panels-changed preserves iframe, then asset_epoch bump -> DISPOSE -> remount
    await contentFrame!.evaluate(() => {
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
    await delay(150);
    expect(await contentFrame!.evaluate(() => (window as any).__stayMounted === "yes")).toBe(true);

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
        document
          .querySelector('[data-panel-slot="main"] [data-component="panel-host"]')
          ?.getAttribute("data-mount-generation") === "s1-ep-2",
      null,
      { timeout: scaleTimeout(8_000) },
    );

    const waitForActiveSlotIframe = async (slot: ReturnType<typeof page.locator>) => {
      const activeFrame = slot.locator('iframe:not([aria-hidden="true"])');
      await activeFrame.waitFor({ state: "visible", timeout: scaleTimeout(8_000) });
      await expect(slot.locator("iframe")).toHaveCount(1, { timeout: scaleTimeout(8_000) });
      const handle = await activeFrame.elementHandle();
      return (await handle?.contentFrame()) ?? null;
    };

    const contentFrame2 = await waitForActiveSlotIframe(mainSlot);
    await contentFrame2!.waitForFunction(
      () => document.getElementById("panel-root")?.dataset.mountGeneration === "s1-ep-2",
      null,
      { timeout: scaleTimeout(8_000) },
    );

    // 6. Session switch S1 -> S2 full unmount -> DISPOSE -> remount
    await page.locator(".session-item:not(.active) button.session-item-select").first().click();
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-panel-slot="main"] [data-component="panel-host"]')
          ?.getAttribute("data-panel-state") === "ready",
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

    // 7. ready: true -> false transition -> immediate unmount & fallback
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
    await expect(mainSlot.locator('[data-component="panel-unavailable"]')).toContainText("service_missing", {
      timeout: scaleTimeout(8_000),
    });
    await expect(mainSlot.locator("iframe")).toHaveCount(0);

    // 8. Host-scoped inspector slot panel open, RPC & close focus restore
    await page.locator('[data-action="close-main-panel"]').click();
    await expect(mainSlot).toBeHidden({ timeout: scaleTimeout(5_000) });
    const hostEntry = page.locator('[data-panel-entry="host-fixture:diag"]');
    await hostEntry.locator('[data-action="open-panel-entry"]').click();
    const inspectorSlot = page.locator('[data-panel-slot="inspector"]');
    await expect(inspectorSlot).toBeVisible({ timeout: scaleTimeout(8_000) });
    const inspFrame = inspectorSlot.frameLocator("iframe");
    await expect(inspFrame.locator('[data-panel-mounted="true"][data-panel-scope="host"]')).toBeVisible({
      timeout: scaleTimeout(8_000),
    });
    await inspectorSlot.getByRole("button", { name: "Close inspector panel" }).click();
    await expect(inspectorSlot).toBeHidden({ timeout: scaleTimeout(5_000) });
    await page.waitForFunction(
      () =>
        document.activeElement?.closest("[data-panel-entry]")?.getAttribute("data-panel-entry") ===
        "host-fixture:diag",
      null,
      { timeout: scaleTimeout(5_000) },
    );

    errors.assertNone();
  } finally {
    await server.close();
  }
});
