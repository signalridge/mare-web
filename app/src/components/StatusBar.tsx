import { Activity, ChevronDown, Gauge, Shield, X } from "lucide-solid";
import { BidiLabel, isEmptyNode, NodeView, stripBidiControls, type WireNode } from "@mare-web/node-renderer";
import { createEffect, createMemo, createSignal, For, Show, type JSX } from "solid-js";
import { t } from "../i18n";
import { formatCompactNum, formatWindowDuration } from "../lib/utils";
import type {
  ModelInfo,
  PermissionPresetEntry,
  StatusSnapshot,
  UiStatusParams,
  UsageSnapshot,
} from "../rpc/types";
import type { ModelTargetScope, PermissionState } from "../state/store";
import { Button } from "./ui/button";
import { AppDialog, AppDialogBody, AppDialogHeader, AppDialogTitle } from "./ui/dialog";

const FALLBACK_PRESET_OPTIONS: PermissionPresetEntry[] = [
  {
    name: "read-only",
    label: "Read",
    desc: "Read-only sandbox; file writes and commands ask first",
    like: "read-only",
    level: "read",
    current: false,
    above_trust: false,
  },
  {
    name: "auto",
    label: "Auto",
    desc: "Workspace writable; asks before leaving sandbox",
    like: "auto",
    level: "auto",
    current: false,
    above_trust: false,
  },
  {
    name: "full-access",
    label: "Full",
    desc: "No sandbox; dangerous commands still ask",
    like: "full-access",
    level: "full",
    current: false,
    above_trust: false,
  },
];

export interface StatusBarProps {
  variant?: "standalone" | "integrated";
  leadingControl?: JSX.Element;
  trailingControl?: JSX.Element;
  model: ModelInfo | null;
  models: ModelInfo[];
  effort: string | null;
  modelScope?: ModelTargetScope;
  effortScope?: ModelTargetScope;
  onChangeModelScope?: (scope: ModelTargetScope) => void;
  usage: UsageSnapshot | null;
  permission: PermissionState;
  permissionPresets?: PermissionPresetEntry[];
  statusSegments?: UiStatusParams[];
  hostStatus: StatusSnapshot | null;
  busy: boolean;
  workingLabel?: string | null;
  workingDetail?: string | null;
  canAnswerApprovals: boolean;
  onSelectModel: (ref: string, target?: ModelTargetScope) => Promise<void>;
  onSelectEffort: (effort: string, target?: ModelTargetScope) => Promise<void>;
  onSelectPermission: (preset: string) => Promise<void>;
  onDialogOpenChange?: (open: boolean) => void;
  onOpenRuntime?: () => void;
  onRegisterTriggers?: (api: { openModel: () => void; openPermission: () => void }) => void;
}

function hasOpenModalDialog(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(
    document.querySelector(
      '[role="dialog"]:not([data-closed]), [role="alertdialog"]:not([data-closed])',
    ),
  );
}

function handlePickerCloseAutoFocus(
  e: Event,
  stillOpen: () => boolean,
  trigger: HTMLButtonElement | undefined,
): void {
  if (
    e.defaultPrevented ||
    stillOpen() ||
    !trigger?.isConnected ||
    trigger.closest("[inert]") ||
    hasOpenModalDialog()
  ) {
    return;
  }
  e.preventDefault();
  queueMicrotask(() => {
    if (
      !stillOpen() &&
      trigger.isConnected &&
      !trigger.closest("[inert]") &&
      !hasOpenModalDialog()
    ) {
      trigger.focus();
    }
  });
}

