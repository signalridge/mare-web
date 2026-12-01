import { NodeView, type WireNode } from "@mare-web/node-renderer";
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
import type { UiQuestionAnswer, UiQuestionItem, UiSelectItem, UiSelectParams } from "../rpc/types";
import { isComposingKeyEvent } from "../lib/utils";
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
  onFetchSelectPreview?: (
    selectId: string,
    index: number,
    tab?: number,
  ) => Promise<WireNode | undefined>;
}

interface QuestionDraft {
  selected: string[];
  custom: string;
  skipped: boolean;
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

function questionKey(q: UiQuestionItem, idx: number): string {
  return q.question_id || q.id || String(idx);
}

function resolveSelectItemId(item: UiSelectItem | undefined): string | undefined {
  if (!item) return undefined;
  if (typeof item.item_id === "string" && item.item_id.length > 0) return item.item_id;
  if (typeof item.id === "string" && item.id.length > 0) return item.id;
  if (typeof item.value === "string" && item.value.length > 0) return item.value;
  return undefined;
}

function isSelectableSelectItem(item: UiSelectItem | undefined): boolean {
  return Boolean(item && !item.disabled && item.header !== true);
}

function resolveSelectWireId(item: UiSelectItem | undefined): string | undefined {
  if (!item) return undefined;
  if (typeof item.item_id === "string" && item.item_id.length > 0) return item.item_id;
  if (typeof item.id === "string" && item.id.length > 0) return item.id;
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
      item.label === prevItem.label &&
      deepEqual(item.value, prevItem.value),
  );
  return idx >= 0 && isSelectableSelectItem(nextItems[idx]) ? idx : -1;
}

function pickInitialSelectIndex(items: UiSelectItem[], rawIdx: number): number {
  if (rawIdx >= 0 && rawIdx < items.length && isSelectableSelectItem(items[rawIdx])) {
    return rawIdx;
  }
  return items.findIndex((item) => isSelectableSelectItem(item));
}

