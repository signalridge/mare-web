import { X } from "lucide-solid";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { NodeView, type WireNode } from "@mare-web/node-renderer";
import type { KeymapActionInfo, KeymapSnapshot, UiOverlayParams } from "../rpc/types";
import { keyboardEventToMareKey } from "./keymap";

export interface OverlaySurfaceProps {
  overlay: UiOverlayParams | null;
  widthCols?: number;
  uiResponder?: boolean;
  onClose: () => void;
  onGetKeymap?: (context?: string) => Promise<KeymapSnapshot | null>;
  onCallKeymap?: (opts: { context?: string; key?: string; action?: string }) => Promise<boolean>;
}

export function OverlaySurface(props: OverlaySurfaceProps) {
  const active = () =>
    props.overlay && props.overlay.open && props.overlay.node != null ? props.overlay : null;
  const [keymap, setKeymap] = createSignal<KeymapSnapshot | null>(null);
  let backdropRef: HTMLDivElement | undefined;

  createEffect(() => {
    const ov = active();
    if (!ov) {
      setKeymap(null);
      return;
    }
    queueMicrotask(() => backdropRef?.focus());
    const onDocKeyDown = (e: KeyboardEvent) => {
      if (backdropRef && e.target instanceof Node && backdropRef.contains(e.target)) return;
      handleKeyDown(e);
    };
    document.addEventListener("keydown", onDocKeyDown);
    if (!ov.context || !props.onGetKeymap) {
      setKeymap(null);
      onCleanup(() => document.removeEventListener("keydown", onDocKeyDown));
      return;
    }
    let cancelled = false;
    void props.onGetKeymap(ov.context).then((km) => {
      if (!cancelled) setKeymap(km);
    });
    onCleanup(() => {
      cancelled = true;
      document.removeEventListener("keydown", onDocKeyDown);
    });
  });

  const contextActions = createMemo<KeymapActionInfo[]>(() => {
    const ov = active();
    const km = keymap();
    if (!ov?.context || !km) return [];
    const ctx = ov.context;
    const fromActions = (km.actions ?? []).filter(
      (a) => Array.isArray(a.contexts) && a.contexts.includes(ctx),
    );
    if (fromActions.length > 0) return fromActions;
    const seen = new Set<string>();
    const derived: KeymapActionInfo[] = [];
    for (const b of km.bindings ?? []) {
      if (b.context === ctx && b.action && !seen.has(b.action)) {
        seen.add(b.action);
        derived.push({
          name: b.action,
          desc: b.desc,
          keys: b.key ? [b.key] : [],
          contexts: [ctx],
        });
      }
    }
    return derived;
  });

  const handleKeyDown = (e: KeyboardEvent) => {
    const ov = active();
    if (!ov) return;
    const key = keyboardEventToMareKey(e);
    if (!key) return;
    if (key === "esc" && !ov.context) {
      e.preventDefault();
      props.onClose();
      return;
    }
    if (ov.context && props.onCallKeymap && props.uiResponder !== false) {
      e.preventDefault();
      void props.onCallKeymap({
        context: ov.context,
        key,
      }).then((handled) => {
        if (!handled && key === "esc") {
          props.onClose();
        }
      });
      return;
    }
    if (key === "esc") {
      e.preventDefault();
      props.onClose();
    }
  };

  return (
    <Show when={active()}>
      {(ov) => (
        <div
          ref={(el) => {
            backdropRef = el;
            queueMicrotask(() => el.focus());
          }}
          class="overlay-backdrop"
          data-component="overlay-surface"
          role="dialog"
          aria-modal="true"
          tabIndex={0}
          onKeyDown={handleKeyDown}
          onClick={(e) => {
            if (e.target === e.currentTarget) props.onClose();
          }}
        >
          <div class="overlay-panel">
            <div class="overlay-header">
              <span class="overlay-title">{ov().title || "Overlay"}</span>
              <button
                type="button"
                class="btn btn-ghost btn-sm"
                aria-label="Close overlay"
                onClick={props.onClose}
              >
                <X size={14} />
              </button>
            </div>
            <div class="overlay-body">
              <NodeView node={ov().node as WireNode} widthCols={props.widthCols} />
            </div>
            <Show when={contextActions().length > 0}>
              <div class="overlay-actions" data-component="overlay-actions">
                <For each={contextActions()}>
                  {(act) => (
                    <button
                      type="button"
                      class="btn btn-sm"
                      disabled={props.uiResponder === false}
                      title={act.desc || act.name}
                      onClick={() =>
                        void props.onCallKeymap?.({
                          context: ov().context ?? undefined,
                          action: act.name,
                        })
                      }
                    >
                      <Show when={act.keys && act.keys.length > 0}>
                        <kbd class="overlay-kbd">{act.keys![0]}</kbd>{" "}
                      </Show>
                      <span>{act.desc || act.name}</span>
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </div>
      )}
    </Show>
  );
}
