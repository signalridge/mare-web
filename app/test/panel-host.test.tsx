import { afterEach, describe, expect, test } from "bun:test";
import { batch, createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import { mountMarePanel, type MountedMarePanel, type SanitizedThemeSnapshot } from "@mare-web/panel-sdk";
import type { ThemeSnapshot } from "@mare-web/node-renderer";
import { App } from "../src/App";
import { InspectorPane } from "../src/components/InspectorPane";
import { hasPanelMethod, resolvePanelAllowedMethods, resolvePanelProvenance } from "../src/lib/panel-helpers";
import { PanelHost } from "../src/components/PanelHost";
import { PanelIcon } from "../src/components/PanelProvenance";
import type { WebSocketLike } from "../src/rpc/client";
import type { PanelView, WebAssetInfo } from "../src/rpc/types";
import { createMareStore } from "../src/state/store";
import {
  LOCALE_STORAGE_KEY,
  loadLocaleCatalog,
  locale,
  resetI18nState,
  setLocaleOverride,
} from "../src/i18n";
import { addMockListener, removeMockListener, type MockListenerMap } from "./mock-listeners";

const ORIGIN = "https://mare.local:7432";
const DIGEST_A = `sha256:${"a".repeat(64)}`;
const DIGEST_B = `sha256:${"b".repeat(64)}`;
const COMMIT_A = "1111111111111111111111111111111111111111";
const COMMIT_B = "2222222222222222222222222222222222222222";
const SOURCE_COMMIT = "abcdef0123456789abcdef0123456789abcdef01";

let cleanupFns: Array<() => void> = [];

afterEach(() => {
  for (const fn of cleanupFns.splice(0)) fn();
  document.body.innerHTML = "";
});

function mount(ui: () => any): HTMLDivElement {
  const root = document.createElement("div");
  document.body.appendChild(root);
  cleanupFns.push(render(ui, root));
  return root;
}

function createFakeChildWindow(iframe: HTMLIFrameElement) {
  const hash = new URL(iframe.src, ORIGIN).hash;
  const mockLocation = {
    hash,
    pathname: "/panels/ci-fixture.html",
    search: "",
  } as Location;

  return {
    location: mockLocation,
    history: {
      replaceState(_data: unknown, _unused: string, url?: string | URL | null) {
        const str = String(url ?? "");
        const idx = str.indexOf("#");
        mockLocation.hash = idx >= 0 ? str.slice(idx) : "";
      },
    } as History,
    MessageChannel,
    parent: {
      postMessage(data: unknown, _targetOrigin: string, transfer?: Transferable[]) {
        window.dispatchEvent(
          new MessageEvent("message", {
            data,
            origin: "null",
            source: iframe.contentWindow,
            ports: (transfer ?? []) as MessagePort[],
          }),
        );
      },
    } as Pick<Window, "postMessage">,
  } as unknown as Window;
}

function makePanel(overrides: Partial<PanelView> = {}): PanelView {
  return {
    plugin: "ci-fixture-panel",
    panel_id: "overview",
    title: "CI Fixture",
    icon: "chart",
    slot: "inspector",
    entry: "panels/ci-fixture.html",
    entry_url: "/panels/ci-fixture.html",
    scope: "session",
    requires_services: [{ service: "usage", methods: ["get"] }],
    order: 10,
    asset_epoch: "mg-1",
    dist_digest: DIGEST_A,
    methods: ["usage.get"],
    ready: true,
    ...overrides,
  };
}

function makeTheme(revision: number, appearance: "dark" | "light" = "dark"): ThemeSnapshot {
  return {
    active: appearance === "dark" ? "mare-dark" : "mare-light",
    appearance,
    revision,
    styles: {
      MarePanel: { bg: appearance === "dark" ? "#141824" : "#f8fafc" },
      MareText: { fg: appearance === "dark" ? "#e2e8f0" : "#0f172a" },
      MareAccent: { fg: appearance === "dark" ? "#7aa2f7" : "#1d4ed8" },
    },
  };
}

class MockSocket implements WebSocketLike {
  readyState = 1;
  sent: Array<{ jsonrpc: string; id?: number | string; method?: string; params?: any }> = [];
  private listeners: MockListenerMap = new Map();

  constructor(
    private readonly onSend: (
      msg: { jsonrpc: string; id?: number | string; method?: string; params?: any },
      emit: (payload: unknown) => void,
    ) => void,
  ) {}

  send(data: string): void {
    const parsed = JSON.parse(data);
    this.sent.push(parsed);
    queueMicrotask(() => {
      this.onSend(parsed, (payload) => this.emit(payload));
    });
  }

  close(): void {
    this.readyState = 3;
  }

  addEventListener(type: "open" | "close" | "error" | "message", listener: (ev: any) => void): void {
    addMockListener(this.listeners, type, listener);
  }

  removeEventListener(type: "open" | "close" | "error" | "message", listener: (ev: any) => void): void {
    removeMockListener(this.listeners, type, listener);
  }

  emit(payload: unknown): void {
    const ev = { data: JSON.stringify(payload) };
    for (const fn of this.listeners.get("message") ?? []) fn(ev);
  }

  emitOpen(): void {
    for (const fn of this.listeners.get("open") ?? []) fn({});
  }

  emitClose(code = 1006, reason = "drop"): void {
    this.readyState = 3;
    for (const fn of this.listeners.get("close") ?? []) fn({ code, reason });
  }
}

describe("PanelHost sandboxed lifecycle & isolation", () => {
  test("handshakes with sandbox='allow-scripts', pushes ThemeSnapshot, restores focus, and runs DISPOSE->remount on session/generation/ready transitions", async () => {
    const [panel, setPanel] = createSignal<PanelView>(makePanel());
    const [sessionId, setSessionId] = createSignal("s1");
    const [sessionEpoch, setSessionEpoch] = createSignal("ep1");
    const [theme, setTheme] = createSignal<ThemeSnapshot>(makeTheme(1, "dark"));

    const trigger = document.createElement("button");
    trigger.textContent = "Launch";
    document.body.appendChild(trigger);

    const mountEvents: Array<{ type: string; instanceId?: string; sessionId?: string; gen?: string }> = [];
    const themeRevisions: number[] = [];
    const mountedClients: MountedMarePanel[] = [];
    const callSignals: AbortSignal[] = [];
    const closedInstances: Array<{ instanceId: string; reason: string }> = [];

    const root = mount(() => (
      <PanelHost
        panel={panel()}
        sessionId={sessionId()}
        sessionEpoch={sessionEpoch()}
        theme={theme()}
        connectionGeneration={1}
        exactParentOrigin={ORIGIN}
        triggerElement={trigger}
        openPanel={async (p) => ({
          instance_id: `inst-${mountEvents.length + 1}`,
          mount_generation: p.asset_epoch ?? "mg-1",
          entry_url: p.entry_url!,
          dist_digest: p.dist_digest,
          methods: p.methods ?? ["usage.get"],
        })}
        callPanel={async (_instId, _method, params, ctx) => {
          callSignals.push(ctx.signal);
          if ((params as { hang?: boolean } | undefined)?.hang) {
            await new Promise((_resolve, reject) => {
              ctx.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
            });
          }
          return { context_tokens: 123 };
        }}
        closePanel={(instanceId, reason) => {
          closedInstances.push({ instanceId, reason });
        }}
      />
    ));

    const connectCurrentIframe = async (): Promise<MountedMarePanel> => {
      await Bun.sleep(10);
      const iframe = root.querySelector("iframe") as HTMLIFrameElement;
      expect(iframe).not.toBeNull();
      expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
      expect(iframe.getAttribute("referrerpolicy")).toBe("no-referrer");

      const mounted = await mountMarePanel(
        (ctx) => {
          mountEvents.push({
            type: "mount",
            instanceId: ctx.binding.instance_id,
            sessionId: ctx.binding.scope === "session" ? ctx.binding.session_id : undefined,
            gen: ctx.binding.mount_generation,
          });
          if (ctx.theme) themeRevisions.push(ctx.theme.revision);
          const stop = ctx.onThemeChange((next: SanitizedThemeSnapshot) => {
            themeRevisions.push(next.revision);
          });
          return () => {
            stop();
            mountEvents.push({
              type: "dispose",
              instanceId: ctx.binding.instance_id,
            });
          };
        },
        { windowObj: createFakeChildWindow(iframe) },
      );
      mountedClients.push(mounted);
      await Bun.sleep(10);
      return mounted;
    };

    // 1. Initial mount & handshake
    const client1 = await connectCurrentIframe();
    expect(mountEvents).toEqual([
      { type: "mount", instanceId: "inst-1", sessionId: "s1", gen: "mg-1" },
    ]);
    expect(themeRevisions).toEqual([1]);

    // 2. Live theme update pushed to mounted panel
    setTheme(makeTheme(2, "light"));
    await Bun.sleep(10);
    expect(themeRevisions).toEqual([1, 2]);
    expect(client1.context.theme?.appearance).toBe("light");

    // 3. Focus release restores triggerElement when focus is inside iframe
    const iframe1 = root.querySelector("iframe")!;
    iframe1.focus();
    client1.context.releaseFocus("escape");
    await Bun.sleep(10);
    expect(document.activeElement).toBe(trigger);

    // 4. Start an in-flight RPC call, then switch session -> aborts call & disposes old before remounting new
    const hangingCall = client1.context.call("usage.get", { hang: true }).catch((e) => e);
    await Bun.sleep(10);
    expect(callSignals.length).toBe(1);
    expect(callSignals[0]!.aborted).toBe(false);

    setSessionId("s2");
    setSessionEpoch("ep2");
    const errRes = (await hangingCall) as { code?: string };
    expect(errRes.code).toBe("disposed");
    expect(callSignals[0]!.aborted).toBe(true);
    expect(closedInstances.some((c) => c.instanceId === "inst-1")).toBe(true);

    const client2 = await connectCurrentIframe();
    expect(mountEvents.some((e) => e.type === "dispose" && e.instanceId === "inst-1")).toBe(true);
    expect(mountEvents.some((e) => e.type === "mount" && e.sessionId === "s2")).toBe(true);

    // 5. asset_epoch / dist_digest bump triggers full DISPOSE -> remount
    setPanel(makePanel({ asset_epoch: "mg-2", dist_digest: DIGEST_B }));
    await connectCurrentIframe();
    expect(mountEvents.some((e) => e.type === "dispose" && e.instanceId === client2.context.binding.instance_id)).toBe(true);
    expect(mountEvents.some((e) => e.type === "mount" && e.gen === "mg-2")).toBe(true);

    // 6. ready: true -> false unmounts iframe completely and shows unavailable badge
    setPanel(
      makePanel({
        asset_epoch: "mg-3",
        ready: false,
        unavailable_reason: { code: "service_missing", service: "usage" },
      }),
    );
    await Bun.sleep(20);
    expect(root.querySelector("iframe")).toBeNull();
    expect(root.querySelector("[data-component='panel-unavailable']")?.textContent).toContain("service_missing");
  });

  test("rejects opaque parent origin, missing entry_url, and never mounts iframe when ready=false", async () => {
    // Opaque parent origin ("null")
    const rootBadOrigin = mount(() => (
      <PanelHost
        panel={makePanel({ scope: "host" })}
        theme={null}
        connectionGeneration={1}
        exactParentOrigin="null"
      />
    ));
    await Bun.sleep(10);
    expect(rootBadOrigin.querySelector("iframe")).toBeNull();
    expect(rootBadOrigin.querySelector("[data-component='panel-error']")?.getAttribute("data-panel-error-code")).toBe(
      "invalid_origin",
    );

    // Missing / empty entry URL
    const rootBadUrl = mount(() => (
      <PanelHost
        panel={makePanel({ scope: "host", entry_url: "" })}
        theme={null}
        connectionGeneration={1}
        exactParentOrigin={ORIGIN}
      />
    ));
    await Bun.sleep(10);
    expect(rootBadUrl.querySelector("iframe")).toBeNull();
    expect(rootBadUrl.querySelector("[data-component='panel-error']")?.getAttribute("data-panel-error-code")).toBe(
      "invalid_entry_url",
    );

    // ready=false with entry_url still populated never mounts iframe
    const rootUnavailable = mount(() => (
      <PanelHost
        panel={makePanel({
          scope: "host",
          ready: false,
          unavailable_reason: { code: "permission_denied" },
        })}
        theme={null}
        connectionGeneration={1}
        exactParentOrigin={ORIGIN}
      />
    ));
    await Bun.sleep(10);
    expect(rootUnavailable.querySelector("iframe")).toBeNull();
    expect(rootUnavailable.textContent).toContain("permission_denied");
  });

  test("capability signature change on dynamic panel triggers DISPOSE and remount even with same asset_epoch", async () => {
    const [panel, setPanel] = createSignal<PanelView>(
      makePanel({
        scope: "host",
        asset_epoch: "ep-cap-1",
        requires_services: [{ service: "usage", methods: ["get"] }],
        methods: ["usage.get"],
      }),
    );
    const closed: string[] = [];
    const openedGrants: string[][] = [];

    const root = mount(() => (
      <PanelHost
        panel={panel()}
        theme={null}
        connectionGeneration={1}
        exactParentOrigin={ORIGIN}
        openPanel={async (p) => {
          const methods = p.methods ?? [];
          openedGrants.push(methods);
          return {
            instance_id: `cap-inst-${openedGrants.length}`,
            mount_generation: "ep-cap-1",
            entry_url: p.entry_url!,
            dist_digest: p.dist_digest,
            methods,
          };
        }}
        closePanel={(id, reason) => {
          closed.push(`${id}:${reason}`);
        }}
      />
    ));

    await Bun.sleep(15);
    const iframe1 = root.querySelector("iframe") as HTMLIFrameElement;
    expect(iframe1).not.toBeNull();
    const client1 = await mountMarePanel(() => () => {}, {
      windowObj: createFakeChildWindow(iframe1),
    });
    expect(client1.context.binding.scope).toBe("host");

    // Narrow capabilities without changing asset_epoch or dist_digest -> must DISPOSE + remount
    setPanel(
      makePanel({
        scope: "host",
        asset_epoch: "ep-cap-1",
        requires_services: [{ service: "usage", methods: ["totals"] }],
        methods: ["usage.totals"],
      }),
    );
    await Bun.sleep(25);
    expect(closed.some((c) => c.startsWith("cap-inst-1:"))).toBe(true);
    expect(openedGrants).toEqual([["usage.get"], ["usage.totals"]]);
  });
});

describe("createMareStore panel & asset RPC integration", () => {
  test("uses strict list_panels params/envelope, processes top-level notifications, enforces fail-closed authorization, and guards session transitions", async () => {
    let ws!: MockSocket;
    let hostEpoch = "h-1";
    let sessionS1Epoch = "s1-ep-1";
    let currentAssetDigest = DIGEST_A;
    let holdSessionLoad = null as (() => void) | null;
    const calledRpcs: Array<{ method: string; params: any }> = [];

    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => {
        ws = new MockSocket((msg, emit) => {
          const reply = (result: unknown) => emit({ jsonrpc: "2.0", id: msg.id, result });
          if (msg.method === "initialize") {
            reply({
              protocol_version: "3.1",
              server: { name: "mare", version: "1.1.0" },
              capabilities: {
                methods: [
                  "services.list",
                  "webserver.list_panels",
                  "webserver.list_assets",
                  "usage.get",
                  "webserver.get",
                ],
                callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
              },
              session: { session_id: "s1", session_epoch: "ep1", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 },
            });
          } else if (msg.method === "session.list") {
            reply({
              data: [
                { session_id: "s1", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 },
                { session_id: "s2", cwd: "/repo", loaded: false, created_at_ms: 2, updated_at_ms: 2 },
              ],
              next_cursor: null,
            });
          } else if (msg.method === "session.load") {
            const sid = msg.params.session_id;
            const finish = () =>
              reply({
                session_id: sid,
                session_epoch: sid === "s2" ? "ep2" : "ep1",
                cwd: "/repo",
                loaded: true,
                created_at_ms: 1,
                updated_at_ms: 2,
              });
            if (sid === "s2") {
              holdSessionLoad = finish;
            } else {
              finish();
            }
          } else if (msg.method === "ui.attach") {
            reply({
              session_id: msg.params.session_id,
              session_epoch: msg.params.session_id === "s2" ? "ep2" : "ep1",
              responder: true,
              takeover: [],
              snapshot: { widgets: [], statuses: [], overlays: [] },
            });
          } else if (msg.method === "events.subscribe") {
            reply({
              mode: "live",
              session_epoch: msg.params?.session_id === "s2" ? "ep2" : "ep1",
              seq: 1,
            });
          } else if (msg.method === "session.list_items") {
            reply({ data: [] });
          } else if (msg.method === "services.list") {
            reply({
              data: [
                {
                  name: "usage",
                  methods: {
                    get: {
                      scope: "session",
                      parameters: { type: "object", properties: { session_id: { type: "string" }, expected_epoch: { type: "string" } } },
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
          } else if (msg.method === "webserver.list_assets") {
            reply({
              data: [
                {
                  prefix: "/_mare/assets/v1/ci",
                  plugin: "ci-fixture-panel",
                  asset_epoch: sessionS1Epoch,
                  dist_digest: currentAssetDigest,
                  provenance_status: "release_verified",
                  release_tag: "v0.1.0",
                  source_commit: SOURCE_COMMIT,
                  commit: COMMIT_A,
                  locked_commit: COMMIT_A,
                  dirty: false,
                  local: false,
                },
              ],
            });
          } else if (msg.method === "webserver.list_panels") {
            // Enforce strict list_panels contract: no `target` wrapper allowed
            expect(msg.params?.target).toBeUndefined();
            const sid = typeof msg.params?.session_id === "string" ? msg.params.session_id : undefined;
            const hostPanel = makePanel({
              plugin: "host-diag",
              panel_id: "status",
              title: "Host Status",
              slot: "inspector",
              scope: "host",
              order: 20,
              asset_epoch: hostEpoch,
              requires_services: [{ service: "webserver", methods: ["get"] }],
              methods: undefined,
              ready: true,
            });
            if (!sid) {
              reply({ data: [hostPanel] });
            } else {
              const epoch = sid === "s1" ? sessionS1Epoch : `${sid}-ep-1`;
              reply({
                data: [
                  hostPanel,
                  makePanel({
                    plugin: "ci-fixture-panel",
                    panel_id: "overview",
                    title: `Session Usage (${sid})`,
                    slot: "main",
                    scope: "session",
                    order: 10,
                    asset_epoch: epoch,
                    dist_digest: currentAssetDigest,
                    requires_services: [{ service: "usage", methods: ["get"] }],
                    methods: undefined,
                    ready: true,
                  }),
                ],
              });
            }
          } else if (msg.method === "usage.get" || msg.method === "webserver.get") {
            calledRpcs.push({ method: msg.method, params: msg.params });
            if (!msg.params?.hang) {
              reply({ context_tokens: 777, method: msg.method });
            }
          } else {
            reply({});
          }
        });
        return ws;
      },
      probeAuth: async () => true,
    });

    store.start();
    await Bun.sleep(0);
    ws.emitOpen();
    await Bun.sleep(40);

    // Must not overwrite events.subscribe filter with a separate webserver/panels-changed subscription
    const subscribeCalls = ws.sent.filter((m) => m.method === "events.subscribe");
    const globalSubscribes = subscribeCalls.filter((c) => c.params?.scope === "all");
    expect(globalSubscribes.length).toBe(1);
    expect(globalSubscribes[0]?.params?.include).toEqual(["theme/changed", "option/changed"]);

    expect(store.panelsSupported()).toBe(true);
    expect(store.panelsError()).toBeNull();
    expect(store.webAssets().length).toBe(1);
    expect(store.hostPanels().map((p) => `${p.plugin}:${p.asset_epoch}`)).toEqual(["host-diag:h-1"]);
    expect(store.sessionPanels().map((p) => `${p.plugin}:${p.asset_epoch}`)).toEqual(["ci-fixture-panel:s1-ep-1"]);

    // Equal-revision notifications must NOT be dropped (same-rev refresh coalescing/update),
    // while strictly lower stale revision (< current) must be ignored.
    ws.emit({
      jsonrpc: "2.0",
      method: "webserver/panels-changed",
      params: { revision: 2, session_id: "s1", reason: "init", asset_epoch: "s1-ep-1" },
    });
    await Bun.sleep(20);
    const listCountAfterFirstRev2 = ws.sent.filter((m) => m.method === "webserver.list_panels").length;
    ws.emit({
      jsonrpc: "2.0",
      method: "webserver/panels-changed",
      params: { revision: 2, session_id: "s1", reason: "same_rev_followup", asset_epoch: "s1-ep-1" },
    });
    await Bun.sleep(20);
    expect(ws.sent.filter((m) => m.method === "webserver.list_panels").length).toBeGreaterThan(
      listCountAfterFirstRev2,
    );
    const listCountBeforeStale = ws.sent.filter((m) => m.method === "webserver.list_panels").length;
    ws.emit({
      jsonrpc: "2.0",
      method: "webserver/panels-changed",
      params: { revision: 1, session_id: "s1", reason: "strictly_stale", asset_epoch: "s1-ep-1" },
    });
    await Bun.sleep(20);
    expect(ws.sent.filter((m) => m.method === "webserver.list_panels").length).toBe(listCountBeforeStale);

    // Newer revision triggers refresh and updates asset_epoch & dist_digest
    sessionS1Epoch = "s1-ep-2";
    currentAssetDigest = DIGEST_B;
    ws.emit({
      jsonrpc: "2.0",
      method: "webserver/assets-changed",
      params: { revision: 2, plugin: "ci-fixture-panel", asset_epoch: "s1-ep-2", dist_digest: DIGEST_B, reason: "rebuild" },
    });
    await Bun.sleep(30);
    expect(store.webAssets()[0]?.dist_digest).toBe(DIGEST_B);
    expect(store.sessionPanels()[0]?.asset_epoch).toBe("s1-ep-2");

    // Host-mediated panel RPC injects session_id/expected_epoch ONLY on session-scoped service methods
    const sessionPanel = store.sessionPanels()[0]!;
    const ac = new AbortController();
    const okRes = await store.callPanelMethod(
      "local-inst-1",
      "usage.get",
      { detail: true },
      {
        signal: ac.signal,
        instanceId: "local-inst-1",
        connectionGeneration: store.connectionGeneration(),
        viewGeneration: 0,
        mountGeneration: "s1-ep-2",
        binding: {
          scope: "session",
          plugin: sessionPanel.plugin,
          panel_id: sessionPanel.panel_id,
          instance_id: "local-inst-1",
          mount_generation: "s1-ep-2",
          session_id: "s1",
          session_epoch: "ep1",
        },
      },
      sessionPanel,
    );
    expect(okRes).toEqual({ context_tokens: 777, method: "usage.get" });
    expect(calledRpcs.at(-1)).toEqual({
      method: "usage.get",
      params: { detail: true, session_id: "s1", expected_epoch: "ep1" },
    });

    // Host panel calling webserver.get MUST NOT receive unsolicited expected_epoch
    const hostPanel = store.hostPanels()[0]!;
    await store.callPanelMethod(
      "local-host-1",
      "webserver.get",
      {},
      {
        signal: ac.signal,
        instanceId: "local-host-1",
        connectionGeneration: store.connectionGeneration(),
        viewGeneration: 0,
        mountGeneration: "h-1",
        binding: {
          scope: "host",
          plugin: hostPanel.plugin,
          panel_id: hostPanel.panel_id,
          instance_id: "local-host-1",
          mount_generation: "h-1",
        },
      },
      hostPanel,
    );
    expect(calledRpcs.at(-1)).toEqual({ method: "webserver.get", params: {} });

    // Unlisted method rejected before hitting RPC
    await expect(
      store.callPanelMethod(
        "local-inst-1",
        "secrets.get",
        {},
        {
          signal: ac.signal,
          instanceId: "local-inst-1",
          connectionGeneration: store.connectionGeneration(),
          viewGeneration: 0,
          mountGeneration: "s1-ep-2",
          binding: {
            scope: "session",
            plugin: sessionPanel.plugin,
            panel_id: sessionPanel.panel_id,
            instance_id: "local-inst-1",
            mount_generation: "s1-ep-2",
            session_id: "s1",
            session_epoch: "ep1",
          },
        },
        sessionPanel,
      ),
    ).rejects.toMatchObject({ code: "method_not_allowed" });

    // Fail-closed: empty methods list (`requires_services: [{ service: "usage" }]` or `methods: []`) must reject
    const emptyPanel = makePanel({
      asset_epoch: "s1-ep-2",
      requires_services: [{ service: "usage" }],
      methods: undefined,
    });
    const emptyOpened = await store.openPanel(emptyPanel);
    await expect(
      store.callPanelMethod(
        emptyOpened.instance_id,
        "usage.get",
        {},
        {
          signal: ac.signal,
          instanceId: emptyOpened.instance_id,
          connectionGeneration: store.connectionGeneration(),
          viewGeneration: 0,
          mountGeneration: "s1-ep-2",
          binding: {
            scope: "session",
            plugin: sessionPanel.plugin,
            panel_id: sessionPanel.panel_id,
            instance_id: emptyOpened.instance_id,
            mount_generation: "s1-ep-2",
            session_id: "s1",
            session_epoch: "ep1",
          },
        },
        emptyPanel,
      ),
    ).rejects.toMatchObject({ code: "method_not_allowed" });

    // Hanging call cancelled via AbortController sends $/cancel_request
    const hangAc = new AbortController();
    const hangPromise = store.callPanelMethod(
      "local-inst-1",
      "usage.get",
      { hang: true },
      {
        signal: hangAc.signal,
        instanceId: "local-inst-1",
        connectionGeneration: store.connectionGeneration(),
        viewGeneration: 0,
        mountGeneration: "s1-ep-2",
        binding: {
          scope: "session",
          plugin: sessionPanel.plugin,
          panel_id: sessionPanel.panel_id,
          instance_id: "local-inst-1",
          mount_generation: "s1-ep-2",
          session_id: "s1",
          session_epoch: "ep1",
        },
      },
      sessionPanel,
    );
    await Bun.sleep(10);
    hangAc.abort();
    await expect(hangPromise).rejects.toMatchObject({ code: "aborted" });
    expect(ws.sent.some((m) => m.method === "$/cancel_request")).toBe(true);

    // Switching session clears sessionPanels synchronously; mid-transition panels-changed for old session must be ignored
    const switchPromise = store.switchSession("s2");
    expect(store.sessionPanels()).toEqual([]);
    expect(store.hostPanels().length).toBe(1);
    const listBeforeStaleNotify = ws.sent.filter((m) => m.method === "webserver.list_panels").length;
    ws.emit({
      jsonrpc: "2.0",
      method: "webserver/panels-changed",
      params: { revision: 3, session_id: "s1", reason: "stale_during_switch" },
    });
    await Bun.sleep(15);
    expect(ws.sent.filter((m) => m.method === "webserver.list_panels").length).toBe(listBeforeStaleNotify);

    holdSessionLoad?.();
    await switchPromise;
    await Bun.sleep(30);
    expect(store.activeSession()?.session_id).toBe("s2");
    expect(store.sessionPanels()[0]?.title).toContain("(s2)");

    // Deleting active session clears sessionPanels immediately before session.delete resolves
    const deletePromise = store.deleteSession("s2");
    expect(store.sessionPanels()).toEqual([]);
    await deletePromise;

    store.stop();
  });

  test("surfaces non-method_not_found list_panels errors and fails closed when service metadata is missing", async () => {
    let ws!: MockSocket;
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => {
        ws = new MockSocket((msg, emit) => {
          const reply = (result: unknown) => emit({ jsonrpc: "2.0", id: msg.id, result });
          if (msg.method === "initialize") {
            reply({
              protocol_version: "3.2",
              server: { name: "mare", version: "1.1.0" },
              capabilities: {
                methods: ["webserver.list_panels", "usage.get"],
                callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
              },
              session: { session_id: "s1", session_epoch: "ep1", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 },
            });
          } else if (msg.method === "ui.attach") {
            reply({ session_id: "s1", session_epoch: "ep1", responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } });
          } else if (msg.method === "events.subscribe") {
            reply({
              mode: "live",
              session_epoch: msg.params?.session_id === "s2" ? "ep2" : "ep1",
              seq: 1,
            });
          } else if (msg.method === "webserver.list_panels") {
            emit({
              jsonrpc: "2.0",
              id: msg.id,
              error: { code: -32602, message: "unexpected parameter target", data: { code: "invalid_params" } },
            });
          } else {
            reply({});
          }
        });
        return ws;
      },
      probeAuth: async () => true,
    });

    store.start();
    await Bun.sleep(0);
    ws.emitOpen();
    await Bun.sleep(30);

    expect(store.panelsError()).toContain("unexpected parameter target");

    const panel = makePanel({
      asset_epoch: "ep-1",
      methods: ["usage.get"],
    });
    const opened = await store.openPanel(panel);
    expect(opened.methods).toEqual(["usage.get"]);

    // Fail-closed: calling a session panel method without services.list metadata rejects instead of stripping session_id
    const ac = new AbortController();
    await expect(
      store.callPanelMethod(
        opened.instance_id,
        "usage.get",
        {},
        {
          signal: ac.signal,
          instanceId: opened.instance_id,
          connectionGeneration: store.connectionGeneration(),
          viewGeneration: 0,
          mountGeneration: "ep-1",
          binding: {
            scope: "session",
            plugin: panel.plugin,
            panel_id: panel.panel_id,
            instance_id: opened.instance_id,
            mount_generation: "ep-1",
            session_id: "s1",
            session_epoch: "ep1",
          },
        },
        panel,
      ),
    ).rejects.toMatchObject({ code: "service_metadata_unavailable" });

    store.stop();
  });

  test("applies per-method session_id/expected_epoch scoping, surfaces server stale_session, and restores active sessionPanels if deleteSession fails", async () => {
    let ws!: MockSocket;
    let sessionDeletePendingResolve = null as (() => void) | null;
    const sentMethods: Array<{ method: string; params: Record<string, unknown> | undefined }> = [];

    let catalogMethods = ["mcp.list_servers", "options.get", "usage.get", "spill.read", "message.append"];
    let catalogRemoved = false;
    let returnStaleEpoch = false;
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => {
        ws = new MockSocket((msg, emit) => {
          const reply = (result: unknown) => emit({ jsonrpc: "2.0", id: msg.id, result });
          if (msg.method === "initialize") {
            reply({
              protocol_version: "3.2",
              server: { name: "mare", version: "1.1.0" },
              capabilities: {
                methods: ["services.list", "webserver.list_panels", "mcp.list_servers", "options.get", "usage.get", "spill.read", "message.append"],
                callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
              },
              session: { session_id: "s1", session_epoch: "ep1", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 },
            });
          } else if (msg.method === "ui.attach") {
            reply({ session_id: "s1", session_epoch: "ep1", responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } });
          } else if (msg.method === "events.subscribe") {
            reply({
              mode: "live",
              session_epoch: msg.params?.session_id === "s2" ? "ep2" : "ep1",
              seq: 1,
            });
          } else if (msg.method === "session.list_items") {
            reply({ data: [] });
          } else if (msg.method === "services.list") {
            reply({
              data: [
                {
                  name: "mcp",
                  methods: { list_servers: { scope: "host", parameters: { type: "object", properties: {} } } },
                },
                {
                  name: "options",
                  methods: {
                    get: { scope: "host", parameters: { type: "object", properties: { session_id: { type: "string" } } } },
                  },
                },
                {
                  name: "usage",
                  methods: {
                    get: { scope: "session", parameters: { type: "object", properties: { session_id: { type: "string" }, expected_epoch: { type: "string" } } } },
                  },
                },
                {
                  name: "spill",
                  methods: {
                    read: { scope: "session", parameters: { type: "object", properties: { session_id: { type: "string" }, expected_epoch: { type: "string" } } } },
                  },
                },
                {
                  name: "message",
                  methods: {
                    append: { scope: "session", parameters: { type: "object", properties: { session_id: { type: "string" }, expected_epoch: { type: "string" } } } },
                  },
                },
              ],
            });
          } else if (msg.method === "webserver.list_panels") {
            reply({
              data: catalogRemoved
                ? []
                : [
                    makePanel({
                      plugin: "multi-cap",
                      panel_id: "main",
                      slot: "main",
                      scope: "session",
                      asset_epoch: "ep-mc-1",
                      methods: catalogMethods,
                    }),
                  ],
            });
          } else if (msg.method === "session.load") {
            // Leave pending to test disconnect resetting sessionLoading
            return;
          } else if (msg.method === "session.delete") {
            sessionDeletePendingResolve = () =>
              emit({
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32000, message: "session busy", data: { code: "session_busy" } },
              });
          } else if (
            msg.method === "mcp.list_servers" ||
            msg.method === "options.get" ||
            msg.method === "usage.get" ||
            msg.method === "spill.read" ||
            msg.method === "message.append"
          ) {
            sentMethods.push({ method: msg.method, params: msg.params });
            if (returnStaleEpoch && msg.method === "usage.get") {
              emit({
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32000, message: "stale session epoch", data: { code: "stale_session" } },
              });
              return;
            }
            reply({ ok: true });
          } else {
            reply({});
          }
        });
        return ws;
      },
      probeAuth: async () => true,
    });

    store.start();
    await Bun.sleep(0);
    ws.emitOpen();
    await Bun.sleep(30);

    const panel = store.sessionPanels()[0]!;
    const opened = await store.openPanel(panel);
    const ac = new AbortController();
    const ctx = {
      signal: ac.signal,
      instanceId: opened.instance_id,
      connectionGeneration: store.connectionGeneration(),
      viewGeneration: 0,
      mountGeneration: "ep-mc-1",
      binding: {
        scope: "session" as const,
        plugin: panel.plugin,
        panel_id: panel.panel_id,
        instance_id: opened.instance_id,
        mount_generation: "ep-mc-1",
        session_id: "s1",
        session_epoch: "ep1",
      },
    };

    // Scope::Host method (mcp.list_servers): neither session_id nor expected_epoch
    await store.callPanelMethod(opened.instance_id, "mcp.list_servers", { include_tools: true }, ctx, panel);
    expect(sentMethods.at(-1)).toEqual({
      method: "mcp.list_servers",
      params: { include_tools: true },
    });

    // Session-named method without expected_epoch (options.get): session_id ONLY
    await store.callPanelMethod(opened.instance_id, "options.get", { keys: ["theme"] }, ctx, panel);
    expect(sentMethods.at(-1)).toEqual({
      method: "options.get",
      params: { keys: ["theme"], session_id: "s1" },
    });

    // Epoch-guarded Scope::Session methods (usage.get, spill.read, message.append): both session_id and expected_epoch
    for (const m of ["usage.get", "spill.read", "message.append"] as const) {
      await store.callPanelMethod(opened.instance_id, m, {}, ctx, panel);
      expect(sentMethods.at(-1)).toEqual({
        method: m,
        params: { session_id: "s1", expected_epoch: "ep1" },
      });
    }

    // Server-enforced stale_session errors surface cleanly as PanelSdkError
    returnStaleEpoch = true;
    await expect(
      store.callPanelMethod(opened.instance_id, "usage.get", {}, ctx, panel),
    ).rejects.toMatchObject({ code: "stale_session" });
    returnStaleEpoch = false;

    // Live catalog narrowing followed by remounted instance rejects expired grants
    catalogMethods = ["usage.get"];
    ws.emit({
      jsonrpc: "2.0",
      method: "webserver/panels-changed",
      params: { revision: 2, session_id: "s1", reason: "grants_narrowed", asset_epoch: "ep-mc-1" },
    });
    await Bun.sleep(25);
    const narrowedPanel = store.sessionPanels()[0]!;
    const narrowedOpened = await store.openPanel(narrowedPanel);
    await expect(
      store.callPanelMethod(
        narrowedOpened.instance_id,
        "spill.read",
        {},
        {
          ...ctx,
          instanceId: narrowedOpened.instance_id,
          binding: { ...ctx.binding, instance_id: narrowedOpened.instance_id },
        },
        narrowedPanel,
      ),
    ).rejects.toMatchObject({ code: "method_not_allowed" });

    // Failed active deleteSession keeps activeSession non-null while in-flight and restores sessionPanels on error
    const delPromise = store.deleteSession("s1");
    expect(store.activeSession()?.session_id).toBe("s1");
    expect(store.sessionPanels()).toEqual([]);
    await Bun.sleep(5);
    sessionDeletePendingResolve?.();
    await delPromise;
    await Bun.sleep(25);
    expect(store.activeSession()?.session_id).toBe("s1");
    expect(store.sessionPanels().length).toBe(1);

    // Removing the panel from the live catalog causes callPanelMethod to reject with panel_unavailable
    catalogRemoved = true;
    ws.emit({
      jsonrpc: "2.0",
      method: "webserver/panels-changed",
      params: { revision: 3, session_id: "s1", reason: "panel_unregistered" },
    });
    await Bun.sleep(25);
    await expect(
      store.callPanelMethod(opened.instance_id, "usage.get", {}, ctx, panel),
    ).rejects.toMatchObject({ code: "panel_unavailable" });

    // Disconnecting mid-switchSession must reset sessionLoading cleanly to false
    const pendingSwitch = store.switchSession("s2");
    expect(store.sessionLoading()).toBe(true);
    ws.emitClose();
    await pendingSwitch;
    expect(store.sessionLoading()).toBe(false);

    // store.stop mid-switchSession must also reset sessionLoading cleanly to false
    store.start();
    await Bun.sleep(0);
    ws.emitOpen();
    await Bun.sleep(25);
    const pendingStopSwitch = store.switchSession("s2");
    expect(store.sessionLoading()).toBe(true);
    store.stop();
    await pendingStopSwitch;
    expect(store.sessionLoading()).toBe(false);
  });
});

