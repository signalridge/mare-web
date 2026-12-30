import { Show } from "solid-js";
import { historyStrings } from "../lib/strings/history";
import { hasOlder, type HistoryWindow } from "../state/historyWindow";
import { Button } from "./ui/button";

/** Muted qualifier shown where a view only covers the loaded history window. */
export function LoadedHistoryNotice(props: {
  history?: HistoryWindow | null;
  loadingAll?: boolean;
  onLoadAll?: () => void;
  compact?: boolean;
}) {
  return (
    <Show when={hasOlder(props.history)}>
      <div
        class={`loaded-history-notice${props.compact ? " is-compact" : ""}`}
        data-component="loaded-history-notice"
        role="status"
      >
        <Show
          when={props.history?.error}
          fallback={
            <>
              <span>{historyStrings.coversLoadedHistory}</span>
              <Show when={props.onLoadAll}>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={Boolean(props.loadingAll || props.history?.loading)}
                  onClick={() => props.onLoadAll?.()}
                >
                  {props.loadingAll || props.history?.loading
                    ? historyStrings.loadingAll
                    : historyStrings.loadAll}
                </Button>
              </Show>
            </>
          }
        >
          <span>{historyStrings.loadEarlierFailed}</span>
          <Show when={props.onLoadAll}>
            <Button size="sm" variant="ghost" onClick={() => props.onLoadAll?.()}>
              {historyStrings.retry}
            </Button>
          </Show>
        </Show>
      </div>
    </Show>
  );
}
