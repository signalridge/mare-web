import { ArrowUp, CornerDownRight, Square, X } from "lucide-solid";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import type { CommandInfo, QueuedInput } from "../rpc/types";

export interface ComposerProps {
  disabled: boolean;
  busy: boolean;
  queue: QueuedInput[];
  commands: CommandInfo[];
  onSend: (text: string, mode: "prompt" | "steer") => Promise<void>;
  onCancel: () => void;
  onDeleteQueued: (inputId: string) => void;
  onOpenHelp?: () => void;
  onRegisterApi?: (api: { focus: () => void; setDraft: (value: string) => void }) => void;
}

export function Composer(props: ComposerProps) {
  let textareaRef!: HTMLTextAreaElement;
  const [text, setText] = createSignal("");
  const [sending, setSending] = createSignal(false);
  const [slashDismissed, setSlashDismissed] = createSignal(false);
  const [slashIndex, setSlashIndex] = createSignal(0);

  createEffect(() => {
    props.onRegisterApi?.({
      focus: () => textareaRef?.focus(),
      setDraft: (value: string) => {
        setText(value);
        setSlashDismissed(true);
        textareaRef?.focus();
        queueMicrotask(autoResize);
      },
    });
  });

  const slashPrefix = createMemo(() => {
    const val = text();
    if (!val.startsWith("/") || val.includes("\n") || val.includes(" ")) return null;
    return val.slice(1).toLowerCase();
  });

  const matchingCommands = createMemo(() => {
    const prefix = slashPrefix();
    if (prefix === null || slashDismissed()) return [];
    return props.commands
      .filter((c) => c.name.toLowerCase().includes(prefix))
      .slice(0, 12);
  });

  createEffect(() => {
    const len = matchingCommands().length;
    if (slashIndex() >= len) setSlashIndex(0);
  });

  const autoResize = () => {
    if (!textareaRef) return;
    textareaRef.style.height = "auto";
    textareaRef.style.height = `${Math.min(200, Math.max(44, textareaRef.scrollHeight))}px`;
  };

  const applySlashCommand = (cmd: CommandInfo) => {
    const next = cmd.args ? `/${cmd.name} ` : `/${cmd.name}`;
    setText(next);
    setSlashDismissed(true);
    textareaRef?.focus();
    queueMicrotask(autoResize);
    if (cmd.auto_execute && !cmd.args) {
      void submit("prompt");
    }
  };

  const submit = async (mode: "prompt" | "steer") => {
    const val = text().trim();
    if (!val || props.disabled || sending()) return;
    setSending(true);
    setText("");
    setSlashDismissed(false);
    queueMicrotask(autoResize);
    try {
      await props.onSend(val, mode);
    } catch {
      if (!text()) {
        setText(val);
        queueMicrotask(autoResize);
      }
    } finally {
      setSending(false);
    }
  };

  const onKeyDown = (ev: KeyboardEvent) => {
    if (ev.isComposing || ev.keyCode === 229) return;

    const cmds = matchingCommands();
    if (cmds.length > 0 && !text().includes(" ")) {
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        setSlashIndex((i) => (i + 1) % cmds.length);
        return;
      }
      if (ev.key === "ArrowUp") {
        ev.preventDefault();
        setSlashIndex((i) => (i - 1 + cmds.length) % cmds.length);
        return;
      }
      if (ev.key === "Tab") {
        ev.preventDefault();
        const chosen = cmds[slashIndex()];
        if (chosen) applySlashCommand(chosen);
        return;
      }
      if (ev.key === "Enter" && !ev.shiftKey) {
        ev.preventDefault();
        const chosen = cmds[slashIndex()];
        if (chosen && `/${chosen.name}` !== text().trim()) {
          applySlashCommand(chosen);
          return;
        }
      }
      if (ev.key === "Escape") {
        ev.preventDefault();
        setSlashDismissed(true);
        return;
      }
    }

    if (ev.key === "Escape" && props.busy) {
      ev.preventDefault();
      props.onCancel();
      return;
    }

    if (
      ev.key === "?" &&
      !ev.ctrlKey &&
      !ev.metaKey &&
      !ev.altKey &&
      !text() &&
      cmds.length === 0 &&
      props.onOpenHelp
    ) {
      ev.preventDefault();
      props.onOpenHelp();
      return;
    }

    if (ev.ctrlKey && !ev.metaKey && !ev.altKey && ev.key.toLowerCase() === "j") {
      ev.preventDefault();
      const start = textareaRef.selectionStart ?? text().length;
      const end = textareaRef.selectionEnd ?? start;
      const next = text().slice(0, start) + "\n" + text().slice(end);
      setText(next);
      queueMicrotask(() => {
        textareaRef.selectionStart = textareaRef.selectionEnd = start + 1;
        autoResize();
      });
      return;
    }

    if (ev.ctrlKey && !ev.metaKey && !ev.altKey && ev.key.toLowerCase() === "s" && props.busy) {
      ev.preventDefault();
      void submit("steer");
      return;
    }

    if (ev.altKey && ev.key === "Enter" && props.busy) {
      ev.preventDefault();
      void submit("prompt");
      return;
    }

    if (ev.key === "Enter" && !ev.shiftKey && !ev.altKey) {
      ev.preventDefault();
      void submit("prompt");
    }
  };

  return (
    <div class="composer-inner" data-component="composer">
      <Show when={props.queue.length > 0}>
        <div class="queue-strip">
          <For each={props.queue}>
            {(item) => (
              <div class="queue-chip">
                <span style={{ color: "var(--accent)", "font-size": "11px" }}>{item.lane}</span>
                <span class="queue-chip-text">{item.text}</span>
                <button
                  type="button"
                  class="btn btn-ghost btn-sm"
                  style={{ padding: "0 4px" }}
                  onClick={() => props.onDeleteQueued(item.input_id)}
                  title="Remove queued input"
                  aria-label="Remove queued input"
                >
                  <X size={12} />
                </button>
              </div>
            )}
          </For>
        </div>
      </Show>

      <Show when={matchingCommands().length > 0}>
        <div class="slash-popup" role="listbox" aria-label="Slash commands">
          <For each={matchingCommands()}>
            {(cmd, idx) => (
              <button
                id={`slash-cmd-${idx()}`}
                type="button"
                role="option"
                aria-selected={slashIndex() === idx()}
                class={`slash-item ${slashIndex() === idx() ? "selected" : ""}`}
                onClick={() => applySlashCommand(cmd)}
              >
                <span class="slash-name">
                  /{cmd.name}
                  {cmd.args ? ` ${cmd.args}` : ""}
                </span>
                <span class="slash-desc">{cmd.description ?? ""}</span>
              </button>
            )}
          </For>
        </div>
      </Show>

      <div class="composer-box">
        <textarea
          ref={textareaRef}
          class="composer-textarea"
          aria-label="Message input"
          aria-autocomplete="list"
          aria-expanded={matchingCommands().length > 0}
          aria-activedescendant={
            matchingCommands().length > 0 ? `slash-cmd-${slashIndex()}` : undefined
          }
          placeholder={
            props.disabled
              ? "Connect to mare to send messages…"
              : props.busy
                ? "Type to queue follow-up or steer… (Esc to stop)"
                : "Message mare… (Enter to send, Shift+Enter for newline, / for commands)"
          }
          disabled={props.disabled}
          value={text()}
          onInput={(e) => {
            setText(e.currentTarget.value);
            setSlashDismissed(false);
            autoResize();
          }}
          onKeyDown={onKeyDown}
        />

        <div class="composer-toolbar">
          <div class="composer-toolbar-left">
            <span class="text-[13px] text-dim-foreground tabular-nums">
              <code>/</code> commands · <code>Enter</code> send · <code>Esc</code> cancel
            </span>
          </div>

          <div class="composer-toolbar-right">
            <Show when={props.busy}>
              <button type="button" class="btn btn-danger btn-sm" onClick={props.onCancel}>
                <Square size={12} />
                <span>Stop</span>
              </button>
              <button
                type="button"
                class="btn btn-sm"
                disabled={props.disabled || sending() || !text().trim()}
                onClick={() => void submit("steer")}
              >
                <CornerDownRight size={13} />
                <span>Steer</span>
              </button>
            </Show>
            <button
              type="button"
              class="btn btn-primary btn-sm"
              disabled={props.disabled || sending() || !text().trim()}
              onClick={() => void submit("prompt")}
            >
              <ArrowUp size={14} />
              <span>{props.busy ? "Queue" : "Send"}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