export function StatusBar(props: StatusBarProps) {
  const [modelOpen, setModelOpen] = createSignal(false);
  const [permOpen, setPermOpen] = createSignal(false);
  const [modelFilter, setModelFilter] = createSignal("");
  const [localScope, setLocalScope] = createSignal<ModelTargetScope>(props.modelScope ?? "global");
  let modelTriggerRef: HTMLButtonElement | undefined;
  let permTriggerRef: HTMLButtonElement | undefined;
  let globalRadioRef: HTMLSpanElement | undefined;
  let sessionRadioRef: HTMLSpanElement | undefined;

  const isIntegrated = () => props.variant === "integrated";
  const activeScope = () => props.modelScope ?? localScope();
  const updateScope = (next: ModelTargetScope, moveFocus = false) => {
    setLocalScope(next);
    props.onChangeModelScope?.(next);
    if (moveFocus) {
      queueMicrotask(() => {
        if (next === "global") globalRadioRef?.focus();
        else sessionRadioRef?.focus();
      });
    }
  };

  createEffect(() => {
    props.onRegisterTriggers?.({
      openModel: () => setModelOpen(true),
      openPermission: () => setPermOpen(true),
    });
  });

  let wasModelOpen = false;
  let wasPermOpen = false;
  createEffect(() => {
    const mOpen = modelOpen();
    const pOpen = permOpen();
    props.onDialogOpenChange?.(mOpen || pOpen);
    if (wasModelOpen && !mOpen) {
      queueMicrotask(() => {
        if (
          !modelOpen() &&
          modelTriggerRef?.isConnected &&
          !modelTriggerRef.closest("[inert]") &&
          !hasOpenModalDialog()
        ) {
          modelTriggerRef.focus();
        }
      });
    }
    if (wasPermOpen && !pOpen) {
      queueMicrotask(() => {
        if (
          !permOpen() &&
          permTriggerRef?.isConnected &&
          !permTriggerRef.closest("[inert]") &&
          !hasOpenModalDialog()
        ) {
          permTriggerRef.focus();
        }
      });
    }
    wasModelOpen = mOpen;
    wasPermOpen = pOpen;
  });

  const extraLeftSegments = createMemo(() =>
    (props.statusSegments ?? []).filter(
      (s) => s.align === "left" && s.status_id !== "left" && !isEmptyNode(s.node),
    ),
  );
  const extraRightSegments = createMemo(() =>
    (props.statusSegments ?? []).filter((s) => {
      if (s.align === "left" || isEmptyNode(s.node)) return false;
      if (isIntegrated() && s.status_id === "right") return false;
      return true;
    }),
  );

  const modelRefOf = (m: ModelInfo): string => {
    const compat = m as ModelInfo & { id?: string; label?: string };
    return compat.ref ?? compat.label ?? compat.id ?? "";
  };

  const modelProviderOf = (m: ModelInfo): string => {
    const compat = m as ModelInfo & { provider_id?: string };
    return compat.provider ?? compat.provider_id ?? "";
  };

  const filteredModels = createMemo(() => {
    const q = modelFilter().trim().toLowerCase();
    const list = props.models;
    if (!q) return list;
    return list.filter(
      (m) =>
        modelRefOf(m).toLowerCase().includes(q) ||
        (m.name ?? "").toLowerCase().includes(q) ||
        modelProviderOf(m).toLowerCase().includes(q),
    );
  });

  const contextPct = createMemo(() => {
    const ctx = props.usage?.context_tokens ?? 0;
    const win = props.model?.context_window ?? 0;
    if (!win) return null;
    return Math.min(100, Math.round((ctx / win) * 100));
  });

  const costLabel = createMemo(() => {
    const tSnap = props.usage?.totals;
    if (!tSnap) return null;
    if ((tSnap.cost ?? 0) > 0) return `$${tSnap.cost!.toFixed(4)}`;
    if ((tSnap.subscription_requests ?? 0) > 0) return t("status.subscription");
    return null;
  });

  const rateLimitSummary = createMemo(() => {
    const map = props.usage?.rate_limits;
    if (!map) return null;
    let top: { label: string; pct: number; reached?: string } | null = null;
    for (const [key, entry] of Object.entries(map)) {
      const windows = [entry.primary, entry.secondary].filter(
        (w): w is NonNullable<typeof w> => Boolean(w),
      );
      if (windows.length === 0 && entry.reached) {
        const candidate = { label: entry.limit_name || key, pct: 100, reached: entry.reached };
        if (!top || candidate.pct > top.pct) top = candidate;
        continue;
      }
      for (const win of windows) {
        const pct = Math.min(100, Math.max(0, Math.round(win.used_percent)));
        const winLabel = win.window_minutes ? formatWindowDuration(win.window_minutes) : "";
        const label = winLabel
          ? entry.limit_name && windows.length === 1
            ? entry.limit_name
            : winLabel
          : entry.limit_name || key;
        if (!top || pct > top.pct) {
          top = { label, pct, reached: entry.reached };
        }
      }
    }
    return top;
  });

  const isRateLimited = createMemo(() => {
    const rl = rateLimitSummary();
    return Boolean(rl && (rl.pct >= 85 || rl.reached));
  });

  const permLabel = createMemo(() => props.permission.label || props.permission.preset);

  const presetOptions = createMemo(() =>
    props.permissionPresets && props.permissionPresets.length > 0
      ? props.permissionPresets
      : FALLBACK_PRESET_OPTIONS,
  );

  const modelLabel = () => {
    const m = props.model as (ModelInfo & { id?: string; label?: string }) | null;
    return m?.ref ?? m?.label ?? m?.id ?? t("status.noModel");
  };

  const hostStateText = () =>
    props.workingLabel
      ? props.workingDetail
        ? `${props.workingLabel} · ${props.workingDetail}`
        : props.workingLabel
      : props.busy
        ? t("status.working")
        : props.hostStatus?.state === "idle" || !props.hostStatus?.state
          ? t("status.idle")
          : props.hostStatus.state;

  const contextTooltip = createMemo(() => {
    const parts: string[] = [];
    const u = props.usage;
    if (u) {
      const win = props.model?.context_window;
      parts.push(
        win
          ? t("status.ctxWithWindow", {
              used: formatCompactNum(u.context_tokens),
              total: formatCompactNum(win),
            })
          : t("status.ctxPrefix", { used: formatCompactNum(u.context_tokens) }),
      );
    }
    const cost = costLabel();
    if (cost) parts.push(cost);
    const rl = rateLimitSummary();
    if (rl) parts.push(`${rl.label} ${rl.pct}%`);
    parts.push(hostStateText());
    return parts.join(" · ");
  });

  const ringCircumference = 2 * Math.PI * 5;
  const ringOffset = () => {
    const pct = contextPct() ?? 0;
    return ringCircumference * (1 - pct / 100);
  };

  return (
    <>
      <div
        class={isIntegrated() ? "composer-toolbar" : "statusbar"}
        data-component="statusbar"
      >
        <div class={isIntegrated() ? "composer-toolbar-left" : "statusbar-group"}>
          {props.leadingControl}

          <button
            ref={modelTriggerRef}
            type="button"
            class="status-trigger-btn"
            aria-haspopup="dialog"
            aria-expanded={modelOpen()}
            onClick={() => setModelOpen(true)}
            title={t("status.selectModelTitle")}
          >
            <span class="truncate max-w-[200px]">{modelLabel()}</span>
            <Show when={props.effort}>
              <span class="text-dim-foreground">· {props.effort}</span>
            </Show>
            <Show when={props.modelScope === "session" || props.effortScope === "session"}>
              <span class="text-muted-foreground">{t("status.scopeSessionTag")}</span>
            </Show>
            <ChevronDown size={12} class="opacity-60 shrink-0" aria-hidden="true" />
          </button>

          <button
            ref={permTriggerRef}
            type="button"
            class="status-trigger-btn"
            aria-haspopup="dialog"
            aria-expanded={permOpen()}
            onClick={() => setPermOpen(true)}
            title={t("status.switchPermissionTitle")}
          >
            <Shield size={13} class="text-muted-foreground shrink-0 opacity-80" aria-hidden="true" />
            <span>{permLabel()}</span>
            <Show when={props.permission.partial}>
              <span class="text-warning">{t("status.partialTag")}</span>
            </Show>
            <ChevronDown size={12} class="opacity-60 shrink-0" aria-hidden="true" />
          </button>

          <Show when={!props.canAnswerApprovals}>
            <span class="status-telemetry-item text-warning">{t("status.readonly")}</span>
          </Show>

          <For each={extraLeftSegments()}>
            {(seg) => (
              <span class="status-telemetry-item plugin-status-seg" data-status-id={seg.status_id}>
                <NodeView node={seg.node as WireNode} />
              </span>
            )}
          </For>

          <Show when={isIntegrated() && props.workingLabel}>
            <span
              class="status-telemetry-item"
              title={props.workingDetail ? stripBidiControls(props.workingDetail) : undefined}
            >
              <span class="status-dot dot-running" aria-hidden="true" />
              <span><BidiLabel text={hostStateText()} /></span>
            </span>
          </Show>
        </div>

        <div class={isIntegrated() ? "composer-toolbar-right" : "statusbar-group"}>
          <For each={extraRightSegments()}>
            {(seg) => (
              <span class="status-telemetry-item plugin-status-seg" data-status-id={seg.status_id}>
                <NodeView node={seg.node as WireNode} />
              </span>
            )}
          </For>

          <Show
            when={
              rateLimitSummary() &&
              (!isIntegrated() || isRateLimited() || contextPct() === null)
            }
          >
            {(() => {
              const rl = () => rateLimitSummary()!;
              return (
                <button
                  type="button"
                  class="status-trigger-btn"
                  data-component="statusbar-rate-limit"
                  title={contextTooltip() || t("status.rateLimitTitle")}
                  onClick={() => props.onOpenRuntime?.()}
                >
                  <Activity size={13} class={rl().pct >= 85 ? "text-destructive" : "opacity-75"} aria-hidden="true" />
                  <span>{rl().label}</span>
                  <span class={rl().pct >= 85 ? "text-destructive" : "text-muted-foreground"}>
                    {rl().pct}%
                  </span>
                </button>
              );
            })()}
          </Show>

          <Show when={isIntegrated()} fallback={
            <>
              <Show when={props.usage}>
                {(u) => (
                  <span class="status-telemetry-item" title={contextTooltip()}>
                    <Gauge size={13} class="opacity-75" aria-hidden="true" />
                    <span>{t("status.ctxLabel", { used: formatCompactNum(u().context_tokens) })}</span>
                    <Show when={props.model?.context_window}>
                      <span>/ {formatCompactNum(props.model!.context_window!)}</span>
                    </Show>
                    <Show when={contextPct() !== null}>
                      <span class="context-meter" aria-hidden="true">
                        <span
                          class="context-meter-fill"
                          style={{ transform: `scaleX(${(contextPct() ?? 0) / 100})` }}
                        />
                      </span>
                      <span>{contextPct()}%</span>
                    </Show>
                    <Show when={costLabel()}>
                      <span>· {costLabel()}</span>
                    </Show>
                  </span>
                )}
              </Show>

              <span
                class="status-telemetry-item"
                title={props.workingDetail ? stripBidiControls(props.workingDetail) : undefined}
              >
                <span
                  class={`status-dot ${props.busy || props.workingLabel ? "dot-running" : "dot-completed"}`}
                  aria-hidden="true"
                />
                <span><BidiLabel text={hostStateText()} /></span>
              </span>
            </>
          }>
            <Show when={contextPct() !== null}>
              <button
                type="button"
                class="context-meter-btn"
                title={contextTooltip()}
                aria-label={t("status.contextUsageAria", { pct: contextPct()! })}
                onClick={() => {
                  if (isRateLimited() || props.onOpenRuntime) {
                    props.onOpenRuntime?.();
                  }
                }}
              >
                <svg class="context-ring" viewBox="0 0 14 14" aria-hidden="true">
                  <circle
                    cx="7"
                    cy="7"
                    r="5"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.6"
                    stroke-opacity="0.22"
                  />
                  <circle
                    cx="7"
                    cy="7"
                    r="5"
                    fill="none"
                    stroke={
                      contextPct()! >= 85
                        ? "var(--danger)"
                        : contextPct()! >= 70
                          ? "var(--warning)"
                          : "var(--accent)"
                    }
                    stroke-width="1.6"
                    stroke-linecap="round"
                    stroke-dasharray={String(ringCircumference)}
                    stroke-dashoffset={String(ringOffset())}
                    transform="rotate(-90 7 7)"
                  />
                </svg>
                <span>{contextPct()}%</span>
              </button>
            </Show>
          </Show>

          {props.trailingControl}
        </div>
      </div>

      {/* Model & Effort Picker Dialog */}
      <AppDialog
        open={modelOpen()}
        onOpenChange={setModelOpen}
        onCloseAutoFocus={(e) => handlePickerCloseAutoFocus(e, modelOpen, modelTriggerRef)}
      >
        <AppDialogHeader>
          <AppDialogTitle>{t("status.modelPickerTitle")}</AppDialogTitle>
          <Button
            variant="ghost"
            size="sm"
            class="btn-icon-sm"
            onClick={() => setModelOpen(false)}
            aria-label={t("status.closeModelPicker")}
          >
            <X size={14} aria-hidden="true" />
          </Button>
        </AppDialogHeader>
        <AppDialogBody>
          <div class="flex items-center justify-between gap-3 flex-wrap">
            <span class="text-[13px] font-medium text-muted-foreground">{t("status.applyChangeTo")}</span>
            <div class="segmented-tabs" role="radiogroup" aria-label={t("status.modelTargetScopeAria")}>
              <span
                ref={globalRadioRef}
                role="radio"
                tabIndex={activeScope() === "global" ? 0 : -1}
                aria-checked={activeScope() === "global"}
                class="segmented-tab"
                data-scope="global"
                onClick={() => updateScope("global")}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    updateScope("global");
                  } else if (
                    e.key === "ArrowRight" ||
                    e.key === "ArrowDown" ||
                    e.key === "ArrowLeft" ||
                    e.key === "ArrowUp"
                  ) {
                    e.preventDefault();
                    updateScope("session", true);
                  }
                }}
              >
                {t("status.scopeGlobal")}
              </span>
              <span
                ref={sessionRadioRef}
                role="radio"
                tabIndex={activeScope() === "session" ? 0 : -1}
                aria-checked={activeScope() === "session"}
                class="segmented-tab"
                data-scope="session"
                onClick={() => updateScope("session")}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    updateScope("session");
                  } else if (
                    e.key === "ArrowRight" ||
                    e.key === "ArrowDown" ||
                    e.key === "ArrowLeft" ||
                    e.key === "ArrowUp"
                  ) {
                    e.preventDefault();
                    updateScope("global", true);
                  }
                }}
              >
                {t("status.scopeSession")}
              </span>
            </div>
          </div>

          <Show when={(props.model?.efforts?.length ?? 0) > 0}>
            <div>
              <div id="reasoning-effort-label" class="tool-section-label">{t("status.reasoningEffort")}</div>
              <div class="flex flex-wrap gap-1.5" role="group" aria-labelledby="reasoning-effort-label">
                <For each={props.model!.efforts}>
                  {(eff) => (
                    <Button
                      size="sm"
                      variant={props.effort === eff ? "primary" : "default"}
                      aria-pressed={props.effort === eff}
                      onClick={() => {
                        void props.onSelectEffort(eff, activeScope()).catch(() => {});
                      }}
                    >
                      {eff}
                    </Button>
                  )}
                </For>
              </div>
            </div>
          </Show>

          <input
            type="text"
            class="sidebar-search"
            aria-label={t("status.filterModelsAria")}
            placeholder={t("status.filterModelsPlaceholder")}
            value={modelFilter()}
            onInput={(e) => setModelFilter(e.currentTarget.value)}
          />

          <div class="flex flex-col gap-1 max-h-[340px] overflow-y-auto">
            <Show
              when={filteredModels().length > 0}
              fallback={
                <div class="p-3 text-dim-foreground text-[13px]">
                  {t("status.noMatchingModels")}
                </div>
              }
            >
              <For each={filteredModels()}>
                {(m) => {
                  const ref = () => modelRefOf(m);
                  const provider = () => modelProviderOf(m);
                  const activeRef = () => (props.model ? modelRefOf(props.model) : "");
                  return (
                    <button
                      type="button"
                      class={`session-item ${activeRef() && activeRef() === ref() ? "active" : ""}`}
                      aria-current={activeRef() && activeRef() === ref() ? "true" : undefined}
                      onClick={async () => {
                        try {
                          await props.onSelectModel(ref(), activeScope());
                          setModelOpen(false);
                        } catch {
                          // Error toast handled by store
                        }
                      }}
                    >
                      <div class="session-item-title-row">
                        <span class="session-item-title">
                          {ref()}
                          <Show when={m.name && m.name !== m.model_id}>
                            <span class="text-dim-foreground ml-1.5 font-normal">({m.name})</span>
                          </Show>
                        </span>
                        <span class={`text-[13px] tabular-nums ${m.ready ? "text-success" : "text-warning"}`}>
                          {m.ready ? t("status.modelReady") : t("status.modelUnconfigured")}
                        </span>
                      </div>
                      <div class="session-item-meta">
                        <span>
                          {m.context_window
                            ? t("status.modelContextSuffix", { size: formatCompactNum(m.context_window) })
                            : provider()}
                          {m.reasoning ? ` ${t("status.modelReasoningTag")}` : ""}
                        </span>
                        <Show when={!m.ready && m.ready_reason}>
                          <span class="truncate max-w-[260px]">{m.ready_reason}</span>
                        </Show>
                      </div>
                    </button>
                  );
                }}
              </For>
            </Show>
          </div>
        </AppDialogBody>
      </AppDialog>

      {/* Permission Preset Picker Dialog */}
      <AppDialog
        open={permOpen()}
        onOpenChange={setPermOpen}
        onCloseAutoFocus={(e) => handlePickerCloseAutoFocus(e, permOpen, permTriggerRef)}
      >
        <AppDialogHeader>
          <AppDialogTitle>{t("status.permissionPickerTitle")}</AppDialogTitle>
          <Button
            variant="ghost"
            size="sm"
            class="btn-icon-sm"
            onClick={() => setPermOpen(false)}
            aria-label={t("status.closePermissionPicker")}
          >
            <X size={14} aria-hidden="true" />
          </Button>
        </AppDialogHeader>
        <AppDialogBody>
          <For each={presetOptions()}>
            {(opt) => (
              <button
                type="button"
                class={`session-item ${props.permission.preset === opt.name ? "active" : ""}`}
                aria-current={props.permission.preset === opt.name ? "true" : undefined}
                onClick={async () => {
                  setPermOpen(false);
                  permTriggerRef?.focus();
                  await Promise.resolve();
                  try {
                    await props.onSelectPermission(opt.name);
                  } catch {
                    // Error toast handled by store
                  }
                }}
              >
                <div class="session-item-title">
                  {opt.label} · {opt.name}
                </div>
                <div class="session-item-meta">{opt.desc}</div>
              </button>
            )}
          </For>
        </AppDialogBody>
      </AppDialog>
    </>
  );
}
