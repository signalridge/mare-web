import { attentionStrings } from "../lib/strings/attention";
import type { AgentEventEnvelope, StatusSnapshot } from "../rpc/types";

/**
 * What this tab's session needs from a user who is not watching it.
 *
 * - `needs_you` is a state: it holds while the store's current status is `blocked`, whether that
 *   status arrived live or in a subscribe snapshot.
 * - `done` is an event: the last live, non-cancelled `turn/completed`. The next turn clears it.
 */
export type Attention =
  | { kind: "needs_you"; message: string }
  | { kind: "done"; turnId: string; error?: string }
  | null;

export interface AttentionState {
  attention: Attention;
  /** The current blocked stretch was already announced (or was the first status seen). */
  notifiedStretch: boolean;
  /** A status was observed since page load. */
  seenStatus: boolean;
}

export interface AttentionStep {
  next: AttentionState;
  /** True once per attention worth announcing (used by opt-in browser notifications). */
  notify: boolean;
}

type TurnEvent = Pick<AgentEventEnvelope, "type" | "data">;

export function initialAttentionState(): AttentionState {
  return { attention: null, notifiedStretch: false, seenStatus: false };
}

/** Fold the store's current status (live or from a subscribe snapshot) into the state. */
export function onStatus(
  s: AttentionState,
  status: StatusSnapshot | null | undefined,
): AttentionStep {
  if (!status || typeof status !== "object") return { next: s, notify: false };
  if (status.state === "blocked") {
    const message =
      (typeof status.message === "string" && status.message.trim()) ||
      attentionStrings.waitingForInput;
    // The first status after page load only sets the title: restored background tabs stay quiet.
    const notify = s.seenStatus && !s.notifiedStretch;
    const same =
      s.attention?.kind === "needs_you" && s.attention.message === message;
    if (same && s.notifiedStretch && s.seenStatus) return { next: s, notify: false };
    return {
      next: {
        attention: same ? s.attention : { kind: "needs_you", message },
        notifiedStretch: true,
        seenStatus: true,
      },
      notify,
    };
  }
  // Leaving `blocked` ends the stretch. A `working` status alone does not clear `done`: background
  // jobs and post-turn compaction report `working` after a turn has finished.
  const attention = s.attention?.kind === "needs_you" ? null : s.attention;
  if (attention === s.attention && !s.notifiedStretch && s.seenStatus) {
    return { next: s, notify: false };
  }
  return {
    next: { attention, notifiedStretch: false, seenStatus: true },
    notify: false,
  };
}

/** Drop a `done` signal: a new turn is running, or the tab now shows another session. */
export function clearDone(s: AttentionState): AttentionState {
  return s.attention?.kind === "done" ? { ...s, attention: null } : s;
}

/** Fold one turn event; `live` is false for events buffered during hydration or replayed. */
export function onTurn(
  s: AttentionState,
  ev: TurnEvent,
  live: boolean,
): AttentionStep {
  if (ev.type === "turn/started") return { next: clearDone(s), notify: false };
  if (ev.type !== "turn/completed" || !live) return { next: s, notify: false };
  const data = ev.data ?? {};
  if (
    data.status === "cancelled" ||
    data.termination_reason === "interrupted"
  ) {
    return { next: s, notify: false };
  }
  // A pending wait outranks a completion.
  if (s.attention?.kind === "needs_you") return { next: s, notify: false };
  const turnId = typeof data.turn_id === "string" ? data.turn_id : "";
  const error = errorText(data.error);
  return {
    next: {
      ...s,
      attention: { kind: "done", turnId, ...(error ? { error } : {}) },
    },
    notify: true,
  };
}

/** Tab title for an attention signal, e.g. `waiting: approve shell · Fix tests · mare`. */
export function titleFor(a: Attention, sessionTitle: string): string {
  const base = `${sessionTitle} · ${attentionStrings.appName}`;
  if (a?.kind === "needs_you") return `${a.message} · ${base}`;
  if (a?.kind === "done") return `${attentionStrings.done} · ${base}`;
  return base;
}

function errorText(err: unknown): string | undefined {
  if (typeof err === "string") return err.trim() || undefined;
  if (err && typeof err === "object") {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === "string" && msg.trim()) return msg.trim();
  }
  return undefined;
}
