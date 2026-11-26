import { Cpu, Gauge, Shield, X } from "lucide-solid";
import { isEmptyNode, NodeView, type WireNode } from "@mare-web/node-renderer";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import type {
  ModelInfo,
  PermissionPresetEntry,
  StatusSnapshot,
  UiStatusParams,
  UsageSnapshot,
} from "../rpc/types";
import type { PermissionState } from "../state/store";
import { Button } from "./ui/button";
import { AppDialog, AppDialogBody, AppDialogHeader, AppDialogTitle } from "./ui/dialog";

const FALLBACK_PRESET_OPTIONS: PermissionPresetEntry[] = [
  {
    name: "read-only",
    label: "READ",
    desc: "Read-only sandbox; file writes and commands ask first",
    like: "read-only",
    level: "read",
    current: false,
  },
  {
    name: "auto",
    label: "AUTO",
    desc: "Workspace writable; asks before leaving sandbox",
    like: "auto",
    level: "auto",
    current: false,
  },
  {
    name: "full-access",
    label: "FULL",
    desc: "No sandbox; dangerous commands still ask",
    like: "full-access",
    level: "full",
    current: false,
  },
];

function formatCompactNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export interface StatusBarProps {
  model: ModelInfo | null;
  models: ModelInfo[];
  effort: string | null;
  usage: UsageSnapshot | null;
  permission: PermissionState;
  permissionPresets?: PermissionPresetEntry[];
  statusSegments?: UiStatusParams[];
  hostStatus: StatusSnapshot | null;
  busy: boolean;
  workingLabel?: string | null;
  canAnswerApprovals: boolean;
  onSelectModel: (ref: string) => Promise<void>;
  onSelectEffort: (effort: string) => Promise<void>;
  onSelectPermission: (preset: string) => Promise<void>;
  onRegisterTriggers?: (api: { openModel: () => void; openPermission: () => void }) => void;
}

