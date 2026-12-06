import {
  DEFAULT_DISPOSE_ACK_TIMEOUT_MS,
  DEFAULT_HANDSHAKE_TIMEOUT_MS,
  DEFAULT_MAX_CONCURRENT_CALLS,
  DEFAULT_MAX_MESSAGE_BYTES,
  MARE_PANEL_PROTOCOL,
  MARE_PANEL_VERSION,
  PanelSdkError,
  buildPanelEntryUrl,
  constantTimeEqual,
  estimateMessageBytes,
  generatePanelNonce,
  isPanelProtocolEnvelope,
  isPlainObject,
  sanitizePanelBinding,
  validateExactParentOrigin,
  validatePanelEntryUrl,
  type FocusReleaseDirection,
  type PanelBinding,
  type PanelInitMessage,
  type PanelPortErrorMessage,
  type PanelResultMessage,
  type PanelThemeMessage,
} from "./protocol";
import {
  sanitizeThemeSnapshot,
  type PanelThemeSnapshotInput,
  type SanitizedThemeSnapshot,
} from "./theme";

export type PanelHostState =
  | "handshaking"
  | "init_sent"
  | "ready"
  | "error"
  | "disposing"
  | "disposed";

export type HandshakeRejectionReason =
  | "wrong_source"
  | "wrong_origin"
  | "wrong_protocol"
  | "wrong_nonce"
  | "replayed_hello"
  | "invalid_ports"
  | "not_handshaking"
  | "oversized_message";

export interface PanelCallContext {
  signal: AbortSignal;
  instanceId: string;
  connectionGeneration: number;
  viewGeneration: number;
  mountGeneration: string;
  binding: PanelBinding;
}

const DEFAULT_REQUEST_SEQ_WINDOW = 1024;
const DEFAULT_MAX_OPAQUE_REQUEST_IDS = 1024;
const CANONICAL_SEQ_RE = /^(?:0|[1-9]\d*)$/;

export interface PanelHostBridgeOptions {
  container?: HTMLElement | null;
  iframe?: HTMLIFrameElement;
  iframeTitle?: string;
  entryUrl: string;
  exactParentOrigin: string;
  binding: PanelBinding;
  methods: readonly string[];
  theme?: PanelThemeSnapshotInput | SanitizedThemeSnapshot | null;
  connectionGeneration: number;
  viewGeneration: number;
  triggerElement?: HTMLElement | null | (() => HTMLElement | null | undefined);
  slotContainer?: HTMLElement | null;
  handshakeTimeoutMs?: number;
  disposeAckTimeoutMs?: number;
  maxConcurrentCalls?: number;
  maxMessageBytes?: number;
  requestSeqWindowSize?: number;
  maxTrackedRequestIds?: number;
  windowObj?: Window;
  documentObj?: Document;
  onCall: (method: string, params: unknown, ctx: PanelCallContext) => Promise<unknown> | unknown;
  onReady?: () => void;
  onError?: (err: PanelSdkError) => void;
  onHandshakeRejected?: (reason: HandshakeRejectionReason) => void;
  onCloseInstance?: (info: { instanceId: string; reason: string }) => void;
  onFocusRestored?: (target: HTMLElement) => void;
}

export interface PanelHostBridge {
  readonly iframe: HTMLIFrameElement;
  readonly contentWindow: Window | null;
  readonly instanceId: string;
  readonly mountGeneration: string;
  readonly connectionGeneration: number;
  readonly viewGeneration: number;
  readonly state: PanelHostState;
  readonly ready: Promise<void>;
  updateTheme(theme: PanelThemeSnapshotInput | SanitizedThemeSnapshot): boolean;
  dispose(reason?: string): Promise<void>;
}

function toPanelErrorPayload(err: unknown): { code: string; message: string; data?: unknown } {
  if (err instanceof PanelSdkError) {
    return {
      code: err.code,
      message: err.message,
      ...(err.data !== undefined ? { data: err.data } : {}),
    };
  }
  if (isPlainObject(err)) {
    const code = typeof err.code === "string" && err.code ? err.code : "call_failed";
    const message = typeof err.message === "string" && err.message ? err.message : "Panel call failed";
    return {
      code,
      message,
      ...(err.data !== undefined ? { data: err.data } : {}),
    };
  }
  if (err instanceof Error) {
    return { code: "call_failed", message: err.message || "Panel call failed" };
  }
  return { code: "call_failed", message: "Panel call failed" };
}

