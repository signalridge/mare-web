import { NodeView, type WireNode } from "@mare-web/node-renderer";
import { createVirtualizer } from "@tanstack/solid-virtual";
import { createEffect, createSignal, For, Match, onCleanup, Show, Switch } from "solid-js";
import type { MarkdownPresentationSnapshot } from "../rpc/types";
import type { AssistantBlock, TimelineEntry } from "../state/timeline";
import { Markdown } from "./Markdown";
import { ToolCard } from "./ToolCard";
import { Button } from "./ui/button";
import { AppCollapsible, AppCollapsibleContent, AppCollapsibleTrigger } from "./ui/collapsible";

export function ReasoningBlock(props: {
  text: string;
  streaming: boolean;
  durationMs?: number;
  expandSignal?: { seq: number; expanded: boolean };
}) {
  const [open, setOpen] = createSignal(false);
  createEffect(() => {
    const sig = props.expandSignal;
    if (sig && sig.seq > 0) {
      setOpen(sig.expanded);
    }
  });
  const lineCount = () => (props.text ? props.text.split("\n").length : 0);
  const titleText = () => {
    if (props.streaming) return "Thinking…";
    if (open()) return "Thinking";
    if (typeof props.durationMs === "number") {
      return `Thought for ${Math.max(0.1, props.durationMs / 1000).toFixed(1)}s`;
    }
    const n = lineCount();
    return `Thought (${n} ${n === 1 ? "line" : "lines"})`;
  };

  return (
    <AppCollapsible
      open={open()}
      onOpenChange={setOpen}
      useViewTransition={true}
      dataComponent="reasoning-block"
    >
      <AppCollapsibleTrigger class="collapsible-trigger" aria-expanded={open()}>
        <span class="collapsible-trigger-left">
          <span class={`status-dot ${props.streaming ? "dot-running" : "dot-completed"}`} />
          <span class="collapsible-title">{titleText()}</span>
        </span>
        <span class="text-[13px] text-dim-foreground tabular-nums">
          {open() ? "▾" : "▸"}
        </span>
      </AppCollapsibleTrigger>
      <AppCollapsibleContent class="collapsible-body">
        <div class="reasoning-body">{props.text}</div>
      </AppCollapsibleContent>
    </AppCollapsible>
  );
}

function PresentedTextBlock(props: {
  documentId: string;
  text: string;
  streaming: boolean;
  widthCols?: number;
  presentation?: MarkdownPresentationSnapshot;
  onRequestPresentation?: (documentId: string, source: string) => void;
}) {
  createEffect(() => {
    if (!props.streaming && props.text && props.onRequestPresentation) {
      props.onRequestPresentation(props.documentId, props.text);
    }
  });

  const activeNode = () => {
    const snap = props.presentation;
    if (!snap || props.streaming || !snap.enhanced || snap.source !== props.text || !snap.node) {
      return null;
    }
    return snap.node as WireNode;
  };

  return (
    <Show
      when={activeNode()}
      fallback={<Markdown text={props.text} streaming={props.streaming} />}
    >
      {(node) => <NodeView node={node()} widthCols={props.widthCols} />}
    </Show>
  );
}

function AssistantEntry(props: {
  entry: Extract<TimelineEntry, { kind: "assistant" }>;
  widthCols?: number;
  presentations?: Record<string, MarkdownPresentationSnapshot>;
  onRequestPresentation?: (documentId: string, source: string) => void;
  expandSignal?: { seq: number; expanded: boolean };
}) {
  return (
    <div class="msg-assistant" data-entry-kind="assistant">
      <div class="msg-assistant-header">
        <strong>mare</strong>
        <Show when={props.entry.modelId}>
          <span>{props.entry.modelId}</span>
        </Show>
        <Show when={props.entry.streaming}>
          <span style={{ color: "var(--warning)" }}>streaming…</span>
        </Show>
      </div>
      <For each={props.entry.blocks}>
        {(blk: AssistantBlock, idx) => (
          <Switch>
            <Match when={blk.type === "reasoning"}>
              {(() => {
                const r = blk as Extract<AssistantBlock, { type: "reasoning" }>;
                return (
                  <ReasoningBlock
                    text={r.text}
                    streaming={props.entry.streaming}
                    durationMs={r.durationMs}
                    expandSignal={props.expandSignal}
                  />
                );
              })()}
            </Match>
            <Match when={blk.type === "text"}>
              {(() => {
                const docId = `${props.entry.id}:text:${idx()}`;
                return (
                  <PresentedTextBlock
                    documentId={docId}
                    text={(blk as Extract<AssistantBlock, { type: "text" }>).text}
                    streaming={props.entry.streaming}
                    widthCols={props.widthCols}
                    presentation={props.presentations?.[docId]}
                    onRequestPresentation={props.onRequestPresentation}
                  />
                );
              })()}
            </Match>
            <Match when={blk.type === "tool_call"}>
              <ToolCard
                tool={blk as Extract<AssistantBlock, { type: "tool_call" }>}
                expandSignal={props.expandSignal}
              />
            </Match>
          </Switch>
        )}
      </For>
      <Show when={props.entry.error}>
        <div class="notice-card error">{props.entry.error}</div>
      </Show>
    </div>
  );
}

