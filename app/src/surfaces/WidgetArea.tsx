import { For, Show } from "solid-js";
import { isEmptyNode, NodeView, type WireNode } from "@mare-web/node-renderer";
import type { UiWidgetParams } from "../rpc/types";

export interface WidgetAreaProps {
  slot: "above-editor" | "below-editor";
  widgets: UiWidgetParams[];
  widthCols?: number;
}

export function WidgetArea(props: WidgetAreaProps) {
  const items = () => props.widgets.filter((w) => w.slot === props.slot && !isEmptyNode(w.node));

  return (
    <Show when={items().length > 0}>
      <div class="widget-area" data-component={`widget-area-${props.slot}`}>
        <For each={items()}>
          {(w) => (
            <div class="widget-card" data-widget-id={w.id ?? w.widget_id}>
              <NodeView node={w.node as WireNode} widthCols={props.widthCols} />
            </div>
          )}
        </For>
      </div>
    </Show>
  );
}