export function InteractionDialog(props: InteractionDialogProps) {
  const [textValue, setTextValue] = createSignal("");
  const [filterText, setFilterText] = createSignal("");
  const [selectedIdx, setSelectedIdx] = createSignal(0);
  const [activeTab, setActiveTab] = createSignal(0);
  const [asyncPreview, setAsyncPreview] = createSignal<WireNode | undefined>(undefined);
  const [checkedIndices, setCheckedIndices] = createSignal<number[]>([]);
  const [questionAnswers, setQuestionAnswers] = createSignal<Record<string, QuestionDraft>>({});
  const [elicitValues, setElicitValues] = createSignal<Record<string, unknown>>({});
  const [elicitError, setElicitError] = createSignal<string | null>(null);
  let lastDialogKey: string | null = null;
  let prevSelectParams: UiSelectParams | null = null;

  createEffect(() => {
    const d = props.dialog;
    if (!d) {
      lastDialogKey = null;
      prevSelectParams = null;
      setElicitError(null);
      return;
    }
    const dialogKeyStr = `${d.kind}:${String(d.rpcId)}`;
    const isSameDialog = dialogKeyStr === lastDialogKey;
    lastDialogKey = dialogKeyStr;

    if (d.kind === "select") {
      const tabs = d.params.tabs ?? [];
      if (isSameDialog) {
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
        setSelectedIdx(
          prevIdx >= 0
            ? findRemappedSelectIndex(prevItems[prevIdx], nextItems, allowLabelFallback)
            : -1,
        );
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
        return;
      }
      const selectedTabIdx = tabs.findIndex((t) => t.selected === true);
      const initTab =
        selectedTabIdx >= 0
          ? selectedTabIdx
          : typeof d.params.tab === "number" && d.params.tab >= 0 && d.params.tab < tabs.length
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
        if (q.multi_select ?? q.multiple) {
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
        if ("const" in prop) {
          init[key] =
            prop.type === "array" || prop.type === "object"
              ? JSON.stringify(prop.const, null, 2)
              : prop.const;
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

  const inlinePreview = createMemo<WireNode | undefined>(() => {
    const d = props.dialog;
    if (!d || d.kind !== "select") return undefined;
    const inline = selectItems()[selectedIdx()]?.preview;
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
    const idx = selectedIdx();
    if (idx < 0) {
      setAsyncPreview(undefined);
      return;
    }
    const sid = d.params.select_id;
    const tab = d.params.tabs && d.params.tabs.length > 0 ? activeTab() : undefined;
    setAsyncPreview(undefined);
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });
    void fetcher(sid, idx, tab).then(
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

  const moveSelection = (delta: number) => {
    const visible = filteredSelectItems().filter(
      ({ item }) => !item.disabled && item.header !== true,
    );
    if (visible.length === 0) return;
    const curPos = visible.findIndex((v) => v.idx === selectedIdx());
    const nextPos = curPos === -1 ? 0 : (curPos + delta + visible.length) % visible.length;
    setSelectedIdx(visible[nextPos]!.idx);
  };

  const confirmSingleSelect = (idx: number) => {
    const s = selectDialog();
    if (!s) return;
    const item = selectItems()[idx];
    if (!isSelectableSelectItem(item)) return;
    const itemId = resolveSelectItemId(item);
    s.resolve({
      index: idx,
      ...(itemId !== undefined ? { item_id: itemId } : {}),
      ...(item?.value !== undefined ? { value: item.value } : {}),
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
      const draft = questionAnswers()[key] ?? { selected: [], custom: "", skipped: false };
      if (draft.skipped) {
        answers[key] = { selected: [], skipped: true };
      } else {
        const custom = draft.custom.trim();
        answers[key] = {
          selected: draft.selected,
          ...(custom ? { custom } : {}),
        };
      }
    }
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

  const submitElicitation = () => {
    const el = elicitationDialog();
    if (!el) return;
    const content: Record<string, unknown> = {};
    const propsList = elicitProperties();
    const req = elicitRequiredSet();
    const vals = elicitValues();
    for (const [key, prop] of propsList) {
      const raw = vals[key];
      const label = String(prop.title ?? key);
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
            setElicitError(`"${label}" must be a valid ${prop.type}.`);
            return;
          }
          if (typeof prop.minimum === "number" && num < prop.minimum) {
            setElicitError(`"${label}" must be >= ${prop.minimum}.`);
            return;
          }
          if (typeof prop.exclusiveMinimum === "number" && num <= prop.exclusiveMinimum) {
            setElicitError(`"${label}" must be > ${prop.exclusiveMinimum}.`);
            return;
          }
          if (typeof prop.maximum === "number" && num > prop.maximum) {
            setElicitError(`"${label}" must be <= ${prop.maximum}.`);
            return;
          }
          if (typeof prop.exclusiveMaximum === "number" && num >= prop.exclusiveMaximum) {
            setElicitError(`"${label}" must be < ${prop.exclusiveMaximum}.`);
            return;
          }
          content[key] = num;
        }
      } else if (prop.type === "array" || prop.type === "object") {
        const rawStr = typeof raw === "string" ? raw.trim() : "";
        if (rawStr !== "") {
          let parsed: unknown;
          try {
            parsed = JSON.parse(rawStr);
          } catch {
            setElicitError(`"${label}" must be valid JSON.`);
            return;
          }
          if (prop.type === "array" && !Array.isArray(parsed)) {
            setElicitError(`"${label}" must be a JSON array.`);
            return;
          }
          if (
            prop.type === "object" &&
            (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
          ) {
            setElicitError(`"${label}" must be a JSON object.`);
            return;
          }
          content[key] = parsed;
        }
      } else if (typeof raw === "string") {
        if (raw.trim() !== "") {
          if (typeof prop.minLength === "number" && raw.length < prop.minLength) {
            setElicitError(`"${label}" must be at least ${prop.minLength} characters.`);
            return;
          }
          if (typeof prop.maxLength === "number" && raw.length > prop.maxLength) {
            setElicitError(`"${label}" must be at most ${prop.maxLength} characters.`);
            return;
          }
          if (typeof prop.pattern === "string") {
            try {
              const re = new RegExp(prop.pattern);
              if (!re.test(raw)) {
                setElicitError(`"${label}" does not match required pattern.`);
                return;
              }
            } catch {
              // Ignore invalid regex from untrusted schema
            }
          }
          content[key] = raw;
        }
      } else if (raw !== undefined && raw !== null) {
        content[key] = raw;
      }

      if ("const" in prop && content[key] !== undefined && !deepEqual(content[key], prop.const)) {
        setElicitError(`"${label}" must equal ${JSON.stringify(prop.const)}.`);
        return;
      }
      if (
        req.has(key) &&
        (content[key] === undefined ||
          (typeof content[key] === "string" && (content[key] as string).trim() === ""))
      ) {
        setElicitError(`"${label}" is required.`);
        return;
      }
    }
    setElicitError(null);
    el.resolve({ action: "accept", content });
  };

  return (
    <AppDialog open={Boolean(props.dialog)} onOpenChange={(open) => !open && cancel()}>
      <Show when={dialogKey()} keyed>
        {(_key) => (
          <Switch>
            <Match when={props.dialog?.kind === "confirm"}>
              <>
                <AppDialogHeader>
                  <AppDialogTitle>Confirmation</AppDialogTitle>
                </AppDialogHeader>
                <AppDialogBody>{confirmDialog()?.params.prompt}</AppDialogBody>
                <AppDialogFooter>
                  <Button onClick={() => confirmDialog()?.resolve({ confirmed: false })}>No</Button>
                  <Button
                    variant="primary"
                    onClick={() => confirmDialog()?.resolve({ confirmed: true })}
                  >
                    Yes
                  </Button>
                </AppDialogFooter>
              </>
            </Match>

            <Match when={props.dialog?.kind === "input" || props.dialog?.kind === "editor"}>
              <>
                <AppDialogHeader>
                  <AppDialogTitle>
                    {textDialog()?.params.title ||
                      (textDialog()?.kind === "editor" ? "Edit text" : "Input")}
                  </AppDialogTitle>
                </AppDialogHeader>
                <AppDialogBody>
                  <Show
                    when={textDialog()?.kind === "editor"}
                    fallback={
                      <input
                        type={(() => {
                          const p = textDialog();
                          return p?.kind === "input" && p.params.secret ? "password" : "text";
                        })()}
                        class="sidebar-search"
                        style={{ padding: "8px 10px", "font-size": "13.5px" }}
                        placeholder={(() => {
                          const p = textDialog();
                          return p?.kind === "input" ? p.params.placeholder ?? "" : "";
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
                      class="sidebar-search"
                      rows={10}
                      style={{ "font-family": "var(--font-mono)", resize: "vertical" }}
                      value={textValue()}
                      onInput={(e) => setTextValue(e.currentTarget.value)}
                    />
                  </Show>
                </AppDialogBody>
                <AppDialogFooter>
                  <Button onClick={cancel}>Cancel</Button>
                  <Button
                    variant="primary"
                    onClick={() => textDialog()?.resolve({ text: textValue() })}
                  >
                    Submit
                  </Button>
                </AppDialogFooter>
              </>
            </Match>

            <Match when={props.dialog?.kind === "select"}>
              <>
                <AppDialogHeader>
                  <AppDialogTitle>{selectDialog()?.params.title || "Select"}</AppDialogTitle>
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
                  onKeyDown={(e) => {
                    if (isComposingKeyEvent(e)) return;
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      moveSelection(1);
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault();
                      moveSelection(-1);
                    } else if (
                      e.key === "Enter" &&
                      !selectDialog()?.params.multi &&
                      !(e.target instanceof Element && e.target.closest('[role="tab"]'))
                    ) {
                      e.preventDefault();
                      confirmSingleSelect(selectedIdx());
                    }
                  }}
                >
                  <Show when={(selectDialog()?.params.body?.length ?? 0) > 0}>
                    <div class="select-body" data-component="select-body">
                      <For each={selectDialog()?.params.body}>
                        {(line) => <NodeView node={line as WireNode} />}
                      </For>
                    </div>
                  </Show>
                  <Show when={(selectDialog()?.params.tabs?.length ?? 0) > 0}>
                    <div class="select-tabs" role="tablist">
                      <For each={selectDialog()?.params.tabs}>
                        {(t, idx) => (
                          <Button
                            size="sm"
                            role="tab"
                            aria-selected={activeTab() === idx()}
                            variant={activeTab() === idx() ? "primary" : "default"}
                            onClick={() => {
                              setActiveTab(idx());
                              const s = selectDialog();
                              const nextItems =
                                s?.params.items && s.params.items.length > 0
                                  ? s.params.items
                                  : (t.items ?? []);
                              const rawSel = typeof t.selected === "number" ? t.selected : 0;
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
                      type="text"
                      class="sidebar-search"
                      aria-label="Filter options"
                      placeholder="Filter options…"
                      value={filterText()}
                      onInput={(e) => setFilterText(e.currentTarget.value)}
                    />
                  </Show>
                  <div class={previewNode() !== undefined && previewNode() !== null ? "select-split" : ""}>
                    <div style={{ display: "flex", "flex-direction": "column", gap: "4px" }}>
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
                              type="button"
                              disabled={Boolean(item.disabled)}
                              class={`session-item ${selectedIdx() === idx ? "active" : ""}`}
                              onMouseEnter={() => {
                                if (isSelectableSelectItem(item)) setSelectedIdx(idx);
                              }}
                              onFocus={() => {
                                if (isSelectableSelectItem(item)) setSelectedIdx(idx);
                              }}
                              onClick={() => {
                                if (!isSelectableSelectItem(item)) return;
                                setSelectedIdx(idx);
                                if (selectDialog()?.params.multi) {
                                  setCheckedIndices((prev) =>
                                    prev.includes(idx)
                                      ? prev.filter((x) => x !== idx)
                                      : [...prev, idx],
                                  );
                                } else {
                                  confirmSingleSelect(idx);
                                }
                              }}
                            >
                              <div class="session-item-title">
                                <Show when={selectDialog()?.params.multi}>
                                  <span style={{ "margin-right": "6px" }}>
                                    {checkedIndices().includes(idx) ? "[x]" : "[ ]"}
                                  </span>
                                </Show>
                                {item.label}
                              </div>
                              <Show when={item.detail}>
                                <div class="session-item-meta">{item.detail}</div>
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
                    </div>
                    <Show when={previewNode() !== undefined && previewNode() !== null}>
                      <div class="select-preview-pane" data-component="select-preview">
                        <NodeView node={previewNode()} />
                      </div>
                    </Show>
                  </div>
                </AppDialogBody>
                <AppDialogFooter>
                  <Button onClick={cancel}>Cancel</Button>
                  <Show when={selectDialog()?.params.multi}>
                    <Button
                      variant="primary"
                      onClick={() => {
                        const s = selectDialog();
                        if (!s) return;
                        const items = selectItems();
                        const validChecked = checkedIndices().filter((idx) =>
                          isSelectableSelectItem(items[idx]),
                        );
                        s.resolve({
                          index: validChecked[0] ?? null,
                          selected_indices: validChecked,
                          filter: filterText(),
                          ...(s.params.tabs?.length ? { tab: activeTab() } : {}),
                        });
                      }}
                    >
                      {selectDialog()?.params.accept_label || "Confirm"}
                    </Button>
                  </Show>
                </AppDialogFooter>
              </>
            </Match>

            <Match when={props.dialog?.kind === "questions"}>
              <>
                <AppDialogHeader>
                  <AppDialogTitle>{questionsDialog()?.params.title || "Questions"}</AppDialogTitle>
                </AppDialogHeader>
                <AppDialogBody>
                  <For each={questionsDialog()?.params.questions}>
                    {(q, idx) => {
                      const key = questionKey(q, idx());
                      const isMulti = Boolean(q.multi_select ?? q.multiple);
                      const allowCustom = (q.allow_custom ?? q.allow_other) !== false;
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
                        <div class="question-block" data-question-id={key}>
                          <div class="flex items-center justify-between gap-2">
                            <strong class="text-[14px]">{q.question}</strong>
                            <div class="flex items-center gap-2 shrink-0">
                              <Show when={q.header}>
                                <span class="text-[13px] text-muted-foreground font-medium">{q.header}</span>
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
                                  {draft().skipped ? "Skipped" : "Skip"}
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
                                {(opt) => {
                                  const active = () =>
                                    !draft().skipped && draft().selected.includes(opt.label);
                                  return (
                                    <button
                                      type="button"
                                      class={`session-item ${active() ? "active" : ""}`}
                                      onClick={() => {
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
                                        <Show when={isMulti}>
                                          <span class="mr-1.5 font-mono">
                                            {active() ? "[x]" : "[ ]"}
                                          </span>
                                        </Show>
                                        {opt.label}
                                        <Show when={opt.recommended}>
                                          <span class="rich-chip ml-1.5">Recommended</span>
                                        </Show>
                                      </div>
                                      <Show when={opt.description}>
                                        <div class="session-item-meta">{opt.description}</div>
                                      </Show>
                                    </button>
                                  );
                                }}
                              </For>
                            </div>
                          </Show>
                          <Show when={allowCustom || !q.options?.length}>
                            <input
                              type={q.secret ? "password" : "text"}
                              class="sidebar-search"
                              placeholder={
                                q.options?.length ? "Or enter custom answer…" : "Type your answer…"
                              }
                              value={draft().custom}
                              onInput={(e) => {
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
                </AppDialogBody>
                <AppDialogFooter>
                  <Button onClick={cancel}>Cancel</Button>
                  <Button variant="primary" onClick={submitQuestions}>
                    Submit
                  </Button>
                </AppDialogFooter>
              </>
            </Match>

            <Match when={props.dialog?.kind === "elicitation"}>
              <>
                <AppDialogHeader>
                  <AppDialogTitle>MCP Request · {elicitationDialog()?.params.server}</AppDialogTitle>
                </AppDialogHeader>
                <AppDialogBody>
                  <Show when={elicitationDialog()?.params.message}>
                    <div>{elicitationDialog()?.params.message}</div>
                  </Show>
                  <Show when={elicitationDialog()?.params.url}>
                    {(rawUrl) => (
                      <Show
                        when={parseSafeHttpUrl(rawUrl())}
                        fallback={
                          <div class="notice-card error" data-component="unsafe-url-warning">
                            <strong>Blocked unsafe URL:</strong> <code>{rawUrl()}</code>
                          </div>
                        }
                      >
                        {(safeUrl) => (
                          <a href={safeUrl()} target="_blank" rel="noopener noreferrer">
                            {safeUrl()}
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
                          const isJsonField = prop.type === "array" || prop.type === "object";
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
                                    <label for={fieldId} class="text-[13px] font-medium">
                                      {title}
                                      {isRequired ? " *" : ""}
                                    </label>
                                    <Show when={typeof prop.description === "string"}>
                                      <div class="text-[12px] text-dim-foreground">
                                        {prop.description as string}
                                      </div>
                                    </Show>
                                    <Show
                                      when={enumVals}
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
                    Decline
                  </Button>
                  <Button variant="primary" onClick={submitElicitation}>
                    Accept
                  </Button>
                </AppDialogFooter>
              </>
            </Match>
          </Switch>
        )}
      </Show>
    </AppDialog>
  );
}
