import type { WireNode } from "@mare-web/node-renderer";
import { utf8ByteLength } from "@mare-web/node-renderer/utf8";
import type {
  AgentEventEnvelope,
  BaselineActiveItem,
  ContentBlock,
  SessionItem,
  WireMessage,
} from "../rpc/types";

export { utf8ByteLength };

export interface ImageAttachment {
  mime: string;
  data?: string;
  path?: string;
}

export interface ToolCallView {
  type: "tool_call";
  toolCallId: string;
  name: string;
  argumentsText: string;
  arguments?: Record<string, unknown>;
  status: "pending" | "running" | "completed" | "error" | "denied" | "cancelled";
  output: string;
  outputByteOffset: number;
  isError?: boolean;
  details?: Record<string, unknown>;
  resultText?: string;
  images?: ImageAttachment[];
  resultStatus?: string;
}

export type AssistantBlock =
  | { type: "reasoning"; text: string; byteOffset: number; startedAtMs?: number; durationMs?: number }
  | { type: "text"; text: string; byteOffset: number }
  | ToolCallView;

export type TimelineEntry =
  | {
      kind: "user";
      id: string;
      entryId?: string;
      text: string;
      images: ImageAttachment[];
      timestamp?: number;
    }
  | {
      kind: "assistant";
      id: string;
      entryId?: string;
      turnId?: string;
      streaming: boolean;
      blocks: AssistantBlock[];
      providerId?: string;
      modelId?: string;
      stopReason?: string;
      error?: string;
      timestamp?: number;
    }
  | {
      kind: "tool_call";
      id: string;
      tool: ToolCallView;
    }
  | {
      kind: "compaction";
      id: string;
      summary: string;
      tokensBefore?: number;
      tokensAfter?: number;
    }
  | {
      kind: "notice";
      id: string;
      level: "info" | "success" | "warning" | "error";
      title?: string;
      text: string;
    }
  | {
      kind: "print";
      id: string;
      text: string;
      node?: WireNode;
    }
  | {
      kind: "custom";
      id: string;
      customType?: string;
      title?: string;
      text?: string;
      data?: unknown;
    };

export function extractTextFromBlocks(content: ContentBlock[] | string | undefined): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const b of content) {
    if (b && b.type === "text" && typeof b.text === "string") {
      parts.push(b.text);
    }
  }
  return parts.join("\n");
}

export function extractImagesFromBlocks(content: ContentBlock[] | undefined): ImageAttachment[] {
  if (!Array.isArray(content)) return [];
  const out: ImageAttachment[] = [];
  for (const b of content) {
    if (b && b.type === "image" && typeof b.mime === "string") {
      out.push({
        mime: b.mime,
        data: typeof b.data === "string" ? b.data : undefined,
        path: typeof b.path === "string" ? b.path : undefined,
      });
    }
  }
  return out;
}

function messageToBlocks(msg: WireMessage): AssistantBlock[] {
  const blocks: AssistantBlock[] = [];
  for (const b of msg.content ?? []) {
    if (!b || typeof b !== "object") continue;
    if ((b.type === "reasoning" || b.type === "thinking") && typeof (b.text ?? b.reasoning) === "string") {
      const text = (b.text ?? b.reasoning) as string;
      blocks.push({ type: "reasoning", text, byteOffset: utf8ByteLength(text) });
    } else if (b.type === "text" && typeof b.text === "string") {
      blocks.push({ type: "text", text: b.text, byteOffset: utf8ByteLength(b.text) });
    } else if (b.type === "tool_call" && typeof (b.id ?? b.call_id) === "string" && typeof b.name === "string") {
      const cid = (b.id ?? b.call_id) as string;
      const args = (b.arguments && typeof b.arguments === "object" ? b.arguments : {}) as Record<
        string,
        unknown
      >;
      blocks.push({
        type: "tool_call",
        toolCallId: cid,
        name: b.name,
        argumentsText: JSON.stringify(args),
        arguments: args,
        status: "completed",
        output: "",
        outputByteOffset: 0,
      });
    }
  }
  return blocks;
}

