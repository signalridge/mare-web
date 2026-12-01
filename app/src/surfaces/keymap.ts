import { isComposingKeyEvent } from "../lib/utils";

const NAMED_KEYS: Record<string, string> = {
  Escape: "esc",
  Enter: "enter",
  Tab: "tab",
  " ": "space",
  Backspace: "backspace",
  PageUp: "pageup",
  PageDown: "pagedown",
  Home: "home",
  End: "end",
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
};

const MODIFIER_ONLY = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock"]);

/**
 * Convert a browser KeyboardEvent to canonical mare keymap notation
 * (`crates/mare-shared/src/bindings.rs:771-790`), returning null for IME or bare modifiers.
 */
export function keyboardEventToMareKey(e: KeyboardEvent): string | null {
  if (isComposingKeyEvent(e) || MODIFIER_ONLY.has(e.key)) return null;

  let base = NAMED_KEYS[e.key];
  const isNamed = Boolean(base);
  if (!base) {
    if (/^F([1-9]|1[0-2])$/.test(e.key)) {
      base = e.key.toLowerCase();
    } else if (e.key.length === 1) {
      base = e.key.toLowerCase();
    } else {
      return null;
    }
  }

  const mods: string[] = [];
  if (e.ctrlKey) mods.push("ctrl");
  if (e.altKey) mods.push("alt");
  if (e.metaKey) mods.push("super");
  if (e.shiftKey && (isNamed || /^f\d+$/.test(base))) mods.push("shift");

  return mods.length > 0 ? `${mods.join("+")}+${base}` : base;
}
