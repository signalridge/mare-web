import { Show } from "solid-js";
import { NodeView, type WireNode } from "@mare-web/node-renderer";
import type { UiOverlayParams } from "../rpc/types";

export interface OverlaySurfaceProps {
  overlay: UiOverlayParams | null;
  widthCols?: number;
  onClose: () => void;
}

export function OverlaySurface(props: OverlaySurfaceProps) {
  const active = () =>
    props.overlay && props.overlay.open && props.overlay.node != null ? props.overlay : null;
  return (
    <Show when={active()}>
      {(ov) => (
        <div
          class="overlay-backdrop"
          data-component="overlay-surface"
          role="dialog"
          aria-modal="true"
          tabIndex={-1}
          onClick={(e) => {
            if (e.target === e.currentTarget) props.onClose();
          }}
        >
          <div class="overlay-panel">
            <div class="overlay-header">
              <span class="overlay-title">{ov().title || "Overlay"}</span>
              <button type="button" class="btn btn-ghost btn-sm" onClick={props.onClose}>
                ✕
              </button>
            </div>
            <div class="overlay-body">
              <NodeView node={ov().node as WireNode} widthCols={props.widthCols} />
            </div>
          </div>
        </div>
      )}
    </Show>
  );
}