describe("InspectorPane & App panel provenance/gating UI", () => {
  test("renders ready and unavailable panels with nested provenance, prose unavailable reasons, panelsError, persistent Open/Close button, and region focus return", async () => {
    const assets: WebAssetInfo[] = [
      {
        asset_id: "asset-pin-1",
        dir: "plugins/pin-plugin/dist",
        content_hash_status: "matched",
        prefix: "/_mare/assets/v1/pin",
        plugin: "pin-plugin",
        asset_epoch: "ep-pin-1",
        provenance_status: "commit_pin",
        commit: COMMIT_A,
        locked_commit: COMMIT_A,
        dist_digest: DIGEST_A,
        dirty: false,
        local: false,
      },
      {
        asset_id: "asset-dev-1",
        dir: "plugins/dev-plugin/dist",
        content_hash_status: "skipped",
        prefix: "/_mare/assets/v1/dev",
        plugin: "dev-plugin",
        asset_epoch: "ep-dev-1",
        provenance_status: "local_dev",
        local: true,
        dirty: true,
        commit: COMMIT_A,
        dist_digest: DIGEST_B,
      },
      {
        asset_id: "asset-bad-1",
        dir: "plugins/bad-plugin/dist",
        content_hash_status: "mismatch",
        prefix: "/_mare/assets/v1/bad",
        plugin: "bad-plugin",
        asset_epoch: "ep-bad-1",
        provenance_status: "mismatch",
        commit: COMMIT_A,
        locked_commit: COMMIT_B,
        dist_digest: DIGEST_B,
      },
    ];

    const panels: PanelView[] = [
      makePanel({
        plugin: "rel-plugin",
        panel_id: "usage",
        title: "Session Usage",
        slot: "inspector",
        scope: "session",
        asset_epoch: "ep-rel-1",
        dist_digest: DIGEST_A,
        provenance: {
          status: "release_verified",
          release_tag: "v1.2.3",
          source_commit: SOURCE_COMMIT,
          commit: COMMIT_A,
          locked_commit: COMMIT_A,
          dirty: false,
          local: false,
        },
        ready: true,
      }),
      makePanel({
        plugin: "pin-plugin",
        panel_id: "pin",
        title: "Pinned Tool",
        slot: "main",
        scope: "host",
        asset_epoch: "ep-pin-1",
        ready: false,
        unavailable_reason: "missing active session kernel for required service 'metrics'",
      }),
      makePanel({
        plugin: "dev-plugin",
        panel_id: "admin",
        title: "Dev Admin",
        slot: "inspector",
        scope: "host",
        asset_epoch: "ep-dev-1",
        dist_digest: DIGEST_B,
        ready: false,
        unavailable_reason: "requires permission to open",
      }),
      makePanel({
        plugin: "bad-plugin",
        panel_id: "broken",
        title: "Drifted Panel",
        slot: "inspector",
        scope: "host",
        asset_epoch: "ep-bad-1",
        dist_digest: DIGEST_B,
        ready: false,
        unavailable_reason: "integrity_failed: digest mismatch",
      }),
    ];

    const [activeInspectorKey, setActiveInspectorKey] = createSignal<string | null>(null);
    const root = mount(() => (
      <InspectorPane
        open={true}
        activeTab="runtime"
        onTabChange={() => {}}
        onClose={() => {}}
        entries={[]}
        subagents={[]}
        pendingApprovalsCount={0}
        usage={null}
        model={null}
        effort={null}
        modelScope="global"
        effortScope="global"
        permission={{ preset: "auto" }}
        uiResponder={true}
        session={{
          session_id: "s1",
          session_epoch: "ep1",
          cwd: "/repo",
          loaded: true,
          created_at_ms: 1,
          updated_at_ms: 1,
        }}
        hostStatus={null}
        serverInfo={{ name: "mare", version: "1.1.0" }}
        protocolVersion="3.1"
        panelsSupported={true}
        panelsError="Catalog refresh failed: invalid_params"
        panels={panels}
        webAssets={assets}
        activeInspectorPanel={panels.find((p) => `${p.plugin}:${p.panel_id}` === activeInspectorKey()) ?? null}
        selectedInspectorPanel={panels.find((p) => `${p.plugin}:${p.panel_id}` === activeInspectorKey()) ?? null}
        onOpenPanel={(p) => setActiveInspectorKey(`${p.plugin}:${p.panel_id}`)}
        onCloseInspectorPanel={() => setActiveInspectorKey(null)}
      />
    ));

    // Panels error alert renders cleanly
    expect(root.querySelector("[data-component='panels-error']")?.textContent).toContain("invalid_params");

    // Verify all provenance badges, asset_epoch gen pill, dist_digest, and unavailable reasons appear
    const statuses = Array.from(root.querySelectorAll("[data-provenance-status]")).map((el) =>
      el.getAttribute("data-provenance-status"),
    );
    expect(statuses).toContain("release_verified");
    expect(statuses).toContain("commit_pin");
    expect(statuses).toContain("local_dev");
    expect(statuses).toContain("mismatch");

    expect(root.textContent).toContain("v1.2.3");
    expect(root.textContent).toContain("ep-rel-1");
    expect(root.textContent).toContain("missing active session kernel");
    expect(root.textContent).toContain("requires permission to open");
    expect(root.textContent).toContain("integrity_failed: digest mismatch");

    // Only the ready panel has an Open button; unavailable panels never mount iframes
    const openBtns = root.querySelectorAll("[data-action='open-panel-entry']");
    expect(openBtns.length).toBe(1);
    expect(root.querySelectorAll("iframe").length).toBe(0);

    // Clicking Open keeps the SAME DOM <button> element connected as Close (for releaseFocus target preservation)
    const persistentBtn = openBtns[0] as HTMLButtonElement;
    persistentBtn.click();
    await Bun.sleep(10);
    expect(persistentBtn.isConnected).toBe(true);
    expect(persistentBtn.getAttribute("data-action")).toBe("close-panel-entry");

    // Inspector slot has accessible region semantics and returns focus to persistentBtn when closed
    const slotRegion = root.querySelector("[data-panel-slot='inspector']");
    expect(slotRegion?.getAttribute("role")).toBe("region");
    expect(slotRegion?.getAttribute("aria-label")).toContain("Session Usage");

    const slotCloseBtn = slotRegion?.querySelector("button[aria-label='Close inspector panel']") as HTMLButtonElement | null;
    expect(slotCloseBtn).not.toBeNull();
    slotCloseBtn?.click();
    await Bun.sleep(10);
    expect(document.activeElement).toBe(persistentBtn);
    expect(persistentBtn.getAttribute("data-action")).toBe("open-panel-entry");
  });

  test("App shows panel runtime unavailable message gracefully on legacy hosts without webserver.list_panels", async () => {
    let ws!: MockSocket;
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => {
        ws = new MockSocket((msg, emit) => {
          const reply = (result: unknown) => emit({ jsonrpc: "2.0", id: msg.id, result });
          if (msg.method === "initialize") {
            reply({
              protocol_version: "3.0",
              server: { name: "mare", version: "1.0.0" },
              capabilities: { methods: ["session.list"], callbacks: { callbacks: false, ui: true, approvals: true, elicitation: true } },
              session: { session_id: "s1", session_epoch: "ep1", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 },
            });
          } else if (msg.method === "ui.attach") {
            reply({ session_id: "s1", session_epoch: "ep1", responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } });
          } else if (msg.method === "events.subscribe") {
            reply({
              mode: "live",
              session_epoch: msg.params?.session_id === "s2" ? "ep2" : "ep1",
              seq: 1,
            });
          } else if (msg.method === "session.list_items") {
            reply({ data: [] });
          } else {
            reply({});
          }
        });
        return ws;
      },
      probeAuth: async () => true,
    });

    const root = mount(() => <App store={store} />);
    await Bun.sleep(0);
    ws.emitOpen();
    await Bun.sleep(30);

    // Must not call webserver.list_panels when host doesn't advertise it
    expect(ws.sent.some((m) => m.method === "webserver.list_panels")).toBe(false);
    expect(store.panelsSupported()).toBe(false);

    // Open Runtime tab in Inspector
    const runtimeTab = root.querySelector("#inspector-tab-runtime") as HTMLElement | null;
    if (runtimeTab) {
      runtimeTab.click();
      await Bun.sleep(10);
      expect(root.querySelector("[data-component='panels-empty']")?.textContent).toContain(
        "Panel runtime is unavailable",
      );
    }
    store.stop();
  });

  test("App unkeyed main panel Show keeps active PanelHost DOM intact across unrelated catalog refreshes", async () => {
    let ws!: MockSocket;
    let includeExtraPanel = false;
    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => {
        ws = new MockSocket((msg, emit) => {
          const reply = (result: unknown) => emit({ jsonrpc: "2.0", id: msg.id, result });
          if (msg.method === "initialize") {
            reply({
              protocol_version: "3.1",
              server: { name: "mare", version: "1.1.0" },
              capabilities: {
                methods: ["webserver.list_panels"],
                callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
              },
              session: { session_id: "s1", session_epoch: "ep1", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 },
            });
          } else if (msg.method === "ui.attach") {
            reply({ session_id: "s1", session_epoch: "ep1", responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } });
          } else if (msg.method === "events.subscribe") {
            reply({
              mode: "live",
              session_epoch: msg.params?.session_id === "s2" ? "ep2" : "ep1",
              seq: 1,
            });
          } else if (msg.method === "session.list_items") {
            reply({ data: [] });
          } else if (msg.method === "webserver.list_panels") {
            const list = [
              makePanel({
                plugin: "ci-fixture-panel",
                panel_id: "overview",
                title: "Stable Main Panel",
                slot: "main",
                scope: "session",
                asset_epoch: "ep-stable-1",
              }),
            ];
            if (includeExtraPanel) {
              list.push(
                makePanel({
                  plugin: "other-plugin",
                  panel_id: "extra",
                  title: "Sibling Panel",
                  slot: "inspector",
                  scope: "host",
                  asset_epoch: "ep-extra-1",
                }),
              );
            }
            reply({ data: list });
          } else {
            reply({});
          }
        });
        return ws;
      },
      probeAuth: async () => true,
    });

    const root = mount(() => <App store={store} />);
    await Bun.sleep(0);
    ws.emitOpen();
    await Bun.sleep(30);

    store.openPanelInSlot(store.sessionPanels()[0]!);
    await Bun.sleep(20);
    const slotBefore = root.querySelector("[data-panel-slot='main']");
    const hostBefore = root.querySelector("[data-panel-slot='main'] [data-component='panel-host']");
    expect(slotBefore).not.toBeNull();
    expect(hostBefore).not.toBeNull();

    // Trigger unrelated catalog refresh replacing PanelView references without changing mountIdentity
    includeExtraPanel = true;
    ws.emit({
      jsonrpc: "2.0",
      method: "webserver/panels-changed",
      params: { revision: 2, reason: "sibling_added" },
    });
    await Bun.sleep(30);

    const slotAfter = root.querySelector("[data-panel-slot='main']");
    const hostAfter = root.querySelector("[data-panel-slot='main'] [data-component='panel-host']");
    expect(store.panels().length).toBe(2);
    expect(slotAfter === slotBefore).toBe(true);
    expect(hostAfter === hostBefore).toBe(true);

    store.stop();
  });

  test("InspectorPane preserves launcher button across catalog refresh for releaseFocus, and resolvePanelProvenance prefers matching asset_epoch", async () => {
    const multiAssets: WebAssetInfo[] = [
      {
        asset_id: "asset-old",
        dir: "plugins/shared-plugin/dist",
        content_hash_status: "skipped",
        prefix: "/panels/old",
        plugin: "shared-plugin",
        asset_epoch: "ep-old",
        provenance_status: "local_dev",
        local: true,
        dirty: true,
      },
      {
        asset_id: "asset-rel",
        dir: "plugins/shared-plugin/dist",
        content_hash_status: "matched",
        prefix: "/panels/rel",
        plugin: "shared-plugin",
        asset_epoch: "ep-rel",
        provenance_status: "release_verified",
        release_tag: "v2.0.0",
        source_commit: SOURCE_COMMIT,
        commit: COMMIT_A,
        locked_commit: COMMIT_A,
        dirty: false,
        local: false,
      },
    ];
    const [panels, setPanels] = createSignal<PanelView[]>([
      makePanel({
        plugin: "shared-plugin",
        panel_id: "multi",
        title: "Multi Mount Panel",
        slot: "inspector",
        scope: "host",
        asset_epoch: "ep-rel",
      }),
      makePanel({
        plugin: "pluginB",
        panel_id: "panelB",
        title: "Second Inspector Panel",
        slot: "inspector",
        scope: "host",
        asset_epoch: "ep-old",
      }),
    ]);

    expect(resolvePanelProvenance(panels()[0]!, multiAssets).status).toBe("release_verified");
    expect(resolvePanelProvenance(panels()[0]!, multiAssets).summary).toContain("v2.0.0");

    const [activeKey, setActiveKey] = createSignal<string | null>(null);
    const root = mount(() => (
      <InspectorPane
        open={true}
        activeTab="runtime"
        onTabChange={() => {}}
        onClose={() => {}}
        entries={[]}
        subagents={[]}
        pendingApprovalsCount={0}
        usage={null}
        model={null}
        effort={null}
        modelScope="global"
        effortScope="global"
        permission={{ preset: "auto" }}
        uiResponder={true}
        session={null}
        hostStatus={null}
        serverInfo={{ name: "mare", version: "1.1.0" }}
        protocolVersion="3.1"
        panelsSupported={true}
        panels={panels()}
        webAssets={multiAssets}
        activeInspectorPanel={panels().find((p) => `${p.plugin}:${p.panel_id}` === activeKey()) ?? null}
        selectedInspectorPanel={panels().find((p) => `${p.plugin}:${p.panel_id}` === activeKey()) ?? null}
        onOpenPanel={(p) => setActiveKey(`${p.plugin}:${p.panel_id}`)}
        onCloseInspectorPanel={() => setActiveKey(null)}
      />
    ));

    const launcherBefore = root.querySelector("[data-panel-launcher='shared-plugin:multi']") as HTMLButtonElement | null;
    expect(launcherBefore).not.toBeNull();
    launcherBefore!.click();
    await Bun.sleep(10);

    // Replace PanelView array with a brand-new object reference for the same panel
    setPanels([
      makePanel({
        plugin: "shared-plugin",
        panel_id: "multi",
        title: "Multi Mount Panel Refreshed",
        slot: "inspector",
        scope: "host",
        asset_epoch: "ep-rel",
      }),
      makePanel({
        plugin: "pluginB",
        panel_id: "panelB",
        title: "Second Inspector Panel",
        slot: "inspector",
        scope: "host",
        asset_epoch: "ep-old",
      }),
    ]);
    await Bun.sleep(15);

    const launcherAfter = root.querySelector("[data-panel-launcher='shared-plugin:multi']") as HTMLButtonElement | null;
    expect(launcherAfter === launcherBefore).toBe(true);
    expect(launcherBefore!.isConnected).toBe(true);
    expect(root.textContent).toContain("Multi Mount Panel Refreshed");

    // Closing the inspector panel slot focuses the live launcher button
    const closeBtn = root.querySelector("button[aria-label='Close inspector panel']") as HTMLButtonElement | null;
    closeBtn?.click();
    await Bun.sleep(10);
    expect(document.activeElement).toBe(launcherBefore);

    // Opening Panel B externally (e.g. via Command Palette) must clear Panel A's stale trigger
    // and focus Panel B's launcher on close rather than Panel A's
    setActiveKey("pluginB:panelB");
    await Bun.sleep(15);
    const launcherB = root.querySelector("[data-panel-launcher='pluginB:panelB']") as HTMLButtonElement | null;
    expect(launcherB).not.toBeNull();
    const closeBtnB = root.querySelector("button[aria-label='Close inspector panel']") as HTMLButtonElement | null;
    closeBtnB?.click();
    await Bun.sleep(10);
    expect(document.activeElement).toBe(launcherB);
  });

  test("PanelHost closes opened instance once on post-open errors, stale_mount, createBridge throw, abort before mount, and post-create abort", async () => {
    const closed: Array<{ instanceId: string; reason: string }> = [];
    const closedFor = (id: string) => closed.filter((entry) => entry.instanceId === id);

    // 1. Missing entry_url after openPanel resolves closes the opened instance once
    mount(() => (
      <PanelHost
        panel={makePanel({ entry_url: "/panels/ok.html" })}
        sessionId="s1"
        sessionEpoch="ep1"
        theme={null}
        connectionGeneration={1}
        exactParentOrigin={ORIGIN}
        openPanel={async () => ({
          instance_id: "leak-url-1",
          mount_generation: "mg-1",
          entry_url: "",
          methods: ["usage.get"],
        })}
        closePanel={(instanceId, reason) => {
          closed.push({ instanceId, reason });
        }}
      />
    ));
    await Bun.sleep(20);
    expect(closedFor("leak-url-1")).toEqual([
      { instanceId: "leak-url-1", reason: "invalid_entry_url" },
    ]);

    // 2. Mount generation mismatch after openPanel resolves closes the opened instance once
    mount(() => (
      <PanelHost
        panel={makePanel({ asset_epoch: "mg-expected" })}
        sessionId="s1"
        sessionEpoch="ep1"
        theme={null}
        connectionGeneration={1}
        exactParentOrigin={ORIGIN}
        openPanel={async () => ({
          instance_id: "leak-gen-1",
          mount_generation: "mg-wrong",
          entry_url: "/panels/ok.html",
          methods: ["usage.get"],
        })}
        closePanel={(instanceId, reason) => {
          closed.push({ instanceId, reason });
        }}
      />
    ));
    await Bun.sleep(20);
    expect(closedFor("leak-gen-1")).toEqual([
      { instanceId: "leak-gen-1", reason: "stale_mount" },
    ]);

    // 3. createBridge throw after openPanel resolves closes the opened instance once
    mount(() => (
      <PanelHost
        panel={makePanel()}
        sessionId="s1"
        sessionEpoch="ep1"
        theme={null}
        connectionGeneration={1}
        exactParentOrigin={ORIGIN}
        openPanel={async () => ({
          instance_id: "leak-bridge-1",
          mount_generation: "mg-1",
          entry_url: "/panels/ok.html",
          methods: ["usage.get"],
        })}
        createBridge={() => {
          throw new Error("bridge boom");
        }}
        closePanel={(instanceId, reason) => {
          closed.push({ instanceId, reason });
        }}
      />
    ));
    await Bun.sleep(20);
    expect(closedFor("leak-bridge-1")).toEqual([
      { instanceId: "leak-bridge-1", reason: "open_failed" },
    ]);

    // 4. Unmount/abort while openPanel is in-flight closes the resolved instance once
    let resolveInflight!: (res: {
      instance_id: string;
      mount_generation: string;
      entry_url: string;
      methods: string[];
    }) => void;
    const [show, setShow] = createSignal(true);
    mount(() => (
      <>
        {show() ? (
          <PanelHost
            panel={makePanel()}
            sessionId="s1"
            sessionEpoch="ep1"
            theme={null}
            connectionGeneration={1}
            exactParentOrigin={ORIGIN}
            openPanel={() =>
              new Promise((resolve) => {
                resolveInflight = resolve;
              })
            }
            closePanel={(instanceId, reason) => {
              closed.push({ instanceId, reason });
            }}
          />
        ) : null}
      </>
    ));
    await Bun.sleep(5);
    setShow(false);
    resolveInflight({
      instance_id: "leak-abort-1",
      mount_generation: "mg-1",
      entry_url: "/panels/ok.html",
      methods: ["usage.get"],
    });
    await Bun.sleep(20);
    expect(closedFor("leak-abort-1")).toEqual([
      { instanceId: "leak-abort-1", reason: "aborted_before_mount" },
    ]);

    // 5. Post-createBridge abort where custom bridge synchronously emits onCloseInstance inside dispose
    // must invoke closePanel exactly once for the opened instance
    const [showPostCreate, setShowPostCreate] = createSignal(true);
    mount(() => (
      <>
        {showPostCreate() ? (
          <PanelHost
            panel={makePanel()}
            sessionId="s1"
            sessionEpoch="ep1"
            theme={null}
            connectionGeneration={1}
            exactParentOrigin={ORIGIN}
            openPanel={async () => ({
              instance_id: "leak-post-create-1",
              mount_generation: "mg-1",
              entry_url: "/panels/ok.html",
              methods: ["usage.get"],
            })}
            createBridge={(opts) => {
              const iframe = document.createElement("iframe");
              setShowPostCreate(false);
              return {
                iframe,
                contentWindow: null,
                instanceId: opts.binding.instance_id,
                mountGeneration: opts.binding.mount_generation,
                connectionGeneration: opts.connectionGeneration,
                viewGeneration: opts.viewGeneration,
                state: "handshaking",
                ready: Promise.resolve(),
                updateTheme: () => false,
                updateLocale: () => false,
                dispose: async (reason = "disposed") => {
                  opts.onCloseInstance?.({
                    instanceId: opts.binding.instance_id,
                    reason,
                  });
                },
              };
            }}
            closePanel={(instanceId, reason) => {
              closed.push({ instanceId, reason });
            }}
          />
        ) : null}
      </>
    ));
    await Bun.sleep(20);
    expect(closedFor("leak-post-create-1")).toEqual([
      { instanceId: "leak-post-create-1", reason: "aborted_before_mount" },
    ]);
  });

  test("PanelIcon renders crisp distinct icons for clock, users, checklist, and workflow", () => {
    const defaultRoot = mount(() => <PanelIcon />);
    const defaultSvg = defaultRoot.querySelector("svg")?.outerHTML ?? "";
    expect(defaultSvg).not.toBe("");

    for (const iconName of ["clock", "users", "checklist", "workflow", "list"]) {
      const root = mount(() => <PanelIcon icon={iconName} size={16} />);
      const svg = root.querySelector("svg");
      expect(svg, `PanelIcon(${iconName})`).not.toBeNull();
      expect(svg!.outerHTML, `PanelIcon(${iconName}) should not fall back to Puzzle`).not.toBe(
        defaultSvg,
      );
    }
  });
});