function findToolCallMatch(
  entries: TimelineEntry[],
  toolCallId: string,
): { entryIndex: number; blockIndex?: number; tool: ToolCallView } | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    if (entry.kind === "tool_call" && entry.tool.toolCallId === toolCallId) {
      return { entryIndex: i, tool: entry.tool };
    }
    if (entry.kind === "assistant") {
      for (let j = entry.blocks.length - 1; j >= 0; j--) {
        const blk = entry.blocks[j]!;
        if (blk.type === "tool_call" && blk.toolCallId === toolCallId) {
          return { entryIndex: i, blockIndex: j, tool: blk };
        }
      }
    }
  }
  return undefined;
}

function findToolCall(entries: TimelineEntry[], toolCallId: string): ToolCallView | undefined {
  return findToolCallMatch(entries, toolCallId)?.tool;
}

function cloneTimelineEntry(e: TimelineEntry): TimelineEntry {
  if (e.kind === "assistant") {
    return { ...e, blocks: e.blocks.slice() };
  }
  if (e.kind === "tool_call") {
    return { ...e, tool: { ...e.tool } };
  }
  return { ...e };
}

/**
 * Copy-on-write wrapper around `applyTimelineEvent` so streaming deltas clone only the
 * single mutated entry (and only the single mutated block inside an assistant entry)
 * rather than cloning all entries or untouched sibling blocks.
 */
export function applyTimelineEventImmutable(
  entries: TimelineEntry[],
  ev: AgentEventEnvelope,
): { next: TimelineEntry[]; offsetMismatch: boolean } {
  const next = entries.slice();
  const data = ev.data ?? {};
  const itemId = typeof data.item_id === "string" ? data.item_id : "";
  const cloned = new Set<number>();
  const ensureCloned = (idx: number, blockIndex?: number) => {
    if (idx < 0 || idx >= next.length) return;
    if (!cloned.has(idx)) {
      cloned.add(idx);
      next[idx] = cloneTimelineEntry(next[idx]!);
    }
    if (blockIndex !== undefined) {
      const entry = next[idx];
      if (entry?.kind === "assistant" && entry.blocks[blockIndex]) {
        entry.blocks[blockIndex] = { ...entry.blocks[blockIndex]! };
      }
    }
  };

  if (itemId) {
    for (let i = next.length - 1; i >= 0; i--) {
      const entry = next[i]!;
      if (entry.id === itemId) {
        let blockIdx: number | undefined;
        if (ev.type === "item/delta" && entry.kind === "assistant") {
          const kind = typeof data.kind === "string" ? data.kind : "text";
          if (kind === "text" || kind === "reasoning" || kind === "thinking") {
            const blockKind = kind === "text" ? "text" : "reasoning";
            for (let j = entry.blocks.length - 1; j >= 0; j--) {
              if (entry.blocks[j]!.type === blockKind) {
                blockIdx = j;
                break;
              }
            }
          } else if (kind === "tool_arguments") {
            const deltaCid =
              typeof data.tool_call_id === "string"
                ? data.tool_call_id
                : typeof data.call_id === "string"
                  ? data.call_id
                  : "";
            if (deltaCid) {
              const foundIdx = entry.blocks.findIndex(
                (b) => b.type === "tool_call" && b.toolCallId === deltaCid,
              );
              if (foundIdx >= 0) blockIdx = foundIdx;
            }
          }
        }
        ensureCloned(i, blockIdx);
        break;
      }
    }
  }
  const itemObj = data.item as SessionItem | undefined;
  const cid =
    typeof data.tool_call_id === "string"
      ? data.tool_call_id
      : typeof data.call_id === "string"
        ? data.call_id
        : (itemObj?.tool_call_id ?? itemObj?.call_id);
  const effectiveCid =
    typeof cid === "string" && cid
      ? cid
      : (ev.type === "item/delta" && data.kind === "tool_output" && itemId) ||
          ((ev.type === "item/started" || ev.type === "item/completed") &&
            itemObj?.type === "tool_call" &&
            itemId)
        ? itemId
        : undefined;
  if (effectiveCid) {
    const match = findToolCallMatch(next, effectiveCid);
    if (match) ensureCloned(match.entryIndex, match.blockIndex);
  }
  if (ev.type === "item/started" && itemObj?.type === "tool_call") {
    for (let i = next.length - 1; i >= 0; i--) {
      if (next[i]!.kind === "assistant") {
        ensureCloned(i);
        break;
      }
    }
  }
  if (ev.type === "item/completed") {
    const msg = itemObj?.message;
    const resultCallId = msg?.tool_call_id ?? msg?.call_id;
    if (msg?.role === "tool_result" && typeof resultCallId === "string") {
      const match = findToolCallMatch(next, resultCallId);
      if (match) ensureCloned(match.entryIndex, match.blockIndex);
    }
  }

  const res = applyTimelineEvent(next, ev);
  return { next, offsetMismatch: res.offsetMismatch };
}