export function StatusBar(props: StatusBarProps) {
  const [modelOpen, setModelOpen] = createSignal(false);
  const [permOpen, setPermOpen] = createSignal(false);
  const [modelFilter, setModelFilter] = createSignal("");

  createEffect(() => {
    props.onRegisterTriggers?.({
      openModel: () => setModelOpen(true),
      openPermission: () => setPermOpen(true),
    });
  });

  const extraLeftSegments = createMemo(() =>
    (props.statusSegments ?? []).filter(
      (s) => s.align === "left" && s.status_id !== "left" && !isEmptyNode(s.node),
    ),
  );
  const extraRightSegments = createMemo(() =>
    (props.statusSegments ?? []).filter((s) => s.align !== "left" && !isEmptyNode(s.node)),
  );

  const filteredModels = createMemo(() => {
    const q = modelFilter().trim().toLowerCase();
    const list = props.models;
    if (!q) return list;
    return list.filter(
      (m) =>
        m.ref.toLowerCase().includes(q) ||
        (m.name ?? "").toLowerCase().includes(q) ||
        m.provider.toLowerCase().includes(q),
    );
  });

  const contextPct = createMemo(() => {
    const ctx = props.usage?.context_tokens ?? 0;
    const win = props.model?.context_window ?? 0;
    if (!win) return null;
    return Math.min(100, Math.round((ctx / win) * 100));
  });

  const costLabel = createMemo(() => {
    const t = props.usage?.totals;
    if (!t) return null;
    if ((t.cost ?? 0) > 0) return `$${t.cost!.toFixed(4)}`;
    if ((t.subscription_requests ?? 0) > 0) return "subscription";
    return null;
  });

  const permBadge = createMemo(() => {
    const p = props.permission.preset;
    const like = props.permission.like || p;
    if (like === "read-only") return { label: props.permission.label || "READ", color: "var(--accent)" };
    if (like === "full-access") return { label: props.permission.label || "FULL", color: "var(--danger)" };
    if (like === "auto") return { label: props.permission.label || "AUTO", color: "var(--success)" };
    return { label: props.permission.label || p.toUpperCase(), color: "var(--warning)" };
  });

  const presetOptions = createMemo(() =>
    props.permissionPresets && props.permissionPresets.length > 0
      ? props.permissionPresets
      : FALLBACK_PRESET_OPTIONS,
  );

  return (
    <>
      <div class="statusbar" data-component="statusbar">
        <div class="statusbar-group">
          <button
            type="button"
            class="status-pill status-pill-btn"
            onClick={() => setPermOpen(true)}
            title="Switch permission preset"
          >
            <span class="status-dot" style={{ background: permBadge().color }} />
            <Shield size={12} class="opacity-80" />
            <span>{permBadge().label}</span>
            <Show when={props.permission.partial}>
              <span style={{ color: "var(--warning)" }}>PARTIAL</span>
            </Show>
          </button>

          <button
            type="button"
            class="status-pill status-pill-btn"
            onClick={() => setModelOpen(true)}
            title="Select model and reasoning effort"
          >
            <Cpu size={12} class="opacity-75" />
            <span>{props.model?.ref ?? "no model"}</span>
            <Show when={props.effort}>
              <span style={{ color: "var(--text-dim)" }}>· {props.effort}</span>
            </Show>
          </button>

          <Show when={!props.canAnswerApprovals}>
            <span class="status-telemetry-pill text-warning">
              read-only responder
            </span>
          </Show>

          <For each={extraLeftSegments()}>
            {(seg) => (
              <span class="status-telemetry-pill plugin-status-seg" data-status-id={seg.status_id}>
                <NodeView node={seg.node as WireNode} />
              </span>
            )}
          </For>
        </div>

        <div class="statusbar-group">
          <For each={extraRightSegments()}>
            {(seg) => (
              <span class="status-telemetry-pill plugin-status-seg" data-status-id={seg.status_id}>
                <NodeView node={seg.node as WireNode} />
              </span>
            )}
          </For>
          <Show when={props.usage}>
            {(u) => (
              <span class="status-telemetry-pill" title="Context and token usage">
                <Gauge size={12} class="opacity-75" />
                <span>ctx {formatCompactNum(u().context_tokens)}</span>
                <Show when={props.model?.context_window}>
                  <span>/ {formatCompactNum(props.model!.context_window!)}</span>
                </Show>
                <Show when={contextPct() !== null}>
                  <span class="context-meter">
                    <span class="context-meter-fill" style={{ width: `${contextPct()}%` }} />
                  </span>
                  <span>{contextPct()}%</span>
                </Show>
                <Show when={costLabel()}>
                  <span>· {costLabel()}</span>
                </Show>
              </span>
            )}
          </Show>

          <span class="status-telemetry-pill">
            <span class={`status-dot ${props.busy || props.workingLabel ? "dot-running" : "dot-completed"}`} />
            <span>{props.workingLabel || (props.busy ? "working" : props.hostStatus?.state ?? "idle")}</span>
          </span>
        </div>
      </div>

      {/* Model & Effort Picker Dialog */}
      <AppDialog open={modelOpen()} onOpenChange={setModelOpen}>
        <AppDialogHeader>
          <AppDialogTitle>Model & Reasoning Effort</AppDialogTitle>
          <Button variant="ghost" size="sm" onClick={() => setModelOpen(false)} aria-label="Close model picker">
            <X size={14} />
          </Button>
        </AppDialogHeader>
        <AppDialogBody>
          <Show when={(props.model?.efforts?.length ?? 0) > 0}>
            <div>
              <div class="tool-section-label">Reasoning effort</div>
              <div class="flex flex-wrap gap-1.5">
                <For each={props.model!.efforts}>
                  {(eff) => (
                    <Button
                      size="sm"
                      variant={props.effort === eff ? "primary" : "default"}
                      onClick={() => void props.onSelectEffort(eff)}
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
            placeholder="Filter models…"
            value={modelFilter()}
            onInput={(e) => setModelFilter(e.currentTarget.value)}
          />

          <div class="flex flex-col gap-1 max-h-[340px] overflow-y-auto">
            <For each={filteredModels()}>
              {(m) => (
                <button
                  type="button"
                  class={`session-item ${props.model?.ref === m.ref ? "active" : ""}`}
                  onClick={async () => {
                    await props.onSelectModel(m.ref);
                    setModelOpen(false);
                  }}
                >
                  <div class="session-item-title-row">
                    <span class="session-item-title">
                      {m.ref}
                      <Show when={m.name && m.name !== m.model_id}>
                        <span class="text-dim-foreground ml-1.5 font-normal">({m.name})</span>
                      </Show>
                    </span>
                    <span class={`text-[13px] tabular-nums ${m.ready ? "text-success" : "text-warning"}`}>
                      {m.ready ? "ready" : "unconfigured"}
                    </span>
                  </div>
                  <div class="session-item-meta">
                    <span>
                      {m.context_window ? `${formatCompactNum(m.context_window)} ctx` : m.provider}
                      {m.reasoning ? " · reasoning" : ""}
                    </span>
                    <Show when={!m.ready && m.ready_reason}>
                      <span class="truncate max-w-[260px]">{m.ready_reason}</span>
                    </Show>
                  </div>
                </button>
              )}
            </For>
          </div>
        </AppDialogBody>
      </AppDialog>

      {/* Permission Preset Picker Dialog */}
      <AppDialog open={permOpen()} onOpenChange={setPermOpen}>
        <AppDialogHeader>
          <AppDialogTitle>Permission Preset</AppDialogTitle>
          <Button variant="ghost" size="sm" onClick={() => setPermOpen(false)} aria-label="Close permission picker">
            <X size={14} />
          </Button>
        </AppDialogHeader>
        <AppDialogBody>
          <For each={presetOptions()}>
            {(opt) => (
              <button
                type="button"
                class={`session-item ${props.permission.preset === opt.name ? "active" : ""}`}
                onClick={async () => {
                  await props.onSelectPermission(opt.name);
                  setPermOpen(false);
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
