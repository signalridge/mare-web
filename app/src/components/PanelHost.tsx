import { AlertTriangle } from "lucide-solid";
import { createEffect, createMemo, createSignal, onCleanup, Show, untrack } from "solid-js";
import type { ThemeSnapshot } from "@mare-web/node-renderer";
import {
  createPanelHostBridge,
  PanelSdkError,
  validateExactParentOrigin,
  type PanelBinding,
  type PanelCallContext,
  type PanelHostBridge,
  type PanelHostBridgeOptions,
  type PanelHostState,
  type PanelThemeSnapshotInput,
} from "@mare-web/panel-sdk";
import type { OpenPanelResult, PanelView } from "../rpc/types";
import {
  computePanelCapabilitySignature,
  formatUnavailableReason,
  resolveMountGeneration,
  resolvePanelAllowedMethods,
} from "../lib/panel-helpers";
import { t } from "../i18n";
import { formatLocalizedUnavailableDetail } from "../i18n/format";

export interface PanelHostProps {
  panel: PanelView;
  sessionId?: string | null;
  sessionEpoch?: string | null;
  theme: ThemeSnapshot | PanelThemeSnapshotInput | null;
  /** Active resolved UI locale forwarded to the panel iframe. */
  locale?: string;
  connectionGeneration: number;
  viewGeneration?: number;
  exactParentOrigin?: string;
  triggerElement?: HTMLElement | null;
  handshakeTimeoutMs?: number;
  disposeAckTimeoutMs?: number;
  openPanel?: (panel: PanelView, signal: AbortSignal) => Promise<OpenPanelResult>;
  callPanel?: (
    instanceId: string,
    method: string,
    params: unknown,
    ctx: PanelCallContext,
    panel: PanelView,
  ) => Promise<unknown>;
  closePanel?: (instanceId: string, reason: string) => Promise<void> | void;
  onFocusRelease?: (target: HTMLElement) => void;
  onStatusChange?: (status: PanelHostState) => void;
  createBridge?: (options: PanelHostBridgeOptions) => PanelHostBridge;
}

let fallbackInstanceSeq = 0;

/**
 * Sandboxed `<iframe>` host for `mare.panel/1` plugin panels.
 * Enforces `sandbox="allow-scripts"`, `event.source` + `MessageChannel` isolation, single-session
 * scoping, live `ThemeSnapshot` updates, `focus_release` restoration, and full `DISPOSE` teardown
 * on session switch, `mount_generation`/`dist_digest` bump, or `ready: true -> false`.
 */
