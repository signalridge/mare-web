import { createEffect, createSignal, Show } from "solid-js";
import type { ApprovalDecision } from "../rpc/types";
import type { PendingApproval } from "../state/store";
import { DiffView } from "./DiffView";

export interface ApprovalCardProps {
  approval: PendingApproval;
  queueCount?: number;
  onAnswer: (decision: ApprovalDecision, amendment?: unknown, reason?: string) => void;
}

/**
 * Interactive approval prompt matching mare TUI/RPC decisions (`allow`, `allow_session`,
 * `allow_amend`, `deny`, `abort`) with diff-review gating, optional denial reason,
 * and IME-guarded keyboard shortcuts.
 */
export function ApprovalCard(props: ApprovalCardProps) {
  const [answered, setAnswered] = createSignal(false);
  const [reason, setReason] = createSignal("");
  const [diffReviewed, setDiffReviewed] = createSignal(false);
  let cardRef: HTMLDivElement | undefined;
  let composing = false;
  let compositionEnded = false;

  createEffect(() => {
    void props.approval.rpcId;
    setAnswered(false);
    setReason("");
    setDiffReviewed(!Boolean(props.approval.params.diff));
    queueMicrotask(() => {
      if (cardRef && (!document.activeElement || !cardRef.contains(document.activeElement))) {
        cardRef.focus();
      }
    });
  });

  const approvalBlocked = () => Boolean(props.approval.params.diff) && !diffReviewed();

  const submit = (decision: ApprovalDecision, amendment?: unknown) => {
    if (answered()) return;
    if (decision !== "deny" && decision !== "abort" && approvalBlocked()) return;
    setAnswered(true);
    const note = decision === "deny" || decision === "abort" ? reason().trim() || undefined : undefined;
    props.onAnswer(decision, amendment, note);
  };

  const onKeyDown = (ev: KeyboardEvent) => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (
      ev.defaultPrevented ||
      target?.closest('input, textarea, select, [contenteditable="true"]')
    ) {
      return;
    }
    if (ev.key !== "Enter" && ev.key !== "Escape") return;
    if (ev.key === "Enter" && target?.closest('button, a[href], [role="button"]')) return;
    if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return;
    if (ev.repeat || composing || compositionEnded || ev.isComposing || ev.keyCode === 229) return;
    ev.preventDefault();
    ev.stopPropagation();
    submit(ev.key === "Enter" ? "allow" : "deny");
  };

  const p = () => props.approval.params;

  return (
    <div
      ref={cardRef}
      class="approval-dock"
      data-component="approval-card"
      aria-busy={answered()}
      tabIndex={-1}
      on:keydown={onKeyDown}
      onKeyUp={() => {
        compositionEnded = false;
      }}
      onCompositionStart={() => {
        composing = true;
      }}
      onCompositionEnd={() => {
        composing = false;
        compositionEnded = true;
      }}
    >
      <div class="approval-strip">
        <span>
          <span class="status-dot dot-running" style={{ "margin-right": "8px" }} />
          Approval required · {p().kind === "network" ? `Network (${p().host ?? "unknown"})` : p().tool ?? "tool"}
        </span>
        <span class="inline-flex items-center gap-2" style={{ color: "var(--text-muted)", "font-weight": 400 }}>
          <span>
            {p().side_effect ?? ""}
            {p().unconfined ? " · unconfined" : ""}
          </span>
          <Show when={(props.queueCount ?? 1) > 1}>
            <span class="rich-chip" data-component="approval-queue">
              1 / {props.queueCount}
            </span>
          </Show>
        </span>
      </div>

      <div class="approval-body">
        <Show when={p().reason}>
          <div>{p().reason}</div>
        </Show>

        <div style={{ "font-size": "13px", color: "var(--text-muted)" }}>
          cwd: <code>{p().cwd}</code>
        </div>

        <Show when={p().command}>
          <div>
            <div class="tool-section-label">Command</div>
            <pre class="tool-pre">{p().command}</pre>
          </div>
        </Show>

        <Show when={p().diff}>
          <DiffView
            unified={p().diff!}
            path={p().tool ?? "patch"}
            onFullDiffViewed={() => setDiffReviewed(true)}
          />
          <Show when={approvalBlocked()}>
            <div style={{ "font-size": "13px", color: "var(--warning)" }}>
              Review the full diff (scroll to end or click “Mark reviewed”) before approving.
            </div>
          </Show>
        </Show>

        <Show when={!p().command && !p().diff && p().arguments}>
          <div>
            <div class="tool-section-label">Arguments</div>
            <pre class="tool-pre">{JSON.stringify(p().arguments, null, 2)}</pre>
          </div>
        </Show>

        <Show when={p().requested_permissions}>
          <div>
            <div class="tool-section-label">
              Requested permissions {p().scope ? `(${p().scope})` : ""}
            </div>
            <pre class="tool-pre">{JSON.stringify(p().requested_permissions, null, 2)}</pre>
          </div>
        </Show>

        <input
          type="text"
          class="sidebar-search"
          aria-label="Optional reason for denial"
          placeholder="Optional reason if denying (shown to model)…"
          disabled={answered()}
          value={reason()}
          onInput={(e) => setReason(e.currentTarget.value)}
        />
      </div>

      <div class="approval-actions">
        <button
          type="button"
          class="btn btn-danger"
          disabled={answered()}
          onClick={() => submit("abort")}
        >
          Abort turn
        </button>
        <button
          type="button"
          class="btn"
          disabled={answered()}
          onClick={() => submit("deny")}
        >
          Deny
        </button>
        <button
          type="button"
          class="btn"
          disabled={answered() || approvalBlocked()}
          onClick={() => submit("allow_session")}
        >
          Allow session
        </button>
        <Show when={p().proposed_amendment}>
          <button
            type="button"
            class="btn"
            disabled={answered() || approvalBlocked()}
            onClick={() => submit("allow_amend", p().proposed_amendment)}
          >
            Always allow
          </button>
        </Show>
        <button
          type="button"
          class="btn btn-primary"
          disabled={answered() || approvalBlocked()}
          onClick={() => submit("allow")}
        >
          Allow once
        </button>
      </div>
    </div>
  );
}
