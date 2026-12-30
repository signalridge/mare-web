import { Show } from "solid-js";
import { t } from "../i18n";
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
              <span>{t("history.coversLoadedHistory")}</span>
              <Show when={props.onLoadAll}>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={Boolean(props.loadingAll || props.history?.loading)}
                  onClick={() => props.onLoadAll?.()}
                >
                  {props.loadingAll || props.history?.loading
                    ? t("history.loadingAll")
                    : t("history.loadAll")}
                </Button>
              </Show>
            </>
          }
        >
          <span>{t("history.loadEarlierFailed")}</span>
          <Show when={props.onLoadAll}>
            <Button size="sm" variant="ghost" onClick={() => props.onLoadAll?.()}>
              {t("history.retry")}
            </Button>
          </Show>
        </Show>
      </div>
    </Show>
  );
}