export function TimelineEntryView(props: {
  entry: TimelineEntry;
  widthCols?: number;
  presentations?: Record<string, MarkdownPresentationSnapshot>;
  onRequestPresentation?: (documentId: string, source: string) => void;
  expandSignal?: { seq: number; expanded: boolean };
}) {
  return (
    <Switch>
      <Match when={props.entry.kind === "user"}>
        {(() => {
          const u = props.entry as Extract<TimelineEntry, { kind: "user" }>;
          return (
            <div class="msg-user" data-entry-kind="user">
              <div class="msg-user-label">You</div>
              <Show when={u.text}>
                <Markdown text={u.text} />
              </Show>
              <Show when={u.images.length > 0}>
                <div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap", "margin-top": "6px" }}>
                  <For each={u.images}>
                    {(img) => (
                      <Show when={img.data}>
                        <img
                          src={`data:${img.mime};base64,${img.data}`}
                          alt={img.path ?? "attachment"}
                          style={{ "max-height": "160px", "border-radius": "6px" }}
                        />
                      </Show>
                    )}
                  </For>
                </div>
              </Show>
            </div>
          );
        })()}
      </Match>
      <Match when={props.entry.kind === "assistant"}>
        <AssistantEntry
          entry={props.entry as Extract<TimelineEntry, { kind: "assistant" }>}
          widthCols={props.widthCols}
          presentations={props.presentations}
          onRequestPresentation={props.onRequestPresentation}
          expandSignal={props.expandSignal}
        />
      </Match>
      <Match when={props.entry.kind === "tool_call"}>
        <ToolCard
          tool={(props.entry as Extract<TimelineEntry, { kind: "tool_call" }>).tool}
          expandSignal={props.expandSignal}
        />
      </Match>
      <Match when={props.entry.kind === "compaction"}>
        {(() => {
          const c = props.entry as Extract<TimelineEntry, { kind: "compaction" }>;
          return (
            <div class="notice-card">
              <strong>Context compacted</strong>
              <Show when={c.tokensBefore !== undefined && c.tokensAfter !== undefined}>
                <span style={{ color: "var(--text-dim)", "margin-left": "8px" }}>
                  {c.tokensBefore} → {c.tokensAfter} tokens
                </span>
              </Show>
              <div style={{ "margin-top": "4px", color: "var(--text-muted)" }}>{c.summary}</div>
            </div>
          );
        })()}
      </Match>
      <Match when={props.entry.kind === "notice"}>
        {(() => {
          const n = props.entry as Extract<TimelineEntry, { kind: "notice" }>;
          return (
            <div class={`notice-card ${n.level === "error" ? "error" : ""}`}>
              <Show when={n.title}>
                <strong>{n.title}</strong>
              </Show>
              <Markdown text={n.text} />
            </div>
          );
        })()}
      </Match>
      <Match when={props.entry.kind === "print"}>
        {(() => {
          const p = props.entry as Extract<TimelineEntry, { kind: "print" }>;
          return (
            <div class="print-card" data-entry-kind="print">
              <Show
                when={p.node !== undefined && p.node !== null}
                fallback={<pre class="print-text">{p.text}</pre>}
              >
                <NodeView node={p.node} widthCols={props.widthCols} />
              </Show>
            </div>
          );
        })()}
      </Match>
      <Match when={props.entry.kind === "custom"}>
        <CustomEntryCard entry={props.entry as Extract<TimelineEntry, { kind: "custom" }>} />
      </Match>
    </Switch>
  );
}

