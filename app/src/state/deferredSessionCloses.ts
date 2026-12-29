import type { Accessor } from "solid-js";
import type { ConnectionState } from "../rpc/client";
import type { LiveSession, SessionSummary } from "../rpc/types";
import type { StoreRuntime } from "./storeTypes";

/** How often a background tab re-polls `session.list` while a close is deferred. */
const DEFERRED_SESSION_CLOSE_POLL_MS = 30_000;

/**
 * Result of one `session.close {if_unused: true}` attempt: `closed` (released), `in_use` (the
 * core kept it), `gone` (unknown or stale session) or `failed` (any other error).
 */
export type IfUnusedCloseOutcome = "closed" | "in_use" | "gone" | "failed";

interface DeferredSessionClosesDeps {
  runtime: StoreRuntime;
  activeSession: Accessor<LiveSession | null>;
  connectionState: Accessor<ConnectionState>;
  supportsAtomicSessionClose: () => boolean;
  requestClose: (sessionId: string, epoch: string | undefined) => Promise<IfUnusedCloseOutcome>;
  refreshSessions: () => Promise<void>;
}

/**
 * Sessions the user switched away from while they were still busy. The web detaches from them,
 * so it never hears when they go idle; each `session.list` refresh retries the close, and the
 * core's `if_unused` check decides whether the runtime (and its writer lock) can be released.
 */
export function createDeferredSessionCloses(deps: DeferredSessionClosesDeps) {
  const { runtime } = deps;
  const pending = runtime.deferredSessionCloses;

  function syncTimer(): void {
    const wanted = pending.size > 0 && deps.connectionState() === "connected";
    if (wanted && runtime.deferredSessionCloseTimer === null) {
      runtime.deferredSessionCloseTimer = setInterval(() => {
        if (deps.connectionState() !== "connected") {
          syncTimer();
          return;
        }
        void deps.refreshSessions();
      }, DEFERRED_SESSION_CLOSE_POLL_MS);
    } else if (!wanted && runtime.deferredSessionCloseTimer !== null) {
      clearInterval(runtime.deferredSessionCloseTimer);
      runtime.deferredSessionCloseTimer = null;
    }
  }

  function defer(sessionId: string, epoch: string | undefined): void {
    pending.set(sessionId, epoch);
    syncTimer();
  }

  function forget(sessionId: string): void {
    if (pending.delete(sessionId)) syncTimer();
  }

  function retry(list: SessionSummary[]): void {
    if (pending.size === 0) return;
    if (!deps.supportsAtomicSessionClose()) {
      pending.clear();
      syncTimer();
      return;
    }
    for (const [sid, epoch] of [...pending]) {
      if (deps.activeSession()?.session_id === sid) {
        pending.delete(sid);
        continue;
      }
      if (
        runtime.pendingSwitchSessionId === sid ||
        runtime.inflightSessionCloses.has(sid)
      )
        continue;
      const summary = list.find((s) => s.session_id === sid);
      if (summary?.loaded === false) {
        pending.delete(sid);
        continue;
      }
      // The list is paged and only advisory: an absent session is still tried, and only a
      // reported busy one skips the call. The core's in_use answer is the actual gate.
      if (summary?.status === "busy") continue;
      void deps.requestClose(sid, epoch).then((outcome) => {
        if (!pending.has(sid) || pending.get(sid) !== epoch) return;
        if (outcome === "closed" || outcome === "gone") {
          pending.delete(sid);
          syncTimer();
        }
      });
    }
    syncTimer();
  }

  /** Stop polling while disconnected; the next refresh after reconnect re-arms it. */
  function pause(): void {
    if (runtime.deferredSessionCloseTimer !== null) {
      clearInterval(runtime.deferredSessionCloseTimer);
      runtime.deferredSessionCloseTimer = null;
    }
  }

  function stop(): void {
    pending.clear();
    pause();
  }

  return { defer, forget, retry, pause, stop };
}
