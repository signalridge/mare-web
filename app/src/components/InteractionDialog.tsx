import { Check } from "lucide-solid";
import { BidiLabel, BidiText, NodeView, stripBidiControls, type WireNode } from "@mare-web/node-renderer";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  onCleanup,
  Show,
  Switch,
  untrack,
} from "solid-js";
import type {
  SessionSummary,
  UiQuestionAnswer,
  UiQuestionItem,
  UiSelectItem,
  UiSelectParams,
} from "../rpc/types";
import { focusElementSafely, isComposingKeyEvent, isUsableFocusElement } from "../lib/utils";
import { t } from "../i18n";
import {
  formatElicitBoundError,
  formatElicitItemsError,
  formatElicitJsonError,
  formatElicitLengthError,
  formatElicitTypeError,
} from "./interaction-dialog-helpers";
import type { PendingDialog } from "../state/store";
import { Button } from "./ui/button";
import {
  AppDialog,
  AppDialogBody,
  AppDialogFooter,
  AppDialogHeader,
  AppDialogTitle,
} from "./ui/dialog";

export interface InteractionDialogProps {
  dialog: PendingDialog | undefined;
  sessions?: SessionSummary[];
  activeSessionId?: string | null;
  onSwitchSession?: (sessionId: string) => void;
  fallbackFocus?: () => HTMLElement | null | undefined;
  onFetchSelectPreview?: (
    selectId: string,
    index: number,
    tab?: number,
    sessionId?: string | null,
  ) => Promise<WireNode | undefined>;
}

interface QuestionDraft {
  selected: string[];
  custom: string;
  skipped: boolean;
}

export function parseCheckboxLabel(rawLabel: string): { label: string; checked: boolean | null } {
  const match = /^\[(x|X| )\]\s+(.*)$/s.exec(rawLabel);
  if (!match) return { label: rawLabel, checked: null };
  return {
    label: match[2] ?? "",
    checked: match[1]!.toLowerCase() === "x",
  };
}

function parseSafeHttpUrl(raw?: string | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
  } catch {
    // Invalid URL
  }
  return null;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  const ka = Object.keys(a as Record<string, unknown>);
  const kb = Object.keys(b as Record<string, unknown>);
  if (ka.length !== kb.length) return false;
  return ka.every(
    (k) =>
      Object.prototype.hasOwnProperty.call(b, k) &&
      deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
  );
}

interface ArrayChoiceOption {
  label: string;
  value: unknown;
}

function getArrayItemChoices(prop: Record<string, unknown>): ArrayChoiceOption[] {
  if (prop.type !== "array" || !prop.items || typeof prop.items !== "object") return [];
  const items = prop.items as Record<string, unknown>;
  if (Array.isArray(items.enum)) {
    const names = Array.isArray(items.enumNames) ? items.enumNames : [];
    return items.enum.map((val, idx) => ({
      label: typeof names[idx] === "string" ? (names[idx] as string) : String(val),
      value: val,
    }));
  }
  const union = Array.isArray(items.oneOf)
    ? items.oneOf
    : Array.isArray(items.anyOf)
      ? items.anyOf
      : null;
  if (union) {
    return union
      .filter((u): u is Record<string, unknown> => Boolean(u && typeof u === "object" && "const" in u))
      .map((u) => ({
        label: typeof u.title === "string" ? u.title : String(u.const),
        value: u.const,
      }));
  }
  return [];
}

function questionKey(q: UiQuestionItem, idx: number): string {
  return q.question_id || String(idx);
}

function resolveSelectItemId(item: UiSelectItem | undefined): string | undefined {
  if (!item) return undefined;
  if (typeof item.item_id === "string" && item.item_id.length > 0) return item.item_id;
  return undefined;
}

function isSelectableSelectItem(item: UiSelectItem | undefined): boolean {
  return Boolean(item && !item.disabled && item.header !== true);
}

function resolveSelectWireId(item: UiSelectItem | undefined): string | undefined {
  if (!item) return undefined;
  if (typeof item.item_id === "string" && item.item_id.length > 0) return item.item_id;
  return undefined;
}

function findRemappedSelectIndex(
  prevItem: UiSelectItem | undefined,
  nextItems: UiSelectItem[],
  allowLabelFallback = true,
): number {
  if (!prevItem) return -1;
  const prevWireId = resolveSelectWireId(prevItem);
  if (prevWireId !== undefined) {
    const idx = nextItems.findIndex((item) => resolveSelectWireId(item) === prevWireId);
    return idx >= 0 && isSelectableSelectItem(nextItems[idx]) ? idx : -1;
  }
  if (!allowLabelFallback) return -1;
  const idx = nextItems.findIndex(
    (item) =>
      resolveSelectWireId(item) === undefined &&
      item.label === prevItem.label,
  );
  return idx >= 0 && isSelectableSelectItem(nextItems[idx]) ? idx : -1;
}

function pickInitialSelectIndex(items: UiSelectItem[], rawIdx: number): number {
  if (rawIdx >= 0 && rawIdx < items.length && isSelectableSelectItem(items[rawIdx])) {
    return rawIdx;
  }
  return items.findIndex((item) => isSelectableSelectItem(item));
}

