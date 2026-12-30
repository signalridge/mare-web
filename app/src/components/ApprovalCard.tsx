import { BidiLabel, stripBidiControls } from "@mare-web/node-renderer";
import { createEffect, createMemo, createSignal, createUniqueId, Show } from "solid-js";
import { t } from "../i18n";
import { createStableAnnouncement } from "../i18n/format";
import type { ApprovalDecision, ApprovalRequestParams, SessionSummary } from "../rpc/types";
import type { PendingApproval } from "../state/store";
import { DiffView } from "./DiffView";

export interface ApprovalCardProps {
  approval: PendingApproval;
  queueCount?: number;
  sessions?: SessionSummary[];
  activeSessionId?: string | null;
  autoFocus?: boolean;
  onSwitchSession?: (sessionId: string) => void;
  onAnswer: (decision: ApprovalDecision, amendment?: unknown, reason?: string) => void;
}

function hasOpenBlockingModal(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(
    document.querySelector(
      '[role="dialog"][aria-modal="true"]:not([data-closed]):not([data-component="overlay-surface"]), [role="alertdialog"][aria-modal="true"]:not([data-closed])',
    ),
  );
}

function shouldAutoFocusApprovalCard(cardRef: HTMLDivElement | undefined, allowAutoFocus?: boolean): boolean {
  if (allowAutoFocus === false || !cardRef || typeof document === "undefined") return false;
  if (cardRef.closest("[inert]")) return false;
  if (hasOpenBlockingModal()) return false;
  const active = document.activeElement;
  if (active && cardRef.contains(active)) return false;
  if (
    !active ||
    active === document.body ||
    active === document.documentElement ||
    !active.isConnected ||
    Boolean(active.closest('[inert], [data-closed], [aria-hidden="true"]'))
  ) {
    return true;
  }
  if (
    active instanceof Element &&
    active.closest('[data-component="overlay-surface"]') &&
    !active.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')
  ) {
    return true;
  }
  return false;
}

interface DescribedAmendment {
  ruleText: string;
  lifetimeLabel: string;
  scopeLabel: string | null;
  broaderNote: string | null;
}

function describeProposedAmendment(
  amendment: unknown,
  params: ApprovalRequestParams,
): DescribedAmendment | null {
  if (!amendment) return null;
  if (typeof amendment === "string") {
    return {
      ruleText: amendment,
      lifetimeLabel: t("approval.lifetimePersistent"),
      scopeLabel: params.scope ?? null,
      broaderNote: null,
    };
  }
  if (typeof amendment !== "object" || Array.isArray(amendment)) {
    return {
      ruleText: JSON.stringify(amendment),
      lifetimeLabel: t("approval.lifetimePersistent"),
      scopeLabel: params.scope ?? null,
      broaderNote: null,
    };
  }
  const rec = amendment as Record<string, unknown>;
  const argv = Array.isArray(rec.argv)
    ? rec.argv.filter((x): x is string => typeof x === "string")
    : null;
  const toolName = typeof rec.tool === "string" && rec.tool ? rec.tool : null;
  const description = typeof rec.description === "string" && rec.description ? rec.description : null;
  const expires = typeof rec.expires === "string" ? rec.expires : null;
  const ruleScope =
    typeof rec.scope === "string" && rec.scope
      ? rec.scope
      : params.scope ?? (params.unconfined ? "unconfined" : null);
  const ruleCwd = typeof rec.cwd === "string" && rec.cwd ? rec.cwd : null;

  const ruleText =
    description ??
    (argv && argv.length > 0
      ? t("approval.ruleCommandPrefix", { prefix: argv.join(" ") })
      : toolName
        ? t("approval.ruleTool", { tool: toolName })
        : JSON.stringify(amendment));

  const lifetimeLabel =
    expires === "session"
      ? t("approval.lifetimeSession")
      : expires && expires !== "never"
        ? t("approval.lifetimeExpires", { expires })
        : t("approval.lifetimePersistent");

  const scopeParts = [
    ruleScope ? t("approval.scopeEntry", { scope: ruleScope }) : null,
    ruleCwd && ruleCwd !== params.cwd ? t("approval.cwdEntry", { cwd: ruleCwd }) : null,
  ].filter(Boolean);
  const scopeLabel = scopeParts.length > 0 ? scopeParts.join(" · ") : null;

  let broaderNote: string | null = null;
  if (argv && argv.length > 0 && params.command && argv.join(" ").trim() !== params.command.trim()) {
    broaderNote = t("approval.broaderCommandNote", { prefix: argv.join(" ") });
  } else if (!argv && toolName && expires !== "session") {
    broaderNote = t("approval.broaderToolNote", { tool: toolName });
  }

  return { ruleText, lifetimeLabel, scopeLabel, broaderNote };
}