function applyToolResultToView(
  tool: ToolCallView,
  msg: WireMessage | undefined,
  resultMeta?: Record<string, unknown>,
  resultStatus?: string,
  itemStatus?: string,
): void {
  const isPersistFailed =
    resultStatus === "persist-failed" ||
    resultStatus === "persist_failed" ||
    itemStatus === "persist-failed" ||
    itemStatus === "persist_failed";
  const isError = Boolean(msg?.is_error || resultMeta?.is_error || isPersistFailed);
  const status =
    resultStatus === "denied"
      ? "denied"
      : resultStatus === "cancelled" || itemStatus === "cancelled"
        ? "cancelled"
        : isError || itemStatus === "failed"
          ? "error"
          : "completed";
  tool.status = status;
  tool.isError = isError;
  tool.resultStatus = resultStatus ?? (isPersistFailed ? itemStatus : undefined);
  if (msg) {
    tool.resultText = extractTextFromBlocks(msg.content);
    const imgs = extractImagesFromBlocks(msg.content);
    if (imgs.length > 0) tool.images = imgs;
    if (msg.details && typeof msg.details === "object") {
      tool.details = msg.details;
    }
  }
  if (!tool.details && resultMeta?.details && typeof resultMeta.details === "object") {
    tool.details = resultMeta.details as Record<string, unknown>;
  }
}

function userMessageToTimelineEntry(
  id: string,
  entryId: string | undefined,
  msg: WireMessage,
): TimelineEntry | null {
  // Mirror mare TUI (`ui/transcript.lua`): context_disclosure is injected model context and stays hidden.
  if (msg.context_disclosure) {
    return null;
  }
  if (msg.turn_aborted) {
    return { kind: "notice", id, level: "warning", text: "Interrupted" };
  }
  const text = extractTextFromBlocks(msg.content);
  if (msg.compaction) {
    return { kind: "compaction", id, summary: text || "Conversation compacted" };
  }
  if (msg.notification) {
    const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
    return firstLine ? { kind: "notice", id, level: "info", text: firstLine } : null;
  }
  return {
    kind: "user",
    id,
    entryId,
    text,
    images: extractImagesFromBlocks(msg.content),
    timestamp: msg.timestamp,
  };
}

function normalizeJournalEntries(rawEntries: unknown[]): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  for (let i = 0; i < rawEntries.length; i++) {
    const raw = rawEntries[i] as Record<string, unknown> | undefined;
    if (!raw || typeof raw !== "object") continue;
    const rawEntryId =
      typeof raw.entry_id === "string"
        ? raw.entry_id
        : typeof raw.id === "string"
          ? raw.id
          : undefined;
    const id = rawEntryId ?? `entry-${i}`;

    if (raw.type === "message" && raw.message && typeof raw.message === "object") {
      const msg = raw.message as WireMessage;
      if (msg.role === "user") {
        const entry = userMessageToTimelineEntry(id, rawEntryId, msg);
        if (entry) entries.push(entry);
      } else if (msg.role === "assistant") {
        entries.push({
          kind: "assistant",
          id,
          entryId: rawEntryId,
          streaming: false,
          blocks: messageToBlocks(msg),
          providerId: msg.provider_id,
          modelId: msg.model_id,
          stopReason: msg.stop_reason,
          error: msg.error,
          timestamp: msg.timestamp,
        });
      } else if (msg.role === "tool_result" && typeof (msg.tool_call_id ?? msg.call_id) === "string") {
        const target = findToolCall(entries, (msg.tool_call_id ?? msg.call_id) as string);
        if (target) {
          applyToolResultToView(target, msg);
        }
      }
    } else if (raw.type === "compaction") {
      entries.push({
        kind: "compaction",
        id,
        summary: typeof raw.summary === "string" ? raw.summary : "Conversation compacted",
        tokensBefore: typeof raw.tokens_before === "number" ? raw.tokens_before : undefined,
        tokensAfter: typeof raw.tokens_after === "number" ? raw.tokens_after : undefined,
      });
    } else if (raw.type === "custom") {
      const entry = customEntryToTimelineEntry(id, raw);
      if (entry) entries.push(entry);
    }
  }
  return entries;
}

