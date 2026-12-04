import type {
  ClientCapabilities,
  InitializeResult,
  JsonRpcEnvelope,
  RequestId,
  RpcError,
} from "./types";

export type ConnectionState =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "auth_required"
  | "incompatible"
  | "disconnected";

export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open" | "close" | "error" | "message", listener: (ev: any) => void): void;
  removeEventListener(type: "open" | "close" | "error" | "message", listener: (ev: any) => void): void;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export interface ReconnectConfig {
  backoffBaseMs?: number;
  backoffFactor?: number;
  backoffMaxMs?: number;
  stableResetMs?: number;
  probeTimeoutMs?: number;
}

export type CallbackHandler<P = any, R = any> = (
  params: P,
  ctx: { id: RequestId; signal: AbortSignal },
) => Promise<R> | R;

export interface RpcClientOptions {
  url?: string;
  clientInfo?: { name: string; version?: string };
  capabilities?: ClientCapabilities;
  socketFactory?: WebSocketFactory;
  probeAuth?: () => Promise<boolean>;
  probeConnection?: () => Promise<void>;
  reconnect?: ReconnectConfig;
  getSessionContext?: () => string | null;
  onStateChange?: (state: ConnectionState, detail?: string) => void;
  onConnected?: (init: InitializeResult) => void;
  onDisconnected?: (reason: { code?: number; reason?: string; authRequired?: boolean }) => void;
}

const WS_CLOSE_AUTH_REVOKED = 4001;

export class RpcCallError extends Error {
  readonly code: number;
  readonly rpcCode?: string;
  readonly data?: unknown;

  constructor(err: RpcError) {
    super(err.message);
    this.name = "RpcCallError";
    this.code = err.code;
    this.rpcCode = err.data?.code;
    this.data = err.data?.data;
  }
}