function CustomEntryCard(props: { entry: Extract<TimelineEntry, { kind: "custom" }> }) {
  const [open, setOpen] = createSignal(!props.entry.text && props.entry.data !== undefined);
  const dataJson = () => {
    if (props.entry.data === undefined) return "";
    try {
      return JSON.stringify(props.entry.data, null, 2);
    } catch {
      return String(props.entry.data);
    }
  };
  const heading = () => props.entry.title || props.entry.customType || "Custom entry";

  return (
    <div class="notice-card" data-component="custom-entry-card">
      <div style={{ display: "flex", "align-items": "center", "justify-content": "space-between", gap: "8px" }}>
        <div style={{ display: "flex", "align-items": "center", gap: "8px", "min-width": 0 }}>
          <strong>{heading()}</strong>
          <Show when={props.entry.customType && props.entry.customType !== heading()}>
            <span class="overlay-kbd">{props.entry.customType}</span>
          </Show>
        </div>
        <Show when={dataJson()}>
          <Button size="sm" onClick={() => setOpen((v) => !v)}>
            {open() ? "Hide data ▾" : "Show data ▸"}
          </Button>
        </Show>
      </div>
      <Show when={props.entry.text}>
        <div style={{ "margin-top": "4px", color: "var(--text-muted)", "white-space": "pre-wrap" }}>
          {props.entry.text}
        </div>
      </Show>
      <Show when={open() && dataJson()}>
        <pre class="tool-pre" style={{ "margin-top": "8px", "margin-bottom": "0" }}>
          {dataJson()}
        </pre>
      </Show>
    </div>
  );
}

export function Timeline(props: {
  entries: TimelineEntry[];
  loading?: boolean;
  widthCols?: number;
  presentations?: Record<string, MarkdownPresentationSnapshot>;
  onRequestPresentation?: (documentId: string, source: string) => void;
  expandSignal?: { seq: number; expanded: boolean };
}) {
  let scrollRef!: HTMLDivElement;
  const [stickBottom, setStickBottom] = createSignal(true);

  const virtualizer = createVirtualizer({
    get count() {
      return props.entries.length;
    },
    getScrollElement: () => scrollRef,
    estimateSize: () => 140,
    overscan: 6,
  });

  const handleScroll = () => {
    if (!scrollRef) return;
    const gap = scrollRef.scrollHeight - scrollRef.scrollTop - scrollRef.clientHeight;
    setStickBottom(gap < 48);
  };

  const scrollToBottom = () => {
    if (!scrollRef) return;
    scrollRef.scrollTop = scrollRef.scrollHeight;
    setStickBottom(true);
  };

  createEffect(() => {
    const len = props.entries.length;
    const last = props.entries[len - 1];
    // Track text length changes during streaming
    if (last?.kind === "assistant") {
      void last.blocks.length;
    }
    if (stickBottom() && scrollRef && len > 0) {
      const raf = requestAnimationFrame(() => {
        if (scrollRef) scrollRef.scrollTop = scrollRef.scrollHeight;
      });
      onCleanup(() => cancelAnimationFrame(raf));
    }
  });

  return (
    <div class="timeline-wrapper">
      <div
        ref={scrollRef}
        class="timeline-scroll"
        role="log"
        aria-label="Conversation messages"
        aria-live="off"
        onScroll={handleScroll}
      >
        <Show
          when={props.entries.length > 0}
          fallback={
            <div class="timeline-empty">
              <h2>{props.loading ? "Loading session…" : "Ready for your prompt"}</h2>
              <p>
                Type a message below, or type <code>/</code> to browse slash commands.
              </p>
            </div>
          }
        >
          <div
            class="timeline-inner"
            style={{ height: `${virtualizer.getTotalSize()}px` }}
          >
            <For each={virtualizer.getVirtualItems()}>
              {(vRow) => {
                const entry = () => props.entries[vRow.index];
                return (
                  <div
                    data-index={vRow.index}
                    ref={(el) => queueMicrotask(() => virtualizer.measureElement(el))}
                    class="entry-row"
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      transform: `translateY(${vRow.start}px)`,
                    }}
                  >
                    <Show when={entry()}>
                      {(e) => (
                        <TimelineEntryView
                          entry={e()}
                          widthCols={props.widthCols}
                          presentations={props.presentations}
                          onRequestPresentation={props.onRequestPresentation}
                          expandSignal={props.expandSignal}
                        />
                      )}
                    </Show>
                  </div>
                );
              }}
            </For>
          </div>
        </Show>
      </div>
      <Show when={!stickBottom() && props.entries.length > 0}>
        <Button size="sm" class="jump-bottom-btn" onClick={scrollToBottom}>
          Jump to latest ↓
        </Button>
      </Show>
    </div>
  );
}