function customEntryToTimelineEntry(
  id: string,
  raw: Record<string, unknown>,
): TimelineEntry | null {
  if (raw.display === false) return null;
  const customType = typeof raw.custom_type === "string" ? raw.custom_type : undefined;
  const hasVisibleCopy =
    typeof raw.title === "string" ||
    typeof raw.snippet === "string" ||
    typeof raw.text === "string" ||
    typeof raw.summary === "string";
  // Internal journal records use `kind` without `custom_type`, `display: true`, or summary copy.
  if (raw.display !== true && !customType && typeof raw.kind === "string" && !hasVisibleCopy) {
    return null;
  }
  const data = raw.data;
  const dataRec =
    data && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : undefined;
  if (customType === "ui/card" && dataRec && typeof dataRec.markdown === "string") {
    return {
      kind: "notice",
      id,
      level: "info",
      title: typeof dataRec.title === "string" ? dataRec.title : undefined,
      text: dataRec.markdown,
    };
  }
  const title =
    typeof raw.title === "string"
      ? raw.title
      : typeof dataRec?.title === "string"
        ? dataRec.title
        : customType || "Custom entry";
  const text =
    typeof raw.snippet === "string"
      ? raw.snippet
      : typeof raw.text === "string"
        ? raw.text
        : typeof raw.summary === "string"
          ? raw.summary
          : typeof dataRec?.text === "string"
            ? dataRec.text
            : typeof dataRec?.summary === "string"
              ? dataRec.summary
              : typeof dataRec?.markdown === "string"
                ? dataRec.markdown
                : undefined;
  return { kind: "custom", id, customType, title, text, data };
}

export function buildTimelineFromSessionItems(items: SessionItem[]): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  for (const item of items) {
    if (item.type === "user_message" && item.message) {
      const entry = userMessageToTimelineEntry(item.item_id, item.entry_id, item.message);
      if (entry) entries.push(entry);
    } else if (item.type === "assistant_message" && item.message) {
      entries.push({
        kind: "assistant",
        id: item.item_id,
        entryId: item.entry_id,
        streaming: false,
        blocks: messageToBlocks(item.message),
        providerId: item.message.provider_id,
        modelId: item.message.model_id,
        stopReason: item.message.stop_reason,
        error: item.message.error,
        timestamp: item.message.timestamp,
      });
    } else if (item.type === "tool_call") {
      const cid = item.tool_call_id ?? item.call_id ?? item.item_id;
      const existing = findToolCall(entries, cid);
      if (existing) {
        if (item.arguments) existing.arguments = item.arguments;
        applyToolResultToView(existing, item.message, undefined, item.result_status, item.status);
      } else {
        const view: ToolCallView = {
          type: "tool_call",
          toolCallId: cid,
          name: item.name ?? "tool",
          argumentsText: item.arguments ? JSON.stringify(item.arguments) : "",
          arguments: item.arguments,
          status: "completed",
          output: "",
          outputByteOffset: 0,
        };
        applyToolResultToView(view, item.message, undefined, item.result_status, item.status);
        entries.push({ kind: "tool_call", id: item.item_id, tool: view });
      }
    } else if (item.type === "compaction") {
      entries.push({
        kind: "compaction",
        id: item.item_id,
        summary: item.summary ?? "Conversation compacted",
      });
    } else if (item.type === "custom") {
      const entry = customEntryToTimelineEntry(item.item_id, item);
      if (entry) entries.push(entry);
    }
  }
  return entries;
}