function isFocusableAttached(el: HTMLElement | null | undefined, doc: Document): el is HTMLElement {
  if (!el || !el.isConnected || !doc.contains(el)) return false;
  if ((el as HTMLButtonElement).disabled === true) return false;
  if (typeof el.closest === "function" && el.closest("[inert], [hidden], [aria-hidden='true']")) {
    return false;
  }
  return true;
}

/**
 * Create a sandboxed iframe host bridge for the `mare.panel/1` isolation protocol.
 * Guarantees single-use 128-bit CSPRNG nonce consumption, strict `event.source` + opaque `"null"`
 * origin verification, bounded handshake/dispose timeouts, and synchronous one-way `dispose()`.
 */
export function createPanelHostBridge(options: PanelHostBridgeOptions): PanelHostBridge {
  const win = options.windowObj ?? window;
  const doc = options.documentObj ?? win.document;
  const exactParentOrigin = validateExactParentOrigin(options.exactParentOrigin);
  const safeEntryUrl = validatePanelEntryUrl(options.entryUrl, exactParentOrigin);
  const binding = sanitizePanelBinding(options.binding);
  const allowedMethods = new Set(options.methods.filter((m) => typeof m === "string" && m.length > 0));

  const handshakeTimeoutMs = Math.max(1, options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS);
  const disposeAckTimeoutMs = Math.max(1, options.disposeAckTimeoutMs ?? DEFAULT_DISPOSE_ACK_TIMEOUT_MS);
  const maxConcurrentCalls = Math.max(1, options.maxConcurrentCalls ?? DEFAULT_MAX_CONCURRENT_CALLS);
  const maxMessageBytes = Math.max(256, options.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES);
  const rawSeqWindow = options.requestSeqWindowSize ?? DEFAULT_REQUEST_SEQ_WINDOW;
  const requestSeqWindowSize = Number.isFinite(rawSeqWindow)
    ? Math.max(1, Math.floor(rawSeqWindow))
    : DEFAULT_REQUEST_SEQ_WINDOW;
  const rawMaxOpaque = options.maxTrackedRequestIds ?? DEFAULT_MAX_OPAQUE_REQUEST_IDS;
  const maxOpaqueRequestIds = Number.isFinite(rawMaxOpaque)
    ? Math.max(1, Math.floor(rawMaxOpaque))
    : DEFAULT_MAX_OPAQUE_REQUEST_IDS;

  const iframe = options.iframe ?? doc.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.setAttribute("referrerpolicy", "no-referrer");
  iframe.referrerPolicy = "no-referrer";
  const resolvedTitle =
    typeof options.iframeTitle === "string" && options.iframeTitle.trim()
      ? options.iframeTitle.trim()
      : `${binding.plugin}/${binding.panel_id}`;
  if (!iframe.getAttribute("title") || (typeof options.iframeTitle === "string" && options.iframeTitle.trim())) {
    iframe.setAttribute("title", resolvedTitle);
  }

  let state: PanelHostState = "handshaking";
  let nonce: string | null = generatePanelNonce(win.crypto);
  let helloAccepted = false;
  let port: MessagePort | null = null;
  let expectedContentWindow: Window | null = null;
  let loadCount = 0;

  let currentTheme = sanitizeThemeSnapshot(options.theme ?? null);
  let lastThemeRevision = currentTheme ? currentTheme.revision : -Infinity;

  const instanceSeqPrefix = `${binding.instance_id}:`;
  let seqWatermark = -1;
  let maxInstanceSeq = -1;
  const recentInstanceSeqs = new Set<number>();
  const usedOpaqueRequestIds = new Set<string>();
  const pendingCalls = new Map<string, AbortController>();

  const parseInstanceSeq = (id: string): number | null => {
    if (!id.startsWith(instanceSeqPrefix)) return null;
    const rawSeq = id.slice(instanceSeqPrefix.length);
    if (!CANONICAL_SEQ_RE.test(rawSeq)) return null;
    const n = Number(rawSeq);
    return Number.isSafeInteger(n) ? n : null;
  };

  const isRequestIdSeen = (id: string): boolean => {
    const seq = parseInstanceSeq(id);
    if (seq !== null) {
      return seq <= seqWatermark || recentInstanceSeqs.has(seq);
    }
    return usedOpaqueRequestIds.has(id);
  };

  const recordAcceptedRequestId = (id: string): void => {
    const seq = parseInstanceSeq(id);
    if (seq !== null) {
      recentInstanceSeqs.add(seq);
      if (seq > maxInstanceSeq) {
        maxInstanceSeq = seq;
      }
      const targetWatermark = maxInstanceSeq - requestSeqWindowSize;
      if (targetWatermark > seqWatermark) {
        seqWatermark = targetWatermark;
        for (const seen of recentInstanceSeqs) {
          if (seen <= seqWatermark) {
            recentInstanceSeqs.delete(seen);
          }
        }
      }
      return;
    }
    usedOpaqueRequestIds.add(id);
  };

  let handshakeTimer: ReturnType<typeof setTimeout> | undefined;
  let disposeTimer: ReturnType<typeof setTimeout> | undefined;
  let disposePromise: Promise<void> | null = null;
  let resolveDisposeAck: (() => void) | null = null;
  let instanceCloseNotified = false;

  let resolveReady!: () => void;
  let rejectReady!: (err: PanelSdkError) => void;
  let readySettled = false;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = () => {
      if (readySettled) return;
      readySettled = true;
      resolve();
    };
    rejectReady = (err: PanelSdkError) => {
      if (readySettled) return;
      readySettled = true;
      reject(err);
    };
  });
  // Prevent unhandled rejection crashes when callers only await dispose() after a failure.
  ready.catch(() => {});

  const postToPort = (msg: PanelInitMessage | PanelResultMessage | PanelPortErrorMessage | PanelThemeMessage): void => {
    if (!port) return;
    if (estimateMessageBytes(msg) > maxMessageBytes) {
      throw new PanelSdkError("message_too_large", "Outbound panel message exceeds byte limit");
    }
    port.postMessage(msg);
  };

  const postBoundedError = (id: string, err: unknown): void => {
    const rawError = toPanelErrorPayload(err);
    const fullPayload: PanelPortErrorMessage = {
      protocol: MARE_PANEL_PROTOCOL,
      v: MARE_PANEL_VERSION,
      type: "ERROR",
      id,
      error: rawError,
    };
    try {
      if (estimateMessageBytes(fullPayload) <= maxMessageBytes) {
        postToPort(fullPayload);
        return;
      }
    } catch {
      // Unserializable error payload (e.g. cyclic `data` or BigInt); fall back below.
    }
    try {
      const compact: PanelPortErrorMessage = {
        protocol: MARE_PANEL_PROTOCOL,
        v: MARE_PANEL_VERSION,
        type: "ERROR",
        id,
        error: {
          code: "error_too_large",
          message: "RPC error exceeds panel message size limit",
        },
      };
      if (estimateMessageBytes(compact) <= maxMessageBytes) {
        postToPort(compact);
      } else {
        port?.postMessage({
          protocol: MARE_PANEL_PROTOCOL,
          v: MARE_PANEL_VERSION,
          type: "ERROR",
          id,
          error: { code: "error_too_large", message: "too_large" },
        });
      }
    } catch {
      // Port may already be closing or detached.
    }
  };

  const failAndDispose = (code: string, message: string): void => {
    const err = new PanelSdkError(code, message);
    if (state !== "disposing" && state !== "disposed") {
      state = "error";
      rejectReady(err);
      try {
        options.onError?.(err);
      } catch {
        // Ensure dispose() always runs even if user error hook throws.
      }
    }
    void dispose(code);
  };

  const handleCallMessage = (msg: Record<string, unknown>): void => {
    const id = msg.id;
    const method = msg.method;
    if (typeof id !== "string" || id.length === 0) {
      return;
    }
    const instanceSeq = parseInstanceSeq(id);
    if (isRequestIdSeen(id)) {
      try {
        postToPort({
          protocol: MARE_PANEL_PROTOCOL,
          v: MARE_PANEL_VERSION,
          type: "ERROR",
          id,
          error: { code: "duplicate_request_id", message: "Request id must be unique within panel instance" },
        });
      } catch {
        // Port may already be closing.
      }
      return;
    }

    if (typeof method !== "string" || !allowedMethods.has(method)) {
      postBoundedError(
        id,
        new PanelSdkError("method_not_allowed", `Method '${String(method)}' is not delegated to this panel`),
      );
      return;
    }

    if (pendingCalls.size >= maxConcurrentCalls) {
      try {
        postToPort({
          protocol: MARE_PANEL_PROTOCOL,
          v: MARE_PANEL_VERSION,
          type: "ERROR",
          id,
          error: { code: "too_many_requests", message: "Maximum concurrent panel calls exceeded" },
        });
      } catch {
        // Port may already be closing.
      }
      return;
    }

    if (instanceSeq === null && usedOpaqueRequestIds.size >= maxOpaqueRequestIds) {
      try {
        postToPort({
          protocol: MARE_PANEL_PROTOCOL,
          v: MARE_PANEL_VERSION,
          type: "ERROR",
          id,
          error: {
            code: "invalid_request_id",
            message: "Custom request id limit reached; use monotonic instance sequence ids",
          },
        });
      } catch {
        // Port may already be closing.
      }
      return;
    }

    recordAcceptedRequestId(id);

    const callController = new AbortController();
    pendingCalls.set(id, callController);
    const callCtx: PanelCallContext = {
      signal: callController.signal,
      instanceId: binding.instance_id,
      connectionGeneration: options.connectionGeneration,
      viewGeneration: options.viewGeneration,
      mountGeneration: binding.mount_generation,
      binding,
    };

    Promise.resolve()
      .then(() => options.onCall(method, msg.params, callCtx))
      .then(
        (result) => {
          if (state !== "ready" || !pendingCalls.has(id) || callController.signal.aborted) {
            return;
          }
          pendingCalls.delete(id);
          try {
            const payload: PanelResultMessage = {
              protocol: MARE_PANEL_PROTOCOL,
              v: MARE_PANEL_VERSION,
              type: "RESULT",
              id,
              result: result === undefined ? null : result,
            };
            if (estimateMessageBytes(payload) > maxMessageBytes) {
              postToPort({
                protocol: MARE_PANEL_PROTOCOL,
                v: MARE_PANEL_VERSION,
                type: "ERROR",
                id,
                error: { code: "response_too_large", message: "RPC response exceeds panel message size limit" },
              });
              return;
            }
            postToPort(payload);
          } catch (err) {
            postBoundedError(id, err);
          }
        },
        (err) => {
          if (state !== "ready" || !pendingCalls.has(id) || callController.signal.aborted) {
            return;
          }
          pendingCalls.delete(id);
          postBoundedError(id, err);
        },
      );
  };

  const handleFocusRelease = (_direction: FocusReleaseDirection | undefined): void => {
    const activeEl = doc.activeElement;
    const focusInsideIframe =
      activeEl === iframe ||
      (activeEl !== null && typeof iframe.contains === "function" && iframe.contains(activeEl));
    if (!focusInsideIframe) {
      return;
    }
    const resolvedTrigger =
      typeof options.triggerElement === "function"
        ? options.triggerElement()
        : options.triggerElement;
    const candidates = [resolvedTrigger, options.slotContainer];
    for (const candidate of candidates) {
      if (!isFocusableAttached(candidate, doc)) continue;
      candidate.focus();
      if (doc.activeElement === candidate) {
        options.onFocusRestored?.(candidate);
        return;
      }
    }
  };

  const onPortMessage = (event: MessageEvent): void => {
    const data = event.data;
    if (!isPanelProtocolEnvelope(data)) {
      return;
    }

    if (state === "disposing") {
      if (data.type === "DISPOSED") {
        resolveDisposeAck?.();
      }
      return;
    }

    if (state === "disposed" || state === "error") {
      return;
    }

    try {
      if (estimateMessageBytes(data) > maxMessageBytes) {
        if (data.type === "CALL") {
          const safeId =
            typeof data.id === "string" && data.id.length > 0 && data.id.length <= 128
              ? data.id
              : undefined;
          postToPort({
            protocol: MARE_PANEL_PROTOCOL,
            v: MARE_PANEL_VERSION,
            type: "ERROR",
            ...(safeId ? { id: safeId } : {}),
            error: { code: "request_too_large", message: "RPC request exceeds panel message size limit" },
          });
        }
        return;
      }
    } catch {
      return;
    }

    if (state === "init_sent") {
      if (data.type === "READY") {
        state = "ready";
        if (handshakeTimer !== undefined) {
          clearTimeout(handshakeTimer);
          handshakeTimer = undefined;
        }
        resolveReady();
        options.onReady?.();
        return;
      }
      if (data.type === "ERROR") {
        const code = typeof data.code === "string" && data.code ? data.code : "mount_failed";
        const message = typeof data.message === "string" && data.message ? data.message : "Panel failed to mount";
        failAndDispose(code, message);
        return;
      }
      if (data.type === "DISPOSED") {
        void dispose("panel_disposed");
        return;
      }
      if (data.type === "CALL" && typeof data.id === "string") {
        try {
          postToPort({
            protocol: MARE_PANEL_PROTOCOL,
            v: MARE_PANEL_VERSION,
            type: "ERROR",
            id: data.id,
            error: { code: "not_ready", message: "Panel cannot invoke RPC methods before READY" },
          });
        } catch {
          // Ignore send failure during teardown.
        }
      }
      return;
    }

    if (state === "ready") {
      switch (data.type) {
        case "CALL":
          handleCallMessage(data);
          break;
        case "CANCEL":
          if (typeof data.id === "string") {
            const ctrl = pendingCalls.get(data.id);
            if (ctrl) {
              pendingCalls.delete(data.id);
              ctrl.abort();
            }
          }
          break;
        case "FOCUS_RELEASE": {
          const dir =
            data.direction === "next" || data.direction === "prev" || data.direction === "escape"
              ? data.direction
              : undefined;
          handleFocusRelease(dir);
          break;
        }
        case "DISPOSED":
          void dispose("panel_disposed");
          break;
      }
    }
  };

  const onWindowMessage = (event: MessageEvent): void => {
    const liveWin = expectedContentWindow ?? iframe.contentWindow;
    const looksLikePanelHello =
      isPlainObject(event.data) &&
      (event.data.protocol === MARE_PANEL_PROTOCOL || event.data.type === "HELLO");

    if (!liveWin || event.source !== liveWin) {
      if (looksLikePanelHello) {
        options.onHandshakeRejected?.("wrong_source");
      }
      return;
    }

    if (helloAccepted || state !== "handshaking" || nonce === null) {
      if (looksLikePanelHello) {
        options.onHandshakeRejected?.(helloAccepted ? "replayed_hello" : "not_handshaking");
      }
      return;
    }

    if (event.origin !== "null") {
      options.onHandshakeRejected?.("wrong_origin");
      return;
    }

    if (
      !isPanelProtocolEnvelope(event.data) ||
      event.data.type !== "HELLO"
    ) {
      options.onHandshakeRejected?.("wrong_protocol");
      return;
    }

    try {
      if (estimateMessageBytes(event.data) > maxMessageBytes) {
        options.onHandshakeRejected?.("oversized_message");
        return;
      }
    } catch {
      options.onHandshakeRejected?.("wrong_protocol");
      return;
    }

    if (typeof event.data.nonce !== "string" || !constantTimeEqual(event.data.nonce, nonce)) {
      options.onHandshakeRejected?.("wrong_nonce");
      return;
    }

    const ports = event.ports;
    if (!ports || ports.length !== 1 || !ports[0]) {
      options.onHandshakeRejected?.("invalid_ports");
      return;
    }

    // Consume the single-use nonce and transition before touching the port.
    nonce = null;
    helloAccepted = true;
    expectedContentWindow = liveWin;
    state = "init_sent";
    port = ports[0];
    port.onmessage = onPortMessage;
    if (typeof port.start === "function") {
      port.start();
    }

    try {
      postToPort({
        protocol: MARE_PANEL_PROTOCOL,
        v: MARE_PANEL_VERSION,
        type: "INIT",
        binding,
        methods: [...allowedMethods],
        theme: currentTheme,
      });
    } catch (err) {
      failAndDispose("init_failed", err instanceof Error ? err.message : "Failed to send INIT");
    }
  };

  const onIframeLoad = (): void => {
    loadCount += 1;
    if (state === "disposing" || state === "disposed") {
      return;
    }
    if (loadCount > 1) {
      void dispose("unexpected_navigation");
    }
  };

  const cleanupDomAndListeners = (): void => {
    if (handshakeTimer !== undefined) {
      clearTimeout(handshakeTimer);
      handshakeTimer = undefined;
    }
    if (disposeTimer !== undefined) {
      clearTimeout(disposeTimer);
      disposeTimer = undefined;
    }
    win.removeEventListener("message", onWindowMessage);
    iframe.removeEventListener("load", onIframeLoad);
    if (port) {
      port.onmessage = null;
      try {
        port.close();
      } catch {
        // Ignore already-closed ports.
      }
      port = null;
    }
    try {
      iframe.remove();
    } catch {
      // Ignore detached iframe.
    }
    expectedContentWindow = null;
    currentTheme = null;
  };

  const dispose = (reason = "disposed"): Promise<void> => {
    if (disposePromise) {
      return disposePromise;
    }

    // Synchronous one-way transition: revoke all delegation and cancel pending calls immediately.
    state = "disposing";
    nonce = null;
    if (handshakeTimer !== undefined) {
      clearTimeout(handshakeTimer);
      handshakeTimer = undefined;
    }
    for (const ctrl of pendingCalls.values()) {
      ctrl.abort();
    }
    pendingCalls.clear();
    recentInstanceSeqs.clear();
    usedOpaqueRequestIds.clear();
    rejectReady(new PanelSdkError("disposed", `Panel bridge disposed (${reason})`));

    if (!instanceCloseNotified) {
      instanceCloseNotified = true;
      try {
        options.onCloseInstance?.({ instanceId: binding.instance_id, reason });
      } catch {
        // Ensure teardown continues even if close callback throws.
      }
    }

    const activePort = port;
    if (activePort) {
      try {
        activePort.postMessage({
          protocol: MARE_PANEL_PROTOCOL,
          v: MARE_PANEL_VERSION,
          type: "DISPOSE",
          reason,
        });
      } catch {
        // Port may already be detached.
      }
    }

    disposePromise = (async () => {
      if (activePort) {
        await new Promise<void>((resolve) => {
          resolveDisposeAck = () => {
            if (disposeTimer !== undefined) {
              clearTimeout(disposeTimer);
              disposeTimer = undefined;
            }
            resolveDisposeAck = null;
            resolve();
          };
          disposeTimer = setTimeout(() => {
            disposeTimer = undefined;
            resolveDisposeAck = null;
            resolve();
          }, disposeAckTimeoutMs);
        });
      }
      state = "disposed";
      cleanupDomAndListeners();
    })();

    return disposePromise;
  };

  win.addEventListener("message", onWindowMessage);
  iframe.src = buildPanelEntryUrl(safeEntryUrl, nonce, exactParentOrigin);
  iframe.addEventListener("load", onIframeLoad);

  if (options.container && !iframe.isConnected) {
    options.container.appendChild(iframe);
  }
  expectedContentWindow = iframe.contentWindow;

  handshakeTimer = setTimeout(() => {
    handshakeTimer = undefined;
    if (state === "handshaking" || state === "init_sent") {
      failAndDispose("handshake_timeout", "Panel iframe did not complete handshake in time");
    }
  }, handshakeTimeoutMs);

  return {
    get iframe() {
      return iframe;
    },
    get contentWindow() {
      return expectedContentWindow ?? iframe.contentWindow;
    },
    get instanceId() {
      return binding.instance_id;
    },
    get mountGeneration() {
      return binding.mount_generation;
    },
    get connectionGeneration() {
      return options.connectionGeneration;
    },
    get viewGeneration() {
      return options.viewGeneration;
    },
    get state() {
      return state;
    },
    ready,
    updateTheme(themeInput) {
      if (state === "disposing" || state === "disposed" || state === "error") {
        return false;
      }
      const sanitized = sanitizeThemeSnapshot(themeInput);
      if (!sanitized || sanitized.revision <= lastThemeRevision) {
        return false;
      }
      lastThemeRevision = sanitized.revision;
      currentTheme = sanitized;
      if (port && (state === "init_sent" || state === "ready")) {
        try {
          postToPort({
            protocol: MARE_PANEL_PROTOCOL,
            v: MARE_PANEL_VERSION,
            type: "THEME",
            theme: sanitized,
          });
          return true;
        } catch {
          return false;
        }
      }
      return true;
    },
    dispose,
  };
}
