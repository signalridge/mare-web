import { Dialog } from "@kobalte/core/dialog";
import { NodeView, type WireNode } from "@mare-web/node-renderer";
import { createEffect, createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import type { PendingDialog } from "../state/store";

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
      d.params.questions.forEach((q, idx) => {
        const key = q.id ?? String(idx);
        init[key] = q.options?.[0]?.label ?? "";
      });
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
    const fetcher = props.onFetchSelectPreview;
    if (!d || d.kind !== "select" || !d.params.select_id || !fetcher) {
      setPreviewNode(undefined);
      return;
    }
    const sid = d.params.select_id;
    const idx = selectedIdx();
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
    <Dialog open={Boolean(props.dialog)} onOpenChange={(open) => !open && cancel()}>
      <Dialog.Portal>
        <Dialog.Overlay class="dialog-overlay" />
        <div class="dialog-positioner">
          <Dialog.Content class="dialog-content">
            <Show when={props.dialog}>
              {(d) => (
                <Switch>
                  <Match when={d().kind === "confirm"}>
                    {(() => {
                      const c = d() as Extract<PendingDialog, { kind: "confirm" }>;
                      return (
                        <>
                          <div class="dialog-header">
                            <Dialog.Title class="dialog-title">Confirmation</Dialog.Title>
                          </div>
                          <div class="dialog-body">{c.params.prompt}</div>
                          <div class="dialog-footer">
                            <button
                              type="button"
                              class="btn"
                              onClick={() => c.resolve({ confirmed: false })}
                            >
                              No
                            </button>
                            <button
                              type="button"
                              class="btn btn-primary"
                              onClick={() => c.resolve({ confirmed: true })}
                            >
                              Yes
                            </button>
                          </div>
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
                          <div class="dialog-header">
                            <Dialog.Title class="dialog-title">
                              {p.params.title || (p.kind === "editor" ? "Edit text" : "Input")}
                            </Dialog.Title>
                          </div>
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
                          <div class="dialog-header">
                            <Dialog.Title class="dialog-title">
                              {s.params.title || "Select"}
                            </Dialog.Title>
                            <Show when={s.params.title_right !== undefined && s.params.title_right !== null}>
                              <NodeView node={s.params.title_right as WireNode} />
                            </Show>
                          </div>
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
                          <div class="dialog-header">
                            <Dialog.Title class="dialog-title">
                              {qp.params.title || "Questions"}
                            </Dialog.Title>
                          </div>
                          <div class="dialog-body">
                            <For each={qp.params.questions}>
                              {(q, idx) => {
                                const key = q.id ?? String(idx());
                                return (
                                  <div style={{ display: "flex", "flex-direction": "column", gap: "6px" }}>
                                    <strong>{q.question}</strong>
                                    <Show when={q.options && q.options.length > 0}>
                                      <div style={{ display: "flex", "flex-wrap": "wrap", gap: "6px" }}>
                                        <For each={q.options}>
                                          {(opt) => (
                                            <button
                                              type="button"
                                              class={`btn btn-sm ${
                                                questionAnswers()[key] === opt.label ? "btn-primary" : ""
                                              }`}
                                              onClick={() =>
                                                setQuestionAnswers((prev) => ({
                                                  ...prev,
                                                  [key]: opt.label,
                                                }))
                                              }
                                            >
                                              {opt.label}
                                            </button>
                                          )}
                                        </For>
                                      </div>
                                    </Show>
                                    <input
                                      type={q.secret ? "password" : "text"}
                                      class="sidebar-search"
                                      value={questionAnswers()[key] ?? ""}
                                      onInput={(e) =>
                                        setQuestionAnswers((prev) => ({
                                          ...prev,
                                          [key]: e.currentTarget.value,
                                        }))
                                      }
                                    />
                                  </div>
                                );
                              }}
                            </For>
                          </div>
                          <div class="dialog-footer">
                            <button type="button" class="btn" onClick={cancel}>
                              Cancel
                            </button>
                            <button
                              type="button"
                              class="btn btn-primary"
                              onClick={() => qp.resolve({ answers: questionAnswers() })}
                            >
                              Submit
                            </button>
                          </div>
                        </>
                      );
                    })()}
                  </Match>

                  <Match when={d().kind === "elicitation"}>
                    {(() => {
                      const el = d() as Extract<PendingDialog, { kind: "elicitation" }>;
                      return (
                        <>
                          <div class="dialog-header">
                            <Dialog.Title class="dialog-title">
                              MCP Request · {el.params.server}
                            </Dialog.Title>
                          </div>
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
          </Dialog.Content>
        </div>
      </Dialog.Portal>
    </Dialog>
  );
}