/**
 * Interactive approval prompt matching mare TUI/RPC decisions (`allow`, `allow_session`,
 * `allow_amend`, `deny`, `abort`) with provenance, rule-scope transparency, diff-review gating,
 * optional denial reason, and IME-guarded keyboard shortcuts.
 */
export function ApprovalCard(props: ApprovalCardProps) {
  const [answered, setAnswered] = createSignal(false);
  const [reason, setReason] = createSignal("");
  const [diffReviewed, setDiffReviewed] = createSignal(false);
  const diffReviewedAnnouncement = createStableAnnouncement(
    () => (diffReviewed() ? "reviewed" : ""),
    () => (diffReviewed() ? t("approval.diffReviewedAnnouncement") : ""),
  );
  let cardRef: HTMLDivElement | undefined;
  const headingId = createUniqueId();
  const envNoticeId = createUniqueId();
  const blockNoticeId = createUniqueId();
  const ruleNoticeId = createUniqueId();
  let composing = false;
  let compositionEnded = false;

  createEffect(() => {
    void props.approval.rpcId;
    setAnswered(false);
    setReason("");
    setDiffReviewed(!Boolean(props.approval.params.diff));
    queueMicrotask(() => {
      if (shouldAutoFocusApprovalCard(cardRef, props.autoFocus)) {
        cardRef!.focus();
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
      cardRef?.closest("[inert]") ||
      (target && cardRef && !cardRef.contains(target)) ||
      document.querySelector('[data-dialog-layer="top"][role="dialog"]:not([data-closed]), [data-dialog-layer="top"][role="alertdialog"]:not([data-closed])') ||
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
  const environmentName = () => {
    const env = p().environment;
    return typeof env === "string" && env.trim().length > 0 ? env : null;
  };
  // false: mare applies `allow_session` / `allow_amend` as `allow`, so neither is offered.
  // Absent (older mare) means they are honoured.
  const sessionAllowed = () => p().session_allowed !== false;
  const provenance = createMemo(() => {
    const params = p();
    const sid = params.session_id ?? undefined;
    const origin = params.origin ?? undefined;
    const matchedSession = sid ? props.sessions?.find((s) => s.session_id === sid) : undefined;
    const sessionLabel = sid
      ? matchedSession?.name
        ? `${matchedSession.name} (${sid})`
        : sid
      : null;
    const isOtherSession = Boolean(sid && props.activeSessionId && sid !== props.activeSessionId);
    const subagentTitle = origin
      ? origin.label || origin.name || origin.agent_id || origin.subagent_id || null
      : null;
    const subagentId = origin?.subagent_id && origin.subagent_id !== subagentTitle ? origin.subagent_id : null;
    const hasOriginDetails = Boolean(
      subagentTitle || origin?.task || origin?.phase || origin?.parent_session_id,
    );
    return {
      sid,
      sessionLabel,
      isOtherSession,
      origin,
      subagentTitle,
      subagentId,
      hasOriginDetails,
    };
  });

  const amendmentRule = createMemo(() => describeProposedAmendment(p().proposed_amendment, p()));
  const diffPath = createMemo(() => {
    const cur = p();
    const argPath = (cur.arguments as Record<string, unknown> | undefined)?.path;
    return typeof argPath === "string" && argPath.trim()
      ? stripBidiControls(argPath)
      : stripBidiControls(cur.tool ?? "patch");
  });

  const allowBtnDescribedBy = () => {
    const ids: string[] = [];
    if (approvalBlocked()) ids.push(blockNoticeId);
    return ids.length > 0 ? ids.join(" ") : undefined;
  };

  const amendBtnDescribedBy = () => {
    const ids: string[] = [];
    if (approvalBlocked()) ids.push(blockNoticeId);
    if (amendmentRule()) ids.push(ruleNoticeId);
    return ids.length > 0 ? ids.join(" ") : undefined;
  };

  return (
    <div
      ref={cardRef}
      class="approval-dock"
      data-component="approval-card"
      role="region"
      aria-labelledby={headingId}
      aria-describedby={environmentName() ? envNoticeId : undefined}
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
        <span id={headingId}>
          <span class="status-dot dot-running" aria-hidden="true" style={{ "margin-right": "8px" }} />
          {t("approval.heading")}{" "}
          <BidiLabel
            text={
              p().kind === "network"
                ? t("approval.network", { host: p().host ?? t("approval.unknownHost") })
                : p().tool ?? t("approval.defaultTool")
            }
          />
        </span>
        <span class="inline-flex items-center gap-2" style={{ color: "var(--text-muted)", "font-weight": 400 }}>
          <span>
            <BidiLabel text={p().side_effect ?? ""} />
            {p().unconfined ? ` ${t("approval.unconfined")}` : ""}
          </span>
          <Show when={(props.queueCount ?? 1) > 1}>
            <span class="rich-chip" data-component="approval-queue">
              1 / {props.queueCount}
            </span>
          </Show>
        </span>
      </div>

      <div class="approval-body">
        <Show when={provenance().sessionLabel || provenance().hasOriginDetails}>
          <div
            class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground"
            data-component="approval-provenance"
          >
            <Show when={provenance().sessionLabel}>
              <span class="inline-flex flex-wrap items-center gap-1.5">
                <span>
                  {t("approval.sessionLabel")} <code><BidiLabel text={provenance().sessionLabel!} /></code>
                </span>
                <Show when={provenance().isOtherSession}>
                  <span class="rich-chip">{t("approval.backgroundSession")}</span>
                  <Show when={provenance().sid && props.onSwitchSession}>
                    <button
                      type="button"
                      class="btn btn-sm"
                      data-action="switch-approval-session"
                      onClick={() => props.onSwitchSession?.(provenance().sid!)}
                    >
                      {t("approval.switchToSession")}
                    </button>
                  </Show>
                </Show>
              </span>
            </Show>
            <Show when={provenance().subagentTitle}>
              <span>
                {t("approval.subagentLabel")} <strong><BidiLabel text={provenance().subagentTitle!} /></strong>
                <Show when={provenance().subagentId}>
                  <span> (<BidiLabel text={provenance().subagentId!} />)</span>
                </Show>
                <Show when={provenance().origin?.phase}>
                  <span> · <BidiLabel text={provenance().origin!.phase!} /></span>
                </Show>
              </span>
            </Show>
            <Show when={provenance().origin?.parent_session_id}>
              <span>
                {t("approval.parentSessionLabel")} <code><BidiLabel text={provenance().origin!.parent_session_id!} /></code>
              </span>
            </Show>
            <Show when={provenance().origin?.task}>
              <span>{t("approval.taskLabel")} <BidiLabel text={provenance().origin!.task!} /></span>
            </Show>
          </div>
        </Show>

        <Show when={environmentName()}>
          {(env) => (
            <div
              id={envNoticeId}
              class="flex min-w-0 items-baseline gap-1.5 text-[13px] text-muted-foreground"
              data-component="approval-environment"
            >
              <span class="shrink-0">{t("approval.environmentLabel")}</span>{" "}
              <strong class="min-w-0 truncate font-semibold text-foreground" title={stripBidiControls(env())}>
                <BidiLabel text={env()} />
              </strong>
            </div>
          )}
        </Show>

        <Show when={p().reason}>
          <div><BidiLabel text={p().reason!} /></div>
        </Show>

        <Show when={p().cwd && !p().reason?.includes(p().cwd)}>
          <div style={{ "font-size": "13px", color: "var(--text-muted)" }}>
            {t("approval.cwdLabel")} <code><BidiLabel text={p().cwd} /></code>
          </div>
        </Show>

        <Show when={p().command}>
          <div>
            <div class="tool-section-label">{t("approval.commandSection")}</div>
            <pre class="tool-pre"><BidiLabel text={p().command!} /></pre>
          </div>
        </Show>

        <Show when={p().diff}>
          <DiffView
            unified={p().diff!}
            path={diffPath()}
            onFullDiffViewed={() => setDiffReviewed(true)}
            reviewKey={props.approval.rpcId}
          />
          <Show when={approvalBlocked()}>
            <div id={blockNoticeId} style={{ "font-size": "13px", color: "var(--warning)" }}>
              {t("approval.reviewDiffNotice")}
            </div>
          </Show>
          <span class="sr-only" role="status" aria-live="polite">
            {diffReviewedAnnouncement()}
          </span>
        </Show>

        <Show when={!p().command && !p().diff && p().arguments}>
          <div>
            <div class="tool-section-label">{t("approval.argumentsSection")}</div>
            <pre class="tool-pre"><BidiLabel text={JSON.stringify(p().arguments, null, 2)} /></pre>
          </div>
        </Show>

        <Show when={p().requested_permissions}>
          <div>
            <div class="tool-section-label">
              {t("approval.requestedPermissions")} {p().scope ? `(${stripBidiControls(p().scope!)})` : ""}
            </div>
            <pre class="tool-pre"><BidiLabel text={JSON.stringify(p().requested_permissions, null, 2)} /></pre>
          </div>
        </Show>

        <Show when={sessionAllowed()}>
          <div
            id={ruleNoticeId}
            class="text-[12.5px] text-muted-foreground flex flex-col gap-0.5"
            data-component="approval-rule-scope"
          >
            <div>
              <span>
                <strong>{t("approval.allowSessionLabel")}</strong>{" "}
                {typeof (p().arguments as Record<string, unknown> | undefined)?.path === "string"
                  ? t("approval.allowSessionTarget")
                  : t("approval.allowSessionAny")}
              </span>
            </div>
            <Show when={amendmentRule()}>
              {(rule) => (
                <>
                  <div>
                    <strong>{t("approval.alwaysAllowLabel")}</strong> <BidiLabel text={rule().ruleText} /> ·{" "}
                    <span>{t("approval.lifetimeLabel")} <BidiLabel text={rule().lifetimeLabel} /></span>
                    <Show when={rule().scopeLabel}>
                      <span> · <BidiLabel text={rule().scopeLabel!} /></span>
                    </Show>
                  </div>
                  <Show when={rule().broaderNote}>
                    <div style={{ color: "var(--warning)" }}><BidiLabel text={rule().broaderNote!} /></div>
                  </Show>
                </>
              )}
            </Show>
          </div>
        </Show>
      </div>

      <div class="approval-reason-row">
        <input
          type="text"
          class="sidebar-search"
          aria-label={t("approval.reasonAria")}
          placeholder={t("approval.reasonPlaceholder")}
          disabled={answered()}
          value={reason()}
          onInput={(e) => setReason(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (
              e.isComposing ||
              e.keyCode === 229 ||
              e.ctrlKey ||
              e.metaKey ||
              e.altKey ||
              e.shiftKey ||
              e.repeat
            ) {
              return;
            }
            if (e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              submit("deny");
            }
          }}
        />
      </div>

      <div class="approval-actions">
        <button
          type="button"
          class="btn btn-danger"
          disabled={answered()}
          onClick={() => submit("abort")}
        >
          {t("approval.abortTurn")}
        </button>
        <button
          type="button"
          class="btn"
          disabled={answered()}
          onClick={() => submit("deny")}
        >
          {t("approval.deny")}
        </button>
        <Show when={sessionAllowed()}>
          <button
            type="button"
            class="btn"
            disabled={answered() || approvalBlocked()}
            aria-describedby={allowBtnDescribedBy()}
            onClick={() => submit("allow_session")}
          >
            {t("approval.allowSession")}
          </button>
        </Show>
        <Show when={sessionAllowed() && p().proposed_amendment}>
          <button
            type="button"
            class="btn"
            disabled={answered() || approvalBlocked()}
            aria-describedby={amendBtnDescribedBy()}
            onClick={() => submit("allow_amend", p().proposed_amendment)}
          >
            {t("approval.alwaysAllow")}
          </button>
        </Show>
        <button
          type="button"
          class="btn btn-primary"
          disabled={answered() || approvalBlocked()}
          aria-describedby={allowBtnDescribedBy()}
          onClick={() => submit("allow")}
        >
          {t("approval.allowOnce")}
        </button>
      </div>
    </div>
  );
}
