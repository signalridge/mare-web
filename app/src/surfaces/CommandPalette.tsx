import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";

export interface PaletteItem {
  id: string;
  category: "Action" | "Command" | "Session" | "Shortcut";
  title: string;
  subtitle?: string;
  shortcut?: string;
  run: () => void | Promise<void>;
}

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  items: PaletteItem[];
}

export function CommandPalette(props: CommandPaletteProps) {
  const [query, setQuery] = createSignal("");
  const [selectedIdx, setSelectedIdx] = createSignal(0);
  let inputRef: HTMLInputElement | undefined;
  let dialogRef: HTMLDivElement | undefined;
  let previousFocus: HTMLElement | null = null;

  const filtered = createMemo(() => {
    const q = query().trim().toLowerCase();
    if (!q) return props.items;
    return props.items.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        (item.subtitle ?? "").toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        (item.shortcut ?? "").toLowerCase().includes(q),
    );
  });

  createEffect(() => {
    const list = filtered();
    if (selectedIdx() >= list.length) setSelectedIdx(0);
  });

  createEffect(() => {
    if (!props.open) return;
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery("");
    setSelectedIdx(0);
    queueMicrotask(() => inputRef?.focus());
    onCleanup(() => {
      if (previousFocus && document.contains(previousFocus)) {
        queueMicrotask(() => previousFocus?.focus());
      }
      previousFocus = null;
    });
  });

  const execute = (item: PaletteItem | undefined) => {
    if (!item) return;
    props.onClose();
    void item.run();
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    const list = filtered();
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      props.onClose();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (list.length > 0) setSelectedIdx((i) => (i + 1) % list.length);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (list.length > 0) setSelectedIdx((i) => (i - 1 + list.length) % list.length);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      execute(list[selectedIdx()]);
      return;
    }
    if (e.key === "Tab" && dialogRef) {
      const focusables = Array.from(
        dialogRef.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusables.length === 0) return;
      const idx = focusables.indexOf(document.activeElement as HTMLElement);
      e.preventDefault();
      const next = e.shiftKey
        ? focusables[(idx - 1 + focusables.length) % focusables.length]
        : focusables[(idx + 1) % focusables.length];
      next?.focus();
    }
  };

  return (
    <Show when={props.open}>
      <div
        class="dialog-overlay"
        data-component="command-palette-overlay"
        onClick={(e) => {
          if (e.target === e.currentTarget) props.onClose();
        }}
      >
        <div class="dialog-positioner" onClick={(e) => e.target === e.currentTarget && props.onClose()}>
          <div
            ref={dialogRef}
            class="dialog-content cmd-palette"
            data-component="command-palette"
            role="dialog"
            aria-modal="true"
            aria-labelledby="cmd-palette-title"
            onKeyDown={handleKeyDown}
          >
            <div class="dialog-header">
              <h2 id="cmd-palette-title" class="dialog-title">
                Command Palette & Shortcuts
              </h2>
              <button
                type="button"
                class="btn btn-ghost btn-sm"
                aria-label="Close command palette"
                onClick={props.onClose}
              >
                ✕
              </button>
            </div>
            <div class="cmd-palette-search-row">
              <input
                ref={inputRef}
                type="text"
                class="sidebar-search"
                aria-label="Filter commands, actions, shortcuts, and sessions"
                placeholder="Type a command, action, shortcut, or session…"
                value={query()}
                onInput={(e) => {
                  setQuery(e.currentTarget.value);
                  setSelectedIdx(0);
                }}
              />
            </div>
            <div class="dialog-body cmd-palette-list" role="listbox" aria-label="Palette results">
              <Show
                when={filtered().length > 0}
                fallback={
                  <div style={{ padding: "12px", color: "var(--text-dim)", "font-size": "12.5px" }}>
                    No matching commands or actions
                  </div>
                }
              >
                <For each={filtered()}>
                  {(item, idx) => (
                    <button
                      type="button"
                      role="option"
                      aria-selected={selectedIdx() === idx()}
                      class={`slash-item cmd-palette-item ${selectedIdx() === idx() ? "selected" : ""}`}
                      onMouseEnter={() => setSelectedIdx(idx())}
                      onClick={() => execute(item)}
                    >
                      <div class="cmd-palette-item-main">
                        <span class="cmd-palette-cat">{item.category}</span>
                        <span class="cmd-palette-title">{item.title}</span>
                        <Show when={item.subtitle}>
                          <span class="slash-desc">{item.subtitle}</span>
                        </Show>
                      </div>
                      <Show when={item.shortcut}>
                        <kbd class="overlay-kbd">{item.shortcut}</kbd>
                      </Show>
                    </button>
                  )}
                </For>
              </Show>
            </div>
          </div>
        </div>
      </div>
    </Show>
  );
}