export function mergeActiveItemsIntoTimeline(
  entries: TimelineEntry[],
  activeItems: BaselineActiveItem[],
): TimelineEntry[] {
  for (const active of activeItems) {
    if (active.item?.type === "assistant_message") {
      const alreadyPresent = entries.some(
        (e) =>
          e.id === active.item_id ||
          (e.kind === "assistant" &&
            Boolean(active.item?.entry_id) &&
            e.entryId === active.item?.entry_id),
      );
      if (alreadyPresent) continue;
      const blocks: AssistantBlock[] = [];
      for (const blk of active.content ?? []) {
        if (blk.kind === "reasoning" || blk.kind === "thinking") {
          const text = blk.text ?? "";
          blocks.push({
            type: "reasoning",
            text,
            byteOffset: blk.offset ?? blk.byte_offset ?? utf8ByteLength(text),
          });
        } else if (blk.kind === "text") {
          const text = blk.text ?? "";
          blocks.push({
            type: "text",
            text,
            byteOffset: blk.offset ?? blk.byte_offset ?? utf8ByteLength(text),
          });
        } else if (blk.kind === "tool_call" && (blk.id ?? blk.call_id ?? blk.tool_call_id)) {
          const blkId = (blk.id ?? blk.call_id ?? blk.tool_call_id) as string;
          let parsedArgs: Record<string, unknown> | undefined;
          try {
            if (blk.text) parsedArgs = JSON.parse(blk.text) as Record<string, unknown>;
          } catch {
            // Partial JSON arguments during streaming.
          }
          blocks.push({
            type: "tool_call",
            toolCallId: blkId,
            name: blk.name ?? "tool",
            argumentsText: blk.text ?? "",
            arguments: parsedArgs,
            status: "pending",
            output: "",
            outputByteOffset: 0,
          });
        }
      }
      entries.push({
        kind: "assistant",
        id: active.item_id,
        entryId: active.item.entry_id,
        streaming: true,
        blocks,
        providerId: active.item.message?.provider_id,
        modelId: active.item.message?.model_id,
      });
    } else if (active.item?.type === "tool_call") {
      const cid = active.item.tool_call_id ?? active.item.call_id ?? active.item_id;
      const outputBlock = active.content?.find((c) => c.kind === "tool_output");
      const existing = findToolCall(entries, cid);
      if (existing) {
        if (existing.status === "pending" || existing.status === "running") {
          existing.status = "running";
          if (active.item.arguments) existing.arguments = active.item.arguments;
          if (outputBlock) {
            existing.output = outputBlock.text ?? "";
            existing.outputByteOffset =
              outputBlock.offset ?? outputBlock.byte_offset ?? utf8ByteLength(existing.output);
          }
        }
      } else {
        const output = outputBlock?.text ?? "";
        entries.push({
          kind: "tool_call",
          id: active.item_id,
          tool: {
            type: "tool_call",
            toolCallId: cid,
            name: active.item.name ?? "tool",
            argumentsText: active.item.arguments ? JSON.stringify(active.item.arguments) : "",
            arguments: active.item.arguments,
            status: "running",
            output,
            outputByteOffset:
              outputBlock?.offset ?? outputBlock?.byte_offset ?? utf8ByteLength(output),
          },
        });
      }
    }
  }
  return entries;
}

export function buildTimelineFromBaseline(
  rawEntries: unknown[],
  activeItems: BaselineActiveItem[],
): TimelineEntry[] {
  return mergeActiveItemsIntoTimeline(normalizeJournalEntries(rawEntries), activeItems);
}

export interface ApplyEventResult {
  offsetMismatch: boolean;
}

/**
 * Mutate a cloned or mutable timeline array with one live `AgentEventEnvelope`.
 * Returns `{ offsetMismatch: true }` if `item/delta.offset` violates strict stream continuity.
 */
