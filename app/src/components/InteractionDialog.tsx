import { NodeView, type WireNode } from "@mare-web/node-renderer";
import { createEffect, createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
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

export function InteractionDialog(props: InteractionDialogProps) {
  const [textValue, setTextValue] = createSignal("");
  const [filterText, setFilterText] = createSignal("");
  const [selectedIdx, setSelectedIdx] = createSignal(0);
  const [activeTab, setActiveTab] = createSignal(0);
  const [previewNode, setPreviewNode] = createSignal<WireNode | undefined>(undefined);
  const [checkedIndices, setCheckedIndices] = createSignal<number[]>([]);
  const [questionAnswers, setQuestionAnswers] = createSignal<Record<string, string>>({});

  createEffect(() => {
    const d = props.dialog;
    if (!d) {
      setPreviewNode(undefined);
      return;
    }
    if (d.kind === "input") {
      setTextValue(d.params.default ?? "");
    } else if (d.kind === "editor") {
      setTextValue(d.params.prefill ?? "");
    } else if (d.kind === "select") {
      setFilterText(d.params.filter ?? "");
      setSelectedIdx(d.params.selected ?? 0);
      setActiveTab(d.params.tab ?? 0);
      setPreviewNode(undefined);
      setCheckedIndices(
        d.params.items
          .map((item, idx) => (item.checked ? idx : -1))
          .filter((i) => i >= 0),
      );
    } else if (d.kind === "questions") {
      const init: Record<string, string> = {};
      for (const [k, q] of d.params.questions.entries()) {
        const key = q.id ?? String(k);
        if (q.multi_select || q.multiple) {
          init[key] = "";
        } else {
          init[key] = q.options?.[0]?.label ?? "";
        }
      }
      setQuestionAnswers(init);
    }
  });

  const filteredSelectItems = createMemo(() => {
    const d = props.dialog;
    if (!d || d.kind !== "select") return [];
    const q = filterText().trim().toLowerCase();
    return d.params.items
      .map((item, idx) => ({ item, idx }))
      .filter(({ item }) => {
        if (!q) return true;
        return (
          item.label.toLowerCase().includes(q) ||
          (item.detail ?? "").toLowerCase().includes(q)
        );
      });
  });

  createEffect(() => {
    const d = props.dialog;
    if (!d || d.kind !== "select") {
      setPreviewNode(undefined);
      return;
    }
    const idx = selectedIdx();
    const inlinePreview = d.params.items?.[idx]?.preview;
    if (inlinePreview !== undefined && inlinePreview !== null) {
      setPreviewNode(inlinePreview as WireNode);
      return;
    }
    const fetcher = props.onFetchSelectPreview;
    if (!d.params.select_id || !fetcher) {
      setPreviewNode(undefined);
      return;
    }
    const sid = d.params.select_id;
    const tab = d.params.tabs && d.params.tabs.length > 0 ? activeTab() : undefined;
    let cancelled = false;
    void fetcher(sid, idx, tab).then((node) => {
      if (!cancelled) setPreviewNode(node);
    });
    return () => {
      cancelled = true;
    };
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
        d.resolve({ index: null });
        break;
      case "questions":
        d.resolve({ answers: null });
        break;
      case "elicitation":
        d.resolve({ action: "cancel" });
        break;
    }
  };

  return (
    <AppDialog open={Boolean(props.dialog)} onOpenChange={(open) => !open && cancel()}>
      <Show when={props.dialog}>
        {(d) => (
          <Switch>
            <Match when={d().kind === "confirm"}>
              {(() => {
                const c = d() as Extract<PendingDialog, { kind: "confirm" }>;
                return (
                  <>
                    <AppDialogHeader>
                      <AppDialogTitle>Confirmation</AppDialogTitle>
                    </AppDialogHeader>
                    <AppDialogBody>{c.params.prompt}</AppDialogBody>
                    <AppDialogFooter>
                      <Button onClick={() => c.resolve({ confirmed: false })}>No</Button>
                      <Button variant="primary" onClick={() => c.resolve({ confirmed: true })}>
                        Yes
                      </Button>
                    </AppDialogFooter>
                  </>
                );
              })()}
            </Match>

                  <Match when={d().kind === "input" || d().kind === "editor"}>
                    {(() => {
                      const p = d() as Extract<PendingDialog, { kind: "input" | "editor" }>;
                      const isSecret = p.kind === "input" && p.params.secret;
                      return (
                        <>
                          <AppDialogHeader>
                            <AppDialogTitle>
                              {p.params.title || (p.kind === "editor" ? "Edit text" : "Input")}
                            </AppDialogTitle>
                          </AppDialogHeader>
                          <div class="dialog-body">
                            <Show
                              when={p.kind === "editor"}
                              fallback={
                                <input
                                  type={isSecret ? "password" : "text"}
                                  class="sidebar-search"
                                  style={{ padding: "8px 10px", "font-size": "13.5px" }}
                                  placeholder={p.kind === "input" ? p.params.placeholder ?? "" : ""}
                                  value={textValue()}
                                  onInput={(e) => setTextValue(e.currentTarget.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") p.resolve({ text: textValue() });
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
                          </div>
                          <div class="dialog-footer">
                            <button type="button" class="btn" onClick={cancel}>
                              Cancel
                            </button>
                            <button
                              type="button"
                              class="btn btn-primary"
                              onClick={() => p.resolve({ text: textValue() })}
                            >
                              Submit
                            </button>
                          </div>
                        </>
                      );
                    })()}
                  </Match>

                  <Match when={d().kind === "select"}>
                    {(() => {
                      const s = d() as Extract<PendingDialog, { kind: "select" }>;
                      const moveSelection = (delta: number) => {
                        const visible = filteredSelectItems();
                        if (visible.length === 0) return;
                        const curPos = visible.findIndex((v) => v.idx === selectedIdx());
                        const nextPos =
                          curPos === -1
                            ? 0
                            : (curPos + delta + visible.length) % visible.length;
                        setSelectedIdx(visible[nextPos]!.idx);
                      };
                      return (
                        <>
                          <AppDialogHeader>
                            <AppDialogTitle>
                              {s.params.title || "Select"}
                            </AppDialogTitle>
                            <Show when={s.params.title_right !== undefined && s.params.title_right !== null}>
                              <NodeView node={s.params.title_right as WireNode} />
                            </Show>
                          </AppDialogHeader>
                          <div
                            class="dialog-body"
                            onKeyDown={(e) => {
                              if (e.key === "ArrowDown") {
                                e.preventDefault();
                                moveSelection(1);
                              } else if (e.key === "ArrowUp") {
                                e.preventDefault();
                                moveSelection(-1);
                              } else if (e.key === "Enter" && !s.params.multi) {
                                e.preventDefault();
                                s.resolve({
                                  index: selectedIdx(),
                                  filter: filterText(),
                                  ...(s.params.tabs?.length ? { tab: activeTab() } : {}),
                                });
                              }
                            }}
                          >
                            <Show when={s.params.body && s.params.body.length > 0}>
                              <div class="select-body" data-component="select-body">
                                <For each={s.params.body}>
                                  {(line) => <NodeView node={line as WireNode} />}
                                </For>
                              </div>
                            </Show>
                            <Show when={s.params.tabs && s.params.tabs.length > 0}>
                              <div class="select-tabs">
                                <For each={s.params.tabs}>
                                  {(t, idx) => (
                                    <button
                                      type="button"
                                      class={`btn btn-sm ${activeTab() === idx() ? "btn-primary" : ""}`}
                                      onClick={() => setActiveTab(idx())}
                                    >
                                      {t.label}
                                    </button>
                                  )}
                                </For>
                              </div>
                            </Show>
                            <Show when={s.params.allow_search !== false}>
                              <input
                                type="text"
                                class="sidebar-search"
                                placeholder="Filter options…"
                                value={filterText()}
                                onInput={(e) => setFilterText(e.currentTarget.value)}
                              />
                            </Show>
                            <div class={previewNode() !== undefined && previewNode() !== null ? "select-split" : ""}>
                              <div style={{ display: "flex", "flex-direction": "column", gap: "4px" }}>
                                <For each={filteredSelectItems()}>
                                  {({ item, idx }) => (
                                    <button
                                      type="button"
                                      disabled={Boolean(item.disabled)}
                                      class={`session-item ${selectedIdx() === idx ? "active" : ""}`}
                                      onMouseEnter={() => setSelectedIdx(idx)}
                                      onFocus={() => setSelectedIdx(idx)}
                                      onClick={() => {
                                        setSelectedIdx(idx);
                                        if (s.params.multi) {
                                          setCheckedIndices((prev) =>
                                            prev.includes(idx)
                                              ? prev.filter((x) => x !== idx)
                                              : [...prev, idx],
                                          );
                                        } else {
                                          s.resolve({
                                            index: idx,
                                            filter: filterText(),
                                            ...(s.params.tabs?.length ? { tab: activeTab() } : {}),
                                          });
                                        }
                                      }}
                                    >
                                      <div class="session-item-title">
                                        <Show when={s.params.multi}>
                                          <span style={{ "margin-right": "6px" }}>
                                            {checkedIndices().includes(idx) ? "[x]" : "[ ]"}
                                          </span>
                                        </Show>
                                        {item.label}
                                      </div>
                                      <Show when={item.detail}>
                                        <div class="session-item-meta">{item.detail}</div>
                                      </Show>
                                    </button>
                                  )}
                                </For>
                              </div>
                              <Show when={previewNode() !== undefined && previewNode() !== null}>
                                <div class="select-preview-pane" data-component="select-preview">
                                  <NodeView node={previewNode()} />
                                </div>
                              </Show>
                            </div>
                          </div>
                          <div class="dialog-footer">
                            <button type="button" class="btn" onClick={cancel}>
                              Cancel
                            </button>
                            <Show when={s.params.multi}>
                              <button
                                type="button"
                                class="btn btn-primary"
                                onClick={() =>
                                  s.resolve({
                                    index: checkedIndices()[0] ?? null,
                                    indices: checkedIndices(),
                                    filter: filterText(),
                                    ...(s.params.tabs?.length ? { tab: activeTab() } : {}),
                                  })
                                }
                              >
                                {s.params.accept_label || "Confirm"}
                              </button>
                            </Show>
                          </div>
                        </>
                      );
                    })()}
                  </Match>

                  <Match when={d().kind === "questions"}>
                    {(() => {
                      const qp = d() as Extract<PendingDialog, { kind: "questions" }>;
                      return (
                        <>
                          <AppDialogHeader>
                            <AppDialogTitle>
                              {qp.params.title || "Questions"}
                            </AppDialogTitle>
                          </AppDialogHeader>
                          <AppDialogBody>
                            <For each={qp.params.questions}>
                              {(q, idx) => {
                                const key = q.id ?? String(idx());
                                const isMulti = Boolean(q.multi_select || q.multiple);
                                const selectedValues = () =>
                                  (questionAnswers()[key] ?? "")
                                    .split("\n")
                                    .map((x) => x.trim())
                                    .filter(Boolean);
                                const toggleMulti = (label: string) => {
                                  const cur = selectedValues();
                                  const next = cur.includes(label)
                                    ? cur.filter((x) => x !== label)
                                    : [...cur, label];
                                  setQuestionAnswers((prev) => ({ ...prev, [key]: next.join("\n") }));
                                };
                                return (
                                  <div class="question-block">
                                    <div class="flex items-center justify-between gap-2">
                                      <strong class="text-[14px]">{q.question}</strong>
                                      <Show when={q.header}>
                                        <span class="text-[13px] text-primary font-medium">{q.header}</span>
                                      </Show>
                                    </div>
                                    <Show when={q.options && q.options.length > 0}>
                                      <div class="flex flex-col gap-1.5">
                                        <For each={q.options}>
                                          {(opt) => {
                                            const active = () =>
                                              isMulti
                                                ? selectedValues().includes(opt.label)
                                                : questionAnswers()[key] === opt.label;
                                            return (
                                              <button
                                                type="button"
                                                class={`session-item ${active() ? "active" : ""}`}
                                                onClick={() => {
                                                  if (isMulti) toggleMulti(opt.label);
                                                  else
                                                    setQuestionAnswers((prev) => ({
                                                      ...prev,
                                                      [key]: opt.label,
                                                    }));
                                                }}
                                              >
                                                <div class="session-item-title">
                                                  <Show when={isMulti}>
                                                    <span class="mr-1.5 font-mono">
                                                      {active() ? "[x]" : "[ ]"}
                                                    </span>
                                                  </Show>
                                                  {opt.label}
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
                                    <Show when={q.allow_other !== false || !q.options?.length}>
                                      <input
                                        type={q.secret ? "password" : "text"}
                                        class="sidebar-search"
                                        placeholder={q.options?.length ? "Or enter custom answer…" : "Type your answer…"}
                                        value={questionAnswers()[key] ?? ""}
                                        onInput={(e) =>
                                          setQuestionAnswers((prev) => ({
                                            ...prev,
                                            [key]: e.currentTarget.value,
                                          }))
                                        }
                                      />
                                    </Show>
                                  </div>
                                );
                              }}
                            </For>
                          </AppDialogBody>
                          <AppDialogFooter>
                            <Button onClick={cancel}>Cancel</Button>
                            <Button
                              variant="primary"
                              onClick={() => qp.resolve({ answers: questionAnswers() })}
                            >
                              Submit
                            </Button>
                          </AppDialogFooter>
                        </>
                      );
                    })()}
                  </Match>

                  <Match when={d().kind === "elicitation"}>
                    {(() => {
                      const el = d() as Extract<PendingDialog, { kind: "elicitation" }>;
                      return (
                        <>
                          <AppDialogHeader>
                            <AppDialogTitle>
                              MCP Request · {el.params.server}
                            </AppDialogTitle>
                          </AppDialogHeader>
                          <div class="dialog-body">
                            <Show when={el.params.message}>
                              <div>{el.params.message}</div>
                            </Show>
                            <Show when={el.params.url}>
                              <a href={el.params.url!} target="_blank" rel="noopener noreferrer">
                                {el.params.url}
                              </a>
                            </Show>
                          </div>
                          <div class="dialog-footer">
                            <button
                              type="button"
                              class="btn"
                              onClick={() => el.resolve({ action: "decline" })}
                            >
                              Decline
                            </button>
                            <button
                              type="button"
                              class="btn btn-primary"
                              onClick={() => el.resolve({ action: "accept", content: {} })}
                            >
                              Accept
                            </button>
                          </div>
                        </>
                      );
                    })()}
                  </Match>
                </Switch>
              )}
            </Show>
    </AppDialog>
  );
}
