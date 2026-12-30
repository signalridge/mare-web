import { BidiLabel } from "@mare-web/node-renderer";
import { X } from "lucide-solid";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { Button } from "../components/ui/button";
import { AppDialog, AppDialogBody, AppDialogHeader, AppDialogTitle } from "../components/ui/dialog";
import { t } from "../i18n";
import { focusElementSafely, isComposingKeyEvent, isUsableFocusElement } from "../lib/utils";

export interface PaletteItem {
  id: string;
  category: "Action" | "Panel" | "Command" | "Session" | "Shortcut";
  title: string;
  subtitle?: string;
  shortcut?: string;
  /** Non-rendered searchable aliases (e.g. original English title/category) for bilingual matching. */
  searchText?: string;
  run: () => void | Promise<void>;
}

function paletteCategoryLabel(category: PaletteItem["category"]): string {
  switch (category) {
    case "Action":
      return t("palette.catAction");
    case "Panel":
      return t("palette.catPanel");
    case "Command":
      return t("palette.catCommand");
    case "Session":
      return t("palette.catSession");
    case "Shortcut":
      return t("palette.catShortcut");
  }
}

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onRestoreFallback?: () => void;
  items: PaletteItem[];
}

export function CommandPalette(props: CommandPaletteProps) {
  const [query, setQuery] = createSignal("");
  const [selectedIdx, setSelectedIdx] = createSignal(0);
  let inputRef: HTMLInputElement | undefined;
  let executedItem = false;
  let wasOpen = false;
  let restoreFocusEl: HTMLElement | null = null;

  const filtered = createMemo(() => {
    const q = query().trim().toLowerCase();
    if (!q) return props.items;
    const scored: { item: PaletteItem; score: number; index: number }[] = [];
    for (let index = 0; index < props.items.length; index++) {
      const item = props.items[index]!;
      const title = item.title.toLowerCase();
      const bareCmd =
        item.category === "Command" && title.startsWith("/") ? title.slice(1).split(/\s+/)[0]! : "";
      const subtitle = (item.subtitle ?? "").toLowerCase();
      const category = item.category.toLowerCase();
      const displayCategory = paletteCategoryLabel(item.category).toLowerCase();
      const shortcut = (item.shortcut ?? "").toLowerCase();
      const searchText = (item.searchText ?? "").toLowerCase();
      let score = -1;
      if (title === q) {
        score = 0;
      } else if (title.startsWith(q)) {
        score = 1;
      } else if (title.includes(q)) {
        score = item.category === "Command" && !(bareCmd !== "" && bareCmd.startsWith(q)) ? 2.5 : 2;
      } else if (searchText.includes(q)) {
        score = 2.5;
      } else if (shortcut.includes(q) || category.includes(q) || displayCategory.includes(q)) {
        score = 3;
      } else if (subtitle.includes(q)) {
        score = 4;
      }
      if (score >= 0) {
        scored.push({ item, score, index });
      }
    }
    scored.sort((a, b) => (a.score - b.score) || (a.index - b.index));
    return scored.map((entry) => entry.item);
  });

  createEffect(() => {
    const list = filtered();
    if (selectedIdx() >= list.length) setSelectedIdx(0);
  });

  const restoreAfterDismiss = (clearTarget = false) => {
    if (props.open || executedItem) return;
    const cur = typeof document !== "undefined" ? document.activeElement : null;
    if (isUsableFocusElement(cur) && !cur.closest('[data-component="command-palette"]')) {
      if (clearTarget) restoreFocusEl = null;
      return;
    }
    const target = restoreFocusEl;
    const restored = focusElementSafely(target) || Boolean(props.onRestoreFallback && (() => {
      props.onRestoreFallback?.();
      return isUsableFocusElement(document.activeElement);
    })());
    if (clearTarget || restored) {
      restoreFocusEl = null;
    }
  };

  createEffect(() => {
    const isOpen = props.open;
    if (isOpen && !wasOpen) {
      const active = typeof document !== "undefined" ? document.activeElement : null;
      restoreFocusEl = isUsableFocusElement(active) ? active : null;
      executedItem = false;
      setQuery("");
      setSelectedIdx(0);
      queueMicrotask(() => inputRef?.focus());
    } else if (!isOpen && wasOpen) {
      if (!executedItem) {
        queueMicrotask(() => restoreAfterDismiss(false));
      }
    }
    wasOpen = isOpen;
  });

  const execute = (item: PaletteItem | undefined) => {
    if (!item) return;
    executedItem = true;
    props.onClose();
    void item.run();
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (isComposingKeyEvent(e)) return;
    const list = filtered();
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (list.length > 0) {
        const next = (selectedIdx() + 1) % list.length;
        setSelectedIdx(next);
        queueMicrotask(() => {
          document.getElementById(`cmd-palette-opt-${next}`)?.scrollIntoView?.({ block: "nearest" });
        });
      }
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (list.length > 0) {
        const next = (selectedIdx() - 1 + list.length) % list.length;
        setSelectedIdx(next);
        queueMicrotask(() => {
          document.getElementById(`cmd-palette-opt-${next}`)?.scrollIntoView?.({ block: "nearest" });
        });
      }
      return;
    }
    if (e.key === "Home" && list.length > 0) {
      e.preventDefault();
      setSelectedIdx(0);
      queueMicrotask(() => {
        document.getElementById("cmd-palette-opt-0")?.scrollIntoView?.({ block: "nearest" });
      });
      return;
    }
    if (e.key === "End" && list.length > 0) {
      e.preventDefault();
      const next = list.length - 1;
      setSelectedIdx(next);
      queueMicrotask(() => {
        document.getElementById(`cmd-palette-opt-${next}`)?.scrollIntoView?.({ block: "nearest" });
      });
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      execute(list[selectedIdx()]);
    }
  };

  return (
    <AppDialog
      open={props.open}
      onOpenChange={(open) => !open && props.onClose()}
      contentClass="cmd-palette"
      dataComponent="command-palette"
      onOpenAutoFocus={(e) => {
        e.preventDefault();
        inputRef?.focus();
      }}
      onCloseAutoFocus={(e) => {
        e.preventDefault();
        if (executedItem) {
          executedItem = false;
          restoreFocusEl = null;
          return;
        }
        restoreAfterDismiss(false);
        queueMicrotask(() => restoreAfterDismiss(true));
      }}
      onKeyDown={handleKeyDown}
    >
      <AppDialogHeader>
        <AppDialogTitle>{t("palette.title")}</AppDialogTitle>
        <Button
          variant="ghost"
          size="sm"
          class="btn-icon-sm"
          aria-label={t("palette.closeAria")}
          onClick={props.onClose}
        >
          <X size={14} aria-hidden="true" />
        </Button>
      </AppDialogHeader>
      <div class="cmd-palette-search-row">
        <input
          ref={inputRef}
          type="text"
          class="sidebar-search"
          role="combobox"
          aria-label={t("palette.filterAria")}
          aria-autocomplete="list"
          aria-expanded={filtered().length > 0}
          aria-controls="cmd-palette-listbox"
          aria-activedescendant={filtered().length > 0 ? `cmd-palette-opt-${selectedIdx()}` : undefined}
          placeholder={t("palette.placeholder")}
          value={query()}
          onInput={(e) => {
            setQuery(e.currentTarget.value);
            setSelectedIdx(0);
          }}
        />
      </div>
      <AppDialogBody class="cmd-palette-list">
        <Show
          when={filtered().length > 0}
          fallback={
            <div class="p-3 text-dim-foreground text-[13px]">
              {t("palette.noMatches")}
            </div>
          }
        >
          <div id="cmd-palette-listbox" role="listbox" aria-label={t("palette.resultsAria")} class="flex flex-col gap-0.5">
            <For each={filtered()}>
              {(item, idx) => (
                <button
                  id={`cmd-palette-opt-${idx()}`}
                  type="button"
                  role="option"
                  aria-selected={selectedIdx() === idx()}
                  class={`slash-item cmd-palette-item ${selectedIdx() === idx() ? "selected" : ""}`}
                  onMouseEnter={() => setSelectedIdx(idx())}
                  onClick={() => execute(item)}
                >
                  <div class="cmd-palette-item-main">
                    <span class="cmd-palette-cat">{paletteCategoryLabel(item.category)}</span>
                    <span class="cmd-palette-title"><BidiLabel text={item.title} /></span>
                    <Show when={item.subtitle}>
                      <span class="slash-desc"><BidiLabel text={item.subtitle!} /></span>
                    </Show>
                  </div>
                  <Show when={item.shortcut}>
                    <kbd class="cmd-palette-kbd">{item.shortcut}</kbd>
                  </Show>
                </button>
              )}
            </For>
          </div>
        </Show>
      </AppDialogBody>
    </AppDialog>
  );
}