describe("Dynamic services.list panel RPC routing", () => {
  test("derives session_id and expected_epoch dynamically from services.list across official & mixed-scope plugin services", async () => {
    let ws!: MockSocket;
    let reloadDynamicAdded = false;
    const calledRpcs: Array<{ method: string; params: Record<string, unknown> | undefined }> = [];

    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => {
        ws = new MockSocket((msg, emit) => {
          const reply = (result: unknown) => emit({ jsonrpc: "2.0", id: msg.id, result });
          if (msg.method === "initialize") {
            reply({
              protocol_version: "3.1",
              server: { name: "mare", version: "1.2.0" },
              capabilities: {
                methods: [
                  "services.list",
                  "webserver.list_panels",
                  "todo.snapshot",
                  "workflows.snapshot",
                  "workflows.inspect",
                  "workflows.tool_name",
                  "terminals.snapshot",
                  "terminals.list",
                  "team.snapshot",
                  "schedule.snapshot",
                  "schedule.control",
                  "schedule.view",
                  "schedule.history",
                  "schedule.toggle_durable",
                  "custom.host_sid_only",
                  "dynamic.inspect",
                ],
                callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
              },
              session: {
                session_id: "s1",
                session_epoch: "ep1",
                cwd: "/repo",
                loaded: true,
                created_at_ms: 1,
                updated_at_ms: 1,
              },
            });
          } else if (msg.method === "ui.attach") {
            reply({
              session_id: "s1",
              session_epoch: "ep1",
              responder: true,
              takeover: [],
              snapshot: { widgets: [], statuses: [], overlays: [] },
            });
          } else if (msg.method === "events.subscribe") {
            reply({ mode: "live", session_epoch: "ep1", seq: 1 });
          } else if (msg.method === "services.list") {
            reply({
              data: [
                {
                  name: "todo",
                  methods: {
                    snapshot: {
                      scope: "session",
                      parameters: {
                        type: "object",
                        properties: {
                          session_id: { type: "string" },
                          expected_epoch: { type: "string" },
                        },
                      },
                    },
                  },
                },
                {
                  name: "workflows",
                  methods: {
                    tool_name: {
                      scope: "host",
                      parameters: { type: "object", properties: {} },
                    },
                    snapshot: {
                      scope: "session",
                      parameters: { type: "object", properties: {} },
                    },
                    inspect: {
                      scope: "session",
                      parameters: {
                        type: "object",
                        properties: {
                          run_id: { type: "string" },
                          session_id: { type: "string" },
                          expected_epoch: { type: "string" },
                        },
                      },
                    },
                  },
                },
                {
                  name: "terminals",
                  methods: {
                    list: { scope: "host", parameters: { type: "object", properties: {} } },
                    snapshot: { scope: "session", parameters: { type: "object", properties: {} } },
                  },
                },
                {
                  name: "team",
                  methods: {
                    snapshot: { scope: "session", parameters: { type: "object", properties: {} } },
                  },
                },
                {
                  name: "schedule",
                  methods: {
                    snapshot: { scope: "session", parameters: { type: "object", properties: {} } },
                    control: { scope: "session", parameters: { type: "object", properties: {} } },
                    view: { scope: "host", parameters: { type: "object", properties: { request: { type: "object" } } } },
                    history: { scope: "host", parameters: { type: "object", properties: { request: { type: "object" } } } },
                    toggle_durable: { scope: "host", parameters: { type: "object", properties: { id: { type: "string" } } } },
                  },
                },
                {
                  name: "custom",
                  methods: {
                    host_sid_only: {
                      scope: "host",
                      parameters: {
                        type: "object",
                        properties: { session_id: { type: "string" } },
                      },
                    },
                  },
                },
                ...(reloadDynamicAdded
                  ? [
                      {
                        name: "dynamic",
                        methods: {
                          inspect: {
                            scope: "session",
                            parameters: {
                              type: "object",
                              properties: {
                                session_id: { type: "string" },
                                expected_epoch: { type: "string" },
                              },
                            },
                          },
                        },
                      },
                    ]
                  : []),
              ],
            });
          } else if (msg.method === "webserver.list_panels") {
            reply({
              data: [
                makePanel({
                  plugin: "official-panels",
                  panel_id: "hub",
                  slot: "main",
                  scope: "session",
                  asset_epoch: "ep-hub-1",
                  methods: [
                    "todo.snapshot",
                    "workflows.tool_name",
                    "workflows.snapshot",
                    "workflows.inspect",
                    "terminals.list",
                    "terminals.snapshot",
                    "team.snapshot",
                    "schedule.snapshot",
                    "schedule.control",
                    "schedule.view",
                    "schedule.history",
                    "schedule.toggle_durable",
                    "custom.host_sid_only",
                    ...(reloadDynamicAdded ? ["dynamic.inspect"] : []),
                  ],
                }),
              ],
            });
          } else if (
            typeof msg.method === "string" &&
            (msg.method.startsWith("todo.") ||
              msg.method.startsWith("workflows.") ||
              msg.method.startsWith("terminals.") ||
              msg.method.startsWith("team.") ||
              msg.method.startsWith("schedule.") ||
              msg.method.startsWith("custom.") ||
              msg.method.startsWith("dynamic."))
          ) {
            calledRpcs.push({ method: msg.method, params: msg.params });
            reply({ ok: true });
          } else {
            reply({});
          }
        });
        return ws;
      },
      probeAuth: async () => true,
    });

    store.start();
    await Bun.sleep(0);
    ws.emitOpen();
    await Bun.sleep(40);

    let panel = store.sessionPanels()[0]!;
    const ac = new AbortController();
    const makeCtx = (instanceId: string) => ({
      signal: ac.signal,
      instanceId,
      connectionGeneration: store.connectionGeneration(),
      viewGeneration: 0,
      mountGeneration: "ep-hub-1",
      binding: {
        scope: "session" as const,
        plugin: panel.plugin,
        panel_id: panel.panel_id,
        instance_id: instanceId,
        mount_generation: "ep-hub-1",
        session_id: "s1",
        session_epoch: "ep1",
      },
    });

    const opened = await store.openPanel(panel);
    const ctx = makeCtx(opened.instance_id);

    // Session-scoped service methods inject both session_id and expected_epoch
    for (const sessionMethod of [
      "todo.snapshot",
      "workflows.snapshot",
      "workflows.inspect",
      "terminals.snapshot",
      "team.snapshot",
      "schedule.snapshot",
      "schedule.control",
    ]) {
      await store.callPanelMethod(opened.instance_id, sessionMethod, { probe: 1 }, ctx, panel);
      expect(calledRpcs.at(-1), sessionMethod).toEqual({
        method: sessionMethod,
        params: { probe: 1, session_id: "s1", expected_epoch: "ep1" },
      });
    }

    // Host-scoped methods in mixed services keep host scope (no session_id/expected_epoch)
    for (const hostMethod of [
      "workflows.tool_name",
      "terminals.list",
      "schedule.view",
      "schedule.history",
      "schedule.toggle_durable",
    ]) {
      await store.callPanelMethod(opened.instance_id, hostMethod, { arg: "x" }, ctx, panel);
      expect(calledRpcs.at(-1), hostMethod).toEqual({
        method: hostMethod,
        params: { arg: "x" },
      });
    }

    // Host-scoped method declaring session_id in parameters.properties injects session_id ONLY
    await store.callPanelMethod(opened.instance_id, "custom.host_sid_only", { q: 1 }, ctx, panel);
    expect(calledRpcs.at(-1)).toEqual({
      method: "custom.host_sid_only",
      params: { q: 1, session_id: "s1" },
    });

    // Dynamic catalog update after plugin reload resolves newly added session service
    reloadDynamicAdded = true;
    ws.emit({
      jsonrpc: "2.0",
      method: "webserver/panels-changed",
      params: { revision: 2, session_id: "s1", reason: "reload" },
    });
    await Bun.sleep(40);
    panel = store.sessionPanels()[0]!;
    const reopened = await store.openPanel(panel);
    await store.callPanelMethod(
      reopened.instance_id,
      "dynamic.inspect",
      { id: "run-1" },
      makeCtx(reopened.instance_id),
      panel,
    );
    expect(calledRpcs.at(-1)).toEqual({
      method: "dynamic.inspect",
      params: { id: "run-1", session_id: "s1", expected_epoch: "ep1" },
    });

    // Passing matching session_epoch to a session_and_epoch method must strip session_epoch on the wire
    await store.callPanelMethod(
      reopened.instance_id,
      "todo.snapshot",
      { session_epoch: "ep1" },
      makeCtx(reopened.instance_id),
      panel,
    );
    expect(calledRpcs.at(-1)).toEqual({
      method: "todo.snapshot",
      params: { session_id: "s1", expected_epoch: "ep1" },
    });

    store.stop();
  });

  test("re-fetches services.list when webserver/panels-changed arrives mid-flight or during session switch", async () => {
    let ws!: MockSocket;
    let servicesCallCount = 0;
    let holdFirstServicesReply: (() => void) | null = null;
    let holdSecondServices = false;
    let holdSessionLoad = null as (() => void) | null;
    let postSwitchScope: "host" | "session" = "host";
    const calledRpcs: Array<{ method: string; params: Record<string, unknown> | undefined }> = [];

    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => {
        ws = new MockSocket((msg, emit) => {
          const reply = (result: unknown) => emit({ jsonrpc: "2.0", id: msg.id, result });
          if (msg.method === "initialize") {
            reply({
              protocol_version: "3.1",
              server: { name: "mare", version: "1.2.0" },
              capabilities: {
                methods: [
                  "services.list",
                  "webserver.list_panels",
                  "evolving.op",
                ],
                callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
              },
              session: {
                session_id: "s1",
                session_epoch: "ep1",
                cwd: "/repo",
                loaded: true,
                created_at_ms: 1,
                updated_at_ms: 1,
              },
            });
          } else if (msg.method === "session.list") {
            reply({
              data: [
                { session_id: "s1", session_epoch: "ep1", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 },
                { session_id: "s2", session_epoch: "ep2", cwd: "/repo", loaded: false, created_at_ms: 2, updated_at_ms: 2 },
              ],
              next_cursor: null,
            });
          } else if (msg.method === "session.load") {
            const sid = msg.params.session_id;
            holdSessionLoad = () =>
              reply({
                session_id: sid,
                session_epoch: sid === "s2" ? "ep2" : "ep1",
                cwd: "/repo",
                loaded: true,
                created_at_ms: 1,
                updated_at_ms: 2,
              });
          } else if (msg.method === "ui.attach") {
            const sid = msg.params?.session_id;
            reply({
              session_id: sid,
              session_epoch: sid === "s2" ? "ep2" : "ep1",
              responder: true,
              takeover: [],
              snapshot: { widgets: [], statuses: [], overlays: [] },
            });
          } else if (msg.method === "events.subscribe") {
            const sid = msg.params?.session_id;
            reply({ mode: "live", session_epoch: sid === "s2" ? "ep2" : "ep1", seq: 1 });
          } else if (msg.method === "session.list_items") {
            reply({ data: [] });
          } else if (msg.method === "services.list") {
            servicesCallCount += 1;
            const callNum = servicesCallCount;
            const makeCatalog = (scope: "host" | "session") => ({
              data: [
                {
                  name: "evolving",
                  methods: {
                    op: { scope, parameters: { type: "object", properties: {} } },
                  },
                },
              ],
            });
            if (callNum === 1) {
              holdFirstServicesReply = () => reply(makeCatalog("host"));
            } else if (callNum === 2 && holdSecondServices) {
              reply(makeCatalog("session"));
            } else {
              reply(makeCatalog(postSwitchScope));
            }
          } else if (msg.method === "webserver.list_panels") {
            const sid = msg.params?.session_id ?? "s1";
            reply({
              data: [
                makePanel({
                  plugin: "evolving-ui",
                  panel_id: "main",
                  slot: "main",
                  scope: "session",
                  asset_epoch: `ep-${sid}`,
                  methods: ["evolving.op"],
                }),
              ],
            });
          } else if (msg.method === "evolving.op") {
            calledRpcs.push({ method: msg.method, params: msg.params });
            reply({ ok: true });
          } else {
            reply({});
          }
        });
        return ws;
      },
      probeAuth: async () => true,
    });

    store.start();
    await Bun.sleep(0);
    ws.emitOpen();
    await Bun.sleep(25);

    // 1. services.list #1 is held in flight (pre-reload "host" scope); emit reload BEFORE #1 resolves
    expect(servicesCallCount).toBe(1);
    expect(holdFirstServicesReply).not.toBeNull();
    holdSecondServices = true;
    ws.emit({
      jsonrpc: "2.0",
      method: "webserver/panels-changed",
      params: { revision: 2, session_id: "s1", reason: "reload_during_inflight" },
    });
    await Bun.sleep(10);
    // Settling #1 now must trigger #2 ("session" scope) rather than keeping stale #1 descriptors
    holdFirstServicesReply!();
    await Bun.sleep(30);
    expect(servicesCallCount).toBe(2);

    const p1 = store.sessionPanels()[0]!;
    const o1 = await store.openPanel(p1);
    const ac = new AbortController();
    await store.callPanelMethod(
      o1.instance_id,
      "evolving.op",
      {},
      {
        signal: ac.signal,
        instanceId: o1.instance_id,
        connectionGeneration: store.connectionGeneration(),
        viewGeneration: 0,
        mountGeneration: "ep-s1",
        binding: {
          scope: "session",
          plugin: p1.plugin,
          panel_id: p1.panel_id,
          instance_id: o1.instance_id,
          mount_generation: "ep-s1",
          session_id: "s1",
          session_epoch: "ep1",
        },
      },
      p1,
    );
    expect(calledRpcs.at(-1)).toEqual({
      method: "evolving.op",
      params: { session_id: "s1", expected_epoch: "ep1" },
    });

    // 2. Emit webserver/panels-changed during switchSession("s2") reverting scope back to "host"
    const countBeforeSwitch = servicesCallCount;
    const switchPromise = store.switchSession("s2");
    await Bun.sleep(10);
    postSwitchScope = "host";
    ws.emit({
      jsonrpc: "2.0",
      method: "webserver/panels-changed",
      params: { revision: 3, session_id: "s2", reason: "reload_during_switch" },
    });
    await Bun.sleep(10);
    expect(servicesCallCount).toBe(countBeforeSwitch);

    holdSessionLoad?.();
    await switchPromise;
    await Bun.sleep(35);
    expect(servicesCallCount).toBeGreaterThan(countBeforeSwitch);

    const p2 = store.sessionPanels()[0]!;
    const o2 = await store.openPanel(p2);
    await store.callPanelMethod(
      o2.instance_id,
      "evolving.op",
      { ping: 1 },
      {
        signal: ac.signal,
        instanceId: o2.instance_id,
        connectionGeneration: store.connectionGeneration(),
        viewGeneration: 0,
        mountGeneration: "ep-s2",
        binding: {
          scope: "session",
          plugin: p2.plugin,
          panel_id: p2.panel_id,
          instance_id: o2.instance_id,
          mount_generation: "ep-s2",
          session_id: "s2",
          session_epoch: "ep2",
        },
      },
      p2,
    );
    expect(calledRpcs.at(-1)).toEqual({
      method: "evolving.op",
      params: { ping: 1 },
    });

    store.stop();
  });

  test("finishSessionTransition flushes deferred catalog refresh using post-hydration epoch after events.subscribe upgrade", async () => {
    let ws!: MockSocket;
    let holdS2Load: (() => void) | null = null;
    let s2PanelsCalls = 0;
    const pendingS2PanelsReplies: Array<() => void> = [];

    const s2Panel = makePanel({
      plugin: "epoch-panel",
      panel_id: "main",
      slot: "main",
      scope: "session",
      asset_epoch: "ep-s2-upgraded",
      methods: [],
    });

    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => {
        ws = new MockSocket((msg, emit) => {
          const reply = (result: unknown) => emit({ jsonrpc: "2.0", id: msg.id, result });
          if (msg.method === "initialize") {
            reply({
              protocol_version: "3.1",
              server: { name: "mare", version: "1.2.0" },
              capabilities: {
                methods: ["services.list", "webserver.list_panels"],
                callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
              },
              session: {
                session_id: "s1",
                session_epoch: "ep1",
                cwd: "/repo",
                loaded: true,
                created_at_ms: 1,
                updated_at_ms: 1,
              },
            });
          } else if (msg.method === "session.list") {
            reply({
              data: [
                { session_id: "s1", session_epoch: "ep1", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 },
                { session_id: "s2", session_epoch: "ep1", cwd: "/repo", loaded: false, created_at_ms: 2, updated_at_ms: 2 },
              ],
              next_cursor: null,
            });
          } else if (msg.method === "session.load") {
            const sid = msg.params.session_id;
            // Pre-hydration session carries old epoch "ep1"; events.subscribe will upgrade it to "ep2".
            holdS2Load = () =>
              reply({
                session_id: sid,
                session_epoch: "ep1",
                cwd: "/repo",
                loaded: true,
                created_at_ms: 2,
                updated_at_ms: 2,
              });
          } else if (msg.method === "ui.attach") {
            const sid = msg.params?.session_id;
            reply({
              session_id: sid,
              session_epoch: sid === "s2" ? "ep2" : "ep1",
              responder: true,
              takeover: [],
              snapshot: { widgets: [], statuses: [], overlays: [] },
            });
          } else if (msg.method === "events.subscribe") {
            const sid = msg.params?.session_id;
            reply({ mode: "live", session_epoch: sid === "s2" ? "ep2" : "ep1", seq: 1 });
          } else if (msg.method === "session.list_items") {
            reply({ data: [] });
          } else if (msg.method === "webserver.list_panels") {
            if (msg.params?.session_id === "s2") {
              s2PanelsCalls += 1;
              if (s2PanelsCalls === 1) {
                // Call #1 from hydrateSessionState Promise.all resolves so switchPromise completes
                // while fire-and-forget Call #2 (ep2 upgrade) + Call #3 (deferred flush) remain in flight.
                reply({ data: [s2Panel] });
              } else {
                pendingS2PanelsReplies.push(() => reply({ data: [s2Panel] }));
              }
            } else {
              reply({ data: [] });
            }
          } else {
            reply({});
          }
        });
        return ws;
      },
      probeAuth: async () => true,
    });

    store.start();
    await Bun.sleep(0);
    ws.emitOpen();
    await Bun.sleep(25);

    const switchPromise = store.switchSession("s2");
    await Bun.sleep(10);
    ws.emit({
      jsonrpc: "2.0",
      method: "webserver/panels-changed",
      params: { revision: 2, session_id: "s2", reason: "reload_during_switch" },
    });
    await Bun.sleep(5);

    holdS2Load!();
    await switchPromise;
    await Bun.sleep(10);

    expect(store.activeSession()?.session_epoch).toBe("ep2");
    expect(pendingS2PanelsReplies.length).toBeGreaterThanOrEqual(2);
    for (const release of pendingS2PanelsReplies) {
      release();
    }
    await Bun.sleep(20);

    expect(store.sessionPanels().map((p) => `${p.plugin}:${p.panel_id}`)).toEqual([
      "epoch-panel:main",
    ]);

    store.stop();
  });

  test("scopes services.list descriptors per target session/epoch, falls back cleanly on legacy hosts, and removes webserver.call_panel", async () => {
    let ws!: MockSocket;
    let holdS1StaleServicesReply: (() => void) | null = null;
    const servicesListCalls: Array<Record<string, unknown> | undefined> = [];
    const calledRpcs: Array<{ method: string; params: Record<string, unknown> | undefined }> = [];

    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => {
        ws = new MockSocket((msg, emit) => {
          const reply = (result: unknown) => emit({ jsonrpc: "2.0", id: msg.id, result });
          if (msg.method === "initialize") {
            reply({
              protocol_version: "3.1",
              server: { name: "mare", version: "1.2.0" },
              capabilities: {
                methods: ["services.list", "webserver.list_panels", "schedule.toggle_durable"],
                callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
              },
              session: { session_id: "s1", session_epoch: "ep1", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 },
            });
          } else if (msg.method === "session.list") {
            reply({
              data: [
                { session_id: "s1", session_epoch: "ep1", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 },
                { session_id: "s2", session_epoch: "ep2", cwd: "/repo", loaded: false, created_at_ms: 2, updated_at_ms: 2 },
              ],
            });
          } else if (msg.method === "session.load") {
            const sid = msg.params?.session_id;
            reply({
              session_id: sid,
              session_epoch: sid === "s2" ? "ep2" : "ep1",
              cwd: "/repo",
              loaded: true,
              created_at_ms: 1,
              updated_at_ms: 1,
            });
          } else if (msg.method === "ui.attach") {
            reply({ session_id: msg.params?.session_id, session_epoch: "ep1", responder: true, takeover: [], snapshot: {} });
          } else if (msg.method === "events.subscribe") {
            const sid = msg.params?.session_id;
            reply({ mode: "live", session_epoch: sid === "s2" ? "ep2" : "ep1", seq: 1 });
          } else if (msg.method === "services.list") {
            servicesListCalls.push(msg.params);
            const targetSid = msg.params?.session_id;
            if (targetSid === "s1" && !holdS1StaleServicesReply) {
              // First s1 fetch stays in flight to ensure cross-session switch discards late reply, OR let subsequent call finish cleanly
              holdS1StaleServicesReply = () =>
                reply({
                  data: [
                    {
                      name: "schedule",
                      methods: { toggle_durable: { scope: "host", parameters: { type: "object", properties: {} } } },
                    },
                  ],
                });
              return;
            }
            if (targetSid === "s2") {
              // Simulate legacy Core rejecting session_id on services.list -> retry `{}` fallback!
              emit({
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32602, message: "unexpected parameter session_id", data: { code: "invalid_arguments" } },
              });
              return;
            }
            reply({
              data: [
                {
                  name: "schedule",
                  methods: {
                    toggle_durable: {
                      scope: "session",
                      parameters: {
                        type: "object",
                        properties: { session_id: { type: "string" }, expected_epoch: { type: "string" } },
                      },
                    },
                  },
                },
              ],
            });
          } else if (msg.method === "webserver.list_panels") {
            const sid = msg.params?.session_id ?? "s1";
            reply({
              data: [
                makePanel({
                  plugin: "sched-ui",
                  panel_id: "main",
                  slot: "main",
                  scope: "session",
                  asset_epoch: `ep-${sid}`,
                  methods: ["schedule.toggle_durable"],
                }),
              ],
            });
          } else if (msg.method === "schedule.toggle_durable") {
            calledRpcs.push({ method: msg.method, params: msg.params });
            reply({ ok: true });
          } else {
            reply({});
          }
        });
        return ws;
      },
      probeAuth: async () => true,
    });

    store.start();
    await Bun.sleep(0);
    ws.emitOpen();
    await Bun.sleep(20);

    // s1 requested services.list with `{ session_id: "s1" }`, held in flight
    expect(servicesListCalls.some((p) => p?.session_id === "s1")).toBe(true);

    // Switch to s2; s2's services.list rejects `{ session_id: "s2" }` with invalid_arguments and transparently falls back to `{}`
    await store.switchSession("s2");
    await Bun.sleep(25);
    expect(servicesListCalls.some((p) => p?.session_id === "s2")).toBe(true);
    expect(servicesListCalls.some((p) => Object.keys(p ?? {}).length === 0)).toBe(true);

    // Release s1's stale reply saying scope="host"; it must be rejected for s2 so s2 still routes as session_and_epoch!
    holdS1StaleServicesReply!();
    await Bun.sleep(15);

    const p2 = store.sessionPanels()[0]!;
    const o2 = await store.openPanel(p2);
    await store.callPanelMethod(
      o2.instance_id,
      "schedule.toggle_durable",
      { id: "job-1" },
      {
        signal: new AbortController().signal,
        instanceId: o2.instance_id,
        connectionGeneration: store.connectionGeneration(),
        viewGeneration: 0,
        mountGeneration: "ep-s2",
        binding: {
          scope: "session",
          plugin: p2.plugin,
          panel_id: p2.panel_id,
          instance_id: o2.instance_id,
          mount_generation: "ep-s2",
          session_id: "s2",
          session_epoch: "ep2",
        },
      },
      p2,
    );

    expect(calledRpcs.at(-1)).toEqual({
      method: "schedule.toggle_durable",
      params: { id: "job-1", session_id: "s2", expected_epoch: "ep2" },
    });
    expect(ws.sent.some((m) => m.method === "webserver.call_panel")).toBe(false);

    store.stop();
  });

  test("consumes Core-authorized panel.methods subset (never optional_methods) and remounts PanelHost on permission/changed", async () => {
    const readOnlyPanel = makePanel({
      plugin: "tasks-ui",
      panel_id: "dock",
      scope: "session",
      requires_services: [
        { service: "tasks", methods: ["list"], optional_methods: ["cancel", "clear"] },
      ],
      methods: ["tasks.list"],
    });
    expect(resolvePanelAllowedMethods(readOnlyPanel)).toEqual(["tasks.list"]);
    expect(hasPanelMethod(readOnlyPanel, "tasks.list")).toBe(true);
    expect(hasPanelMethod(readOnlyPanel, "tasks.cancel")).toBe(false);

    const emptyAuthorizedPanel = makePanel({
      ...readOnlyPanel,
      methods: [],
    });
    expect(resolvePanelAllowedMethods(emptyAuthorizedPanel)).toEqual([]);
    expect(hasPanelMethod(emptyAuthorizedPanel, "tasks.list")).toBe(false);

    const legacyPanel = makePanel({
      ...readOnlyPanel,
      methods: undefined,
    });
    // Legacy host fallback includes only required `methods`, never `optional_methods`.
    expect(resolvePanelAllowedMethods(legacyPanel)).toEqual(["tasks.list"]);
    expect(hasPanelMethod(legacyPanel, "tasks.cancel")).toBe(false);

    // Store + PanelHost remounts with expanded methods when permission/changed promotes caller from read-only to auto
    let currentPreset = "read-only";
    let ws!: MockSocket;
    const mountLog: string[] = [];

    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => {
        ws = new MockSocket((msg, emit) => {
          const reply = (result: unknown) => emit({ jsonrpc: "2.0", id: msg.id, result });
          if (msg.method === "initialize") {
            reply({
              protocol_version: "3.1",
              server: { name: "mare", version: "1.2.0" },
              capabilities: { methods: ["webserver.list_panels", "tasks.list", "tasks.cancel"], callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true } },
              session: { session_id: "s-perm", session_epoch: "ep-perm", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 },
            });
          } else if (msg.method === "webserver.list_panels") {
            const authorized = currentPreset === "read-only" ? ["tasks.list"] : ["tasks.list", "tasks.cancel"];
            reply({
              data: [
                makePanel({
                  plugin: "tasks-ui",
                  panel_id: "dock",
                  slot: "main",
                  scope: "session",
                  asset_epoch: "mg-perm",
                  requires_services: [{ service: "tasks", methods: ["list"], optional_methods: ["cancel"] }],
                  methods: authorized,
                }),
              ],
            });
          } else if (msg.method === "ui.attach") {
            reply({ session_id: "s-perm", session_epoch: "ep-perm", responder: true, takeover: [], snapshot: {} });
          } else if (msg.method === "events.subscribe") {
            reply({ mode: "live", session_epoch: "ep-perm", seq: 1 });
          } else {
            reply({});
          }
        });
        return ws;
      },
      probeAuth: async () => true,
    });

    mount(() => (
      <Show when={store.sessionPanels()[0]}>
        {(p) => (
          <PanelHost
            panel={p()}
            sessionId={store.activeSession()?.session_id}
            sessionEpoch={store.activeSession()?.session_epoch}
            theme={null}
            connectionGeneration={store.connectionGeneration()}
            exactParentOrigin={ORIGIN}
            openPanel={(panel, sig) => store.openPanel(panel, sig)}
            closePanel={(instId) => store.closePanel(instId)}
            callPanel={(instId, method, params, ctx, panel) =>
              store.callPanelMethod(instId, method, params, ctx, panel)
            }
            createBridge={(opts) => {
              mountLog.push(`mount:${opts.methods.join(",")}`);
              return {
                iframe: document.createElement("iframe"),
                contentWindow: null,
                instanceId: opts.binding.instance_id,
                mountGeneration: opts.binding.mount_generation,
                connectionGeneration: opts.connectionGeneration,
                viewGeneration: opts.viewGeneration,
                state: "ready",
                ready: Promise.resolve(),
                updateTheme: () => false,
                updateLocale: () => false,
                dispose: async () => {
                  mountLog.push(`dispose:${opts.methods.join(",")}`);
                },
              };
            }}
          />
        )}
      </Show>
    ));

    store.start();
    await Bun.sleep(0);
    ws.emitOpen();
    await Bun.sleep(30);
    expect(mountLog).toEqual(["mount:tasks.list"]);

    currentPreset = "auto";
    ws.emit({
      jsonrpc: "2.0",
      method: "event",
      params: { type: "permission/changed", seq: 2, session_id: "s-perm", data: { preset: "auto", label: "AUTO" } },
    });
    await Bun.sleep(35);
    expect(mountLog).toEqual(["mount:tasks.list", "dispose:tasks.list", "mount:tasks.list,tasks.cancel"]);

    store.stop();
  });

  test("App batches appearance toggle & revision so first and second theme toggles immediately update mounted PanelHost iframe", async () => {
    const prevUrl = window.location.href;
    window.location.href = `${ORIGIN}/`;
    let ws!: MockSocket;
    const mountedClients: MountedMarePanel[] = [];
    const themeEvents: Array<{ revision?: number; appearance?: string }> = [];

    const store = createMareStore({
      url: "ws://localhost/rpc",
      socketFactory: () => {
        ws = new MockSocket((msg, emit) => {
          const reply = (result: unknown) => emit({ jsonrpc: "2.0", id: msg.id, result });
          if (msg.method === "initialize") {
            reply({
              protocol_version: "3.1",
              server: { name: "mare", version: "1.3.0" },
              capabilities: {
                methods: ["webserver.list_panels", "webserver.list_assets"],
                callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
              },
              session: { session_id: "s1", session_epoch: "ep1", cwd: "/repo", loaded: true, created_at_ms: 1, updated_at_ms: 1 },
            });
          } else if (msg.method === "theme.get") {
            reply(makeTheme(1, "dark"));
          } else if (msg.method === "webserver.list_panels") {
            reply({
              data: [
                makePanel({
                  slot: "main",
                  scope: "host",
                  asset_epoch: "mg-theme",
                  dist_digest: DIGEST_A,
                }),
              ],
            });
          } else if (msg.method === "webserver.list_assets") {
            reply({ data: [] });
          } else if (msg.method === "ui.attach") {
            reply({ session_id: "s1", session_epoch: "ep1", responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } });
          } else if (msg.method === "events.subscribe") {
            reply({ mode: "live", session_epoch: "ep1", seq: 1 });
          } else if (msg.method === "status.get") {
            reply({ state: "idle", message: "", cwd: "/repo", seq: 1 });
          } else {
            reply({ data: [] });
          }
        });
        return ws;
      },
      probeAuth: async () => true,
    });

    try {
      const root = mount(() => <App store={store} />);
      await Bun.sleep(0);
      ws.emitOpen();
      await Bun.sleep(35);

      store.openPanelInSlot(store.panels()[0]!);
      await Bun.sleep(25);
      const iframe = root.querySelector("iframe") as HTMLIFrameElement;
      expect(iframe).not.toBeNull();

      const mounted = await mountMarePanel(
        (ctx) => {
          themeEvents.push({ revision: ctx.theme?.revision, appearance: ctx.theme?.appearance });
          const stop = ctx.onThemeChange((next: SanitizedThemeSnapshot) => {
            themeEvents.push({ revision: next.revision, appearance: next.appearance });
          });
          return () => stop();
        },
        { windowObj: createFakeChildWindow(iframe) },
      );
      mountedClients.push(mounted);
      await Bun.sleep(15);

      // First toggle: must immediately deliver revision 2 + appearance "light"
      const toLightBtn = root.querySelector('button[aria-label="Switch to light mode"]') as HTMLButtonElement;
      expect(toLightBtn).not.toBeNull();
      toLightBtn.click();
      await Bun.sleep(15);
      expect(themeEvents).toEqual([
        { revision: 1, appearance: "dark" },
        { revision: 2, appearance: "light" },
      ]);

      // Second toggle: must immediately deliver revision 3 + appearance "dark"
      const toDarkBtn = root.querySelector('button[aria-label="Switch to dark mode"]') as HTMLButtonElement;
      expect(toDarkBtn).not.toBeNull();
      toDarkBtn.click();
      await Bun.sleep(15);
      expect(themeEvents).toEqual([
        { revision: 1, appearance: "dark" },
        { revision: 2, appearance: "light" },
        { revision: 3, appearance: "dark" },
      ]);
    } finally {
      for (const c of mountedClients) c.dispose();
      store.stop();
      window.location.href = prevUrl;
    }
  });

  test("updating locale prop and active interface language calls updateLocale without remounting PanelHost", async () => {
    const prevStoredLocale = localStorage.getItem(LOCALE_STORAGE_KEY);
    localStorage.setItem(LOCALE_STORAGE_KEY, "en");
    resetI18nState();
    const [explicitLocale, setExplicitLocale] = createSignal<string | undefined>(undefined);
    let openCalls = 0;
    let closeCalls = 0;
    let bridgeCalls = 0;
    const initialLocales: Array<string | null | undefined> = [];
    const updateLocaleCalls: string[] = [];

    const panel = makePanel({
      plugin: "locale-ui",
      panel_id: "status",
      slot: "main",
      scope: "host",
      asset_epoch: "mg-locale",
      dist_digest: DIGEST_A,
    });

    try {
      mount(() => (
        <PanelHost
          panel={panel}
          theme={null}
          locale={explicitLocale() ?? locale()}
          connectionGeneration={1}
          exactParentOrigin={ORIGIN}
          openPanel={async (p) => {
            openCalls += 1;
            return {
              instance_id: `inst-${openCalls}`,
              mount_generation: p.asset_epoch ?? "mg-locale",
              entry_url: `${ORIGIN}/panels/locale.html`,
              dist_digest: p.dist_digest,
              methods: [],
            };
          }}
          closePanel={() => {
            closeCalls += 1;
          }}
          createBridge={(opts) => {
            bridgeCalls += 1;
            initialLocales.push(opts.locale);
            return {
              iframe: document.createElement("iframe"),
              contentWindow: null,
              instanceId: opts.binding.instance_id,
              mountGeneration: opts.binding.mount_generation,
              connectionGeneration: opts.connectionGeneration,
              viewGeneration: opts.viewGeneration,
              state: "ready",
              ready: Promise.resolve(),
              updateTheme: () => false,
              updateLocale: (next) => {
                updateLocaleCalls.push(next);
                return true;
              },
              dispose: async () => {},
            };
          }}
        />
      ));

      await Bun.sleep(20);
      expect(openCalls).toBe(1);
      expect(closeCalls).toBe(0);
      expect(bridgeCalls).toBe(1);
      expect(initialLocales).toEqual(["en"]);
      expect(updateLocaleCalls).toEqual(["en"]);

      // Direct locale prop change updates in place without remounting
      setExplicitLocale("zh-CN");
      await Bun.sleep(10);
      expect(updateLocaleCalls).toEqual(["en", "zh-CN"]);
      expect(openCalls).toBe(1);
      expect(closeCalls).toBe(0);
      expect(bridgeCalls).toBe(1);

      // Active interface language change updates in place without remounting
      await loadLocaleCatalog("ja");
      batch(() => {
        setExplicitLocale(undefined);
        setLocaleOverride("ja");
      });
      await Bun.sleep(10);
      expect(locale()).toBe("ja");
      expect(updateLocaleCalls).toEqual(["en", "zh-CN", "ja"]);
      expect(openCalls).toBe(1);
      expect(closeCalls).toBe(0);
      expect(bridgeCalls).toBe(1);
    } finally {
      if (prevStoredLocale === null) {
        localStorage.removeItem(LOCALE_STORAGE_KEY);
      } else {
        localStorage.setItem(LOCALE_STORAGE_KEY, prevStoredLocale);
      }
      resetI18nState();
    }
  });
});