function parseSelectKeySpec(keySpec: string): {
  ctrl: boolean;
  alt: boolean;
  meta: boolean;
  shift: boolean;
  key: string;
} {
  const parts: string[] = [];
  let start = 0;
  const normalized = keySpec.trim().toLowerCase();
  for (let i = 0; i < normalized.length; i++) {
    if (normalized[i] === "+" && i > start) {
      parts.push(normalized.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(normalized.slice(start));
  let ctrl = false;
  let alt = false;
  let meta = false;
  let shift = false;
  let key = "";
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!.trim();
    if (i < parts.length - 1) {
      if (p === "ctrl" || p === "control") ctrl = true;
      else if (p === "alt" || p === "option") alt = true;
      else if (p === "meta" || p === "cmd" || p === "super") meta = true;
      else if (p === "shift") shift = true;
    } else {
      key = p === "space" ? " " : p === "esc" ? "escape" : p;
    }
  }
  return { ctrl, alt, meta, shift, key };
}

function matchesSelectActionKey(e: KeyboardEvent, keySpec: string): boolean {
  const spec = parseSelectKeySpec(keySpec);
  if (!spec.key) return false;
  if (e.ctrlKey !== spec.ctrl || e.altKey !== spec.alt || e.metaKey !== spec.meta) {
    return false;
  }
  if (spec.shift !== e.shiftKey) {
    // Allow shifted punctuation if spec didn't explicitly name "shift+"
    if (!(spec.key.length === 1 && !/[a-z]/.test(spec.key) && !spec.shift)) {
      return false;
    }
  }
  const evKey = e.key === " " ? " " : e.key.toLowerCase();
  return evKey === spec.key;
}

function isPlainPrintableKeySpec(keySpec: string): boolean {
  const spec = parseSelectKeySpec(keySpec);
  return !spec.ctrl && !spec.alt && !spec.meta && spec.key.length === 1;
}

function extractWireNodeText(node: unknown): string {
  if (node === null || node === undefined) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractWireNodeText).filter(Boolean).join("\n");
  if (typeof node !== "object") return "";
  const rec = node as Record<string, unknown>;
  if (typeof rec.text === "string") return rec.text;
  if (typeof rec.source === "string") return rec.source;
  if (typeof rec.code === "string") return rec.code;
  if (Array.isArray(rec.spans)) return rec.spans.map(extractWireNodeText).join("");
  if (Array.isArray(rec.items)) {
    return rec.items
      .map((item) => {
        if (item && typeof item === "object" && !Array.isArray(item)) {
          const it = item as Record<string, unknown>;
          if (typeof it.text === "string" && !("type" in it)) return it.text;
          if (typeof it.label === "string" && !("type" in it)) return it.label;
        }
        return extractWireNodeText(item);
      })
      .filter(Boolean)
      .join("\n");
  }
  const parts: string[] = [];
  for (const field of ["title", "child", "first", "rest", "left", "right", "footer"]) {
    if (rec[field] !== undefined) {
      const t = extractWireNodeText(rec[field]);
      if (t) parts.push(t);
    }
  }
  return parts.join("\n");
}

function normalizeComparableSelectText(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

function isDuplicateSelectBody(body: unknown[] | undefined, preview: WireNode | undefined): boolean {
  if (!body || body.length === 0 || preview === undefined || preview === null) return false;
  const bodyNorm = normalizeComparableSelectText(extractWireNodeText(body));
  const previewNorm = normalizeComparableSelectText(extractWireNodeText(preview));
  return Boolean(bodyNorm && previewNorm && bodyNorm === previewNorm);
}

export function InteractionDialog(props: InteractionDialogProps) {
  const [textValue, setTextValue] = createSignal("");
  const [confirmDiscardEditor, setConfirmDiscardEditor] = createSignal(false);
  const [filterText, setFilterText] = createSignal("");
  const [selectedIdx, setSelectedIdx] = createSignal(0);
  const [selectionClearedByUpdate, setSelectionClearedByUpdate] = createSignal(false);
  const [activeTab, setActiveTab] = createSignal(0);
  const [asyncPreview, setAsyncPreview] = createSignal<WireNode | undefined>(undefined);
  const [checkedIndices, setCheckedIndices] = createSignal<number[]>([]);
  const [questionAnswers, setQuestionAnswers] = createSignal<Record<string, QuestionDraft>>({});
  const [questionsError, setQuestionsError] = createSignal<string | null>(null);
  const [elicitValues, setElicitValues] = createSignal<Record<string, unknown>>({});
  const [elicitTouched, setElicitTouched] = createSignal<Set<string>>(new Set());
  const [elicitError, setElicitError] = createSignal<string | null>(null);
  let lastDialogKey: string | null = null;
  let prevSelectParams: UiSelectParams | null = null;
  let dialogContentRef: HTMLDivElement | undefined;
  let primaryFieldRef: HTMLElement | undefined;
  let selectFilterRef: HTMLInputElement | undefined;
  let selectBodyRef: HTMLDivElement | undefined;
  let discardKeepBtnRef: HTMLButtonElement | undefined;
  let lastPointerPos: { x: number; y: number } | null = null;
  let pointerMovedSinceKeyboard = false;
  let lastFocusWasInSelectList = false;

  const findFirstDialogFocusable = (): HTMLElement | undefined => {
    const content = dialogContentRef?.isConnected
      ? dialogContentRef
      : typeof document !== "undefined"
        ? ((document.querySelector('.dialog-content[data-dialog-layer="top"]:not([data-closed])') as HTMLElement | null) ??
            (document.querySelector(".dialog-content:not([data-closed])") as HTMLElement | null))
        : null;
    if (!content?.isConnected) return undefined;
    const candidates = content.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
    );
    for (const el of candidates) {
      if (isUsableFocusElement(el) && el.getAttribute("aria-hidden") !== "true") {
        return el;
      }
    }
    return content;
  };

  const focusDialogPrimaryTarget = (): HTMLElement | undefined => {
    let focusTarget: HTMLElement | undefined =
      props.dialog?.kind === "select"
        ? selectDialog()?.params.allow_search === false || selectHasPlainKey()
          ? (document.getElementById(`select-opt-${activeSelectIdx()}`) ??
              document.getElementById("select-options-list") ??
              undefined)
          : (selectFilterRef?.isConnected ? selectFilterRef : undefined)
        : primaryFieldRef?.isConnected
          ? primaryFieldRef
          : undefined;
    if (!focusTarget || !isUsableFocusElement(focusTarget)) {
      focusTarget = findFirstDialogFocusable();
    }
    if (focusTarget) {
      focusTarget.focus({ preventScroll: true });
      if (selectBodyRef?.isConnected) {
        selectBodyRef.scrollTop = 0;
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(() => {
            if (selectBodyRef?.isConnected) selectBodyRef.scrollTop = 0;
          });
        }
      }
    }
    return focusTarget;
  };

  createEffect(() => {
    const d = props.dialog;
    if (!d) {
      primaryFieldRef = undefined;
      selectFilterRef = undefined;
      selectBodyRef = undefined;
      lastDialogKey = null;
      prevSelectParams = null;
      lastPointerPos = null;
      pointerMovedSinceKeyboard = false;
      lastFocusWasInSelectList = false;
      setConfirmDiscardEditor(false);
      setQuestionsError(null);
      setElicitTouched(new Set<string>());
      setElicitError(null);
      return;
    }
    const prevDialogKey = lastDialogKey;
    const dialogKeyStr = `${d.kind}:${String(d.rpcId)}`;
    const isSameDialog = dialogKeyStr === prevDialogKey;
    lastDialogKey = dialogKeyStr;
    if (!isSameDialog) {
      lastPointerPos = null;
      pointerMovedSinceKeyboard = false;
      lastFocusWasInSelectList = false;
      setConfirmDiscardEditor(false);
      setQuestionsError(null);
      if (prevDialogKey !== null) {
        queueMicrotask(() => {
          if (`${props.dialog?.kind}:${String(props.dialog?.rpcId)}` === dialogKeyStr) {
            focusDialogPrimaryTarget();
          }
        });
      }
    }

    if (d.kind === "select") {
      const tabs = d.params.tabs ?? [];
      if (isSameDialog) {
        const wasInList =
          lastFocusWasInSelectList ||
          (typeof document !== "undefined" &&
            Boolean(document.activeElement?.closest("#select-options-list")));
        // Preserve activeTab and filterText while re-mapping selections by stable item identity across ui.select.update.
        const curTab = untrack(activeTab);
        const nextTab = tabs.length > 0 ? Math.min(curTab, tabs.length - 1) : 0;
        if (nextTab !== curTab) setActiveTab(nextTab);
        const prevTabs = prevSelectParams?.tabs ?? [];
        const prevUsingTabs =
          prevTabs.length > 0 && (!prevSelectParams?.items || prevSelectParams.items.length === 0);
        const prevItems = prevUsingTabs
          ? (prevTabs[curTab]?.items ?? [])
          : (prevSelectParams?.items ?? []);
        const usingTabs = tabs.length > 0 && (!d.params.items || d.params.items.length === 0);
        const nextItems = usingTabs ? (tabs[nextTab]?.items ?? []) : (d.params.items ?? []);
        const prevTabName = typeof prevTabs[curTab]?.name === "string" ? prevTabs[curTab]!.name : "";
        const nextTabName = typeof tabs[nextTab]?.name === "string" ? tabs[nextTab]!.name : "";
        const allowLabelFallback = prevUsingTabs
          ? usingTabs &&
            nextTab === curTab &&
            prevTabName.length > 0 &&
            prevTabName === nextTabName &&
            prevTabs.filter((t) => t.name === prevTabName).length === 1 &&
            tabs.filter((t) => t.name === nextTabName).length === 1
          : !usingTabs;
        const prevIdx = untrack(selectedIdx);
        const remappedIdx =
          prevIdx >= 0 ? findRemappedSelectIndex(prevItems[prevIdx], nextItems, allowLabelFallback) : -1;
        setSelectionClearedByUpdate(remappedIdx < 0);
        setSelectedIdx(remappedIdx);
        setCheckedIndices((prev) => {
          const remapped: number[] = [];
          const seen = new Set<number>();
          for (const i of prev) {
            const mapped = findRemappedSelectIndex(prevItems[i], nextItems, allowLabelFallback);
            if (mapped >= 0 && !seen.has(mapped)) {
              seen.add(mapped);
              remapped.push(mapped);
            }
          }
          return remapped;
        });
        prevSelectParams = d.params;
        if (wasInList) {
          queueMicrotask(() => {
            if (`${props.dialog?.kind}:${String(props.dialog?.rpcId)}` !== dialogKeyStr) return;
            const target =
              document.getElementById(`select-opt-${activeSelectIdx()}`) ??
              document.getElementById("select-options-list");
            if (target && document.activeElement !== target) {
              target.focus({ preventScroll: true });
            }
          });
        }
        return;
      }
      const initTab =
        typeof d.params.tab === "number" && d.params.tab >= 0 && d.params.tab < tabs.length
          ? d.params.tab
          : 0;
      setFilterText(d.params.filter ?? "");
      setActiveTab(initTab);
      const usingTabs = tabs.length > 0 && (!d.params.items || d.params.items.length === 0);
      const activeItems = usingTabs ? (tabs[initTab]?.items ?? []) : (d.params.items ?? []);
      const tabSelectedItem =
        usingTabs && typeof tabs[initTab]?.selected === "number"
          ? (tabs[initTab]!.selected as number)
          : undefined;
      setSelectionClearedByUpdate(false);
      setSelectedIdx(pickInitialSelectIndex(activeItems, tabSelectedItem ?? d.params.selected ?? 0));
      setCheckedIndices(
        activeItems
          .map((item, idx) => (item.checked && isSelectableSelectItem(item) ? idx : -1))
          .filter((i) => i >= 0),
      );
      prevSelectParams = d.params;
      return;
    }

    prevSelectParams = null;
    if (isSameDialog) return;

    if (d.kind === "input") {
      setTextValue(d.params.default ?? "");
    } else if (d.kind === "editor") {
      setTextValue(d.params.prefill ?? "");
    } else if (d.kind === "questions") {
      const init: Record<string, QuestionDraft> = {};
      for (const [k, q] of d.params.questions.entries()) {
        const key = questionKey(q, k);
        if (q.multi_select) {
          init[key] = { selected: [], custom: "", skipped: false };
        } else {
          const first = q.options?.[0]?.label;
          init[key] = { selected: first ? [first] : [], custom: "", skipped: false };
        }
      }
      setQuestionAnswers(init);
    } else if (d.kind === "elicitation") {
      const schema = d.params.requested_schema as Record<string, unknown> | undefined;
      const properties =
        schema?.properties && typeof schema.properties === "object"
          ? (schema.properties as Record<string, Record<string, unknown>>)
          : {};
      const init: Record<string, unknown> = {};
      for (const [key, prop] of Object.entries(properties)) {
        if (!prop || typeof prop !== "object") continue;
        const arrChoices = getArrayItemChoices(prop);
        if ("const" in prop) {
          init[key] =
            (prop.type === "array" && arrChoices.length === 0) || prop.type === "object"
              ? JSON.stringify(prop.const, null, 2)
              : Array.isArray(prop.const)
                ? [...prop.const]
                : prop.const;
        } else if (arrChoices.length > 0) {
          init[key] = Array.isArray(prop.default) ? [...prop.default] : [];
        } else if (prop.type === "array" || prop.type === "object") {
          init[key] = prop.default !== undefined ? JSON.stringify(prop.default, null, 2) : "";
        } else if (prop.default !== undefined) {
          init[key] = prop.default;
        } else if (Array.isArray(prop.enum) && prop.enum.length > 0) {
          init[key] = prop.enum[0];
        } else if (prop.type === "boolean") {
          init[key] = false;
        } else {
          init[key] = "";
        }
      }
      setElicitValues(init);
      setElicitTouched(new Set<string>());
      setElicitError(null);
    }
  });

  const selectItems = createMemo(() => {
    const d = props.dialog;
    if (!d || d.kind !== "select") return [];
    if (d.params.items && d.params.items.length > 0) return d.params.items;
    return d.params.tabs?.[activeTab()]?.items ?? [];
  });

  const filteredSelectItems = createMemo(() => {
    const d = props.dialog;
    if (!d || d.kind !== "select") return [];
    const q = filterText().trim().toLowerCase();
    return selectItems()
      .map((item, idx) => ({ item, idx }))
      .filter(({ item }) => {
        if (!q) return true;
        return (
          item.label.toLowerCase().includes(q) ||
          (item.detail ?? "").toLowerCase().includes(q)
        );
      });
  });

  const selectableFilteredItems = createMemo(() =>
    filteredSelectItems().filter(({ item }) => isSelectableSelectItem(item)),
  );

  const activeSelectIdx = createMemo(() => {
    if (selectionClearedByUpdate()) return -1;
    const sel = selectedIdx();
    const visible = selectableFilteredItems();
    if (sel >= 0 && visible.some((v) => v.idx === sel)) return sel;
    return visible[0]?.idx ?? -1;
  });

  createEffect(() => {
    if (props.dialog?.kind !== "select" || selectionClearedByUpdate()) return;
    const active = activeSelectIdx();
    if (active >= 0 && active !== untrack(selectedIdx)) {
      setSelectedIdx(active);
    }
  });

  const inlinePreview = createMemo<WireNode | undefined>(() => {
    const d = props.dialog;
    if (!d || d.kind !== "select") return undefined;
    const idx = activeSelectIdx();
    const inline = idx >= 0 ? selectItems()[idx]?.preview : undefined;
    return inline !== undefined && inline !== null ? (inline as WireNode) : undefined;
  });

  const previewNode = createMemo<WireNode | undefined>(
    () => inlinePreview() ?? asyncPreview(),
  );

  createEffect(() => {
    const d = props.dialog;
    if (!d || d.kind !== "select") {
      setAsyncPreview(undefined);
      return;
    }
    if (inlinePreview() !== undefined) {
      setAsyncPreview(undefined);
      return;
    }
    const fetcher = props.onFetchSelectPreview;
    if (!d.params.select_id || !fetcher) {
      setAsyncPreview(undefined);
      return;
    }
    const idx = activeSelectIdx();
    if (idx < 0) {
      setAsyncPreview(undefined);
      return;
    }
    const sid = d.params.select_id;
    const tab = d.params.tabs && d.params.tabs.length > 0 ? activeTab() : undefined;
    const sessionId = d.params.session_id;
    setAsyncPreview(undefined);
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });
    void fetcher(sid, idx, tab, sessionId).then(
      (node) => {
        if (!cancelled) setAsyncPreview(node);
      },
      () => {
        if (!cancelled) setAsyncPreview(undefined);
      },
    );
  });

  const cancel = () => {
    const d = props.dialog;
    if (!d) return;
    switch (d.kind) {
      case "confirm":
        d.resolve({ confirmed: null });
        break;
      case "input":
      case "editor":
        d.resolve({ text: null });
        break;
      case "select":
        d.resolve({ index: null, reason: "cancelled" });
        break;
      case "questions":
        d.resolve({ answers: {}, dismissed: true, reason: "cancelled" });
        break;
      case "elicitation":
        d.resolve({ action: "cancel" });
        break;
    }
  };

  const dialogKey = createMemo(() => {
    const d = props.dialog;
    return d ? `${d.kind}:${String(d.rpcId ?? "")}` : null;
  });
  const confirmDialog = () => (props.dialog?.kind === "confirm" ? props.dialog : undefined);
  const textDialog = () =>
    props.dialog?.kind === "input" || props.dialog?.kind === "editor" ? props.dialog : undefined;
  const selectDialog = () => (props.dialog?.kind === "select" ? props.dialog : undefined);
  const questionsDialog = () => (props.dialog?.kind === "questions" ? props.dialog : undefined);
  const elicitationDialog = () =>
    props.dialog?.kind === "elicitation" ? props.dialog : undefined;

  const applySelectPosition = (nextIdx: number) => {
    pointerMovedSinceKeyboard = false;
    const focusInList =
      typeof document !== "undefined" &&
      Boolean(document.activeElement?.closest("#select-options-list"));
    setSelectionClearedByUpdate(false);
    setSelectedIdx(nextIdx);
    queueMicrotask(() => {
      const el = document.getElementById(`select-opt-${nextIdx}`);
      if (!el) return;
      if (focusInList) {
        el.focus({ preventScroll: true });
      }
      el.scrollIntoView?.({ block: "nearest" });
    });
  };

  const moveSelection = (delta: number) => {
    const visible = selectableFilteredItems();
    if (visible.length === 0) return;
    const curPos = visible.findIndex((v) => v.idx === activeSelectIdx());
    const nextPos = curPos === -1 ? 0 : (curPos + delta + visible.length) % visible.length;
    applySelectPosition(visible[nextPos]!.idx);
  };

  const moveSelectionClamped = (targetPos: number) => {
    const visible = selectableFilteredItems();
    if (visible.length === 0) return;
    const clampedPos = Math.max(0, Math.min(visible.length - 1, targetPos));
    applySelectPosition(visible[clampedPos]!.idx);
  };

  const selectHasKeys = () => Boolean(selectDialog()?.params.keys && selectDialog()!.params.keys!.length > 0);
  const selectHasPlainKey = createMemo(() =>
    (selectDialog()?.params.keys ?? []).some((k) => isPlainPrintableKeySpec(k.key)),
  );

  const toggleMultiChecked = (idx: number) => {
    const items = selectItems();
    if (!isSelectableSelectItem(items[idx])) return;
    setSelectionClearedByUpdate(false);
    setSelectedIdx(idx);
    setCheckedIndices((prev) =>
      prev.includes(idx) ? prev.filter((x) => x !== idx) : [...prev, idx],
    );
  };

  const confirmMultiSelect = () => {
    const s = selectDialog();
    if (!s) return;
    const items = selectItems();
    const validChecked = checkedIndices().filter((idx) => isSelectableSelectItem(items[idx]));
    s.resolve({
      index: validChecked[0] ?? null,
      selected_indices: validChecked,
      filter: filterText(),
      ...(s.params.tabs?.length ? { tab: activeTab() } : {}),
    });
  };

  const switchSelectTab = (next: number, focusTabButton = false, tabButtons?: HTMLButtonElement[]) => {
    const s = selectDialog();
    const tabs = s?.params.tabs ?? [];
    if (tabs.length === 0) return;
    const wasInList =
      !focusTabButton &&
      typeof document !== "undefined" &&
      Boolean(document.activeElement?.closest("#select-options-list"));
    const clamped = ((next % tabs.length) + tabs.length) % tabs.length;
    const t = tabs[clamped];
    pointerMovedSinceKeyboard = false;
    setActiveTab(clamped);
    const nextItems =
      s?.params.items && s.params.items.length > 0 ? s.params.items : (t?.items ?? []);
    const rawSel = typeof t?.selected === "number" ? t.selected : 0;
    setSelectionClearedByUpdate(false);
    setSelectedIdx(pickInitialSelectIndex(nextItems, rawSel));
    setCheckedIndices(
      nextItems
        .map((item, i) => (item.checked && isSelectableSelectItem(item) ? i : -1))
        .filter((i) => i >= 0),
    );
    if (focusTabButton && tabButtons?.[clamped]) {
      tabButtons[clamped]!.focus();
    } else if (wasInList) {
      queueMicrotask(() => {
        const target =
          document.getElementById(`select-opt-${activeSelectIdx()}`) ??
          document.getElementById("select-options-list");
        target?.focus({ preventScroll: true });
      });
    }
  };

  const resolveSelect = (idx: number, actionKey?: string) => {
    const s = selectDialog();
    if (!s) return;
    const items = selectItems();
    const visible = selectableFilteredItems();
    if (idx < 0 || !visible.some((v) => v.idx === idx)) return;
    const item = items[idx];
    if (!isSelectableSelectItem(item)) return;
    const itemId = resolveSelectItemId(item);
    const validChecked = checkedIndices().filter((i) => isSelectableSelectItem(items[i]));
    s.resolve({
      index: idx,
      ...(s.params.multi ? { selected_indices: validChecked } : {}),
      ...(actionKey !== undefined ? { key: actionKey } : {}),
      ...(itemId !== undefined ? { item_id: itemId } : {}),
      filter: filterText(),
      ...(s.params.tabs?.length ? { tab: activeTab() } : {}),
    });
  };

  const submitQuestions = () => {
    const qp = questionsDialog();
    if (!qp) return;
    const answers: Record<string, UiQuestionAnswer> = {};
    for (const [idx, q] of qp.params.questions.entries()) {
      const key = questionKey(q, idx);
      const allowSkip = q.allow_skip !== false;
      const draft = questionAnswers()[key] ?? { selected: [], custom: "", skipped: false };
      const custom = draft.custom.trim();
      if (!allowSkip && (draft.skipped || (draft.selected.length === 0 && custom.length === 0))) {
        const label = stripBidiControls(
          q.header || q.question || t("dialog.questionFallback", { index: idx + 1 }),
        );
        setQuestionsError(t("dialog.requiredQuestionError", { label }));
        return;
      }
      if (draft.skipped) {
        answers[key] = { selected: [], skipped: true };
      } else {
        answers[key] = {
          selected: draft.selected,
          ...(custom ? { custom } : {}),
        };
      }
    }
    setQuestionsError(null);
    qp.resolve({ answers });
  };

  const elicitSchema = createMemo(() => {
    const el = elicitationDialog();
    return el?.params.requested_schema && typeof el.params.requested_schema === "object"
      ? (el.params.requested_schema as Record<string, unknown>)
      : undefined;
  });

  const elicitProperties = createMemo(() => {
    const s = elicitSchema();
    if (!s?.properties || typeof s.properties !== "object") return [];
    return Object.entries(s.properties as Record<string, Record<string, unknown>>).filter(
      ([, prop]) => Boolean(prop && typeof prop === "object"),
    );
  });

  const elicitRequiredSet = createMemo(() => {
    const req = elicitSchema()?.required;
    return Array.isArray(req)
      ? new Set(req.filter((x): x is string => typeof x === "string"))
      : new Set<string>();
  });

  const isUnsafeElicitationUrl = createMemo(() => {
    const el = elicitationDialog();
    if (!el) return false;
    const hasUrl = typeof el.params.url === "string" || el.params.mode === "url";
    if (!hasUrl) return false;
    return parseSafeHttpUrl(el.params.url) === null;
  });

  const submitElicitation = () => {
    const el = elicitationDialog();
    if (!el) return;
    if (isUnsafeElicitationUrl()) {
      setElicitError(t("dialog.unsafeElicitationUrl"));
      return;
    }
    const content: Record<string, unknown> = {};
    const propsList = elicitProperties();
    const req = elicitRequiredSet();
    const vals = elicitValues();
    for (const [key, prop] of propsList) {
      const raw = vals[key];
      const label = String(prop.title ?? key);
      const arrChoices = getArrayItemChoices(prop);
      if (Array.isArray(prop.enum)) {
        if (raw !== undefined && raw !== "") {
          content[key] = raw;
        }
      } else if (prop.type === "boolean") {
        content[key] = Boolean(raw);
      } else if (prop.type === "number" || prop.type === "integer") {
        const trimmed = typeof raw === "string" ? raw.trim() : raw;
        if (trimmed !== "" && trimmed !== undefined && trimmed !== null) {
          const num = Number(trimmed);
          if (!Number.isFinite(num) || (prop.type === "integer" && !Number.isInteger(num))) {
            setElicitError(formatElicitTypeError(label, prop.type));
            return;
          }
          if (typeof prop.minimum === "number" && num < prop.minimum) {
            setElicitError(formatElicitBoundError(label, "min", prop.minimum));
            return;
          }
          if (typeof prop.exclusiveMinimum === "number" && num <= prop.exclusiveMinimum) {
            setElicitError(formatElicitBoundError(label, "gt", prop.exclusiveMinimum));
            return;
          }
          if (typeof prop.maximum === "number" && num > prop.maximum) {
            setElicitError(formatElicitBoundError(label, "max", prop.maximum));
            return;
          }
          if (typeof prop.exclusiveMaximum === "number" && num >= prop.exclusiveMaximum) {
            setElicitError(formatElicitBoundError(label, "lt", prop.exclusiveMaximum));
            return;
          }
          content[key] = num;
        }
      } else if (prop.type === "array" && arrChoices.length > 0) {
        const chosen = Array.isArray(raw)
          ? raw.filter((v) => arrChoices.some((opt) => deepEqual(opt.value, v)))
          : [];
        const isRequired = req.has(key);
        const touched = elicitTouched().has(key);
        const hasDefaultSelection = Array.isArray(prop.default) && prop.default.length > 0;
        const shouldSubmit =
          chosen.length > 0 ||
          isRequired ||
          (touched &&
            hasDefaultSelection &&
            (typeof prop.minItems !== "number" || prop.minItems === 0));
        if (!shouldSubmit) {
          continue;
        }
        if (typeof prop.minItems === "number" && chosen.length < prop.minItems) {
          setElicitError(formatElicitItemsError(label, "min", prop.minItems));
          return;
        }
        if (typeof prop.maxItems === "number" && chosen.length > prop.maxItems) {
          setElicitError(formatElicitItemsError(label, "max", prop.maxItems));
          return;
        }
        content[key] = chosen;
      } else if (prop.type === "array" || prop.type === "object") {
        const rawStr = typeof raw === "string" ? raw.trim() : "";
        if (rawStr !== "") {
          let parsed: unknown;
          try {
            parsed = JSON.parse(rawStr);
          } catch {
            setElicitError(formatElicitJsonError(label, "json"));
            return;
          }
          if (prop.type === "array") {
            if (!Array.isArray(parsed)) {
              setElicitError(formatElicitJsonError(label, "array"));
              return;
            }
            if (typeof prop.minItems === "number" && parsed.length < prop.minItems) {
              setElicitError(formatElicitItemsError(label, "min", prop.minItems));
              return;
            }
            if (typeof prop.maxItems === "number" && parsed.length > prop.maxItems) {
              setElicitError(formatElicitItemsError(label, "max", prop.maxItems));
              return;
            }
          }
          if (
            prop.type === "object" &&
            (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
          ) {
            setElicitError(formatElicitJsonError(label, "object"));
            return;
          }
          content[key] = parsed;
        }
      } else if (typeof raw === "string") {
        if (raw.trim() !== "") {
          const codePointLen = [...raw].length;
          if (typeof prop.minLength === "number" && codePointLen < prop.minLength) {
            setElicitError(formatElicitLengthError(label, "min", prop.minLength));
            return;
          }
          if (typeof prop.maxLength === "number" && codePointLen > prop.maxLength) {
            setElicitError(formatElicitLengthError(label, "max", prop.maxLength));
            return;
          }
          content[key] = raw;
        }
      } else if (raw !== undefined && raw !== null) {
        content[key] = raw;
      }

      if ("const" in prop && content[key] !== undefined && !deepEqual(content[key], prop.const)) {
        setElicitError(t("dialog.elicitMustEqual", { label, value: JSON.stringify(prop.const) }));
        return;
      }
      if (
        req.has(key) &&
        (content[key] === undefined ||
          (typeof content[key] === "string" && (content[key] as string).trim() === ""))
      ) {
        setElicitError(t("dialog.elicitRequired", { label }));
        return;
      }
    }
    setElicitError(null);
    el.resolve({ action: "accept", content });
  };

  const dialogProvenance = createMemo(() => {
    const d = props.dialog;
    if (!d || props.activeSessionId === undefined) return null;
    const paramSid =
      "session_id" in d.params && typeof d.params.session_id === "string"
        ? d.params.session_id
        : null;
    const ownerSid = d.ownerSessionId ?? paramSid ?? null;
    if (!ownerSid || ownerSid === props.activeSessionId) return null;
    const matched = props.sessions?.find((s) => s.session_id === ownerSid);
    const sessionLabel = matched?.name ? `${matched.name} (${ownerSid})` : ownerSid;
    return {
      sessionId: ownerSid,
      sessionLabel,
    };
  });

  const isEditorDirty = () =>
    props.dialog?.kind === "editor" && textValue() !== (props.dialog.params.prefill ?? "");

  const requestDialogCancel = () => {
    if (isEditorDirty() && !confirmDiscardEditor()) {
      setConfirmDiscardEditor(true);
      queueMicrotask(() => focusElementSafely(discardKeepBtnRef));
      return;
    }
    cancel();
  };

  const handleDialogEscapeKeyDown = (e: KeyboardEvent) => {
    const d = props.dialog;
    if (!d) return;
    if (d.kind === "select") {
      const activeEl = typeof document !== "undefined" ? document.activeElement : null;
      const inFilterInput = Boolean(selectFilterRef?.isConnected && activeEl === selectFilterRef);
      const hasFilter = filterText().length > 0;
      if (hasFilter || (inFilterInput && selectHasPlainKey())) {
        e.preventDefault();
        e.stopPropagation();
        pointerMovedSinceKeyboard = false;
        setSelectionClearedByUpdate(false);
        if (hasFilter) {
          setFilterText("");
        }
        if (inFilterInput && selectHasPlainKey()) {
          queueMicrotask(() => {
            const target =
              document.getElementById(`select-opt-${activeSelectIdx()}`) ??
              document.getElementById("select-options-list");
            target?.focus({ preventScroll: true });
          });
        }
        return;
      }
    }
    if (d.kind === "editor" && isEditorDirty()) {
      e.preventDefault();
      e.stopPropagation();
      if (confirmDiscardEditor()) {
        setConfirmDiscardEditor(false);
        queueMicrotask(() => focusElementSafely(primaryFieldRef));
      } else {
        setConfirmDiscardEditor(true);
        queueMicrotask(() => focusElementSafely(discardKeepBtnRef));
      }
    }
  };

  const handleDialogKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || isComposingKeyEvent(e)) return;
    const d = props.dialog;
    if (!d) return;
    const targetEl = e.target instanceof Element ? e.target : null;

    if (d.kind === "confirm") {
      if (
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !targetEl?.closest('input, textarea, select, [contenteditable="true"]')
      ) {
        const lower = e.key.toLowerCase();
        if (lower === "y") {
          e.preventDefault();
          e.stopPropagation();
          d.resolve({ confirmed: true });
        } else if (lower === "n") {
          e.preventDefault();
          e.stopPropagation();
          d.resolve({ confirmed: false });
        }
      }
      return;
    }

    if (d.kind === "editor") {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        d.resolve({ text: textValue() });
      }
      return;
    }

    if (d.kind === "select") {
      const inFilterInput = Boolean(selectFilterRef?.isConnected && targetEl === selectFilterRef);
      const keys = d.params.keys ?? [];
      for (const k of keys) {
        if (matchesSelectActionKey(e, k.key)) {
          const isPlain = isPlainPrintableKeySpec(k.key);
          if (!isPlain || !inFilterInput) {
            const idx = activeSelectIdx();
            if (idx >= 0) {
              e.preventDefault();
              e.stopPropagation();
              resolveSelect(idx, k.key);
            }
            return;
          }
        }
      }

      if (
        selectHasPlainKey() &&
        !inFilterInput &&
        e.key === "/" &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        selectFilterRef
      ) {
        e.preventDefault();
        e.stopPropagation();
        selectFilterRef.focus();
        return;
      }

      const tabs = d.params.tabs ?? [];
      if (tabs.length > 1) {
        if (e.key === "]" && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          e.stopPropagation();
          switchSelectTab(activeTab() + 1, false);
          return;
        }
        if (e.key === "[" && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          e.stopPropagation();
          switchSelectTab(activeTab() - 1, false);
          return;
        }
        if (
          (e.key === "ArrowRight" || e.key === "ArrowLeft") &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          !targetEl?.closest('[role="tablist"]') &&
          (!inFilterInput || filterText() === "")
        ) {
          e.preventDefault();
          e.stopPropagation();
          switchSelectTab(activeTab() + (e.key === "ArrowRight" ? 1 : -1), false);
          return;
        }
      }

      if (e.key === "ArrowDown") {
        e.preventDefault();
        moveSelection(1);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        moveSelection(-1);
        return;
      }
      if (e.key === "Home" && (!inFilterInput || !e.shiftKey)) {
        e.preventDefault();
        moveSelectionClamped(0);
        return;
      }
      if (e.key === "End" && (!inFilterInput || !e.shiftKey)) {
        e.preventDefault();
        moveSelectionClamped(selectableFilteredItems().length - 1);
        return;
      }
      if (e.key === "PageDown") {
        e.preventDefault();
        const visible = selectableFilteredItems();
        const curPos = Math.max(0, visible.findIndex((v) => v.idx === activeSelectIdx()));
        moveSelectionClamped(curPos + 10);
        return;
      }
      if (e.key === "PageUp") {
        e.preventDefault();
        const visible = selectableFilteredItems();
        const curPos = Math.max(0, visible.findIndex((v) => v.idx === activeSelectIdx()));
        moveSelectionClamped(curPos - 10);
        return;
      }
      if (d.params.multi) {
        const isSpaceKey = e.key === " " || e.code === "Space";
        const isCtrlSpace = isSpaceKey && e.ctrlKey && !e.metaKey && !e.altKey;
        const isPlainSpaceToggle =
          isSpaceKey &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          (!inFilterInput || filterText() === "");
        if (isCtrlSpace || isPlainSpaceToggle) {
          e.preventDefault();
          e.stopPropagation();
          const idx = activeSelectIdx();
          if (idx >= 0) toggleMultiChecked(idx);
          return;
        }
        if (e.key === "Enter" && !targetEl?.closest("button:not([role='checkbox']), [role='tab']")) {
          e.preventDefault();
          e.stopPropagation();
          confirmMultiSelect();
          return;
        }
      } else if (e.key === "Enter" && !targetEl?.closest("button:not([role='option']), [role='tab']")) {
        e.preventDefault();
        e.stopPropagation();
        resolveSelect(activeSelectIdx());
      }
    }
  };

  return (
    <AppDialog
      open={Boolean(props.dialog)}
      onOpenChange={(open) => !open && requestDialogCancel()}
      layer="top"
      contentRef={(el) => {
        dialogContentRef = el;
      }}
      fallbackFocus={props.fallbackFocus}
      onEscapeKeyDown={handleDialogEscapeKeyDown}
      onKeyDown={handleDialogKeyDown}
      onOpenAutoFocus={(e) => {
        if (focusDialogPrimaryTarget()) {
          e.preventDefault();
        }
      }}
    >
      <Show when={dialogKey()} keyed>
        {(_key) => (
          <>
            <Show when={dialogProvenance()}>
              {(prov) => (
                <div
                  class="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-[12.5px] border-b border-[var(--border)] bg-[var(--bg-subtle,var(--bg-app))] text-muted-foreground"
                  data-component="dialog-provenance"
                >
                  <span>
                    {t("dialog.fromOtherSession")} <code><BidiLabel text={prov().sessionLabel} /></code>
                  </span>
                  <Show when={props.onSwitchSession}>
                    <Button
                      size="sm"
                      data-action="switch-dialog-session"
                      onClick={() => props.onSwitchSession?.(prov().sessionId)}
                    >
                      {t("dialog.switchToSession")}
                    </Button>
                  </Show>
                </div>
              )}
            </Show>
            <Switch>
            <Match when={props.dialog?.kind === "confirm"}>
              <>
                <AppDialogHeader>
                  <AppDialogTitle>{t("dialog.confirmTitle")}</AppDialogTitle>
                </AppDialogHeader>
                <AppDialogBody>
                  <BidiText text={confirmDialog()?.params.prompt ?? ""} />
                </AppDialogBody>
                <AppDialogFooter>
                  <Button onClick={() => confirmDialog()?.resolve({ confirmed: false })}>
                    {t("dialog.no")}
                  </Button>
                  <Button
                    variant="primary"
                    onClick={() => confirmDialog()?.resolve({ confirmed: true })}
                  >
                    {t("dialog.yes")}
                  </Button>
                </AppDialogFooter>
              </>
            </Match>

            <Match when={props.dialog?.kind === "input" || props.dialog?.kind === "editor"}>
              <>
                <AppDialogHeader>
                  <AppDialogTitle>
                    <BidiLabel
                      text={
                        textDialog()?.params.title ||
                        (textDialog()?.kind === "editor"
                          ? t("dialog.editTextTitle")
                          : t("dialog.inputTitle"))
                      }
                    />
                  </AppDialogTitle>
                </AppDialogHeader>
                <AppDialogBody>
                  <Show
                    when={textDialog()?.kind === "editor"}
                    fallback={
                      <input
                        ref={(el) => {
                          primaryFieldRef = el;
                        }}
                        type={(() => {
                          const p = textDialog();
                          return p?.kind === "input" && p.params.secret ? "password" : "text";
                        })()}
                        class="sidebar-search"
                        aria-label={stripBidiControls(textDialog()?.params.title || t("dialog.inputTitle"))}
                        style={{ padding: "8px 10px", "font-size": "13.5px" }}
                        placeholder={(() => {
                          const p = textDialog();
                          return p?.kind === "input" ? stripBidiControls(p.params.placeholder ?? "") : "";
                        })()}
                        value={textValue()}
                        onInput={(e) => setTextValue(e.currentTarget.value)}
                        onKeyDown={(e) => {
                          if (isComposingKeyEvent(e)) return;
                          if (e.key === "Enter") textDialog()?.resolve({ text: textValue() });
                        }}
                      />
                    }
                  >
                    <textarea
                      ref={(el) => {
                        primaryFieldRef = el;
                      }}
                      class="sidebar-search"
                      aria-label={stripBidiControls(textDialog()?.params.title || t("dialog.editTextTitle"))}
                      rows={10}
                      style={{ "font-family": "var(--font-mono)", resize: "vertical" }}
                      value={textValue()}
                      onInput={(e) => {
                        const next = e.currentTarget.value;
                        setTextValue(next);
                        const d = textDialog();
                        const prefill = d?.kind === "editor" ? (d.params.prefill ?? "") : "";
                        if (next === prefill) {
                          setConfirmDiscardEditor(false);
                        }
                      }}
                    />
                  </Show>
                  <Show when={textDialog()?.kind === "editor" && confirmDiscardEditor()}>
                    <div
                      class="notice-card error mt-2 flex flex-wrap items-center justify-between gap-2"
                      data-component="editor-discard-confirm"
                      role="alert"
                    >
                      <span>{t("dialog.discardUnsaved")}</span>
                      <div class="flex items-center gap-2">
                        <Button
                          ref={(el: HTMLButtonElement) => {
                            discardKeepBtnRef = el;
                          }}
                          size="sm"
                          onClick={() => {
                            setConfirmDiscardEditor(false);
                            queueMicrotask(() => focusElementSafely(primaryFieldRef));
                          }}
                        >
                          {t("dialog.keepEditing")}
                        </Button>
                        <Button size="sm" variant="danger" onClick={cancel}>
                          {t("dialog.discard")}
                        </Button>
                      </div>
                    </div>
                  </Show>
                </AppDialogBody>
                <AppDialogFooter>
                  <Button onClick={requestDialogCancel}>{t("dialog.cancel")}</Button>
                  <Button
                    variant="primary"
                    onClick={() => textDialog()?.resolve({ text: textValue() })}
                  >
                    {t("dialog.submit")}
                  </Button>
                </AppDialogFooter>
              </>
            </Match>

            <Match when={props.dialog?.kind === "select"}>
              {(() => {
                const tabRefs: HTMLButtonElement[] = [];
                const onTabKeyDown = (e: KeyboardEvent) => {
                  const tabs = selectDialog()?.params.tabs ?? [];
                  if (tabs.length === 0) return;
                  let next = activeTab();
                  if (e.key === "ArrowRight") next = (activeTab() + 1) % tabs.length;
                  else if (e.key === "ArrowLeft") next = (activeTab() - 1 + tabs.length) % tabs.length;
                  else if (e.key === "Home") next = 0;
                  else if (e.key === "End") next = tabs.length - 1;
                  else return;
                  e.preventDefault();
                  e.stopPropagation();
                  switchSelectTab(next, true, tabRefs);
                };
                return (
                  <>
                    <AppDialogHeader>
                      <AppDialogTitle><BidiLabel text={selectDialog()?.params.title || t("dialog.selectTitle")} /></AppDialogTitle>
                      <Show
                        when={
                          selectDialog()?.params.title_right !== undefined &&
                          selectDialog()?.params.title_right !== null
                        }
                      >
                        <NodeView node={selectDialog()!.params.title_right as WireNode} />
                      </Show>
                    </AppDialogHeader>
                    <AppDialogBody
                      ref={(el) => {
                        selectBodyRef = el;
                        queueMicrotask(() => {
                          if (selectBodyRef) selectBodyRef.scrollTop = 0;
                        });
                      }}
                    >
                      <Show
                        when={
                          (selectDialog()?.params.body?.length ?? 0) > 0 &&
                          !isDuplicateSelectBody(selectDialog()?.params.body, previewNode())
                        }
                      >
                        <div class="select-body" data-component="select-body">
                          <For each={selectDialog()?.params.body}>
                            {(line) => <NodeView node={line as WireNode} />}
                          </For>
                        </div>
                      </Show>
                      <Show when={(selectDialog()?.params.tabs?.length ?? 0) > 0}>
                        <div
                          class="select-tabs"
                          role="tablist"
                          aria-label={t("dialog.categoriesAria")}
                          onKeyDown={onTabKeyDown}
                        >
                          <For each={selectDialog()?.params.tabs}>
                            {(t, idx) => (
                              <Button
                                ref={(el: HTMLButtonElement) => {
                                  tabRefs[idx()] = el;
                                }}
                                size="sm"
                                role="tab"
                                aria-selected={activeTab() === idx()}
                                tabIndex={activeTab() === idx() ? 0 : -1}
                                variant={activeTab() === idx() ? "primary" : "default"}
                                onClick={() => {
                                  setActiveTab(idx());
                                  const s = selectDialog();
                                  const nextItems =
                                    s?.params.items && s.params.items.length > 0
                                      ? s.params.items
                                      : (t.items ?? []);
                                  const rawSel = typeof t.selected === "number" ? t.selected : 0;
                                  setSelectionClearedByUpdate(false);
                                  setSelectedIdx(pickInitialSelectIndex(nextItems, rawSel));
                                  setCheckedIndices(
                                    nextItems
                                      .map((item, i) => (item.checked && isSelectableSelectItem(item) ? i : -1))
                                      .filter((i) => i >= 0),
                                  );
                                }}
                              >
                                {t.name ?? (t as { label?: string }).label ?? ""}
                              </Button>
                            )}
                          </For>
                        </div>
                      </Show>
                      <Show when={selectDialog()?.params.allow_search !== false}>
                        <input
                          ref={(el) => {
                            selectFilterRef = el;
                            if (!selectHasPlainKey()) {
                              primaryFieldRef = el;
                            }
                          }}
                          type="text"
                          class="sidebar-search"
                          role={selectDialog()?.params.multi ? undefined : "combobox"}
                          aria-label={t("dialog.filterOptionsAria")}
                          aria-controls={selectDialog()?.params.multi ? undefined : "select-options-list"}
                          aria-expanded={
                            selectDialog()?.params.multi ? undefined : filteredSelectItems().length > 0
                          }
                          aria-activedescendant={
                            !selectDialog()?.params.multi && activeSelectIdx() >= 0
                              ? `select-opt-${activeSelectIdx()}`
                              : undefined
                          }
                          placeholder={
                            selectHasPlainKey()
                              ? t("dialog.filterPressSlash")
                              : selectDialog()?.params.multi
                                ? t("dialog.filterMultiPlaceholder")
                                : t("dialog.filterPlaceholder")
                          }
                          value={filterText()}
                          onFocus={() => {
                            lastFocusWasInSelectList = false;
                          }}
                          onInput={(e) => {
                            pointerMovedSinceKeyboard = false;
                            setSelectionClearedByUpdate(false);
                            setFilterText(e.currentTarget.value);
                          }}
                        />
                      </Show>
                      <div class={previewNode() !== undefined && previewNode() !== null ? "select-split" : ""}>
                        <div
                          id="select-options-list"
                          role={selectDialog()?.params.multi ? "group" : "listbox"}
                          tabIndex={-1}
                          aria-label={selectDialog()?.params.title || t("dialog.optionsAria")}
                          style={{ display: "flex", "flex-direction": "column", gap: "4px" }}
                          onFocus={() => {
                            lastFocusWasInSelectList = true;
                          }}
                          onFocusIn={() => {
                            lastFocusWasInSelectList = true;
                          }}
                          onFocusOut={(e) => {
                            const next = e.relatedTarget;
                            if (next instanceof Element && !next.closest("#select-options-list")) {
                              lastFocusWasInSelectList = false;
                            }
                          }}
                          onMouseMove={(e) => {
                            if (!lastPointerPos) {
                              lastPointerPos = { x: e.clientX, y: e.clientY };
                              return;
                            }
                            if (
                              Math.abs(e.clientX - lastPointerPos.x) >= 2 ||
                              Math.abs(e.clientY - lastPointerPos.y) >= 2
                            ) {
                              lastPointerPos = { x: e.clientX, y: e.clientY };
                              pointerMovedSinceKeyboard = true;
                            }
                          }}
                        >
                          <Show
                            when={filteredSelectItems().length > 0}
                            fallback={
                              <div class="select-empty-state" role="status">
                                {filterText().trim()
                                  ? t("dialog.noMatchingOptions", { query: filterText().trim() })
                                  : t("dialog.noOptionsAvailable")}
                              </div>
                            }
                          >
                            <For each={filteredSelectItems()}>
                              {({ item, idx }) => (
                                <Show
                                  when={item.header !== true}
                                  fallback={
                                    <div class="sidebar-group-label" data-select-header="true">
                                      {item.label}
                                    </div>
                                  }
                                >
                                  <button
                                    ref={(el) => {
                                      if (
                                        (selectDialog()?.params.allow_search === false || selectHasPlainKey()) &&
                                        idx === activeSelectIdx()
                                      ) {
                                        primaryFieldRef = el;
                                      }
                                    }}
                                    id={`select-opt-${idx}`}
                                    type="button"
                                    role={selectDialog()?.params.multi ? "checkbox" : "option"}
                                    tabIndex={activeSelectIdx() === idx && !item.disabled ? 0 : -1}
                                    aria-checked={
                                      selectDialog()?.params.multi ? checkedIndices().includes(idx) : undefined
                                    }
                                    aria-selected={
                                      selectDialog()?.params.multi ? undefined : activeSelectIdx() === idx
                                    }
                                    disabled={Boolean(item.disabled)}
                                    class={`session-item ${activeSelectIdx() === idx ? "active" : ""}`}
                                    onMouseEnter={() => {
                                      if (pointerMovedSinceKeyboard && isSelectableSelectItem(item)) {
                                        setSelectionClearedByUpdate(false);
                                        setSelectedIdx(idx);
                                      }
                                    }}
                                    onFocus={() => {
                                      lastFocusWasInSelectList = true;
                                      if (isSelectableSelectItem(item)) {
                                        setSelectionClearedByUpdate(false);
                                        setSelectedIdx(idx);
                                      }
                                    }}
                                    onClick={() => {
                                      if (!isSelectableSelectItem(item)) return;
                                      setSelectionClearedByUpdate(false);
                                      setSelectedIdx(idx);
                                      if (selectDialog()?.params.multi) {
                                        toggleMultiChecked(idx);
                                      } else if (!selectHasKeys()) {
                                        resolveSelect(idx);
                                      }
                                    }}
                                  >
                                    <div class="session-item-title">
                                      {(() => {
                                        const parsed = parseCheckboxLabel(item.label);
                                        const showBox = Boolean(selectDialog()?.params.multi) || parsed.checked !== null;
                                        const checked = selectDialog()?.params.multi
                                          ? checkedIndices().includes(idx)
                                          : parsed.checked === true;
                                        return (
                                          <>
                                            <Show when={showBox}>
                                              <span
                                                class={`dialog-checkbox ${checked ? "is-checked" : ""}`}
                                                aria-hidden="true"
                                              >
                                                <Show when={checked}>
                                                  <Check size={12} strokeWidth={2.5} />
                                                </Show>
                                              </span>
                                            </Show>
                                            <span><BidiLabel text={parsed.label} /></span>
                                          </>
                                        );
                                      })()}
                                    </div>
                                    <Show when={item.detail}>
                                      <div class="session-item-meta"><BidiText text={item.detail!} /></div>
                                    </Show>
                                    <Show when={item.lines && item.lines.length > 0}>
                                      <div class="text-[12px] text-dim-foreground">
                                        <For each={item.lines}>
                                          {(line) => <NodeView node={line as WireNode} />}
                                        </For>
                                      </div>
                                    </Show>
                                  </button>
                                </Show>
                              )}
                            </For>
                          </Show>
                        </div>
                        <Show when={previewNode() !== undefined && previewNode() !== null}>
                          <div class="select-preview-pane" data-component="select-preview">
                            <NodeView node={previewNode()} />
                          </div>
                        </Show>
                      </div>
                    </AppDialogBody>
                    <AppDialogFooter>
                      <Show when={selectDialog()?.params.multi}>
                        <span class="text-[12px] text-dim-foreground mr-auto">
                          {t("dialog.multiHint")}
                        </span>
                      </Show>
                      <Button onClick={cancel}>{t("dialog.cancel")}</Button>
                      <For each={selectDialog()?.params.keys ?? []}>
                        {(k) => (
                          <Button
                            disabled={activeSelectIdx() < 0}
                            onClick={() => resolveSelect(activeSelectIdx(), k.key)}
                          >
                            <span>{k.label || k.key}</span>
                            <Show when={k.label && k.label !== k.key}>
                              <span class="rich-chip ml-1.5 text-[11px]" aria-hidden="true">
                                {k.key}
                              </span>
                            </Show>
                          </Button>
                        )}
                      </For>
                      <Show when={selectDialog()?.params.multi || selectHasKeys()}>
                        <Button
                          variant="primary"
                          disabled={!selectDialog()?.params.multi && activeSelectIdx() < 0}
                          onClick={() => {
                            const s = selectDialog();
                            if (!s) return;
                            if (s.params.multi) {
                              confirmMultiSelect();
                            } else {
                              resolveSelect(activeSelectIdx());
                            }
                          }}
                        >
                          {selectDialog()?.params.accept_label ||
                            (selectDialog()?.params.multi ? t("dialog.confirm") : t("dialog.select"))}
                        </Button>
                      </Show>
                    </AppDialogFooter>
                  </>
                );
              })()}
            </Match>

            <Match when={props.dialog?.kind === "questions"}>
              <>
                <AppDialogHeader>
                  <AppDialogTitle><BidiLabel text={questionsDialog()?.params.title || t("dialog.questionsTitle")} /></AppDialogTitle>
                </AppDialogHeader>
                <AppDialogBody>
                  <For each={questionsDialog()?.params.questions}>
                    {(q, idx) => {
                      const key = questionKey(q, idx());
                      const qTitleId = `question-label-${idx()}`;
                      const isMulti = Boolean(q.multi_select);
                      const allowCustom = q.allow_custom !== false;
                      const allowSkip = q.allow_skip !== false;
                      const draft = () =>
                        questionAnswers()[key] ?? { selected: [], custom: "", skipped: false };
                      const toggleMulti = (label: string) => {
                        const cur = draft().selected;
                        const next = cur.includes(label)
                          ? cur.filter((x) => x !== label)
                          : [...cur, label];
                        setQuestionAnswers((prev) => ({
                          ...prev,
                          [key]: { ...draft(), selected: next, skipped: false },
                        }));
                      };
                      return (
                        <div class="question-block" data-question-id={key} role="group" aria-labelledby={qTitleId}>
                          <div class="question-block-header flex flex-wrap items-start justify-between gap-2">
                            <strong id={qTitleId} class="text-[14px] min-w-0 flex-1 break-words">
                              <BidiText text={q.question} />
                            </strong>
                            <div class="question-block-meta flex flex-wrap items-center gap-2 max-w-full min-w-0">
                              <Show when={q.header}>
                                <span
                                  data-component="question-header"
                                  class="text-[13px] text-muted-foreground font-medium break-words min-w-0"
                                >
                                  <BidiLabel text={q.header!} />
                                </span>
                              </Show>
                              <Show when={allowSkip}>
                                <Button
                                  size="sm"
                                  variant={draft().skipped ? "primary" : "ghost"}
                                  data-action="skip-question"
                                  aria-pressed={draft().skipped}
                                  onClick={() =>
                                    setQuestionAnswers((prev) => {
                                      const nextSkipped = !draft().skipped;
                                      return {
                                        ...prev,
                                        [key]: nextSkipped
                                          ? { selected: [], custom: "", skipped: true }
                                          : { ...draft(), skipped: false },
                                      };
                                    })
                                  }
                                >
                                  {draft().skipped ? t("dialog.skipped") : t("dialog.skip")}
                                </Button>
                              </Show>
                            </div>
                          </div>
                          <Show when={q.preview !== undefined && q.preview !== null}>
                            <div class="select-preview-pane" data-component="question-preview">
                              <NodeView node={q.preview as WireNode} />
                            </div>
                          </Show>
                          <Show when={q.options && q.options.length > 0}>
                            <div class="flex flex-col gap-1.5">
                              <For each={q.options}>
                                {(opt, optIdx) => {
                                  const active = () =>
                                    !draft().skipped && draft().selected.includes(opt.label);
                                  return (
                                    <button
                                      ref={(el) => {
                                        if (idx() === 0 && optIdx() === 0) {
                                          primaryFieldRef = el;
                                        }
                                      }}
                                      type="button"
                                      aria-pressed={active()}
                                      class={`session-item ${active() ? "active" : ""}`}
                                      onClick={() => {
                                        setQuestionsError(null);
                                        if (isMulti) {
                                          toggleMulti(opt.label);
                                        } else {
                                          setQuestionAnswers((prev) => ({
                                            ...prev,
                                            [key]: {
                                              selected: [opt.label],
                                              custom: "",
                                              skipped: false,
                                            },
                                          }));
                                        }
                                      }}
                                    >
                                      <div class="session-item-title">
                                        {(() => {
                                          const parsed = parseCheckboxLabel(opt.label);
                                          const showBox = isMulti || parsed.checked !== null;
                                          const checked = isMulti ? active() : parsed.checked === true;
                                          return (
                                            <>
                                              <Show when={showBox}>
                                                <span
                                                  class={`dialog-checkbox ${checked ? "is-checked" : ""}`}
                                                  aria-hidden="true"
                                                >
                                                  <Show when={checked}>
                                                    <Check size={12} strokeWidth={2.5} />
                                                  </Show>
                                                </span>
                                              </Show>
                                              <span><BidiLabel text={parsed.label} /></span>
                                            </>
                                          );
                                        })()}
                                        <Show when={opt.recommended}>
                                          <span class="rich-chip ml-1.5">{t("dialog.recommended")}</span>
                                        </Show>
                                      </div>
                                      <Show when={opt.description}>
                                        <div class="session-item-meta"><BidiText text={opt.description!} /></div>
                                      </Show>
                                    </button>
                                  );
                                }}
                              </For>
                            </div>
                          </Show>
                          <Show when={allowCustom || !q.options?.length}>
                            <input
                              ref={(el) => {
                                if (idx() === 0 && !q.options?.length) {
                                  primaryFieldRef = el;
                                }
                              }}
                              type="text"
                              class="sidebar-search"
                              aria-label={stripBidiControls(
                                q.options?.length
                                  ? t("dialog.customAnswerSuffix", { question: q.question })
                                  : q.question,
                              )}
                              placeholder={
                                q.options?.length
                                  ? t("dialog.customAnswerPlaceholder")
                                  : t("dialog.typeAnswerPlaceholder")
                              }
                              value={draft().custom}
                              onInput={(e) => {
                                setQuestionsError(null);
                                const val = e.currentTarget.value;
                                setQuestionAnswers((prev) => ({
                                  ...prev,
                                  [key]: {
                                    selected: isMulti || !val ? draft().selected : [],
                                    custom: val,
                                    skipped: false,
                                  },
                                }));
                              }}
                            />
                          </Show>
                        </div>
                      );
                    }}
                  </For>
                  <Show when={questionsError()}>
                    {(err) => (
                      <div class="notice-card error mt-2" data-component="questions-error" role="alert">
                        {err()}
                      </div>
                    )}
                  </Show>
                </AppDialogBody>
                <AppDialogFooter>
                  <Button onClick={cancel}>{t("dialog.cancel")}</Button>
                  <Button variant="primary" onClick={submitQuestions}>
                    {t("dialog.submit")}
                  </Button>
                </AppDialogFooter>
              </>
            </Match>

            <Match when={props.dialog?.kind === "elicitation"}>
              <>
                <AppDialogHeader>
                  <AppDialogTitle>
                    {t("dialog.mcpRequestTitle")} <BidiLabel text={elicitationDialog()?.params.server ?? ""} />
                  </AppDialogTitle>
                </AppDialogHeader>
                <AppDialogBody>
                  <Show when={elicitationDialog()?.params.message}>
                    <div><BidiText text={elicitationDialog()!.params.message!} /></div>
                  </Show>
                  <Show when={elicitationDialog()?.params.url}>
                    {(rawUrl) => (
                      <Show
                        when={parseSafeHttpUrl(rawUrl())}
                        fallback={
                          <div class="notice-card error" data-component="unsafe-url-warning">
                            <strong>{t("dialog.blockedUnsafeUrl")}</strong> <code><BidiLabel text={rawUrl()} /></code>
                          </div>
                        }
                      >
                        {(safeUrl) => (
                          <a href={safeUrl()} target="_blank" rel="noopener noreferrer">
                            <BidiLabel text={safeUrl()} />
                          </a>
                        )}
                      </Show>
                    )}
                  </Show>
                  <Show when={elicitProperties().length > 0}>
                    <div class="flex flex-col gap-3" data-component="elicitation-form">
                      <For each={elicitProperties()}>
                        {([key, prop]) => {
                          const fieldId = `elicit-${key}`;
                          const title = String(prop.title ?? key);
                          const isRequired = elicitRequiredSet().has(key);
                          const enumVals = Array.isArray(prop.enum) ? prop.enum : null;
                          const arrChoices = getArrayItemChoices(prop);
                          const isJsonField =
                            (prop.type === "array" && arrChoices.length === 0) ||
                            prop.type === "object";
                          const inputType =
                            prop.type === "number" || prop.type === "integer"
                              ? "number"
                              : prop.format === "password"
                                ? "password"
                                : prop.format === "email"
                                  ? "email"
                                  : prop.format === "uri"
                                    ? "url"
                                    : "text";
                          return (
                            <div class="flex flex-col gap-1">
                              <Show
                                when={prop.type === "boolean" && !enumVals}
                                fallback={
                                  <>
                                    <Show
                                      when={arrChoices.length > 0}
                                      fallback={
                                        <label for={fieldId} class="text-[13px] font-medium">
                                          {title}
                                          {isRequired ? " *" : ""}
                                        </label>
                                      }
                                    >
                                      <span id={`${fieldId}-label`} class="text-[13px] font-medium">
                                        {title}
                                        {isRequired ? " *" : ""}
                                      </span>
                                    </Show>
                                    <Show when={typeof prop.description === "string"}>
                                      <div class="text-[12px] text-dim-foreground">
                                        {prop.description as string}
                                      </div>
                                    </Show>
                                      <Show
                                        when={enumVals}
                                        fallback={
                                          <Show
                                            when={arrChoices.length > 0}
                                            fallback={
                                              <Show
                                                when={isJsonField}
                                                fallback={
                                                  <input
                                                    id={fieldId}
                                                    name={key}
                                                    type={inputType}
                                                    step={
                                                      prop.type === "integer"
                                                        ? "1"
                                                        : prop.type === "number"
                                                          ? "any"
                                                          : undefined
                                                    }
                                                    class="sidebar-search"
                                                    readOnly={"const" in prop}
                                                    value={String(elicitValues()[key] ?? "")}
                                                    onInput={(e) => {
                                                      const v = e.currentTarget.value;
                                                      setElicitValues((prev) => ({ ...prev, [key]: v }));
                                                    }}
                                                  />
                                                }
                                              >
                                                <textarea
                                                  id={fieldId}
                                                  name={key}
                                                  rows={3}
                                                  class="sidebar-search font-mono"
                                                  readOnly={"const" in prop}
                                                  placeholder={
                                                    prop.type === "array"
                                                      ? '["item"]'
                                                      : '{"key": "value"}'
                                                  }
                                                  value={String(elicitValues()[key] ?? "")}
                                                  onInput={(e) => {
                                                    const v = e.currentTarget.value;
                                                    setElicitValues((prev) => ({ ...prev, [key]: v }));
                                                  }}
                                                />
                                              </Show>
                                            }
                                          >
                                            <div
                                              id={fieldId}
                                              role="group"
                                              aria-labelledby={`${fieldId}-label`}
                                              class="flex flex-col gap-1.5"
                                            >
                                              <For each={arrChoices}>
                                                {(choice) => {
                                                  const selectedArr = () =>
                                                    Array.isArray(elicitValues()[key])
                                                      ? (elicitValues()[key] as unknown[])
                                                      : [];
                                                  const checked = () =>
                                                    selectedArr().some((v) =>
                                                      deepEqual(v, choice.value),
                                                    );
                                                  return (
                                                    <label class="flex items-center gap-2 text-[13px] cursor-pointer">
                                                      <input
                                                        type="checkbox"
                                                        checked={checked()}
                                                        onChange={(e) => {
                                                          const on = e.currentTarget.checked;
                                                          const cur = selectedArr();
                                                          const next = on
                                                            ? cur.some((v) =>
                                                                deepEqual(v, choice.value),
                                                              )
                                                              ? cur
                                                              : [...cur, choice.value]
                                                            : cur.filter(
                                                                (v) => !deepEqual(v, choice.value),
                                                              );
                                                          setElicitTouched((prev) => {
                                                            const nextSet = new Set(prev);
                                                            nextSet.add(key);
                                                            return nextSet;
                                                          });
                                                          setElicitValues((prev) => ({
                                                            ...prev,
                                                            [key]: next,
                                                          }));
                                                        }}
                                                      />
                                                      <span>{choice.label}</span>
                                                    </label>
                                                  );
                                                }}
                                              </For>
                                            </div>
                                          </Show>
                                        }
                                      >
                                      {(opts) => {
                                        const selectedIdxStr = () => {
                                          const cur = elicitValues()[key];
                                          const found = opts().findIndex((o) => Object.is(o, cur));
                                          return String(found >= 0 ? found : 0);
                                        };
                                        return (
                                          <select
                                            id={fieldId}
                                            name={key}
                                            class="sidebar-search"
                                            value={selectedIdxStr()}
                                            onChange={(e) => {
                                              const chosen = opts()[Number(e.currentTarget.value)];
                                              setElicitValues((prev) => ({
                                                ...prev,
                                                [key]: chosen,
                                              }));
                                            }}
                                          >
                                            <For each={opts()}>
                                              {(opt, i) => (
                                                <option value={String(i())}>{String(opt)}</option>
                                              )}
                                            </For>
                                          </select>
                                        );
                                      }}
                                    </Show>
                                  </>
                                }
                              >
                                <label
                                  for={fieldId}
                                  class="flex items-center gap-2 text-[13px] font-medium cursor-pointer"
                                >
                                  <input
                                    id={fieldId}
                                    name={key}
                                    type="checkbox"
                                    checked={Boolean(elicitValues()[key])}
                                    onChange={(e) => {
                                      const checked = e.currentTarget.checked;
                                      setElicitValues((prev) => ({ ...prev, [key]: checked }));
                                    }}
                                  />
                                  <span>
                                    {title}
                                    {isRequired ? " *" : ""}
                                  </span>
                                </label>
                                <Show when={typeof prop.description === "string"}>
                                  <div class="text-[12px] text-dim-foreground">
                                    {prop.description as string}
                                  </div>
                                </Show>
                              </Show>
                            </div>
                          );
                        }}
                      </For>
                    </div>
                  </Show>
                  <Show when={elicitError()}>
                    <div class="text-[12.5px] text-destructive" role="alert">
                      {elicitError()}
                    </div>
                  </Show>
                </AppDialogBody>
                <AppDialogFooter>
                  <Button onClick={() => elicitationDialog()?.resolve({ action: "decline" })}>
                    {t("dialog.decline")}
                  </Button>
                  <Button
                    variant="primary"
                    disabled={isUnsafeElicitationUrl()}
                    onClick={submitElicitation}
                  >
                    {t("dialog.accept")}
                  </Button>
                </AppDialogFooter>
              </>
            </Match>
          </Switch>
          </>
        )}
      </Show>
    </AppDialog>
  );
}
