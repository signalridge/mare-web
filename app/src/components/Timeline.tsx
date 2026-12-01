import {
  ArrowDown,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Command,
  Copy,
  FileDiff,
  GitFork,
  Layers,
  ListTodo,
  Search,
  Terminal as TerminalIcon,
  User,
  Workflow,
  X,
} from "lucide-solid";
import { NodeView, type WireNode } from "@mare-web/node-renderer";
import { copyCodeToClipboard } from "@mare-web/node-renderer/clipboard";
import { createVirtualizer } from "@tanstack/solid-virtual";
import { createEffect, createMemo, createSignal, For, Index, Match, onCleanup, Show, Switch } from "solid-js";
import type { MarkdownPresentationSnapshot } from "../rpc/types";
import type { AssistantBlock, TimelineEntry } from "../state/timeline";
import { MareLogoMark } from "./MareLogoMark";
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
          <Brain size={13} class="text-primary shrink-0 opacity-80" />
          <span class="collapsible-title">{titleText()}</span>
        </span>
        <span class="inline-flex items-center text-dim-foreground shrink-0">
          {open() ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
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

function makeMarkdownFence(text: string): string {
  let maxRun = 2;
  const matches = text.match(/`+/g);
  if (matches) {
    for (const m of matches) {
      if (m.length > maxRun) maxRun = m.length;
    }
  }
  return "`".repeat(maxRun + 1);
}

export function serializeEntryToMarkdown(entry: TimelineEntry): string {
  if (entry.kind === "user") {
    return entry.text;
  }
  if (entry.kind === "assistant") {
    const parts: string[] = [];
    for (const blk of entry.blocks) {
      if (blk.type === "text" && blk.text) {
        parts.push(blk.text);
      } else if (blk.type === "reasoning" && blk.text) {
        parts.push(`<details>\n<summary>Thinking</summary>\n\n${blk.text}\n\n</details>`);
      } else if (blk.type === "tool_call") {
        const out = blk.resultText ?? blk.output ?? "";
        if (out) {
          const fence = makeMarkdownFence(out);
          parts.push(`\`${blk.name}\`\n${fence}\n${out}\n${fence}`);
        } else {
          parts.push(`\`${blk.name}\``);
        }
      }
    }
    if (entry.error) {
      parts.push(`**Error:** ${entry.error}`);
    }
    return parts.join("\n\n");
  }
  if (entry.kind === "notice" || entry.kind === "print") {
    return entry.text;
  }
  if (entry.kind === "compaction") {
    return entry.summary;
  }
  if (entry.kind === "custom") {
    return entry.text || (entry.data ? JSON.stringify(entry.data, null, 2) : entry.title || "");
  }
  return entry.tool.resultText ?? entry.tool.output ?? entry.tool.name;
}

function entryMatchesQuery(entry: TimelineEntry, q: string): boolean {
  if (!q) return false;
  const lower = q.toLowerCase();
  if (entry.kind === "user") {
    return entry.text.toLowerCase().includes(lower);
  }
  if (entry.kind === "assistant") {
    for (const blk of entry.blocks) {
      if (blk.type === "text" || blk.type === "reasoning") {
        if (blk.text.toLowerCase().includes(lower)) return true;
      } else if (blk.type === "tool_call") {
        if (
          blk.name.toLowerCase().includes(lower) ||
          blk.argumentsText.toLowerCase().includes(lower) ||
          (blk.resultText ?? blk.output ?? "").toLowerCase().includes(lower)
        ) {
          return true;
        }
      }
    }
    return Boolean(entry.error?.toLowerCase().includes(lower));
  }
  if (entry.kind === "tool_call") {
    return (
      entry.tool.name.toLowerCase().includes(lower) ||
      entry.tool.argumentsText.toLowerCase().includes(lower) ||
      (entry.tool.resultText ?? entry.tool.output ?? "").toLowerCase().includes(lower)
    );
  }
  if (entry.kind === "notice" || entry.kind === "print") {
    return entry.text.toLowerCase().includes(lower);
  }
  if (entry.kind === "compaction") {
    return entry.summary.toLowerCase().includes(lower);
  }
  return (
    (entry.title ?? "").toLowerCase().includes(lower) ||
    (entry.text ?? "").toLowerCase().includes(lower)
  );
}

function TurnActions(props: {
  entry: TimelineEntry;
  onForkEntry?: (itemId: string) => void;
}) {
  const [copied, setCopied] = createSignal(false);
  const canCopy = () => props.entry.kind === "user" || props.entry.kind === "assistant";
  const forkTarget = () => {
    if (props.entry.kind === "user") return props.entry.entryId;
    if (props.entry.kind === "assistant" && !props.entry.streaming) return props.entry.entryId;
    return undefined;
  };

  return (
    <Show when={canCopy()}>
      <div class="turn-actions" data-component="turn-actions">
        <button
          type="button"
          class="btn btn-ghost btn-sm"
          style={{ padding: "2px 6px" }}
          aria-label="Copy Markdown"
          title="Copy Markdown"
          onClick={() => copyCodeToClipboard(() => serializeEntryToMarkdown(props.entry), setCopied)}
        >
          {copied() ? <Check size={13} /> : <Copy size={13} />}
          <span>{copied() ? "Copied" : "Copy"}</span>
        </button>
        <Show when={props.onForkEntry && forkTarget()}>
          {(targetId) => (
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              style={{ padding: "2px 6px" }}
              aria-label="Fork from here"
              title="Fork session from this turn"
              onClick={() => props.onForkEntry?.(targetId())}
            >
              <GitFork size={13} />
              <span>Fork</span>
            </button>
          )}
        </Show>
      </div>
    </Show>
  );
}

function AssistantEntry(props: {
  entry: Extract<TimelineEntry, { kind: "assistant" }>;
  widthCols?: number;
  presentations?: Record<string, MarkdownPresentationSnapshot>;
  onRequestPresentation?: (documentId: string, source: string) => void;
  expandSignal?: { seq: number; expanded: boolean };
  onForkEntry?: (itemId: string) => void;
}) {
  return (
    <div class="msg-assistant entry-turn-wrap" data-entry-kind="assistant">
      <div class="msg-assistant-header">
        <div class="msg-assistant-identity">
          <span class="assistant-brand-dot" aria-hidden="true">
            <MareLogoMark size={13} />
          </span>
          <strong class="text-foreground font-semibold">mare</strong>
          <Show when={props.entry.modelId}>
            <span class="font-mono text-[13px] text-dim-foreground">{props.entry.modelId}</span>
          </Show>
          <Show when={props.entry.streaming}>
            <span style={{ color: "var(--warning)" }}>streaming…</span>
          </Show>
        </div>
        <TurnActions entry={props.entry} onForkEntry={props.onForkEntry} />
      </div>
      <Index each={props.entry.blocks}>
        {(blk, idx) => {
          const docId = () => `${props.entry.id}:text:${idx}`;
          return (
            <Switch>
              <Match when={blk().type === "reasoning"}>
                <ReasoningBlock
                  text={(blk() as Extract<AssistantBlock, { type: "reasoning" }>).text}
                  streaming={props.entry.streaming}
                  durationMs={(blk() as Extract<AssistantBlock, { type: "reasoning" }>).durationMs}
                  expandSignal={props.expandSignal}
                />
              </Match>
              <Match when={blk().type === "text"}>
                <PresentedTextBlock
                  documentId={docId()}
                  text={(blk() as Extract<AssistantBlock, { type: "text" }>).text}
                  streaming={props.entry.streaming}
                  widthCols={props.widthCols}
                  presentation={props.presentations?.[docId()]}
                  onRequestPresentation={props.onRequestPresentation}
                />
              </Match>
              <Match when={blk().type === "tool_call"}>
                <ToolCard
                  tool={blk() as Extract<AssistantBlock, { type: "tool_call" }>}
                  expandSignal={props.expandSignal}
                />
              </Match>
            </Switch>
          );
        }}
      </Index>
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
  onForkEntry?: (itemId: string) => void;
}) {
  const userEntry = () => props.entry as Extract<TimelineEntry, { kind: "user" }>;
  const compactionEntry = () => props.entry as Extract<TimelineEntry, { kind: "compaction" }>;
  const noticeEntry = () => props.entry as Extract<TimelineEntry, { kind: "notice" }>;
  const printEntry = () => props.entry as Extract<TimelineEntry, { kind: "print" }>;

  return (
    <Switch>
      <Match when={props.entry.kind === "user"}>
        <div class="msg-user entry-turn-wrap" data-entry-kind="user">
          <div class="msg-user-header">
            <div class="msg-user-label">
              <User size={13} />
              <span>You</span>
            </div>
            <TurnActions entry={userEntry()} onForkEntry={props.onForkEntry} />
          </div>
          <Show when={userEntry().text}>
            <Markdown text={userEntry().text} />
          </Show>
          <Show when={userEntry().images.length > 0}>
            <div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap", "margin-top": "6px" }}>
              <For each={userEntry().images}>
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
      </Match>
      <Match when={props.entry.kind === "assistant"}>
        <AssistantEntry
          entry={props.entry as Extract<TimelineEntry, { kind: "assistant" }>}
          widthCols={props.widthCols}
          presentations={props.presentations}
          onRequestPresentation={props.onRequestPresentation}
          expandSignal={props.expandSignal}
          onForkEntry={props.onForkEntry}
        />
      </Match>
      <Match when={props.entry.kind === "tool_call"}>
        <ToolCard
          tool={(props.entry as Extract<TimelineEntry, { kind: "tool_call" }>).tool}
          expandSignal={props.expandSignal}
        />
      </Match>
      <Match when={props.entry.kind === "compaction"}>
        <div class="notice-card">
          <div class="flex items-center gap-2">
            <Layers size={14} class="text-primary shrink-0" />
            <strong>Context compacted</strong>
          </div>
          <Show
            when={
              compactionEntry().tokensBefore !== undefined &&
              compactionEntry().tokensAfter !== undefined
            }
          >
            <span style={{ color: "var(--text-dim)", "margin-left": "8px" }}>
              {compactionEntry().tokensBefore} → {compactionEntry().tokensAfter} tokens
            </span>
          </Show>
          <div style={{ "margin-top": "4px", color: "var(--text-muted)" }}>
            {compactionEntry().summary}
          </div>
        </div>
      </Match>
      <Match when={props.entry.kind === "notice"}>
        <div class={`notice-card ${noticeEntry().level === "error" ? "error" : ""}`}>
          <Show when={noticeEntry().title}>
            <strong>{noticeEntry().title}</strong>
          </Show>
          <Markdown text={noticeEntry().text} />
        </div>
      </Match>
      <Match when={props.entry.kind === "print"}>
        <div class="print-card" data-entry-kind="print">
          <Show
            when={printEntry().node !== undefined && printEntry().node !== null}
            fallback={<pre class="print-text">{printEntry().text}</pre>}
          >
            <NodeView node={printEntry().node} widthCols={props.widthCols} />
          </Show>
        </div>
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
            <span class="tool-meta-inline">{props.entry.customType}</span>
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
  onStarterPrompt?: (prompt: string) => void;
  onOpenPalette?: () => void;
  onForkEntry?: (itemId: string) => void;
  searchOpen?: boolean;
  searchFocusSeq?: number;
  onCloseSearch?: () => void;
  expandSignal?: { seq: number; expanded: boolean };
}) {
  let scrollRef!: HTMLDivElement;
  let searchInputRef: HTMLInputElement | undefined;
  const [stickBottom, setStickBottom] = createSignal(true);
  const [searchQuery, setSearchQuery] = createSignal("");
  const [matchCursor, setMatchCursor] = createSignal(0);

  const starters = [
    {
      title: "Review workspace changes",
      desc: "Inspect git status, staged diff, and potential risks.",
      prompt: "Inspect the current workspace changes and summarize risks.",
      Icon: FileDiff,
    },
    {
      title: "Architecture diagram",
      desc: "Generate a Mermaid diagram of the active codebase.",
      prompt: "Map the project architecture as a concise Mermaid diagram.",
      Icon: Workflow,
    },
    {
      title: "Run project checks",
      desc: "Execute typecheck and tests and report any failures.",
      prompt: "Run the typecheck and unit test suite cleanly.",
      Icon: TerminalIcon,
    },
    {
      title: "Track tasks with /todos",
      desc: "Browse slash commands and active plugin surfaces.",
      prompt: "/todos",
      Icon: ListTodo,
    },
  ];

  const matchingIndices = createMemo<number[]>(() => {
    const q = props.searchOpen ? searchQuery().trim() : "";
    if (!q) return [];
    const hits: number[] = [];
    props.entries.forEach((e, idx) => {
      if (entryMatchesQuery(e, q)) hits.push(idx);
    });
    return hits;
  });

  const activeMatchEntryIndex = createMemo(() => {
    const hits = matchingIndices();
    if (hits.length === 0) return -1;
    const clamped = Math.max(0, Math.min(hits.length - 1, matchCursor()));
    return hits[clamped] ?? -1;
  });

  createEffect(() => {
    void props.searchFocusSeq;
    if (props.searchOpen) {
      queueMicrotask(() => searchInputRef?.focus());
    }
  });

  createEffect(() => {
    const hits = matchingIndices();
    if (matchCursor() >= hits.length) setMatchCursor(0);
  });

  const virtualizer = createVirtualizer({
    get count() {
      return props.entries.length;
    },
    getScrollElement: () => scrollRef,
    estimateSize: () => 140,
    measureElement: (el, entry) => {
      const box = entry?.borderBoxSize?.[0];
      if (box) return Math.round(box.blockSize);
      const htmlEl = el as HTMLElement;
      const rectHeight = el.getBoundingClientRect?.().height ?? 0;
      return Math.round(htmlEl.offsetHeight || rectHeight || 140);
    },
    overscan: 6,
  });

  const jumpToMatch = (delta: -1 | 1) => {
    const hits = matchingIndices();
    if (hits.length === 0) return;
    const next = (matchCursor() + delta + hits.length) % hits.length;
    setMatchCursor(next);
    const entryIdx = hits[next]!;
    setStickBottom(false);
    virtualizer.scrollToIndex(entryIdx, { align: "center" });
  };

  createEffect(() => {
    const targetIdx = activeMatchEntryIndex();
    if (props.searchOpen && targetIdx >= 0 && searchQuery().trim()) {
      setStickBottom(false);
      virtualizer.scrollToIndex(targetIdx, { align: "center" });
    }
  });

  const rowObserver =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver((entries) => {
          for (const entry of entries) {
            virtualizer.measureElement(entry.target as HTMLElement);
          }
          if (stickBottom() && scrollRef) {
            scrollRef.scrollTop = scrollRef.scrollHeight;
          }
        })
      : null;
  onCleanup(() => rowObserver?.disconnect());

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
    // Track growing text/output lengths inside the last entry during streaming
    if (last?.kind === "assistant") {
      void last.blocks.length;
      const lastBlk = last.blocks[last.blocks.length - 1];
      if (lastBlk?.type === "text" || lastBlk?.type === "reasoning") {
        void lastBlk.text.length;
      } else if (lastBlk?.type === "tool_call") {
        void lastBlk.output.length;
        void lastBlk.argumentsText.length;
        void lastBlk.resultText?.length;
      }
    } else if (last?.kind === "tool_call") {
      void last.tool.output.length;
      void last.tool.argumentsText.length;
      void last.tool.resultText?.length;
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
      <Show when={props.searchOpen}>
        <div class="timeline-search-bar" data-component="timeline-search">
          <Search size={14} class="text-dim-foreground shrink-0" />
          <input
            ref={searchInputRef}
            type="text"
            class="sidebar-search"
            aria-label="Search transcript"
            placeholder="Search messages, tools, or diffs…"
            value={searchQuery()}
            onInput={(e) => {
              setSearchQuery(e.currentTarget.value);
              setMatchCursor(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                props.onCloseSearch?.();
              } else if (e.key === "Enter") {
                e.preventDefault();
                jumpToMatch(e.shiftKey ? -1 : 1);
              }
            }}
          />
          <span class="text-[13px] text-dim-foreground tabular-nums shrink-0">
            {matchingIndices().length > 0
              ? `${matchCursor() + 1} of ${matchingIndices().length}`
              : searchQuery().trim()
                ? "0 matches"
                : ""}
          </span>
          <Button
            size="sm"
            variant="ghost"
            disabled={matchingIndices().length === 0}
            aria-label="Previous match"
            onClick={() => jumpToMatch(-1)}
          >
            <ChevronUp size={14} />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={matchingIndices().length === 0}
            aria-label="Next match"
            onClick={() => jumpToMatch(1)}
          >
            <ChevronDown size={14} />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label="Close transcript search"
            onClick={() => props.onCloseSearch?.()}
          >
            <X size={14} />
          </Button>
        </div>
      </Show>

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
            <div class="timeline-empty-hero" data-component="empty-hero">
              <div class="hero-header-row">
                <div class="hero-badge" aria-hidden="true">
                  <MareLogoMark size={20} />
                </div>
                <h2 class="hero-title">{props.loading ? "Loading session…" : "mare workspace"}</h2>
              </div>
              <p class="hero-subtitle">
                Start a conversation, inspect diffs, run tools, or launch slash commands directly from the composer.
              </p>
              <Show when={!props.loading}>
                <div class="hero-starter-grid">
                  <For each={starters}>
                    {(item) => {
                      const StarterIcon = item.Icon;
                      return (
                        <button
                          type="button"
                          class="hero-starter-card"
                          onClick={() => props.onStarterPrompt?.(item.prompt)}
                        >
                          <StarterIcon size={16} class="hero-starter-icon" />
                          <div class="flex flex-col gap-0.5 min-w-0">
                            <span class="text-[14px] font-medium text-foreground">{item.title}</span>
                            <span class="text-[13px] text-muted-foreground leading-snug">
                              {item.desc}
                            </span>
                          </div>
                        </button>
                      );
                    }}
                  </For>
                </div>
                <div class="hero-shortcut-bar">
                  <button
                    type="button"
                    class="btn btn-ghost btn-sm"
                    onClick={() => props.onOpenPalette?.()}
                  >
                    <Command size={13} />
                    <span>K palette</span>
                  </button>
                  <span><kbd class="overlay-kbd">/</kbd> commands</span>
                  <span><kbd class="overlay-kbd">@</kbd> files</span>
                  <span><kbd class="overlay-kbd">Ctrl+F</kbd> search</span>
                  <span><kbd class="overlay-kbd">Ctrl+I</kbd> inspector</span>
                </div>
              </Show>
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
                const isMatch = () => matchingIndices().includes(vRow.index);
                const isCurrentMatch = () => activeMatchEntryIndex() === vRow.index;
                return (
                  <div
                    data-index={vRow.index}
                    ref={(el) => {
                      queueMicrotask(() => {
                        if (el.isConnected) virtualizer.measureElement(el);
                      });
                      if (rowObserver) {
                        rowObserver.observe(el);
                        onCleanup(() => rowObserver.unobserve(el));
                      }
                    }}
                    class={`entry-row ${isCurrentMatch() ? "entry-search-current" : isMatch() ? "entry-search-match" : ""}`}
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
                          onForkEntry={props.onForkEntry}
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
          <ArrowDown size={13} />
          <span>Jump to latest</span>
        </Button>
      </Show>
    </div>
  );
}