export function PanelHost(props: PanelHostProps) {
  let slotRef: HTMLDivElement | undefined;
  let frameHostRef: HTMLDivElement | undefined;

  const [bridgeState, setBridgeState] = createSignal<PanelHostState | "unavailable">("handshaking");
  const [errorInfo, setErrorInfo] = createSignal<{ code: string; message: string } | null>(null);
  const [activeBridge, setActiveBridge] = createSignal<PanelHostBridge | null>(null);

  const unavailable = createMemo(() => {
    if (!props.panel.ready) {
      const reason = formatUnavailableReason(props.panel.unavailable_reason);
      return {
        code: reason.code,
        detail: formatLocalizedUnavailableDetail(reason),
      };
    }
    if (props.panel.scope === "session" && (!props.sessionId || !props.sessionEpoch)) {
      return {
        code: "session_unavailable",
        detail: t("panel.sessionUnavailable"),
      };
    }
    return null;
  });

  const mountIdentity = createMemo<string | null>(() => {
    const p = props.panel;
    if (!p.ready) return null;
    if (p.scope === "session" && (!props.sessionId || !props.sessionEpoch)) return null;
    const sessionPart =
      p.scope === "session" ? `${props.sessionId}\u0000${props.sessionEpoch}` : "host";
    return [
      props.connectionGeneration,
      props.viewGeneration ?? 0,
      p.plugin,
      p.panel_id,
      p.scope,
      sessionPart,
      resolveMountGeneration(p),
      p.asset_epoch ?? "",
      p.dist_digest ?? "",
      p.entry_url ?? "",
      computePanelCapabilitySignature(p),
    ].join("\u0001");
  });

  createEffect(() => {
    const identity = mountIdentity();
    if (!identity) {
      setActiveBridge(null);
      setErrorInfo(null);
      setBridgeState("unavailable");
      return;
    }

    const panel = untrack(() => props.panel);
    const sessionId = untrack(() => props.sessionId);
    const sessionEpoch = untrack(() => props.sessionEpoch);
    const connGen = untrack(() => props.connectionGeneration);
    const viewGen = untrack(() => props.viewGeneration ?? 0);
    const rawOrigin = untrack(
      () => props.exactParentOrigin ?? (typeof window !== "undefined" ? window.location.origin : ""),
    );

    let exactOrigin: string;
    try {
      exactOrigin = validateExactParentOrigin(rawOrigin);
    } catch (err) {
      const code = err instanceof PanelSdkError ? err.code : "invalid_origin";
      const message = err instanceof Error ? err.message : t("panel.invalidOrigin");
      setActiveBridge(null);
      setErrorInfo({ code, message });
      setBridgeState("error");
      props.onStatusChange?.("error");
      return;
    }

    const mountAc = new AbortController();
    let mountedBridge: PanelHostBridge | null = null;
    let openedInstanceId: string | null = null;
    let closedOpenedInstance = false;
    let cleanedUp = false;

    const closeOpenedInstance = (reason: string) => {
      if (!openedInstanceId || closedOpenedInstance) return;
      closedOpenedInstance = true;
      void props.closePanel?.(openedInstanceId, reason);
    };

    setErrorInfo(null);
    setBridgeState("handshaking");
    props.onStatusChange?.("handshaking");

    onCleanup(() => {
      cleanedUp = true;
      mountAc.abort();
      setActiveBridge(null);
      if (mountedBridge) {
        const b = mountedBridge;
        mountedBridge = null;
        b.iframe.style.display = "none";
        b.iframe.setAttribute("aria-hidden", "true");
        void b.dispose("unmounted");
        closeOpenedInstance("unmounted");
      } else {
        closeOpenedInstance("aborted_before_mount");
      }
      props.onStatusChange?.("disposed");
    });

    void (async () => {
      try {
        const expectedMountGen = resolveMountGeneration(panel);
        let opened: OpenPanelResult;
        if (props.openPanel) {
          opened = await props.openPanel(panel, mountAc.signal);
          if (opened?.instance_id) {
            openedInstanceId = opened.instance_id;
          }
          if (cleanedUp || mountAc.signal.aborted) {
            closeOpenedInstance("aborted_before_mount");
            return;
          }
        } else {
          const instanceId = `${panel.plugin}:${panel.panel_id}:${++fallbackInstanceSeq}`;
          opened = {
            instance_id: instanceId,
            mount_generation: expectedMountGen,
            entry_url: panel.entry_url ?? "",
            dist_digest: panel.dist_digest,
            methods: resolvePanelAllowedMethods(panel),
          };
          openedInstanceId = opened.instance_id;
        }

        if (opened.mount_generation && opened.mount_generation !== expectedMountGen) {
          throw new PanelSdkError("stale_mount", t("panel.staleMount"));
        }

        if (typeof opened.entry_url !== "string" || !opened.entry_url.trim()) {
          throw new PanelSdkError("invalid_entry_url", t("panel.missingEntryUrl"));
        }
        const safeEntryUrl = opened.entry_url.trim();
        if (!frameHostRef || cleanedUp || mountAc.signal.aborted) {
          closeOpenedInstance("aborted_before_mount");
          return;
        }

        const binding: PanelBinding =
          panel.scope === "host"
            ? {
                scope: "host",
                plugin: panel.plugin,
                panel_id: panel.panel_id,
                instance_id: opened.instance_id,
                mount_generation: opened.mount_generation || expectedMountGen,
              }
            : {
                scope: "session",
                plugin: panel.plugin,
                panel_id: panel.panel_id,
                instance_id: opened.instance_id,
                mount_generation: opened.mount_generation || expectedMountGen,
                session_id: sessionId!,
                session_epoch: sessionEpoch!,
              };

        const bridgeFactory = props.createBridge ?? createPanelHostBridge;
        const created = bridgeFactory({
          container: frameHostRef,
          entryUrl: safeEntryUrl,
          exactParentOrigin: exactOrigin,
          binding,
          methods: opened.methods,
          theme: untrack(() => props.theme),
          locale: untrack(() => props.locale),
          iframeTitle: panel.title || `${panel.plugin}/${panel.panel_id}`,
          connectionGeneration: connGen,
          viewGeneration: viewGen,
          triggerElement: () => {
            const direct = props.triggerElement;
            if (direct?.isConnected) return direct;
            if (typeof document === "undefined") return null;
            const targetKey = `${panel.plugin}:${panel.panel_id}`;
            for (const el of document.querySelectorAll<HTMLElement>("[data-panel-launcher]")) {
              if (el.getAttribute("data-panel-launcher") === targetKey) return el;
            }
            return null;
          },
          slotContainer: slotRef ?? null,
          handshakeTimeoutMs: props.handshakeTimeoutMs,
          disposeAckTimeoutMs: props.disposeAckTimeoutMs,
          onCall: (method, params, ctx) => {
            if (!props.callPanel) {
              return Promise.reject(
                new PanelSdkError("method_unavailable", t("panel.rpcUnavailable")),
              );
            }
            return props.callPanel(opened.instance_id, method, params, ctx, panel);
          },
          onReady: () => {
            if (cleanedUp) return;
            setBridgeState("ready");
            props.onStatusChange?.("ready");
          },
          onError: (err) => {
            if (cleanedUp) return;
            setErrorInfo({ code: err.code, message: err.message });
            setBridgeState("error");
            props.onStatusChange?.("error");
          },
          onCloseInstance: ({ instanceId, reason }) => {
            if (instanceId === openedInstanceId) {
              closeOpenedInstance(reason);
              return;
            }
            void props.closePanel?.(instanceId, reason);
          },
          onFocusRestored: (target) => {
            props.onFocusRelease?.(target);
          },
        });

        if (cleanedUp || mountAc.signal.aborted) {
          created.iframe.style.display = "none";
          void created.dispose("aborted_after_create");
          closeOpenedInstance("aborted_after_create");
          return;
        }

        mountedBridge = created;
        setActiveBridge(created);
      } catch (err) {
        const code = err instanceof PanelSdkError ? err.code : "open_failed";
        closeOpenedInstance(code);
        if (cleanedUp || mountAc.signal.aborted) return;
        const message = err instanceof Error ? err.message : t("panel.openFailed");
        setErrorInfo({ code, message });
        setBridgeState("error");
        props.onStatusChange?.("error");
      }
    })();
  });

  createEffect(() => {
    const theme = props.theme;
    const bridge = activeBridge();
    if (theme && bridge) {
      bridge.updateTheme(theme);
    }
  });

  createEffect(() => {
    const loc = props.locale;
    const bridge = activeBridge();
    if (loc && bridge) {
      bridge.updateLocale(loc);
    }
  });

  return (
    <div
      ref={slotRef}
      class="panel-host-root"
      data-component="panel-host"
      data-panel-plugin={props.panel.plugin}
      data-panel-id={props.panel.panel_id}
      data-panel-scope={props.panel.scope}
      data-mount-generation={resolveMountGeneration(props.panel)}
      data-panel-state={bridgeState()}
      tabIndex={-1}
    >
      <Show when={unavailable()}>
        {(reason) => (
          <div
            class="panel-host-fallback"
            data-component="panel-unavailable"
            data-panel-unavailable-reason={reason().code}
            role="status"
          >
            <div class="panel-host-fallback-badge">
              <AlertTriangle size={14} class="text-warning shrink-0" aria-hidden="true" />
              <span class="font-mono">{reason().code}</span>
            </div>
            <p class="m-0 text-[13px] text-muted-foreground">{reason().detail}</p>
          </div>
        )}
      </Show>

      <Show when={!unavailable() && errorInfo()}>
        {(err) => (
          <div
            class="panel-host-fallback error"
            data-component="panel-error"
            data-panel-error-code={err().code}
            role="alert"
          >
            <div class="panel-host-fallback-badge">
              <AlertTriangle size={14} class="text-destructive shrink-0" aria-hidden="true" />
              <span class="font-mono">{err().code}</span>
            </div>
            <p class="m-0 text-[13px] text-muted-foreground">{err().message}</p>
          </div>
        )}
      </Show>

      <Show when={!unavailable() && !errorInfo()}>
        <Show when={bridgeState() === "handshaking" || bridgeState() === "init_sent"}>
          <div class="panel-host-loading" data-component="panel-loading">
            {t("panel.connecting")}
          </div>
        </Show>
        <div ref={frameHostRef} class="panel-host-frame" />
      </Show>
    </div>
  );
}
