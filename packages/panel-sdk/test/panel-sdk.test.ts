import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MARE_PANEL_PROTOCOL,
  MARE_PANEL_VERSION,
  PanelSdkError,
  createPanelHostBridge,
  extractAndClearPanelBootstrap,
  mountMarePanel,
  sanitizeThemeSnapshot,
  type HandshakeRejectionReason,
  type PanelHostBridge,
} from "../src";
import { buildCiFixturePanelDist } from "../fixtures/ci-panel/build";
import { renderFixturePanel } from "../fixtures/ci-panel/src/main";

const ORIGIN = "https://mare.local:7432";
const bridgesToCleanup: PanelHostBridge[] = [];

afterEach(async () => {
  while (bridgesToCleanup.length > 0) {
    await bridgesToCleanup.pop()!.dispose("test_cleanup");
  }
  document.body.innerHTML = "";
});

function createContainer(): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  return el;
}

function readFragmentParams(iframe: HTMLIFrameElement): { nonce: string; origin: string } {
  const hash = new URL(iframe.src, ORIGIN).hash.slice(1);
  const params = new URLSearchParams(hash);
  return {
    nonce: params.get("mare_nonce") ?? "",
    origin: params.get("mare_origin") ?? "",
  };
}

function createFakeChildWindow(iframe: HTMLIFrameElement) {
  const hash = new URL(iframe.src, ORIGIN).hash;
  const mockLocation = {
    hash,
    pathname: "/panels/overview.html",
    search: "",
  } as Location;

  const fakeWin = {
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
      postMessage(data: unknown, targetOrigin: string, transfer?: Transferable[]) {
        fakeWin.lastTargetOrigin = targetOrigin;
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
    lastTargetOrigin: "",
  };

  return fakeWin;
}

describe("PanelHostBridge + PanelClient isolation (mare.panel/1)", () => {
  test("enforces sandbox='allow-scripts', no-referrer, 128-bit fragment nonce, and clears hash on client mount", async () => {
    const container = createContainer();
    const callResults: Array<{ method: string; params: unknown }> = [];
    const bridge = createPanelHostBridge({
      container,
      entryUrl: "/panels/overview.html",
      exactParentOrigin: ORIGIN,
      connectionGeneration: 1,
      viewGeneration: 2,
      binding: {
        scope: "session",
        plugin: "usage-panel",
        panel_id: "overview",
        instance_id: "inst-1",
        mount_generation: "mg-1",
        session_id: "sess-1",
        session_epoch: "epoch-1",
      },
      methods: ["usage.get"],
      theme: {
        active: "mare-dark",
        appearance: "dark",
        revision: 3,
        styles: {
          MareText: { fg: "#e2e8f0", bold: true },
          UnsafeColor: { fg: "javascript:alert(1)" },
        },
        icons: { chart: "📊", bad: { nested: true } },
        component: { type: "span", text: "should-strip" },
      },
      onCall: async (method, params) => {
        callResults.push({ method, params });
        return { context_tokens: 42 };
      },
    });
    bridgesToCleanup.push(bridge);

    expect(bridge.iframe.getAttribute("sandbox")).toBe("allow-scripts");
    expect(bridge.iframe.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(bridge.state).toBe("handshaking");

    const { nonce, origin } = readFragmentParams(bridge.iframe);
    expect(nonce.length).toBeGreaterThanOrEqual(32);
    expect(origin).toBe(ORIGIN);

    const fakeChildWin = createFakeChildWindow(bridge.iframe);
    let cleanupCount = 0;
    let signalAbortedOnCleanup = false;
    let preReadyErrCode = "";

    const mounted = await mountMarePanel(
      async (ctx) => {
        expect(fakeChildWin.location.hash).toBe("");
        expect(fakeChildWin.lastTargetOrigin).toBe(ORIGIN);
        expect(ctx.binding.scope).toBe("session");
        expect(ctx.methods).toEqual(["usage.get"]);
        expect(ctx.theme?.styles.MareText?.fg).toBe("#e2e8f0");
        expect(ctx.theme?.styles.UnsafeColor).toBeUndefined();
        expect(ctx.theme?.icons).toEqual({ chart: "📊" });
        expect((ctx.theme as unknown as Record<string, unknown>)?.component).toBeUndefined();

        try {
          await ctx.call("usage.get", { detail: true });
        } catch (err) {
          preReadyErrCode = err instanceof PanelSdkError ? err.code : "";
        }

        return () => {
          cleanupCount += 1;
          signalAbortedOnCleanup = ctx.signal.aborted;
        };
      },
      {
        windowObj: fakeChildWin as unknown as Window,
      },
    );

    await bridge.ready;
    expect(preReadyErrCode).toBe("not_ready");
    expect(bridge.state).toBe("ready");

    const mountedResult = await mounted.context.call("usage.get", { detail: true });
    expect(callResults).toEqual([{ method: "usage.get", params: { detail: true } }]);
    expect(mountedResult).toEqual({ context_tokens: 42 });

    await bridge.dispose("session_closed");
    expect(bridge.state).toBe("disposed");
    expect(cleanupCount).toBe(1);
    expect(signalAbortedOnCleanup).toBe(true);
    expect(mounted.context.signal.aborted).toBe(true);
    expect(bridge.iframe.isConnected).toBe(false);
  });

  test("host-scoped binding strips session_id and session_epoch", async () => {
    const container = createContainer();
    const bridge = createPanelHostBridge({
      container,
      entryUrl: "/panels/host-status.html",
      exactParentOrigin: ORIGIN,
      connectionGeneration: 1,
      viewGeneration: 1,
      binding: {
        scope: "host",
        plugin: "host-status",
        panel_id: "overview",
        instance_id: "inst-host-1",
        mount_generation: "mg-h1",
        session_id: "must-be-stripped",
        session_epoch: "must-be-stripped",
      } as unknown as Parameters<typeof createPanelHostBridge>[0]["binding"],
      methods: ["webserver.get"],
      onCall: () => ({ running: true }),
    });
    bridgesToCleanup.push(bridge);

    const fakeChildWin = createFakeChildWindow(bridge.iframe);
    const mounted = await mountMarePanel(
      (ctx) => {
        expect(ctx.binding).toEqual({
          scope: "host",
          plugin: "host-status",
          panel_id: "overview",
          instance_id: "inst-host-1",
          mount_generation: "mg-h1",
        });
        expect("session_id" in ctx.binding).toBe(false);
        expect("session_epoch" in ctx.binding).toBe(false);
      },
      { windowObj: fakeChildWin as unknown as Window },
    );

    await bridge.ready;
    mounted.dispose();
    await bridge.dispose();
  });

  test("handshake security: rejects wrong source, wrong origin, wrong protocol, wrong nonce, duplicate ports, and replayed HELLO", async () => {
    const container = createContainer();
    const rejections: HandshakeRejectionReason[] = [];

    const bridge = createPanelHostBridge({
      container,
      entryUrl: "/panels/overview.html",
      exactParentOrigin: ORIGIN,
      connectionGeneration: 1,
      viewGeneration: 1,
      binding: {
        scope: "host",
        plugin: "p",
        panel_id: "overview",
        instance_id: "inst-sec",
        mount_generation: "mg-sec",
      },
      methods: [],
      onCall: () => null,
      onHandshakeRejected: (reason) => rejections.push(reason),
    });
    bridgesToCleanup.push(bridge);

    const { nonce } = readFragmentParams(bridge.iframe);

    // Other iframe for wrong event.source test
    const otherIframe = document.createElement("iframe");
    container.appendChild(otherIframe);

    // 1. Wrong event.source
    const chWrongSource = new MessageChannel();
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { protocol: MARE_PANEL_PROTOCOL, v: MARE_PANEL_VERSION, type: "HELLO", nonce },
        origin: "null",
        source: otherIframe.contentWindow,
        ports: [chWrongSource.port2],
      }),
    );

    // 2. Non-opaque event.origin (must be exact "null")
    const chWrongOrigin = new MessageChannel();
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { protocol: MARE_PANEL_PROTOCOL, v: MARE_PANEL_VERSION, type: "HELLO", nonce },
        origin: ORIGIN,
        source: bridge.iframe.contentWindow,
        ports: [chWrongOrigin.port2],
      }),
    );

    // 3. Wrong protocol
    const chWrongProto = new MessageChannel();
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { protocol: "other.proto/1", v: 1, type: "HELLO", nonce },
        origin: "null",
        source: bridge.iframe.contentWindow,
        ports: [chWrongProto.port2],
      }),
    );

    // 4. Wrong nonce
    const chWrongNonce = new MessageChannel();
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          protocol: MARE_PANEL_PROTOCOL,
          v: MARE_PANEL_VERSION,
          type: "HELLO",
          nonce: "0".repeat(32),
        },
        origin: "null",
        source: bridge.iframe.contentWindow,
        ports: [chWrongNonce.port2],
      }),
    );

    // 5. Duplicate port transfer (2 ports)
    const chDup1 = new MessageChannel();
    const chDup2 = new MessageChannel();
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { protocol: MARE_PANEL_PROTOCOL, v: MARE_PANEL_VERSION, type: "HELLO", nonce },
        origin: "null",
        source: bridge.iframe.contentWindow,
        ports: [chDup1.port2, chDup2.port2],
      }),
    );

    expect(rejections).toEqual([
      "wrong_source",
      "wrong_origin",
      "wrong_protocol",
      "wrong_nonce",
      "invalid_ports",
    ]);
    expect(bridge.state).toBe("handshaking");

    // 6. Real HELLO still succeeds once
    const fakeChildWin = createFakeChildWindow(bridge.iframe);
    const mounted = await mountMarePanel(() => {}, {
      windowObj: fakeChildWin as unknown as Window,
    });
    await bridge.ready;
    expect(bridge.state).toBe("ready");

    // 7. Replayed HELLO with the same nonce is rejected cleanly
    const chReplay = new MessageChannel();
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { protocol: MARE_PANEL_PROTOCOL, v: MARE_PANEL_VERSION, type: "HELLO", nonce },
        origin: "null",
        source: bridge.iframe.contentWindow,
        ports: [chReplay.port2],
      }),
    );
    expect(rejections[rejections.length - 1]).toBe("replayed_hello");

    mounted.dispose();
    for (const ch of [chWrongSource, chWrongOrigin, chWrongProto, chWrongNonce, chDup1, chDup2, chReplay]) {
      ch.port1.close();
      ch.port2.close();
    }
  });

  test("unresponsive iframe handshake timeout forces unmount and cleans listeners", async () => {
    const container = createContainer();
    const closed: Array<{ instanceId: string; reason: string }> = [];
    const errors: PanelSdkError[] = [];

    const bridge = createPanelHostBridge({
      container,
      entryUrl: "/panels/hung.html",
      exactParentOrigin: ORIGIN,
      connectionGeneration: 1,
      viewGeneration: 1,
      handshakeTimeoutMs: 30,
      binding: {
        scope: "host",
        plugin: "hung",
        panel_id: "overview",
        instance_id: "inst-hung",
        mount_generation: "mg-hung",
      },
      methods: [],
      onCall: () => null,
      onError: (e) => errors.push(e),
      onCloseInstance: (info) => closed.push(info),
    });
    bridgesToCleanup.push(bridge);

    await expect(bridge.ready).rejects.toMatchObject({ code: "handshake_timeout" });
    await Bun.sleep(30);
    expect(bridge.state).toBe("disposed");
    expect(bridge.iframe.isConnected).toBe(false);
    expect(errors[0]?.code).toBe("handshake_timeout");
    expect(closed).toEqual([{ instanceId: "inst-hung", reason: "handshake_timeout" }]);
  });

  test("unresponsive DISPOSE times out and forcefully removes iframe; late RPC response & late ACK are ignored", async () => {
    const container = createContainer();
    let resolveDelayedCall!: (val: unknown) => void;
    let hostCallSignal: AbortSignal | undefined;
    const hostPortMessages: unknown[] = [];

    const bridge = createPanelHostBridge({
      container,
      entryUrl: "/panels/stubborn.html",
      exactParentOrigin: ORIGIN,
      connectionGeneration: 1,
      viewGeneration: 1,
      disposeAckTimeoutMs: 30,
      binding: {
        scope: "session",
        plugin: "p",
        panel_id: "overview",
        instance_id: "inst-late",
        mount_generation: "mg-late",
        session_id: "s1",
        session_epoch: "e1",
      },
      methods: ["usage.get"],
      onCall: (_method, _params, ctx) => {
        hostCallSignal = ctx.signal;
        return new Promise((resolve) => {
          resolveDelayedCall = resolve;
        });
      },
    });
    bridgesToCleanup.push(bridge);

    const { nonce } = readFragmentParams(bridge.iframe);
    const ch = new MessageChannel();
    ch.port1.onmessage = (ev) => {
      hostPortMessages.push(ev.data);
    };

    window.dispatchEvent(
      new MessageEvent("message", {
        data: { protocol: MARE_PANEL_PROTOCOL, v: MARE_PANEL_VERSION, type: "HELLO", nonce },
        origin: "null",
        source: bridge.iframe.contentWindow,
        ports: [ch.port2],
      }),
    );

    await Bun.sleep(10);
    ch.port1.postMessage({ protocol: MARE_PANEL_PROTOCOL, v: MARE_PANEL_VERSION, type: "READY" });
    await bridge.ready;

    // Issue disallowed method -> rejected with method_not_allowed without touching onCall
    ch.port1.postMessage({
      protocol: MARE_PANEL_PROTOCOL,
      v: MARE_PANEL_VERSION,
      type: "CALL",
      id: "req-forbidden",
      method: "session.delete",
    });

    // Issue valid in-flight call
    ch.port1.postMessage({
      protocol: MARE_PANEL_PROTOCOL,
      v: MARE_PANEL_VERSION,
      type: "CALL",
      id: "req-1",
      method: "usage.get",
    });
    await Bun.sleep(10);
    expect(hostCallSignal?.aborted).toBe(false);

    // Start dispose() synchronously (ignore DISPOSE on ch.port1 -> no DISPOSED ACK sent!)
    const disposePromise = bridge.dispose("session_switched");
    expect(bridge.state).toBe("disposing");
    expect(hostCallSignal?.aborted).toBe(true);

    // Late RPC resolution arrives while disposing/disposed: must NOT send RESULT!
    resolveDelayedCall({ tokens: 999 });
    await disposePromise;
    expect(bridge.state).toBe("disposed");
    expect(bridge.iframe.isConnected).toBe(false);

    // Late DISPOSED ACK after timeout is ignored safely
    ch.port1.postMessage({ protocol: MARE_PANEL_PROTOCOL, v: MARE_PANEL_VERSION, type: "DISPOSED" });
    await Bun.sleep(10);

    const resultMsgs = hostPortMessages.filter(
      (m) => (m as { type?: string }).type === "RESULT",
    );
    expect(resultMsgs).toEqual([]);
    const methodErr = hostPortMessages.find(
      (m) => (m as { id?: string }).id === "req-forbidden",
    ) as { error?: { code?: string } } | undefined;
    expect(methodErr?.error?.code).toBe("method_not_allowed");

    ch.port1.close();
  });

  test("iframe secondary navigation triggers automatic unmount", async () => {
    const container = createContainer();
    const closed: string[] = [];
    const bridge = createPanelHostBridge({
      container,
      entryUrl: "/panels/nav.html",
      exactParentOrigin: ORIGIN,
      connectionGeneration: 1,
      viewGeneration: 1,
      disposeAckTimeoutMs: 20,
      binding: {
        scope: "host",
        plugin: "nav",
        panel_id: "overview",
        instance_id: "inst-nav",
        mount_generation: "mg-nav",
      },
      methods: [],
      onCall: () => null,
      onCloseInstance: (info) => closed.push(info.reason),
    });
    bridgesToCleanup.push(bridge);

    const fakeChildWin = createFakeChildWindow(bridge.iframe);
    await mountMarePanel(() => {}, { windowObj: fakeChildWin as unknown as Window });
    await bridge.ready;

    // Initial load finishes
    bridge.iframe.dispatchEvent(new Event("load"));
    expect(bridge.state).toBe("ready");

    // Secondary navigation load triggers forced unmount
    bridge.iframe.dispatchEvent(new Event("load"));
    await Bun.sleep(40);
    expect(bridge.state).toBe("disposed");
    expect(bridge.iframe.isConnected).toBe(false);
    expect(closed).toEqual(["unexpected_navigation"]);
  });

  test("FOCUS_RELEASE restores trigger or slot container only while focus belongs to iframe", async () => {
    const container = createContainer();
    const trigger = document.createElement("button");
    trigger.textContent = "Open panel";
    const otherInput = document.createElement("input");
    container.append(trigger, otherInput);

    const restoredTargets: HTMLElement[] = [];
    const bridge = createPanelHostBridge({
      container,
      triggerElement: trigger,
      slotContainer: container,
      entryUrl: "/panels/focus.html",
      exactParentOrigin: ORIGIN,
      connectionGeneration: 1,
      viewGeneration: 1,
      binding: {
        scope: "host",
        plugin: "f",
        panel_id: "overview",
        instance_id: "inst-focus",
        mount_generation: "mg-focus",
      },
      methods: [],
      onCall: () => null,
      onFocusRestored: (el) => restoredTargets.push(el),
    });
    bridgesToCleanup.push(bridge);

    const fakeChildWin = createFakeChildWindow(bridge.iframe);
    let releaseFocusFn!: (dir?: "next" | "prev" | "escape") => void;
    await mountMarePanel(
      (ctx) => {
        releaseFocusFn = ctx.releaseFocus;
      },
      { windowObj: fakeChildWin as unknown as Window },
    );
    await bridge.ready;

    // Case A: focus is NOT in iframe (it's on otherInput) -> FOCUS_RELEASE must NOT steal focus
    otherInput.focus();
    expect(document.activeElement).toBe(otherInput);
    releaseFocusFn("escape");
    await Bun.sleep(15);
    expect(document.activeElement).toBe(otherInput);
    expect(restoredTargets).toEqual([]);

    // Case B: focus IS on iframe -> restores to trigger button
    bridge.iframe.focus();
    expect(document.activeElement).toBe(bridge.iframe);
    releaseFocusFn("escape");
    await Bun.sleep(15);
    expect(document.activeElement).toBe(trigger);
    expect(restoredTargets).toEqual([trigger]);

    // Case C: disabled trigger skips to slotContainer
    container.tabIndex = -1;
    trigger.disabled = true;
    bridge.iframe.focus();
    releaseFocusFn("prev");
    await Bun.sleep(15);
    expect(document.activeElement).toBe(container);
    expect(restoredTargets).toEqual([trigger, container]);

    // Case D: trigger removed -> falls back to slotContainer
    trigger.disabled = false;
    trigger.remove();
    bridge.iframe.focus();
    releaseFocusFn("prev");
    await Bun.sleep(15);
    expect(document.activeElement).toBe(container);
    expect(restoredTargets).toEqual([trigger, container, container]);
  });

  test("createPanelHostBridge rejects data:, javascript:, //, cross-origin, and reserved shell/RPC entryUrls without appending iframe", () => {
    const container = createContainer();
    for (const badUrl of [
      "data:text/html,<script>alert(1)</script>",
      "javascript:alert(1)",
      "//evil.example/panel.html",
      "https://evil.example/panel.html",
      "/",
      "/ui",
      "/ui///",
      "/ui/index.html",
      "/rpc",
      "/readyz",
      "/healthz",
    ]) {
      expect(() =>
        createPanelHostBridge({
          container,
          entryUrl: badUrl,
          exactParentOrigin: ORIGIN,
          connectionGeneration: 1,
          viewGeneration: 1,
          binding: {
            scope: "host",
            plugin: "bad",
            panel_id: "x",
            instance_id: "inst-bad",
            mount_generation: "mg-bad",
          },
          methods: [],
          onCall: () => null,
        }),
      ).toThrow(PanelSdkError);
      expect(container.querySelectorAll("iframe").length).toBe(0);
    }
  });

  test("theme updates sanitize tokens, enforce monotonic revisions, and isolate to active binding", async () => {
    const container = createContainer();
    const bridge = createPanelHostBridge({
      container,
      entryUrl: "/panels/theme.html",
      exactParentOrigin: ORIGIN,
      connectionGeneration: 1,
      viewGeneration: 1,
      binding: {
        scope: "host",
        plugin: "t",
        panel_id: "overview",
        instance_id: "inst-theme",
        mount_generation: "mg-theme",
      },
      methods: [],
      theme: {
        appearance: "dark",
        revision: 5,
        styles: { MareText: { fg: "#ffffff" } },
      },
      onCall: () => null,
    });
    bridgesToCleanup.push(bridge);

    const fakeChildWin = createFakeChildWindow(bridge.iframe);
    const receivedRevisions: number[] = [];
    const mounted = await mountMarePanel(
      (ctx) => {
        receivedRevisions.push(ctx.theme!.revision);
        ctx.onThemeChange((next) => {
          receivedRevisions.push(next.revision);
        });
      },
      { windowObj: fakeChildWin as unknown as Window },
    );
    await bridge.ready;

    // Stale revision <= 5 ignored
    expect(
      bridge.updateTheme({
        appearance: "light",
        revision: 5,
        styles: { MareText: { fg: "#000000" } },
      }),
    ).toBe(false);

    // Newer revision 6 delivered cleanly with unsafe color stripped
    expect(
      bridge.updateTheme({
        appearance: "light",
        revision: 6,
        styles: {
          MareText: { fg: "#111111", italic: true },
          Evil: { fg: "url(https://evil.example)" },
        },
        icons: { ok: "✓", bad: 123 },
      }),
    ).toBe(true);

    await Bun.sleep(15);
    expect(receivedRevisions).toEqual([5, 6]);
    expect(mounted.context.theme?.appearance).toBe("light");
    expect(mounted.context.theme?.styles.MareText).toEqual({ fg: "#111111", italic: true });
    expect(mounted.context.theme?.styles.Evil).toBeUndefined();
    expect(mounted.context.theme?.icons).toEqual({ ok: "✓" });

    // After dispose, theme updates are rejected
    await bridge.dispose();
    expect(
      bridge.updateTheme({
        appearance: "dark",
        revision: 7,
        styles: {},
      }),
    ).toBe(false);
  });

  test("extractAndClearPanelBootstrap rejects missing nonce and non-http origins", () => {
    expect(() =>
      extractAndClearPanelBootstrap({
        location: { hash: "", pathname: "/p.html", search: "" },
      }),
    ).toThrow(PanelSdkError);

    expect(() =>
      extractAndClearPanelBootstrap({
        location: {
          hash: `#mare_nonce=${"a".repeat(32)}&mare_origin=${encodeURIComponent("null")}`,
          pathname: "/p.html",
          search: "",
        },
      }),
    ).toThrow(PanelSdkError);

    expect(
      sanitizeThemeSnapshot({
        revision: 1,
        appearance: "light",
        styles: { Normal: { fg: "#123456" } },
      })?.appearance,
    ).toBe("light");
  });

  test("client call AbortSignal sends CANCEL and aborts host call signal", async () => {
    const container = createContainer();
    let hostSignal: AbortSignal | undefined;
    let resolveHost!: (v: unknown) => void;

    const bridge = createPanelHostBridge({
      container,
      entryUrl: "/panels/cancel.html",
      exactParentOrigin: ORIGIN,
      connectionGeneration: 1,
      viewGeneration: 1,
      binding: {
        scope: "host",
        plugin: "c",
        panel_id: "overview",
        instance_id: "inst-cancel",
        mount_generation: "mg-cancel",
      },
      methods: ["webserver.get"],
      onCall: (_method, _params, ctx) => {
        hostSignal = ctx.signal;
        return new Promise((resolve) => {
          resolveHost = resolve;
        });
      },
    });
    bridgesToCleanup.push(bridge);

    const fakeChildWin = createFakeChildWindow(bridge.iframe);
    const mounted = await mountMarePanel(() => {}, {
      windowObj: fakeChildWin as unknown as Window,
    });
    await bridge.ready;

    const controller = new AbortController();
    const callPromise = mounted.context.call("webserver.get", {}, { signal: controller.signal });
    await Bun.sleep(10);
    expect(hostSignal?.aborted).toBe(false);

    controller.abort();
    await expect(callPromise).rejects.toMatchObject({ code: "aborted" });
    await Bun.sleep(10);
    expect(hostSignal?.aborted).toBe(true);
    resolveHost({ running: true });
    await bridge.dispose();
  });

  test("early DISPOSE during async mountFn runs the resolved cleanup exactly once", async () => {
    const container = createContainer();
    const bridge = createPanelHostBridge({
      container,
      entryUrl: "/panels/async-mount.html",
      exactParentOrigin: ORIGIN,
      connectionGeneration: 1,
      viewGeneration: 1,
      binding: {
        scope: "host",
        plugin: "async-p",
        panel_id: "overview",
        instance_id: "inst-async",
        mount_generation: "mg-async",
      },
      methods: [],
      onCall: () => null,
    });
    bridgesToCleanup.push(bridge);

    const fakeChildWin = createFakeChildWindow(bridge.iframe);
    let resolveMount!: () => void;
    let cleanupRuns = 0;

    const mountPromise = mountMarePanel(
      async (ctx) => {
        await new Promise<void>((resolve) => {
          resolveMount = resolve;
        });
        expect(ctx.signal.aborted).toBe(true);
        return () => {
          cleanupRuns += 1;
        };
      },
      { windowObj: fakeChildWin as unknown as Window },
    );

    // Wait until mountFn has started and is awaiting resolveMount
    while (!resolveMount) {
      await Bun.sleep(5);
    }

    // Host disposes BEFORE mountFn settles
    await bridge.dispose("early_unmount");
    expect(cleanupRuns).toBe(0);

    // Now async mountFn finishes and returns its cleanup function -> must run once!
    resolveMount();
    const mounted = await mountPromise;
    expect(cleanupRuns).toBe(1);
    mounted.dispose();
    expect(cleanupRuns).toBe(1);
  });

  test("sanitizeThemeSnapshot rejects prototype-polluting keys and 5/7-digit hex colors", () => {
    const raw = JSON.parse(
      JSON.stringify({
        revision: 1,
        appearance: "dark",
        styles: {
          MareText: { fg: "#abc", bg: "#11223344" },
          FiveHex: { fg: "#12345" },
          SevenHex: { fg: "#1234567" },
          constructor: { fg: "#ffffff" },
          prototype: { fg: "#ffffff" },
        },
        icons: {
          ok: "✓",
          constructor: "bad",
          prototype: "bad",
        },
      }),
    );
    // Explicitly attach own "__proto__" key via defineProperty as JSON.parse does
    Object.defineProperty(raw.styles, "__proto__", {
      value: { fg: "#ffffff" },
      enumerable: true,
      configurable: true,
    });
    Object.defineProperty(raw.icons, "__proto__", {
      value: "bad",
      enumerable: true,
      configurable: true,
    });

    const sanitized = sanitizeThemeSnapshot(raw)!;
    expect(sanitized.styles.MareText).toEqual({ fg: "#abc", bg: "#11223344" });
    expect(sanitized.styles.FiveHex).toBeUndefined();
    expect(sanitized.styles.SevenHex).toBeUndefined();
    expect(Object.hasOwn(sanitized.styles, "__proto__")).toBe(false);
    expect(Object.hasOwn(sanitized.styles, "constructor")).toBe(false);
    expect(Object.hasOwn(sanitized.styles, "prototype")).toBe(false);
    expect(sanitized.icons).toEqual({ ok: "✓" });
    expect(Object.hasOwn(sanitized.icons, "__proto__")).toBe(false);
    expect(Object.hasOwn(sanitized.icons, "constructor")).toBe(false);
  });

  test("host guards throwing onError, unserializable onCall results, concurrency/method id reuse, and oversized CALL ids", async () => {
    const container = createContainer();
    let releaseBlocked!: (val: unknown) => void;
    const hostPortMessages: unknown[] = [];

    const bridge = createPanelHostBridge({
      container,
      entryUrl: "/panels/guards.html",
      exactParentOrigin: ORIGIN,
      connectionGeneration: 1,
      viewGeneration: 1,
      maxConcurrentCalls: 1,
      maxMessageBytes: 512,
      disposeAckTimeoutMs: 25,
      binding: {
        scope: "host",
        plugin: "g",
        panel_id: "overview",
        instance_id: "inst-guards",
        mount_generation: "mg-guards",
      },
      methods: ["allowed.op"],
      onCall: (_method, params) => {
        if ((params as { kind?: string })?.kind === "bigint") {
          return { bad: 123n };
        }
        return new Promise((resolve) => {
          releaseBlocked = resolve;
        });
      },
    });
    bridgesToCleanup.push(bridge);

    const { nonce } = readFragmentParams(bridge.iframe);
    const ch = new MessageChannel();
    ch.port1.onmessage = (ev) => hostPortMessages.push(ev.data);
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { protocol: MARE_PANEL_PROTOCOL, v: MARE_PANEL_VERSION, type: "HELLO", nonce },
        origin: "null",
        source: bridge.iframe.contentWindow,
        ports: [ch.port2],
      }),
    );
    await Bun.sleep(10);
    ch.port1.postMessage({ protocol: MARE_PANEL_PROTOCOL, v: MARE_PANEL_VERSION, type: "READY" });
    await bridge.ready;

    // 1. Disallowed method with id "id-reusable" does NOT burn "id-reusable"
    ch.port1.postMessage({
      protocol: MARE_PANEL_PROTOCOL,
      v: MARE_PANEL_VERSION,
      type: "CALL",
      id: "id-reusable",
      method: "forbidden.op",
    });

    // 2. Oversized CALL with huge id (>128 chars) returns bounded error without id echo
    ch.port1.postMessage({
      protocol: MARE_PANEL_PROTOCOL,
      v: MARE_PANEL_VERSION,
      type: "CALL",
      id: "x".repeat(600),
      method: "allowed.op",
    });

    // 3. Occupy concurrency slot (maxConcurrentCalls = 1) with "id-in-flight"
    ch.port1.postMessage({
      protocol: MARE_PANEL_PROTOCOL,
      v: MARE_PANEL_VERSION,
      type: "CALL",
      id: "id-in-flight",
      method: "allowed.op",
      params: { kind: "hold" },
    });
    await Bun.sleep(10);

    // 4. Hit concurrency limit with "id-reusable" -> still does NOT burn "id-reusable"
    ch.port1.postMessage({
      protocol: MARE_PANEL_PROTOCOL,
      v: MARE_PANEL_VERSION,
      type: "CALL",
      id: "id-reusable",
      method: "allowed.op",
    });
    await Bun.sleep(10);

    releaseBlocked({ ok: true });
    await Bun.sleep(15);

    // 5. Now reuse "id-reusable" with BigInt return -> runs and returns ERROR frame cleanly
    ch.port1.postMessage({
      protocol: MARE_PANEL_PROTOCOL,
      v: MARE_PANEL_VERSION,
      type: "CALL",
      id: "id-reusable",
      method: "allowed.op",
      params: { kind: "bigint" },
    });
    await Bun.sleep(15);

    const oversizedErr = hostPortMessages.find(
      (m) => (m as { error?: { code?: string } }).error?.code === "request_too_large",
    ) as { id?: string } | undefined;
    expect(oversizedErr).toBeDefined();
    expect(oversizedErr?.id).toBeUndefined();

    const reusedErr = hostPortMessages.filter(
      (m) => (m as { id?: string }).id === "id-reusable",
    ) as Array<{ error?: { code?: string } }>;
    expect(reusedErr.map((e) => e.error?.code)).toEqual([
      "method_not_allowed",
      "too_many_requests",
      "call_failed",
    ]);

    ch.port1.close();

    // 6. Throwing onError hook in failAndDispose still allows dispose() to clean up iframe
    const throwingBridge = createPanelHostBridge({
      container,
      entryUrl: "/panels/throw-err.html",
      exactParentOrigin: ORIGIN,
      connectionGeneration: 1,
      viewGeneration: 1,
      handshakeTimeoutMs: 20,
      binding: {
        scope: "host",
        plugin: "g2",
        panel_id: "overview",
        instance_id: "inst-throw",
        mount_generation: "mg-throw",
      },
      methods: [],
      onCall: () => null,
      onError: () => {
        throw new Error("boom in onError");
      },
    });
    bridgesToCleanup.push(throwingBridge);
    await expect(throwingBridge.ready).rejects.toMatchObject({ code: "handshake_timeout" });
    await Bun.sleep(25);
    expect(throwingBridge.state).toBe("disposed");
    expect(throwingBridge.iframe.isConnected).toBe(false);
  });

  test("extractAndClearPanelBootstrap clears hash before throwing on bad origin/nonce and client cleans up on timeout", async () => {
    const locBadOrigin = {
      hash: `#mare_nonce=${"a".repeat(32)}&mare_origin=${encodeURIComponent("null")}`,
      pathname: "/p.html",
      search: "",
    };
    expect(() =>
      extractAndClearPanelBootstrap({ location: locBadOrigin }),
    ).toThrow(PanelSdkError);
    expect(locBadOrigin.hash).toBe("");

    const locBadNonce = {
      hash: `#mare_nonce=${"a".repeat(31)}%20&mare_origin=${encodeURIComponent(ORIGIN)}`,
      pathname: "/p.html",
      search: "",
    };
    expect(() =>
      extractAndClearPanelBootstrap({ location: locBadNonce }),
    ).toThrow(PanelSdkError);
    expect(locBadNonce.hash).toBe("");

    // Client handshake_timeout closes transferred port cleanly
    let capturedPort: MessagePort | undefined;
    const mockLoc = {
      hash: `#mare_nonce=${"b".repeat(32)}&mare_origin=${encodeURIComponent(ORIGIN)}`,
      pathname: "/p.html",
      search: "",
    } as Location;
    const mockWin = {
      location: mockLoc,
      MessageChannel,
      parent: {
        postMessage(_data: unknown, _origin: string, transfer?: Transferable[]) {
          capturedPort = transfer?.[0] as MessagePort | undefined;
        },
      } as Pick<Window, "postMessage">,
    } as unknown as Window;

    await expect(
      mountMarePanel(() => {}, { windowObj: mockWin, handshakeTimeoutMs: 20 }),
    ).rejects.toMatchObject({ code: "handshake_timeout" });
    expect(mockLoc.hash).toBe("");
    capturedPort?.close();

    // #34 C-35: connectPanelClient must stay internal across both "." and "./client" entry points
    const rootMod = await import("../src");
    const clientMod = await import("../src/client");
    expect((rootMod as Record<string, unknown>).connectPanelClient).toBeUndefined();
    expect((clientMod as Record<string, unknown>).connectPanelClient).toBeUndefined();
  });

  test("CI fixture panel builds self-contained HTML and exercises mount/call/theme/focus/dispose", async () => {
    const tmpBase = process.env.TMPDIR || tmpdir();
    const tmpRoot = mkdtempSync(join(tmpBase, "ci-fixture-panel-"));
    try {
      const distDir = join(tmpRoot, "dist");
      const built = await buildCiFixturePanelDist({ outDir: distDir });
      expect(built.html).toContain("<script>");
      expect(built.html).not.toContain('type="module"');
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }

    const container = createContainer();
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    const panelRoot = document.createElement("div");
    document.body.appendChild(panelRoot);

    const bridge = createPanelHostBridge({
      container,
      entryUrl: "/panels/ci-fixture.html",
      exactParentOrigin: ORIGIN,
      connectionGeneration: 1,
      viewGeneration: 1,
      triggerElement: trigger,
      binding: {
        scope: "session",
        plugin: "ci-fixture-panel",
        panel_id: "overview",
        instance_id: "inst-ci-1",
        mount_generation: "mg-ci-1",
        session_id: "sess-ci",
        session_epoch: "epoch-ci",
      },
      methods: ["usage.get"],
      theme: {
        appearance: "dark",
        revision: 1,
        styles: {
          MarePanel: { bg: "#141824" },
          MareText: { fg: "#e2e8f0" },
          MareAccent: { fg: "#7aa2f7" },
        },
      },
      onCall: async (method, params) => ({ ok: true, method, params }),
    });
    bridgesToCleanup.push(bridge);

    const fakeChildWin = createFakeChildWindow(bridge.iframe);
    const mounted = await mountMarePanel(
      (ctx) => renderFixturePanel(ctx, panelRoot),
      { windowObj: fakeChildWin as unknown as Window },
    );
    await bridge.ready;

    expect(panelRoot.dataset.panelMounted).toBe("true");
    expect(panelRoot.dataset.themeAppearance).toBe("dark");
    expect(panelRoot.dataset.themeRevision).toBe("1");

    // Click Call RPC
    const callBtn = panelRoot.querySelector("[data-testid='panel-call-btn']") as HTMLButtonElement;
    callBtn.click();
    await Bun.sleep(20);
    expect(panelRoot.querySelector("[data-testid='panel-rpc-output']")?.textContent).toContain('"ok":true');

    // Push live theme update
    expect(
      bridge.updateTheme({
        appearance: "light",
        revision: 2,
        styles: { MareAccent: { fg: "#1d4ed8" } },
      }),
    ).toBe(true);
    await Bun.sleep(10);
    expect(panelRoot.dataset.themeAppearance).toBe("light");
    expect(panelRoot.dataset.themeRevision).toBe("2");

    // Release focus back to trigger while iframe is activeElement
    bridge.iframe.focus();
    const releaseBtn = panelRoot.querySelector("[data-testid='panel-release-focus-btn']") as HTMLButtonElement;
    releaseBtn.click();
    await Bun.sleep(10);
    expect(document.activeElement).toBe(trigger);

    await bridge.dispose("test_done");
    expect(panelRoot.dataset.panelDisposed).toBe("true");
    expect(mounted.context.signal.aborted).toBe(true);
  });

  test("bounds request-id bookkeeping across long-lived calls while blocking old and custom ID replays (#16)", async () => {
    const container = createContainer();
    const bridge = createPanelHostBridge({
      container,
      entryUrl: "/panels/bounded.html",
      exactParentOrigin: ORIGIN,
      connectionGeneration: 1,
      viewGeneration: 1,
      requestSeqWindowSize: 8,
      maxTrackedRequestIds: 4,
      binding: {
        scope: "host",
        plugin: "bounded-plugin",
        panel_id: "main",
        instance_id: "inst-bounded",
        mount_generation: "mg-1",
      },
      methods: ["status.get"],
      onCall: async () => ({ ok: true }),
    });
    bridgesToCleanup.push(bridge);

    const ch = new MessageChannel();
    const { nonce } = readFragmentParams(bridge.iframe);
    const messages: unknown[] = [];
    ch.port1.onmessage = (ev) => messages.push(ev.data);
    ch.port1.start();

    window.dispatchEvent(
      new MessageEvent("message", {
        data: { protocol: MARE_PANEL_PROTOCOL, v: MARE_PANEL_VERSION, type: "HELLO", nonce },
        origin: "null",
        source: bridge.iframe.contentWindow,
        ports: [ch.port2],
      }),
    );
    await Bun.sleep(10);
    ch.port1.postMessage({ protocol: MARE_PANEL_PROTOCOL, v: MARE_PANEL_VERSION, type: "READY" });
    await bridge.ready;

    // 1. Send 30 sequential canonical client calls (> window size 8)
    for (let seq = 1; seq <= 30; seq += 1) {
      ch.port1.postMessage({
        protocol: MARE_PANEL_PROTOCOL,
        v: MARE_PANEL_VERSION,
        type: "CALL",
        id: `inst-bounded:${seq}`,
        method: "status.get",
      });
    }
    await Bun.sleep(20);

    const okResults = messages.filter(
      (m) => (m as { type?: string; result?: unknown }).type === "RESULT",
    );
    expect(okResults.length).toBe(30);

    // 2. Old evicted sequence ID (below watermark: 30 - 8 = 22) and recent ID (inside window) BOTH reject replay
    ch.port1.postMessage({
      protocol: MARE_PANEL_PROTOCOL,
      v: MARE_PANEL_VERSION,
      type: "CALL",
      id: "inst-bounded:1",
      method: "status.get",
    });
    ch.port1.postMessage({
      protocol: MARE_PANEL_PROTOCOL,
      v: MARE_PANEL_VERSION,
      type: "CALL",
      id: "inst-bounded:29",
      method: "status.get",
    });

    // 3. Out-of-order seq within active window (e.g. jump to 35, then send 31 once) works, replay rejects
    ch.port1.postMessage({
      protocol: MARE_PANEL_PROTOCOL,
      v: MARE_PANEL_VERSION,
      type: "CALL",
      id: "inst-bounded:35",
      method: "status.get",
    });
    ch.port1.postMessage({
      protocol: MARE_PANEL_PROTOCOL,
      v: MARE_PANEL_VERSION,
      type: "CALL",
      id: "inst-bounded:31",
      method: "status.get",
    });
    await Bun.sleep(10);
    ch.port1.postMessage({
      protocol: MARE_PANEL_PROTOCOL,
      v: MARE_PANEL_VERSION,
      type: "CALL",
      id: "inst-bounded:31",
      method: "status.get",
    });

    // 4. Custom non-canonical IDs fill bounded set (cap = 4), never evict "custom-1", and reject 5th custom ID
    for (const cid of ["custom-1", "custom-2", "custom-3", "custom-4"]) {
      ch.port1.postMessage({
        protocol: MARE_PANEL_PROTOCOL,
        v: MARE_PANEL_VERSION,
        type: "CALL",
        id: cid,
        method: "status.get",
      });
    }
    await Bun.sleep(10);
    ch.port1.postMessage({
      protocol: MARE_PANEL_PROTOCOL,
      v: MARE_PANEL_VERSION,
      type: "CALL",
      id: "custom-1",
      method: "status.get",
    });
    ch.port1.postMessage({
      protocol: MARE_PANEL_PROTOCOL,
      v: MARE_PANEL_VERSION,
      type: "CALL",
      id: "custom-5",
      method: "status.get",
    });
    // Canonical sequence IDs continue unaffected even after custom ID table reaches cap
    ch.port1.postMessage({
      protocol: MARE_PANEL_PROTOCOL,
      v: MARE_PANEL_VERSION,
      type: "CALL",
      id: "inst-bounded:36",
      method: "status.get",
    });
    await Bun.sleep(20);

    const errForId = (id: string) =>
      messages.find(
        (m) => (m as { type?: string; id?: string }).type === "ERROR" && (m as { id?: string }).id === id,
      ) as { error?: { code?: string } } | undefined;

    expect(errForId("inst-bounded:1")?.error?.code).toBe("duplicate_request_id");
    expect(errForId("inst-bounded:29")?.error?.code).toBe("duplicate_request_id");
    expect(errForId("inst-bounded:31")?.error?.code).toBe("duplicate_request_id");
    expect(errForId("custom-1")?.error?.code).toBe("duplicate_request_id");
    expect(errForId("custom-5")?.error?.code).toBe("invalid_request_id");
    expect(
      messages.some(
        (m) => (m as { type?: string; id?: string }).type === "RESULT" && (m as { id?: string }).id === "inst-bounded:36",
      ),
    ).toBe(true);

    ch.port1.close();
  });

  test("client settles pending call with response_too_large when host reply exceeds maxMessageBytes", async () => {
    const container = createContainer();
    const bridge = createPanelHostBridge({
      container,
      entryUrl: "/panels/oversized-reply.html",
      exactParentOrigin: ORIGIN,
      connectionGeneration: 1,
      viewGeneration: 1,
      binding: {
        scope: "host",
        plugin: "size-test",
        panel_id: "main",
        instance_id: "inst-size",
        mount_generation: "mg-size",
      },
      methods: ["status.get"],
      onCall: async () => ({ blob: "a".repeat(2048) }),
    });
    bridgesToCleanup.push(bridge);

    const fakeChild = createFakeChildWindow(bridge.iframe);
    const mounted = await mountMarePanel(
      () => {},
      {
        windowObj: fakeChild as unknown as Window,
        maxMessageBytes: 1024,
      },
    );
    await bridge.ready;

    let caught: unknown = null;
    try {
      await mounted.context.call("status.get", {});
    } catch (err) {
      caught = err;
    }
    expect(caught).toMatchObject({ code: "response_too_large" });
    mounted.dispose();
  });

  test("client settles pending call with error_too_large when host error exceeds maxMessageBytes (#34)", async () => {
    const container = createContainer();
    const bridge = createPanelHostBridge({
      container,
      entryUrl: "/panels/oversized-error.html",
      exactParentOrigin: ORIGIN,
      connectionGeneration: 1,
      viewGeneration: 1,
      maxMessageBytes: 1024,
      binding: {
        scope: "host",
        plugin: "error-size-test",
        panel_id: "main",
        instance_id: "inst-err-size",
        mount_generation: "mg-err-size",
      },
      methods: ["status.get"],
      onCall: async () => {
        throw new PanelSdkError("diagnostic_huge", "e".repeat(2048));
      },
    });
    bridgesToCleanup.push(bridge);

    const fakeChild = createFakeChildWindow(bridge.iframe);
    const mounted = await mountMarePanel(
      () => {},
      { windowObj: fakeChild as unknown as Window },
    );
    await bridge.ready;

    let caught: unknown = null;
    try {
      await Promise.race([
        mounted.context.call("status.get", {}),
        Bun.sleep(500).then(() => {
          throw new Error("timed out pending on oversized host error");
        }),
      ]);
    } catch (err) {
      caught = err;
    }
    expect(caught).toMatchObject({ code: "error_too_large" });
    mounted.dispose();
  });

  test("sets descriptive title on host panel iframe from iframeTitle option or plugin/panel fallback (#101)", () => {
    const container = createContainer();
    const explicitBridge = createPanelHostBridge({
      container,
      entryUrl: "/panels/titled.html",
      exactParentOrigin: ORIGIN,
      connectionGeneration: 1,
      viewGeneration: 1,
      iframeTitle: "Schedule Dashboard",
      binding: {
        scope: "host",
        plugin: "demo",
        panel_id: "sched",
        instance_id: "inst-title-1",
        mount_generation: "mg-title-1",
      },
      methods: [],
      onCall: async () => ({}),
    });
    bridgesToCleanup.push(explicitBridge);
    expect(explicitBridge.iframe.getAttribute("title")).toBe("Schedule Dashboard");

    const fallbackBridge = createPanelHostBridge({
      container,
      entryUrl: "/panels/fallback-title.html",
      exactParentOrigin: ORIGIN,
      connectionGeneration: 1,
      viewGeneration: 1,
      binding: {
        scope: "host",
        plugin: "alpha",
        panel_id: "inspector",
        instance_id: "inst-title-2",
        mount_generation: "mg-title-2",
      },
      methods: [],
      onCall: async () => ({}),
    });
    bridgesToCleanup.push(fallbackBridge);
    expect(fallbackBridge.iframe.getAttribute("title")).toBe("alpha/inspector");
  });
});