function defaultWsUrl(): string {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${location.host}/rpc`;
}

async function defaultProbeAuth(): Promise<boolean> {
  if (typeof fetch !== "function" || typeof location === "undefined") return true;
  try {
    // `/ui/` requires auth on mare host while `/readyz` does not.
    const res = await fetch(location.pathname || "/ui/", {
      method: "HEAD",
      credentials: "same-origin",
      redirect: "manual",
    });
    return res.status !== 401 && res.status !== 403 && res.status !== 303;
  } catch {
    return true;
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function waitForAbortSignal(primary: AbortSignal, secondary: AbortSignal): Promise<void> {
  if (primary.aborted || secondary.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      primary.removeEventListener("abort", done);
      secondary.removeEventListener("abort", done);
      resolve();
    };
    primary.addEventListener("abort", done, { once: true });
    secondary.addEventListener("abort", done, { once: true });
  });
}

/**
 * Bidirectional JSON-RPC 2.0 WebSocket client with generation-scoped handshake,
 * exponential backoff reconnection, and callback cancellation.
 */
export class MareRpcClient {
  private readonly url: string;
  private readonly socketFactory: WebSocketFactory;
  private readonly probeAuth: () => Promise<boolean>;
  private readonly clientInfo: { name: string; version?: string };
  private readonly capabilities: ClientCapabilities;
  private readonly backoffBaseMs: number;
  private readonly backoffFactor: number;
  private readonly backoffMaxMs: number;
  private readonly stableResetMs: number;
  private readonly probeTimeoutMs: number;

  private ws: WebSocketLike | null = null;
  private immediateReconnectRequested = false;
  private initialized = false;
  private negotiatedProtocolVersion: string | null = null;
  private lastProtocolVersion: string | null = null;
  private running = false;
  private networkAvailable = true;
  private attempt = 0;
  private generation = 0;
  private nextId = 1;
  private state: ConnectionState = "disconnected";
  private loopAbort: AbortController | null = null;
  private retryAbort: AbortController | null = null;
  private generationAbort: AbortController | null = null;
  private probeAbort: AbortController | null = null;
  private stableTimer: ReturnType<typeof setTimeout> | null = null;
  private probing: Promise<boolean> | null = null;

  private pending = new Map<
    RequestId,
    { resolve: (v: unknown) => void; reject: (e: unknown) => void; cleanupAbort?: () => void }
  >();
  private inflightCallbacks = new Map<string, { ac: AbortController; sessionId: string | null }>();
  private notifications = new Map<string, Set<(params: any) => void>>();
  private callbacks = new Map<string, CallbackHandler>();

  constructor(private readonly options: RpcClientOptions = {}) {
    this.url = options.url ?? defaultWsUrl();
    this.socketFactory = options.socketFactory ?? ((url) => new WebSocket(url));
    this.probeAuth = options.probeAuth ?? defaultProbeAuth;
    this.clientInfo = options.clientInfo ?? { name: "mare-web", version: "0.1.0" };
    this.capabilities = options.capabilities ?? {
      callbacks: false,
      ui: true,
      approvals: true,
      elicitation: true,
    };
    this.backoffBaseMs = options.reconnect?.backoffBaseMs ?? 500;
    this.backoffFactor = options.reconnect?.backoffFactor ?? 2;
    this.backoffMaxMs = options.reconnect?.backoffMaxMs ?? 10_000;
    this.stableResetMs = options.reconnect?.stableResetMs ?? 5_000;
    this.probeTimeoutMs = options.reconnect?.probeTimeoutMs ?? 2_500;
  }

  getState(): ConnectionState {
    return this.state;
  }

  getProtocolVersion(): string | null {
    return this.negotiatedProtocolVersion;
  }

  getLastProtocolVersion(): string | null {
    return this.lastProtocolVersion;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loopAbort = new AbortController();
    void this.loop(this.loopAbort.signal);
  }

  stop(): void {
    this.running = false;
    this.lastProtocolVersion = null;
    this.probeAbort?.abort();
    this.probeAbort = null;
    this.loopAbort?.abort();
    this.loopAbort = null;
    this.retryAbort?.abort();
    this.retryAbort = null;
    this.generationAbort?.abort();
    this.generationAbort = null;
    this.closeCurrentSocket();
    this.setState("disconnected");
  }

  reconnect(): void {
    this.attempt = 0;
    this.networkAvailable = true;
    this.immediateReconnectRequested = true;
    if (!this.running) {
      this.immediateReconnectRequested = false;
      this.start();
      return;
    }
    this.setState("reconnecting");
    this.generationAbort?.abort();
    this.retryAbort?.abort();
  }

  /**
   * Probe an established socket on foreground/network events before replacing it.
   */
  async probeOrReconnect(): Promise<boolean> {
    if (!this.running) return false;
    if (!this.ws || !this.initialized) {
      if (this.state !== "auth_required") {
        this.retryAbort?.abort();
      }
      return false;
    }
    if (this.probing) return this.probing;
    const gen = this.generation;
    const runProbe = async (): Promise<boolean> => {
      const ac = new AbortController();
      this.probeAbort = ac;
      let probeTimer: ReturnType<typeof setTimeout> | null = null;
      let onProbeAbort: (() => void) | null = null;
      try {
        const probeCall = this.options.probeConnection
          ? this.options.probeConnection()
          : this.call("status.get", {});
        await Promise.race([
          probeCall,
          new Promise<never>((_, reject) => {
            onProbeAbort = () => reject(new Error("connection probe cancelled"));
            if (ac.signal.aborted) {
              onProbeAbort();
              return;
            }
            ac.signal.addEventListener("abort", onProbeAbort, { once: true });
            probeTimer = setTimeout(() => {
              if (onProbeAbort) ac.signal.removeEventListener("abort", onProbeAbort);
              reject(new Error("connection probe timed out"));
            }, this.probeTimeoutMs);
          }),
        ]);
        return true;
      } catch {
        if (this.running && gen === this.generation) {
          if (!this.networkAvailable) {
            this.setState("disconnected", "offline");
            this.generationAbort?.abort();
          } else {
            this.reconnect();
          }
        }
        return false;
      } finally {
        if (probeTimer !== null) {
          clearTimeout(probeTimer);
          probeTimer = null;
        }
        if (onProbeAbort) {
          ac.signal.removeEventListener("abort", onProbeAbort);
          onProbeAbort = null;
        }
        if (this.probeAbort === ac) {
          this.probeAbort = null;
        }
        this.probing = null;
      }
    };
    this.probing = runProbe();
    return this.probing;
  }

  setNetworkAvailable(available: boolean): void {
    if (this.networkAvailable === available) return;
    this.networkAvailable = available;
    if (!this.running) return;
    if (!available) {
      if (this.initialized) {
        // OS offline signals can be false on loopback; probe first.
        void this.probeOrReconnect();
        return;
      }
      this.setState("disconnected", "offline");
      this.generationAbort?.abort();
    } else if (this.initialized) {
      void this.probeOrReconnect();
    } else {
      this.attempt = 0;
      this.setState("reconnecting");
      this.retryAbort?.abort();
    }
  }

  onNotification<T = unknown>(method: string, handler: (params: T) => void): () => void {
    let set = this.notifications.get(method);
    if (!set) {
      set = new Set();
      this.notifications.set(method, set);
    }
    set.add(handler);
    return () => set!.delete(handler);
  }

  onCallback<P = unknown, R = unknown>(method: string, handler: CallbackHandler<P, R>): () => void {
    this.callbacks.set(method, handler as CallbackHandler);
    return () => {
      if (this.callbacks.get(method) === handler) {
        this.callbacks.delete(method);
      }
    };
  }

  notify(method: string, params?: unknown): boolean {
    if (!this.ws || !this.initialized) return false;
    const payload: JsonRpcEnvelope = { jsonrpc: "2.0", method };
    if (params !== undefined) payload.params = params;
    try {
      this.ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  call<T = unknown>(
    method: string,
    params?: unknown,
    opts?: { signal?: AbortSignal },
  ): Promise<T> {
    if (opts?.signal?.aborted) {
      return Promise.reject(
        new RpcCallError({
          code: -32000,
          message: "Request aborted",
          data: { code: "aborted" },
        }),
      );
    }
    if (!this.ws || (!this.initialized && method !== "initialize")) {
      return Promise.reject(
        new RpcCallError({
          code: -32000,
          message: "RPC connection is not ready",
          data: { code: "disconnected" },
        }),
      );
    }
    const id = this.nextId++;
    const payload: JsonRpcEnvelope = { jsonrpc: "2.0", id, method };
    if (params !== undefined) payload.params = params;
    try {
      this.ws.send(JSON.stringify(payload));
    } catch (err) {
      return Promise.reject(err);
    }
    return new Promise<T>((resolve, reject) => {
      let cleanupAbort: (() => void) | undefined;
      if (opts?.signal) {
        const onAbort = () => {
          const entry = this.pending.get(id);
          if (!entry) return;
          this.pending.delete(id);
          entry.cleanupAbort?.();
          this.notify("$/cancel_request", { id });
          reject(
            new RpcCallError({
              code: -32000,
              message: "Request aborted",
              data: { code: "aborted" },
            }),
          );
        };
        opts.signal.addEventListener("abort", onAbort, { once: true });
        cleanupAbort = () => opts.signal?.removeEventListener("abort", onAbort);
      }
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        cleanupAbort,
      });
    });
  }

  private notifyDisconnected(
    outcome: { code?: number; reason?: string },
    authRequired: boolean,
  ): void {
    try {
      this.options.onDisconnected?.({
        code: outcome.code,
        reason: outcome.reason,
        authRequired,
      });
    } catch (err) {
      console.error("[mare-rpc] onDisconnected threw:", err);
    }
  }

  private setState(next: ConnectionState, detail?: string): void {
    if (this.state === next && detail === undefined) return;
    this.state = next;
    try {
      this.options.onStateChange?.(next, detail);
    } catch (err) {
      console.error("[mare-rpc] onStateChange threw:", err);
    }
  }

  private computeBackoffMs(attempt: number): number {
    const cap = Math.min(
      this.backoffMaxMs,
      this.backoffBaseMs * this.backoffFactor ** Math.max(0, attempt - 1),
    );
    return cap * 0.5 + Math.random() * (cap * 0.5);
  }

  private closeCurrentSocket(): void {
    if (this.stableTimer) {
      clearTimeout(this.stableTimer);
      this.stableTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    this.initialized = false;
    this.negotiatedProtocolVersion = null;
    this.rejectAllPending("disconnected", "connection closed");
    this.abortAllCallbacks();
    if (ws) {
      try {
        ws.close();
      } catch {
        // Ignore close errors on already-closed sockets.
      }
    }
  }

  abortInflightCallbacks(
    opts?: Set<string> | { excludeIds?: Set<string>; sessionId?: string | null },
  ): void {
    if (opts instanceof Set || opts === undefined) {
      this.abortAllCallbacks(opts);
      return;
    }
    this.abortAllCallbacks(opts.excludeIds, opts.sessionId);
  }

  private rejectAllPending(rpcCode: string, message: string): void {
    for (const [, p] of this.pending) {
      p.cleanupAbort?.();
      p.reject(new RpcCallError({ code: -32000, message, data: { code: rpcCode } }));
    }
    this.pending.clear();
  }

  private abortAllCallbacks(excludeIds?: Set<string>, onlySessionId?: string | null): void {
    for (const [key, entry] of this.inflightCallbacks) {
      if (excludeIds?.has(key)) continue;
      if (onlySessionId !== undefined && onlySessionId !== null && entry.sessionId !== onlySessionId) {
        continue;
      }
      entry.ac.abort();
      this.inflightCallbacks.delete(key);
    }
  }

  private async loop(loopSignal: AbortSignal): Promise<void> {
    let isRetry = false;
    while (this.running && !loopSignal.aborted) {
      if (!this.networkAvailable) {
        this.setState("disconnected", "offline");
        const ac = new AbortController();
        this.retryAbort = ac;
        await waitForAbortSignal(loopSignal, ac.signal);
        this.retryAbort = null;
        if (!this.running || loopSignal.aborted) return;
        isRetry = true;
        continue;
      }

      if (isRetry && !this.immediateReconnectRequested) {
        this.attempt += 1;
        this.setState("reconnecting");
        const delayAc = new AbortController();
        this.retryAbort = delayAc;
        const onLoopAbort = () => delayAc.abort();
        loopSignal.addEventListener("abort", onLoopAbort, { once: true });
        try {
          await sleep(this.computeBackoffMs(this.attempt), delayAc.signal);
        } finally {
          loopSignal.removeEventListener("abort", onLoopAbort);
          this.retryAbort = null;
        }
        if (!this.running || loopSignal.aborted) return;
      } else {
        this.immediateReconnectRequested = false;
        this.setState("connecting");
      }

      const outcome = await this.runGeneration(loopSignal);
      if (!this.running || loopSignal.aborted) return;

      if (outcome.authRequired) {
        this.setState("auth_required", outcome.reason || "authentication required");
        this.notifyDisconnected(outcome, true);
        // Pause retry loop until explicit reconnect() after user logs in via `?token=` from `mare --web`.
        const waitAc = new AbortController();
        this.retryAbort = waitAc;
        await waitForAbortSignal(loopSignal, waitAc.signal);
        this.retryAbort = null;
        isRetry = false;
        continue;
      }

      if (outcome.incompatible) {
        this.running = false;
        this.setState(
          "incompatible",
          outcome.reason || "Unsupported mare RPC protocol version",
        );
        this.notifyDisconnected(outcome, false);
        return;
      }

      this.notifyDisconnected(outcome, false);
      isRetry = true;
    }
  }

  private runGeneration(
    loopSignal: AbortSignal,
  ): Promise<{ authRequired: boolean; incompatible?: boolean; code?: number; reason?: string }> {
    const gen = ++this.generation;
    const genAc = new AbortController();
    this.generationAbort = genAc;

    return new Promise((resolve) => {
      let settled = false;
      let opened = false;
      let listenersBound = false;
      let ws: WebSocketLike | undefined;

      const cleanup = () => {
        if (!listenersBound || !ws) return;
        listenersBound = false;
        ws.removeEventListener("open", onOpen);
        ws.removeEventListener("message", onMessage);
        ws.removeEventListener("error", onError);
        ws.removeEventListener("close", onClose);
        loopSignal.removeEventListener("abort", onAbort);
        genAc.signal.removeEventListener("abort", onAbort);
      };

      const finish = (outcome: {
        authRequired: boolean;
        incompatible?: boolean;
        code?: number;
        reason?: string;
      }) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (ws && this.ws === ws) {
          this.closeCurrentSocket();
        }
        if (this.generationAbort === genAc) {
          this.generationAbort = null;
        }
        resolve(outcome);
      };

      try {
        ws = this.socketFactory(this.url);
      } catch (err) {
        finish({
          authRequired: false,
          reason: err instanceof Error ? err.message : String(err),
        });
        return;
      }

      this.ws = ws;
      this.initialized = false;

      const onOpen = async () => {
        if (settled || gen !== this.generation || genAc.signal.aborted) return;
        opened = true;
        try {
          const init = await this.call<InitializeResult>("initialize", {
            protocol_version: "3.0",
            client: this.clientInfo,
            capabilities: this.capabilities,
          });
          if (settled || gen !== this.generation || genAc.signal.aborted) return;
          this.initialized = true;
          this.negotiatedProtocolVersion = init.protocol_version ?? null;
          this.lastProtocolVersion = this.negotiatedProtocolVersion;
          // Reset backoff only once the connection stays healthy.
          if (this.stableTimer) clearTimeout(this.stableTimer);
          this.stableTimer = setTimeout(() => {
            if (this.running && gen === this.generation && this.initialized) {
              this.attempt = 0;
            }
          }, this.stableResetMs);
          this.setState("connected");
          try {
            this.options.onConnected?.(init);
          } catch (err) {
            console.error("[mare-rpc] onConnected threw:", err);
          }
        } catch (err) {
          const incompatible =
            err instanceof RpcCallError && err.rpcCode === "unsupported_version";
          finish({
            authRequired: false,
            incompatible,
            reason: err instanceof Error ? err.message : String(err),
          });
        }
      };

      const onMessage = (ev: { data: unknown }) => {
        if (settled || gen !== this.generation) return;
        let msg: JsonRpcEnvelope;
        try {
          msg = JSON.parse(String(ev.data)) as JsonRpcEnvelope;
        } catch {
          return;
        }
        this.handleEnvelope(msg);
      };

      const onError = () => {
        // Browsers always fire close right after error, but handle non-opening transports safely.
      };

      const onClose = async (ev: { code?: number; reason?: string }) => {
        const code = typeof ev?.code === "number" ? ev.code : undefined;
        const reason = typeof ev?.reason === "string" ? ev.reason : undefined;
        if (code === WS_CLOSE_AUTH_REVOKED) {
          finish({ authRequired: true, code, reason: reason || "token rotated" });
          return;
        }
        if (!opened) {
          const ok = await this.probeAuth().catch(() => true);
          if (!ok) {
            finish({ authRequired: true, code, reason: "authentication required" });
            return;
          }
        }
        finish({ authRequired: false, code, reason });
      };

      const onAbort = () => {
        finish({ authRequired: false, reason: "aborted" });
      };

      listenersBound = true;
      ws.addEventListener("open", onOpen);
      ws.addEventListener("message", onMessage);
      ws.addEventListener("error", onError);
      ws.addEventListener("close", onClose);
      loopSignal.addEventListener("abort", onAbort, { once: true });
      genAc.signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  private handleEnvelope(msg: JsonRpcEnvelope): void {
    // Response to our outgoing call.
    if (msg.id !== undefined && msg.id !== null && !msg.method) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      p.cleanupAbort?.();
      if (msg.error) {
        p.reject(new RpcCallError(msg.error));
      } else {
        p.resolve(msg.result);
      }
      return;
    }

    // Notification (no id)
    if (msg.method && (msg.id === undefined || msg.id === null)) {
      if (msg.method === "$/cancelRequest" || msg.method === "$/cancel_request") {
        const targetId = (msg.params as { id?: RequestId } | undefined)?.id;
        if (targetId !== undefined) {
          const key = String(targetId);
          const entry = this.inflightCallbacks.get(key);
          if (entry) {
            this.inflightCallbacks.delete(key);
            entry.ac.abort();
          }
        }
      }
      this.notifications.get(msg.method)?.forEach((fn) => {
        try {
          fn(msg.params);
        } catch (err) {
          console.error(`[mare-rpc] notification handler for ${msg.method} threw:`, err);
        }
      });
      return;
    }

    // Server -> client callback request (has method and id).
    if (msg.method && msg.id !== undefined && msg.id !== null) {
      void this.handleCallbackRequest(msg.id, msg.method, msg.params);
    }
  }

  private async handleCallbackRequest(
    id: RequestId,
    method: string,
    params: unknown,
  ): Promise<void> {
    const handler = this.callbacks.get(method);
    if (!handler) {
      this.sendReply(id, undefined, {
        code: -32601,
        message: `unsupported callback: ${method}`,
        data: { code: "method_not_found" },
      });
      return;
    }

    const key = String(id);
    const ac = new AbortController();
    const rawSid =
      params && typeof params === "object" && typeof (params as { session_id?: unknown }).session_id === "string"
        ? (params as { session_id: string }).session_id.trim() || null
        : null;
    const sessionId = rawSid ?? this.options.getSessionContext?.() ?? null;
    this.inflightCallbacks.set(key, { ac, sessionId });

    try {
      const result = await handler(params, { id, signal: ac.signal });
      if (ac.signal.aborted) return;
      this.inflightCallbacks.delete(key);
      this.sendReply(id, result);
    } catch (err) {
      if (ac.signal.aborted) return;
      this.inflightCallbacks.delete(key);
      this.sendReply(id, undefined, {
        code: -32603,
        message: err instanceof Error ? err.message : String(err),
        data: { code: "internal" },
      });
    }
  }

  private sendReply(id: RequestId, result?: unknown, error?: RpcError): void {
    if (!this.ws) return;
    const envelope: JsonRpcEnvelope = error
      ? { jsonrpc: "2.0", id, error }
      : { jsonrpc: "2.0", id, result: result ?? {} };
    try {
      this.ws.send(JSON.stringify(envelope));
    } catch {
      // Socket closed while replying.
    }
  }
}