export function applyTimelineEvent(
  entries: TimelineEntry[],
  ev: AgentEventEnvelope,
): ApplyEventResult {
  const data = ev.data ?? {};
  if (ev.type === "item/started") {
    const item = data.item as SessionItem | undefined;
    const itemId = typeof data.item_id === "string" ? data.item_id : undefined;
    if (!item || !itemId) return { offsetMismatch: false };

    if (item.type === "user_message" && item.message) {
      const entry = userMessageToTimelineEntry(itemId, item.entry_id, item.message);
      if (entry && !entries.some((e) => e.id === itemId)) {
        entries.push(entry);
      }
    } else if (item.type === "assistant_message") {
      if (!entries.some((e) => e.id === itemId)) {
        entries.push({
          kind: "assistant",
          id: itemId,
          entryId: item.entry_id,
          turnId: typeof data.turn_id === "string" ? data.turn_id : ev.turn_id ?? undefined,
          streaming: true,
          blocks: [],
          providerId: item.message?.provider_id,
          modelId: item.message?.model_id,
        });
      }
    } else if (item.type === "tool_call") {
      const cid = item.tool_call_id ?? item.call_id ?? itemId;
      const existing = findToolCall(entries, cid);
      const nextStatus = item.status === "pending" ? "pending" : "running";
      if (existing) {
        existing.status = nextStatus;
        if (item.name) existing.name = item.name;
        if (item.arguments) {
          existing.arguments = item.arguments;
          existing.argumentsText = JSON.stringify(item.arguments);
        }
      } else {
        const lastAssistant = [...entries]
          .reverse()
          .find((e): e is Extract<TimelineEntry, { kind: "assistant" }> => e.kind === "assistant");
        const toolView: ToolCallView = {
          type: "tool_call",
          toolCallId: cid,
          name: item.name ?? "tool",
          argumentsText: item.arguments ? JSON.stringify(item.arguments) : "",
          arguments: item.arguments,
          status: nextStatus,
          output: "",
          outputByteOffset: 0,
        };
        if (lastAssistant) {
          lastAssistant.blocks.push(toolView);
        } else {
          entries.push({ kind: "tool_call", id: itemId, tool: toolView });
        }
      }
    } else if (item.type === "compaction") {
      if (!entries.some((e) => e.id === itemId)) {
        entries.push({
          kind: "compaction",
          id: itemId,
          summary: item.summary ?? "Compacting conversation...",
        });
      }
    } else if (item.type === "custom") {
      if (!entries.some((e) => e.id === itemId)) {
        const entry = customEntryToTimelineEntry(itemId, item);
        if (entry) entries.push(entry);
      }
    }
    return { offsetMismatch: false };
  }

  if (ev.type === "item/delta") {
    const itemId = typeof data.item_id === "string" ? data.item_id : "";
    const kind = typeof data.kind === "string" ? data.kind : "";
    const delta = typeof data.delta === "string" ? data.delta : "";
    const offset =
      typeof data.offset === "number"
        ? data.offset
        : typeof data.byte_offset === "number"
          ? data.byte_offset
          : 0;

    if (kind === "text" || kind === "reasoning" || kind === "thinking") {
      const blockKind: "text" | "reasoning" = kind === "text" ? "text" : "reasoning";
      const assistant = entries.find(
        (e): e is Extract<TimelineEntry, { kind: "assistant" }> =>
          e.kind === "assistant" && e.id === itemId,
      );
      if (!assistant) return { offsetMismatch: false };
      let target: Extract<AssistantBlock, { type: "text" | "reasoning" }> | undefined;
      for (let i = assistant.blocks.length - 1; i >= 0; i--) {
        const b = assistant.blocks[i]!;
        if (b.type === blockKind) {
          target = b;
          break;
        }
      }
      if (!target) {
        if (offset !== 0) return { offsetMismatch: true };
        const created: Extract<AssistantBlock, { type: "text" | "reasoning" }> =
          blockKind === "reasoning"
            ? { type: "reasoning", text: "", byteOffset: 0, startedAtMs: Date.now() }
            : { type: "text", text: "", byteOffset: 0 };
        assistant.blocks.push(created);
        target = created;
      }
      if (offset < target.byteOffset) {
        // Duplicate delta already covered before snapshot cut.
        return { offsetMismatch: false };
      }
      if (offset > target.byteOffset) {
        return { offsetMismatch: true };
      }
      target.text += delta;
      target.byteOffset += utf8ByteLength(delta);
      return { offsetMismatch: false };
    }

    if (kind === "tool_arguments") {
      const assistant = entries.find(
        (e): e is Extract<TimelineEntry, { kind: "assistant" }> =>
          e.kind === "assistant" && e.id === itemId,
      );
      const cid =
        typeof data.tool_call_id === "string"
          ? data.tool_call_id
          : typeof data.call_id === "string"
            ? data.call_id
            : "";
      if (!assistant || !cid) return { offsetMismatch: false };
      const toolName =
        typeof data.name === "string"
          ? data.name
          : typeof data.tool_name === "string"
            ? data.tool_name
            : undefined;
      let tool = assistant.blocks.find(
        (b): b is ToolCallView => b.type === "tool_call" && b.toolCallId === cid,
      );
      if (!tool) {
        tool = {
          type: "tool_call",
          toolCallId: cid,
          name: toolName || "tool",
          argumentsText: "",
          status: "pending",
          output: "",
          outputByteOffset: 0,
        };
        assistant.blocks.push(tool);
      } else if (toolName && tool.name === "tool") {
        tool.name = toolName;
      }
      tool.argumentsText += delta;
      try {
        tool.arguments = JSON.parse(tool.argumentsText) as Record<string, unknown>;
      } catch {
        // Partial JSON while streaming.
      }
      return { offsetMismatch: false };
    }

    if (kind === "tool_output") {
      const cid =
        typeof data.tool_call_id === "string"
          ? data.tool_call_id
          : typeof data.call_id === "string"
            ? data.call_id
            : itemId;
      const tool = findToolCall(entries, cid);
      if (!tool) return { offsetMismatch: false };
      const partial = data.partial as Record<string, unknown> | undefined;
      if (partial && typeof partial.output === "string") {
        tool.output = partial.output;
        tool.outputByteOffset = offset + utf8ByteLength(delta);
      } else if (delta) {
        if (offset === 0 && tool.outputByteOffset === 0) {
          tool.output = delta;
        } else if (offset >= tool.outputByteOffset) {
          tool.output += delta;
        }
        tool.outputByteOffset = Math.max(tool.outputByteOffset, offset + utf8ByteLength(delta));
      }
      return { offsetMismatch: false };
    }

    return { offsetMismatch: false };
  }

  if (ev.type === "item/completed") {
    const item = data.item as SessionItem | undefined;
    const itemId = typeof data.item_id === "string" ? data.item_id : "";
    const status = typeof data.status === "string" ? data.status : "completed";
    if (!item) return { offsetMismatch: false };

    if (item.type === "user_message" && item.message) {
      const converted = userMessageToTimelineEntry(itemId, item.entry_id, item.message);
      const existingIdx = entries.findIndex((e) => e.id === itemId);
      if (!converted) {
        if (existingIdx >= 0) entries.splice(existingIdx, 1);
      } else if (existingIdx >= 0) {
        entries[existingIdx] = converted;
      } else {
        entries.push(converted);
      }
      return { offsetMismatch: false };
    }

    if (item.type === "assistant_message") {
      const existingIdx = entries.findIndex((e) => e.kind === "assistant" && e.id === itemId);
      const msg = item.message;
      const finalizedBlocks = msg ? messageToBlocks(msg) : [];
      if (existingIdx >= 0) {
        const current = entries[existingIdx] as Extract<TimelineEntry, { kind: "assistant" }>;
        let reasoningIdx = 0;
        const prevReasoning = current.blocks.filter(
          (b): b is Extract<AssistantBlock, { type: "reasoning" }> => b.type === "reasoning",
        );
        // Preserve live tool_call state and measured reasoning durations.
        const mergedBlocks = finalizedBlocks.map((blk) => {
          if (blk.type === "reasoning") {
            const prev = prevReasoning[reasoningIdx++];
            if (prev?.startedAtMs !== undefined) {
              return { ...blk, durationMs: prev.durationMs ?? Math.max(0, Date.now() - prev.startedAtMs) };
            }
            return blk;
          }
          if (blk.type !== "tool_call") return blk;
          const prev = current.blocks.find(
            (b): b is ToolCallView => b.type === "tool_call" && b.toolCallId === blk.toolCallId,
          );
          if (!prev) return { ...blk, status: "pending" as const };
          return {
            ...prev,
            name: blk.name && blk.name !== "tool" ? blk.name : prev.name,
            arguments: blk.arguments ?? prev.arguments,
            argumentsText: blk.argumentsText || prev.argumentsText,
          };
        });
        entries[existingIdx] = {
          ...current,
          entryId: item.entry_id ?? current.entryId,
          streaming: false,
          blocks: mergedBlocks.length > 0 ? mergedBlocks : current.blocks,
          providerId: msg?.provider_id ?? current.providerId,
          modelId: msg?.model_id ?? current.modelId,
          stopReason: msg?.stop_reason,
          error: msg?.error,
        };
      } else if (msg) {
        entries.push({
          kind: "assistant",
          id: itemId,
          entryId: item.entry_id,
          streaming: false,
          blocks: finalizedBlocks,
          providerId: msg.provider_id,
          modelId: msg.model_id,
          stopReason: msg.stop_reason,
          error: msg.error,
        });
      }
    } else if (item.type === "tool_call") {
      const cid = item.tool_call_id ?? item.call_id ?? itemId;
      const target = findToolCall(entries, cid);
      const resultMeta =
        item.result && typeof item.result === "object"
          ? (item.result as Record<string, unknown>)
          : undefined;
      if (target) {
        if (item.name) target.name = item.name;
        if (item.arguments) target.arguments = item.arguments;
        applyToolResultToView(target, item.message, resultMeta, item.result_status, status);
      } else {
        const view: ToolCallView = {
          type: "tool_call",
          toolCallId: cid,
          name: item.name ?? "tool",
          argumentsText: item.arguments ? JSON.stringify(item.arguments) : "",
          arguments: item.arguments,
          status: "completed",
          output: "",
          outputByteOffset: 0,
        };
        applyToolResultToView(view, item.message, resultMeta, item.result_status, status);
        entries.push({ kind: "tool_call", id: itemId, tool: view });
      }
    } else if (item.type === "compaction") {
      const idx = entries.findIndex((e) => e.kind === "compaction" && e.id === itemId);
      const next: TimelineEntry = {
        kind: "compaction",
        id: itemId,
        summary: item.summary ?? "Conversation compacted",
      };
      if (idx >= 0) entries[idx] = next;
      else entries.push(next);
    } else if (item.type === "custom") {
      const next = customEntryToTimelineEntry(itemId, item);
      const idx = entries.findIndex((e) => e.id === itemId);
      if (!next) {
        if (idx >= 0) entries.splice(idx, 1);
      } else if (idx >= 0) {
        entries[idx] = next;
      } else {
        entries.push(next);
      }
    }
    return { offsetMismatch: false };
  }

  if (ev.type === "ui/card") {
    const id = typeof data.card_id === "string" ? data.card_id : `card-${ev.seq}`;
    if (!entries.some((e) => e.id === id)) {
      entries.push({
        kind: "notice",
        id,
        level: "info",
        title: typeof data.title === "string" ? data.title : undefined,
        text: typeof data.markdown === "string" ? data.markdown : "",
      });
    }
  } else if (ev.type === "ui/print") {
    const id = `print-${ev.seq}`;
    if (!entries.some((e) => e.id === id)) {
      const text =
        typeof data.text === "string"
          ? data.text
          : Array.isArray(data.lines)
            ? (data.lines as string[]).join("\n")
            : "";
      entries.push({
        kind: "print",
        id,
        text,
        node: data.node as WireNode | undefined,
      });
    }
  } else if (
    ev.type === "turn/completed" &&
    (data.status === "failed" || data.status === "error" || Boolean(data.error))
  ) {
    const rawErr = data.error;
    const msg =
      typeof rawErr === "string"
        ? rawErr
        : rawErr && typeof rawErr === "object" && typeof (rawErr as { message?: unknown }).message === "string"
          ? (rawErr as { message: string }).message
          : typeof data.error_kind === "string"
            ? data.error_kind
            : "Turn failed";
    entries.push({
      kind: "notice",
      id: `turn-err-${ev.seq}`,
      level: "error",
      title: "Turn failed",
      text: msg,
    });
  }

  return { offsetMismatch: false };
}
