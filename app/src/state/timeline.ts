import { utf8ByteLength, type WireNode } from "@mare-web/node-renderer";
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
      attachedFiles?: UserAttachedFile[];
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
  opts?: ApplyEventOptions,
): { next: TimelineEntry[] } & ApplyEventResult {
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
            const lastIdx = entry.blocks.length - 1;
            if (lastIdx >= 0 && entry.blocks[lastIdx]!.type === blockKind) {
              blockIdx = lastIdx;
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
            (!itemObj || itemObj.type === "tool_call") &&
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

  const res = applyTimelineEvent(next, ev, opts);
  // Entry mutations always go through `ensureCloned`; array-level changes (push/splice/replace,
  // e.g. compact/completed) show up as length or identity differences. Neither means no-op, so
  // keep the previous reference and spare downstream memos a recompute.
  if (cloned.size === 0 && next.length === entries.length && next.every((e, i) => e === entries[i])) {
    return { next: entries, ...res };
  }
  return { next, ...res };
}

function applyToolResultToView(
  tool: ToolCallView,
  msg: WireMessage | undefined,
  resultMeta?: Record<string, unknown>,
  resultStatus?: string,
  itemStatus?: string,
  payloadTruncated = false,
): void {
  const isPersistFailed =
    resultStatus === "persist-failed" ||
    resultStatus === "persist_failed" ||
    itemStatus === "persist-failed" ||
    itemStatus === "persist_failed";
  const isError = Boolean(msg?.is_error || resultMeta?.is_error || isPersistFailed);
  const status =
    resultStatus === "denied" || itemStatus === "denied"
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
    const nextResultText = extractTextFromBlocks(msg.content);
    const hasTruncatedBlock =
      payloadTruncated ||
      Boolean((msg as { truncated?: unknown }).truncated) ||
      Boolean(
        Array.isArray(msg.content) &&
          msg.content.some((b) => Boolean((b as { truncated?: unknown } | undefined)?.truncated)),
      );
    if (!hasTruncatedBlock || !tool.output || nextResultText.length >= tool.output.length) {
      tool.resultText = nextResultText;
    }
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

export function extractUserMessageContent(content: ContentBlock[] | string | undefined): {
  text: string;
  attachedFiles: UserAttachedFile[];
} {
  if (typeof content === "string") {
    return { text: content, attachedFiles: [] };
  }
  if (!Array.isArray(content)) {
    return { text: "", attachedFiles: [] };
  }
  const textParts: string[] = [];
  const attachedFiles: UserAttachedFile[] = [];
  const seen = new Set<string>();
  const addFile = (file: UserAttachedFile) => {
    const key = `${file.kind === "attached_file" ? "a" : "f"}:${file.label}`;
    if (!seen.has(key)) {
      seen.add(key);
      attachedFiles.push(file);
    }
  };

  for (let i = 0; i < content.length; i += 1) {
    const b = content[i];
    if (!b) continue;
    if (b.type === "file" || b.type === "mention") {
      const label =
        (typeof b.name === "string" && b.name.trim()) ||
        (typeof b.path === "string" && b.path.trim()) ||
        "";
      if (label) {
        addFile({ label, kind: "file" });
      }
      continue;
    }
    if (b.type === "text" && typeof b.text === "string") {
      const standalone = parseUserAttachedFiles(b.text, { allowFileTags: true });
      const isHostFilePart =
        standalone.files.length > 0 &&
        standalone.displayText === "" &&
        (standalone.files.some((f) => f.kind === "attached_file") || (i > 0 && content.length > 1));
      if (isHostFilePart) {
        for (const f of standalone.files) addFile(f);
        continue;
      }
      const parsed = parseUserAttachedFiles(b.text, { allowFileTags: false });
      for (const f of parsed.files) addFile(f);
      if (parsed.displayText) {
        textParts.push(parsed.displayText);
      }
    }
  }
  return { text: textParts.join("\n"), attachedFiles };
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
  if (msg.compaction) {
    const text = extractTextFromBlocks(msg.content);
    return { kind: "compaction", id, summary: text || "Conversation compacted" };
  }
  if (msg.notification) {
    const text = extractTextFromBlocks(msg.content);
    const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
    return firstLine ? { kind: "notice", id, level: "info", text: firstLine } : null;
  }
  const extracted = extractUserMessageContent(msg.content);
  return {
    kind: "user",
    id,
    entryId,
    text: extracted.text,
    attachedFiles: extracted.attachedFiles,
    images: extractImagesFromBlocks(msg.content),
    timestamp: msg.timestamp,
  };
}

export interface BaselineProjectionOptions {
  hasLeafEntryId?: boolean;
  leafEntryId?: string | null;
  turnActive?: boolean;
}

function isTreeJournalEntry(raw: Record<string, unknown>): boolean {
  return raw.type === "message" || raw.type === "compaction" || raw.type === "branch_summary";
}

function resolveJournalEntryId(raw: Record<string, unknown>): string | undefined {
  if (typeof raw.entry_id === "string" && raw.entry_id.length > 0) return raw.entry_id;
  if (typeof raw.id === "string" && raw.id.length > 0) return raw.id;
  return undefined;
}

/**
 * Project raw journal entries to the active `/rewind` / `/tree` branch:
 * walks `parent_entry_id` from `opts.leafEntryId` (or replayed `{ type: "leaf" }` markers),
 * attaches `custom` records on active branch ancestors, handles rewind-to-root (`leaf: null`)
 * and partial tail cuts cleanly, and falls back linearly when entries carry no tree structure.
 */
export function projectBranchJournalEntries(
  rawEntries: unknown[],
  opts?: BaselineProjectionOptions,
): unknown[] {
  const treeById = new Map<string, { index: number; raw: Record<string, unknown> }>();
  const inheritedLeafByIdx = new Array<string | null>(rawEntries.length).fill(null);
  let observedLeaf: string | null = null;
  let sawLeafMarker = false;
  let hasParentLinks = false;

  for (let i = 0; i < rawEntries.length; i++) {
    const raw = rawEntries[i] as Record<string, unknown> | undefined;
    if (!raw || typeof raw !== "object") continue;
    inheritedLeafByIdx[i] = observedLeaf;

    if (raw.type === "leaf") {
      sawLeafMarker = true;
      observedLeaf =
        typeof raw.target_entry_id === "string" && raw.target_entry_id.length > 0
          ? raw.target_entry_id
          : null;
      continue;
    }

    if (isTreeJournalEntry(raw)) {
      const eid = resolveJournalEntryId(raw);
      if (typeof raw.parent_entry_id === "string" && raw.parent_entry_id.length > 0) {
        hasParentLinks = true;
      }
      if (eid) {
        treeById.set(eid, { index: i, raw });
        observedLeaf = eid;
      }
    }
  }

  const hasExplicitLeaf = Boolean(opts?.hasLeafEntryId);
  if (!sawLeafMarker && !hasParentLinks && !hasExplicitLeaf) {
    return rawEntries;
  }

  const targetLeaf = hasExplicitLeaf
    ? typeof opts?.leafEntryId === "string" && opts.leafEntryId.length > 0
      ? opts.leafEntryId
      : null
    : observedLeaf;

  const activeIndices = new Set<number>();
  const activeIds = new Set<string>();
  const visited = new Set<string>();

  if (targetLeaf !== null) {
    let curId: string | null = targetLeaf;
    while (curId) {
      if (visited.has(curId)) break;
      visited.add(curId);
      const node = treeById.get(curId);
      if (!node) break;
      activeIndices.add(node.index);
      activeIds.add(curId);
      const rawParent = node.raw.parent_entry_id;
      if (typeof rawParent === "string" && rawParent.length > 0) {
        curId = rawParent;
      } else {
        break;
      }
    }
  }

  const kept: unknown[] = [];
  for (let i = 0; i < rawEntries.length; i++) {
    const raw = rawEntries[i] as Record<string, unknown> | undefined;
    if (!raw || typeof raw !== "object") continue;
    if (activeIndices.has(i)) {
      kept.push(raw);
      continue;
    }
    if (raw.type === "custom") {
      if ("at_entry_id" in raw) {
        const at = raw.at_entry_id;
        if (at === false || (typeof at === "string" && at.length > 0 && activeIds.has(at))) {
          kept.push(raw);
        }
        continue;
      }
      if ("parent_entry_id" in raw) {
        const parent = raw.parent_entry_id;
        if (typeof parent === "string" && parent.length > 0 && activeIds.has(parent)) {
          kept.push(raw);
        }
        continue;
      }
      const inherited = inheritedLeafByIdx[i];
      if (inherited !== null && activeIds.has(inherited)) {
        kept.push(raw);
      } else if (inherited === null && !sawLeafMarker && targetLeaf !== null) {
        kept.push(raw);
      }
    }
  }
  return kept;
}

function markUnresolvedToolCallsPending(entries: TimelineEntry[], resolvedToolIds: ReadonlySet<string>): void {
  for (const entry of entries) {
    if (entry.kind === "tool_call") {
      if (!resolvedToolIds.has(entry.tool.toolCallId) && entry.tool.status === "completed") {
        entry.tool.status = "pending";
      }
    } else if (entry.kind === "assistant") {
      for (const blk of entry.blocks) {
        if (blk.type === "tool_call" && !resolvedToolIds.has(blk.toolCallId) && blk.status === "completed") {
          blk.status = "pending";
        }
      }
    }
  }
}

function normalizeJournalEntries(
  rawEntries: unknown[],
  opts?: BaselineProjectionOptions,
): TimelineEntry[] {
  const projected = projectBranchJournalEntries(rawEntries, opts);
  const entries: TimelineEntry[] = [];
  const resolvedToolIds = new Set<string>();
  for (let i = 0; i < projected.length; i++) {
    const raw = projected[i] as Record<string, unknown> | undefined;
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
        const tcId = (msg.tool_call_id ?? msg.call_id) as string;
        resolvedToolIds.add(tcId);
        const target = findToolCall(entries, tcId);
        if (target) {
          applyToolResultToView(target, msg);
        }
      }
    } else if (raw.type === "compaction") {
      entries.push(compactionEntryFromRecord(id, raw));
    } else if (raw.type === "custom") {
      const entry = customEntryToTimelineEntry(id, raw);
      if (entry) entries.push(entry);
    }
  }
  if (opts?.turnActive) {
    markUnresolvedToolCallsPending(entries, resolvedToolIds);
  }
  return entries;
}

function compactionEntryFromRecord(
  id: string,
  raw: Record<string, unknown>,
  defaultSummary = "Conversation compacted",
): Extract<TimelineEntry, { kind: "compaction" }> {
  return {
    kind: "compaction",
    id,
    summary: typeof raw.summary === "string" ? raw.summary : defaultSummary,
    tokensBefore: typeof raw.tokens_before === "number" ? raw.tokens_before : undefined,
    tokensAfter: typeof raw.tokens_after === "number" ? raw.tokens_after : undefined,
  };
}

function customEntryToTimelineEntry(
  id: string,
  raw: Record<string, unknown>,
): TimelineEntry | null {
  if (raw.display === false) return null;
  // Persisted `ui.card(..., { persist = true })` records carry `kind: "ui/card"` and no `custom_type`.
  const customType =
    typeof raw.custom_type === "string" ? raw.custom_type : raw.kind === "ui/card" ? "ui/card" : undefined;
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

/**
 * With `hasOlder`, `items` is a page that may start between an assistant message and its tool
 * calls. Those calls then form an assistant row under the message's own id, so the row keeps its
 * identity when the page with the message is put before it.
 */
export function buildTimelineFromSessionItems(
  items: SessionItem[],
  opts?: { turnActive?: boolean; hasOlder?: boolean },
): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  const resolvedToolIds = new Set<string>();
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
      const hasTerminal =
        Boolean(item.message) ||
        Boolean(item.result_status) ||
        item.status === "completed" ||
        item.status === "error" ||
        item.status === "denied" ||
        item.status === "cancelled";
      if (hasTerminal) {
        resolvedToolIds.add(cid);
      }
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
          status: opts?.turnActive && !hasTerminal ? "pending" : "completed",
          output: "",
          outputByteOffset: 0,
        };
        applyToolResultToView(view, item.message, undefined, item.result_status, item.status);
        const first = entries[0];
        if (opts?.hasOlder && item.entry_id && !first) {
          entries.push({
            kind: "assistant",
            id: item.entry_id,
            entryId: item.entry_id,
            streaming: false,
            blocks: [view],
            stopReason: "tool_use",
          });
        } else if (opts?.hasOlder && first?.kind === "assistant" && first.id === item.entry_id) {
          first.blocks.push(view);
        } else {
          entries.push({ kind: "tool_call", id: item.item_id, tool: view });
        }
      }
    } else if (item.type === "compaction") {
      entries.push(compactionEntryFromRecord(item.item_id, item));
    } else if (item.type === "custom" || item.type === "record") {
      const entry = customEntryToTimelineEntry(item.item_id, item);
      if (entry) entries.push(entry);
    }
  }
  if (opts?.turnActive) {
    markUnresolvedToolCallsPending(entries, resolvedToolIds);
  }
  return entries;
}

export function mergeActiveItemsIntoTimeline(
  entries: TimelineEntry[],
  activeItems: BaselineActiveItem[],
): TimelineEntry[] {
  for (const active of activeItems) {
    const rawItem = active.item as (SessionItem & { role?: unknown }) | undefined;
    if (rawItem?.type === "assistant_message" || (!rawItem?.type && rawItem?.role === "assistant")) {
      const alreadyPresent = entries.some(
        (e) =>
          e.id === active.item_id ||
          (e.kind === "assistant" &&
            Boolean(rawItem.entry_id) &&
            e.entryId === rawItem.entry_id),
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
        entryId: rawItem.entry_id,
        streaming: true,
        blocks,
        providerId: rawItem.message?.provider_id,
        modelId: rawItem.message?.model_id,
      });
    } else if (rawItem?.type === "tool_call") {
      const cid = rawItem.tool_call_id ?? rawItem.call_id ?? active.item_id;
      const outputBlock = active.content?.find((c) => c.kind === "tool_output");
      const existing = findToolCall(entries, cid);
      const hasOutput = Boolean(outputBlock?.text && outputBlock.text.length > 0);
      if (existing) {
        const unresolved =
          existing.status === "pending" ||
          existing.status === "running" ||
          (existing.status === "completed" &&
            !existing.resultStatus &&
            existing.resultText === undefined &&
            existing.details === undefined &&
            existing.isError === undefined);
        if (unresolved) {
          existing.status = hasOutput || rawItem.status === "running" ? "running" : "pending";
          if (rawItem.arguments) existing.arguments = rawItem.arguments;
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
            name: rawItem.name ?? "tool",
            argumentsText: rawItem.arguments ? JSON.stringify(rawItem.arguments) : "",
            arguments: rawItem.arguments,
            status: hasOutput || rawItem.status === "running" ? "running" : rawItem.status === "pending" ? "pending" : "running",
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
  opts?: BaselineProjectionOptions,
): TimelineEntry[] {
  return mergeActiveItemsIntoTimeline(normalizeJournalEntries(rawEntries, opts), activeItems);
}

export interface ApplyEventOptions {
  /** `entries` do not reach back to the start of the history. */
  hasOlder?: boolean;
}

export interface ApplyEventResult {
  offsetMismatch: boolean;
  /** With `hasOlder`: the result belongs to a tool call before `entries`; nothing was applied. */
  unknownCall?: boolean;
}

/**
 * Mutate a cloned or mutable timeline array with one live `AgentEventEnvelope`.
 * Returns `{ offsetMismatch: true }` if `item/delta.offset` violates strict stream continuity.
 */
function endsWithClosingBrace(text: string): boolean {
  for (let i = text.length - 1; i >= 0; i--) {
    const ch = text.charCodeAt(i);
    // space, \t, \n, \r
    if (ch === 32 || ch === 9 || ch === 10 || ch === 13) continue;
    return ch === 125; // "}"
  }
  return false;
}

export function applyTimelineEvent(
  entries: TimelineEntry[],
  ev: AgentEventEnvelope,
  opts?: ApplyEventOptions,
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
        entries.push(compactionEntryFromRecord(itemId, item, "Compacting conversation..."));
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
      // Cumulative byte offsets per (item, kind) stay continuous across interleaved blocks.
      let expectedOffset = 0;
      for (const b of assistant.blocks) {
        if (b.type === blockKind) {
          expectedOffset += b.byteOffset;
        }
      }
      if (offset < expectedOffset) {
        // Duplicate delta already covered before snapshot cut.
        return { offsetMismatch: false };
      }
      if (offset > expectedOffset) {
        return { offsetMismatch: true };
      }
      const lastBlock = assistant.blocks[assistant.blocks.length - 1];
      let target: Extract<AssistantBlock, { type: "text" | "reasoning" }>;
      if (lastBlock && lastBlock.type === blockKind) {
        target = lastBlock;
      } else {
        target =
          blockKind === "reasoning"
            ? { type: "reasoning", text: "", byteOffset: 0, startedAtMs: Date.now() }
            : { type: "text", text: "", byteOffset: 0 };
        assistant.blocks.push(target);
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
      // Only a complete JSON object can parse; skip the O(n) parse on every partial chunk.
      if (endsWithClosingBrace(tool.argumentsText)) {
        try {
          tool.arguments = JSON.parse(tool.argumentsText) as Record<string, unknown>;
        } catch {
          // Partial JSON while streaming.
        }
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
    const payloadTruncated = Boolean(
      (data as { truncated?: unknown }).truncated ||
        (item as { truncated?: unknown } | undefined)?.truncated ||
        (item?.message as { truncated?: unknown } | undefined)?.truncated,
    );
    if (!item) {
      // Bounded wire events (`item_omitted: true`) still need to finalize active items by `item_id`.
      if (itemId) {
        const existingEntry = entries.find((e) => e.id === itemId);
        if (existingEntry?.kind === "assistant") {
          existingEntry.streaming = false;
          if ((status === "failed" || status === "cancelled") && !existingEntry.stopReason) {
            existingEntry.stopReason = status;
          }
        } else if (existingEntry?.kind === "tool_call") {
          applyToolResultToView(existingEntry.tool, undefined, undefined, undefined, status, payloadTruncated);
        } else {
          const cid =
            typeof data.tool_call_id === "string"
              ? data.tool_call_id
              : typeof data.call_id === "string"
                ? data.call_id
                : itemId;
          const target = findToolCall(entries, cid);
          if (target) {
            applyToolResultToView(target, undefined, undefined, undefined, status, payloadTruncated);
          }
        }
      }
      return { offsetMismatch: false };
    }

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
      const acceptEmptyBlocks =
        Boolean(msg) &&
        !payloadTruncated &&
        (status === "cancelled" ||
          status === "failed" ||
          item.status === "cancelled" ||
          item.status === "failed" ||
          msg?.stop_reason === "aborted" ||
          msg?.stop_reason === "error");
      if (existingIdx >= 0) {
        const current = entries[existingIdx] as Extract<TimelineEntry, { kind: "assistant" }>;
        let reasoningIdx = 0;
        let textIdx = 0;
        const prevReasoning = current.blocks.filter(
          (b): b is Extract<AssistantBlock, { type: "reasoning" }> => b.type === "reasoning",
        );
        const prevTexts = current.blocks.filter(
          (b): b is Extract<AssistantBlock, { type: "text" }> => b.type === "text",
        );
        const rawTextBlocksTruncated: boolean[] = [];
        const rawReasoningTruncated: boolean[] = [];
        for (const rawBlock of msg?.content ?? []) {
          if (!rawBlock || typeof rawBlock !== "object") continue;
          const isBlockTruncated = Boolean((rawBlock as { truncated?: unknown }).truncated);
          if (rawBlock.type === "text" && typeof rawBlock.text === "string") {
            rawTextBlocksTruncated.push(payloadTruncated || isBlockTruncated);
          } else if (
            (rawBlock.type === "reasoning" || rawBlock.type === "thinking") &&
            typeof (rawBlock.text ?? rawBlock.reasoning) === "string"
          ) {
            rawReasoningTruncated.push(payloadTruncated || isBlockTruncated);
          }
        }
        // Preserve live tool_call state, measured reasoning durations, and richer streamed text when payload is truncated.
        const mergedBlocks = finalizedBlocks.map((blk) => {
          if (blk.type === "reasoning") {
            const idx = reasoningIdx++;
            const prev = prevReasoning[idx];
            const durationMs =
              prev?.startedAtMs !== undefined
                ? (prev.durationMs ?? Math.max(0, Date.now() - prev.startedAtMs))
                : prev?.durationMs;
            if (prev && rawReasoningTruncated[idx] && prev.text.length > blk.text.length) {
              return durationMs !== undefined ? { ...prev, durationMs } : { ...prev };
            }
            return durationMs !== undefined ? { ...blk, durationMs } : blk;
          }
          if (blk.type === "text") {
            const idx = textIdx++;
            const prev = prevTexts[idx];
            if (prev && rawTextBlocksTruncated[idx] && prev.text.length > blk.text.length) {
              return { ...prev };
            }
            return blk;
          }
          const prev = current.blocks.find(
            (b): b is ToolCallView => b.type === "tool_call" && b.toolCallId === blk.toolCallId,
          );
          if (!prev) return { ...blk, status: "pending" as const };
          return {
            ...prev,
            name: blk.name && blk.name !== "tool" ? blk.name : prev.name,
            arguments: payloadTruncated && prev.arguments ? prev.arguments : (blk.arguments ?? prev.arguments),
            argumentsText:
              payloadTruncated && prev.argumentsText.length > blk.argumentsText.length
                ? prev.argumentsText
                : blk.argumentsText || prev.argumentsText,
          };
        });
        const nextBlocks =
          mergedBlocks.length > 0 || acceptEmptyBlocks ? mergedBlocks : current.blocks;
        const nextError = msg?.error;
        if (acceptEmptyBlocks && nextBlocks.length === 0 && !nextError && !item.entry_id) {
          entries.splice(existingIdx, 1);
        } else {
          entries[existingIdx] = {
            ...current,
            entryId: item.entry_id ?? current.entryId,
            streaming: false,
            blocks: nextBlocks,
            providerId: msg?.provider_id ?? current.providerId,
            modelId: msg?.model_id ?? current.modelId,
            stopReason: msg?.stop_reason,
            error: nextError,
          };
        }
      } else if (msg) {
        if (acceptEmptyBlocks && finalizedBlocks.length === 0 && !msg.error && !item.entry_id) {
          return { offsetMismatch: false };
        }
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
        if (item.arguments && (!payloadTruncated || !target.arguments)) {
          target.arguments = item.arguments;
        }
        applyToolResultToView(target, item.message, resultMeta, item.result_status, status, payloadTruncated);
      } else if (opts?.hasOlder) {
        return { offsetMismatch: false, unknownCall: true };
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
        applyToolResultToView(view, item.message, resultMeta, item.result_status, status, payloadTruncated);
        entries.push({ kind: "tool_call", id: itemId, tool: view });
      }
    } else if (item.type === "compaction") {
      const idx = entries.findIndex((e) => e.kind === "compaction" && e.id === itemId);
      const next: TimelineEntry = compactionEntryFromRecord(itemId, item);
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
  } else if (ev.type === "compact/started") {
    const compactId =
      typeof data.compact_id === "string" && data.compact_id ? data.compact_id : `compact-${ev.seq}`;
    if (!entries.some((e) => e.kind === "compaction" && e.id === compactId)) {
      entries.push({
        kind: "compaction",
        id: compactId,
        summary: "Compacting conversation...",
      });
    }
  } else if (ev.type === "compact/completed") {
    const compactId =
      typeof data.compact_id === "string" && data.compact_id ? data.compact_id : `compact-${ev.seq}`;
    const idx = entries.findIndex((e) => e.kind === "compaction" && e.id === compactId);
    const hasChanges = Boolean(data.changed) || data.status === "completed";
    if (
      !hasChanges &&
      (data.cancelled ||
        data.error ||
        data.status === "failed" ||
        data.status === "cancelled" ||
        typeof data.summary !== "string")
    ) {
      if (idx >= 0) entries.splice(idx, 1);
    } else if (hasChanges || typeof data.summary === "string") {
      const nextEntry = compactionEntryFromRecord(compactId, {
        summary: typeof data.summary === "string" ? data.summary : undefined,
        tokens_before: typeof data.tokens_before === "number" ? data.tokens_before : undefined,
        tokens_after: typeof data.tokens_after === "number" ? data.tokens_after : undefined,
      });
      if (idx >= 0) entries[idx] = nextEntry;
      else entries.push(nextEntry);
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

export interface UserAttachedFile {
  label: string;
  kind: "attached_file" | "file";
}

interface FenceMarker {
  char: "`" | "~";
  len: number;
}

/** Match a markdown code fence opening line; optionally require a non-empty info string. */
function matchFenceOpen(line: string, requireInfo: boolean): FenceMarker | null {
  const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!m) {
    return null;
  }
  const marker = m[1]!;
  const info = m[2] ?? "";
  if (requireInfo && !/\S/.test(info)) {
    return null;
  }
  const char = marker[0] as "`" | "~";
  // CommonMark forbids backticks in backtick-fence info strings (avoids matching inline code).
  if (char === "`" && info.includes("`")) {
    return null;
  }
  return { char, len: marker.length };
}

/** Match a bare markdown closing code fence line (` ``` ` or ` ~~~ `). */
function matchFenceClose(line: string): FenceMarker | null {
  const m = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  if (!m) {
    return null;
  }
  const marker = m[1]!;
  return { char: marker[0] as "`" | "~", len: marker.length };
}

interface FenceLineEvent {
  lineStart: number;
  kind: "bare" | "info";
  char: "`" | "~";
  len: number;
}

class FenceIndex {
  private readonly events: FenceLineEvent[];
  private readonly bareDpCache = new Map<string, Int32Array>();

  constructor(text: string) {
    const events: FenceLineEvent[] = [];
    let pos = 0;
    while (pos < text.length) {
      const nlIdx = text.indexOf("\n", pos);
      const lineEnd = nlIdx === -1 ? text.length : nlIdx;
      const nextPos = nlIdx === -1 ? text.length : nlIdx + 1;
      let end = lineEnd;
      if (end > pos && text[end - 1] === "\r") {
        end -= 1;
      }
      const line = text.slice(pos, end);
      if (line.includes("```") || line.includes("~~~")) {
        const bare = matchFenceClose(line);
        if (bare) {
          events.push({ lineStart: pos, kind: "bare", char: bare.char, len: bare.len });
        } else {
          const info = matchFenceOpen(line, true);
          if (info) {
            events.push({ lineStart: pos, kind: "info", char: info.char, len: info.len });
          }
        }
      }
      pos = nextPos;
    }
    this.events = events;
  }

  private getDp(char: "`" | "~", minLen: number): Int32Array {
    const key = `${char}:${minLen}`;
    const cached = this.bareDpCache.get(key);
    if (cached) return cached;

    const events = this.events;
    const n = events.length;
    const dp = new Int32Array(n);
    const bareStacks: Record<"`" | "~", Array<{ idx: number; len: number }>> = {
      "`": [],
      "~": [],
    };

    const findNextMatchingBare = (stack: Array<{ idx: number; len: number }>, targetLen: number): number => {
      for (let k = stack.length - 1; k >= 0; k--) {
        if (stack[k]!.len >= targetLen) {
          return stack[k]!.idx;
        }
      }
      return -1;
    };

    for (let i = n - 1; i >= 0; i--) {
      const ev = events[i]!;
      const nextDp = i + 1 < n ? dp[i + 1]! : 0;
      if (ev.kind === "bare" && ev.char === char && ev.len >= minLen) {
        dp[i] = 1 + nextDp;
      } else {
        const matchIdx = findNextMatchingBare(bareStacks[ev.char], ev.len);
        dp[i] = matchIdx !== -1 && matchIdx + 1 < n ? dp[matchIdx + 1]! : 0;
      }
      if (ev.kind === "bare") {
        const stack = bareStacks[ev.char];
        while (stack.length > 0 && stack[stack.length - 1]!.len <= ev.len) {
          stack.pop();
        }
        stack.push({ idx: i, len: ev.len });
      }
    }

    this.bareDpCache.set(key, dp);
    return dp;
  }

  /** O(log E) cached count of remaining bare fences matching `(char, >= minLen)` from `fromPos`. */
  countRemainingBareFences(fromPos: number, char: "`" | "~", minLen: number): number {
    const events = this.events;
    let lo = 0;
    let hi = events.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (events[mid]!.lineStart < fromPos) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    if (lo >= events.length) return 0;
    return this.getDp(char, minLen)[lo]!;
  }
}

function isStandaloneLineRange(text: string, idx: number, len: number): boolean {
  let i = idx - 1;
  while (i >= 0 && text[i] !== "\n") {
    const ch = text[i]!;
    if (ch !== " " && ch !== "\t") return false;
    i -= 1;
  }
  let j = idx + len;
  while (j < text.length && text[j] !== "\n") {
    const ch = text[j]!;
    if (ch !== " " && ch !== "\t" && ch !== "\r") return false;
    j += 1;
  }
  return true;
}

/**
 * Find the closing `</attached_file>` or `</file>` tag outside nested fenced code blocks
 * inside an attachment body. If a fence inside the attachment was left unclosed, fall back
 * to the last matching closing tag seen before any subsequent attachment opening tag or EOF.
 */
function findAttachmentCloseTag(
  text: string,
  startPos: number,
  closeTag: string,
  isMultiline: boolean,
  fenceIndex: FenceIndex | null,
): number {
  if (!fenceIndex || (!text.includes("```", startPos) && !text.includes("~~~", startPos))) {
    if (!isMultiline) {
      return text.indexOf(closeTag, startPos);
    }
    const openPrefix = closeTag === "</attached_file>" ? "<attached_file" : "<file";
    const standaloneOpenRe =
      closeTag === "</attached_file>"
        ? /^ {0,3}<attached_file\s+name="[^"]*"\s*>[ \t]*\r?$/
        : /^ {0,3}<file\s+path="[^"]*"\s*>[ \t]*\r?$/;
    let searchPos = startPos;
    let openScanPos = startPos;
    let depth = 0;
    while (searchPos < text.length) {
      const idx = text.indexOf(closeTag, searchPos);
      if (idx === -1) return -1;
      if (isStandaloneLineRange(text, idx, closeTag.length)) {
        while (openScanPos < idx) {
          const o = text.indexOf(openPrefix, openScanPos);
          if (o === -1 || o >= idx) break;
          const lineStart = text.lastIndexOf("\n", o - 1) + 1;
          const nlIdx = text.indexOf("\n", o);
          const lineEnd = nlIdx === -1 ? text.length : nlIdx;
          if (standaloneOpenRe.test(text.slice(lineStart, lineEnd))) {
            depth += 1;
          }
          openScanPos = nlIdx === -1 ? text.length : nlIdx + 1;
        }
        if (depth > 0) {
          depth -= 1;
          searchPos = idx + closeTag.length;
          continue;
        }
        return idx;
      }
      searchPos = idx + closeTag.length;
    }
    return -1;
  }
  const anyLineOpenRe = /^ {0,3}(?:<attached_file\s+name="[^"]*"\s*>|<file\s+path="[^"]*"\s*>)/;
  const anyOpenRe = /<attached_file\s+name="[^"]*"\s*>|<file\s+path="[^"]*"\s*>/g;
  let pos = startPos;
  let openFence: FenceMarker | null = null;
  // Tracks a fenced block inside a subsequent attachment while an unclosed outer fence is active.
  let postFallbackFence: FenceMarker | null = null;
  let nestedDepth = 0;
  let lastUnmatchedClose = -1;
  let frozenUnclosedFallback = -1;
  let lastAnyClose = -1;
  let postFallbackOpeners = 0;

  while (pos < text.length) {
    const nlIdx = text.indexOf("\n", pos);
    const lineEnd = nlIdx === -1 ? text.length : nlIdx;
    const nextPos = nlIdx === -1 ? text.length : nlIdx + 1;
    const atLineStart = pos === 0 || text[pos - 1] === "\n";
    let line = text.slice(pos, lineEnd);
    if (line.endsWith("\r")) {
      line = line.slice(0, -1);
    }

    if (atLineStart) {
      if (openFence) {
        const closeMatch = matchFenceClose(line);
        if (frozenUnclosedFallback !== -1 && !postFallbackFence) {
          const candidate = closeMatch ?? matchFenceOpen(line, true);
          if (
            candidate &&
            (nestedDepth > 0 ||
              fenceIndex.countRemainingBareFences(nextPos, candidate.char, candidate.len) % 2 === 1)
          ) {
            postFallbackFence = candidate;
            pos = nextPos;
            continue;
          }
        }
        if (closeMatch) {
          const closesOuter =
            closeMatch.char === openFence.char &&
            closeMatch.len >= openFence.len &&
            (!postFallbackFence ||
              (postFallbackFence.char === openFence.char &&
                openFence.len > postFallbackFence.len));
          if (closesOuter) {
            openFence = null;
            postFallbackFence = null;
            nestedDepth = 0;
            pos = nextPos;
            continue;
          }
          if (
            postFallbackFence &&
            closeMatch.char === postFallbackFence.char &&
            closeMatch.len >= postFallbackFence.len
          ) {
            postFallbackFence = null;
            pos = nextPos;
            continue;
          }
        }
      } else {
        const fence = matchFenceOpen(line, false);
        if (fence) {
          openFence = fence;
          nestedDepth = 0;
          pos = nextPos;
          continue;
        }
      }
    }

    if (!openFence) {
      if (isMultiline) {
        if (atLineStart && anyLineOpenRe.test(line) && frozenUnclosedFallback !== -1) {
          return frozenUnclosedFallback;
        }
        if (line.trim() === closeTag) {
          return pos + line.indexOf(closeTag);
        }
      } else {
        const closeIdx = line.indexOf(closeTag);
        if (closeIdx !== -1) {
          return pos + closeIdx;
        }
      }
      pos = nextPos;
      continue;
    }

    let col = 0;
    while (col < line.length) {
      const closeIdx = line.indexOf(closeTag, col);
      anyOpenRe.lastIndex = col;
      const openMatch = anyOpenRe.exec(line);
      const openIdx = openMatch ? openMatch.index : -1;

      if (closeIdx === -1 && openIdx === -1) {
        break;
      }

      if (closeIdx !== -1 && (openIdx === -1 || closeIdx < openIdx)) {
        const absIdx = pos + closeIdx;
        lastAnyClose = absIdx;
        if (nestedDepth > 0) {
          nestedDepth -= 1;
        } else if (!isMultiline || line.trim() === closeTag) {
          lastUnmatchedClose = absIdx;
        }
        col = closeIdx + closeTag.length;
      } else if (openMatch) {
        const isSameOpen =
          closeTag === "</attached_file>"
            ? openMatch[0].startsWith("<attached_file")
            : openMatch[0].startsWith("<file");
        const isLineStartOpener = atLineStart && anyLineOpenRe.test(line);
        if (lastUnmatchedClose !== -1 && frozenUnclosedFallback === -1) {
          frozenUnclosedFallback = lastUnmatchedClose;
          postFallbackOpeners = 1;
        } else if (frozenUnclosedFallback !== -1 && isLineStartOpener) {
          postFallbackOpeners += 1;
          if (postFallbackOpeners >= 2) {
            return frozenUnclosedFallback;
          }
        }
        if (isSameOpen) {
          nestedDepth += 1;
        }
        col = openIdx + openMatch[0].length;
      }
    }

    pos = nlIdx === -1 ? text.length : nlIdx + 1;
  }

  if (frozenUnclosedFallback !== -1) {
    return frozenUnclosedFallback;
  }
  return lastUnmatchedClose !== -1 ? lastUnmatchedClose : lastAnyClose;
}

/** Find the line end offset after a matching closing code fence for a top-level fenced block, or null if unclosed. */
function findTopLevelFenceClose(text: string, fromPos: number, fence: FenceMarker): number | null {
  let pos = fromPos;
  while (pos < text.length) {
    const nlIdx = text.indexOf("\n", pos);
    const lineEnd = nlIdx === -1 ? text.length : nlIdx;
    const nextPos = nlIdx === -1 ? text.length : nlIdx + 1;
    let line = text.slice(pos, lineEnd);
    if (line.endsWith("\r")) {
      line = line.slice(0, -1);
    }
    const close = matchFenceClose(line);
    if (close && close.char === fence.char && close.len >= fence.len) {
      return nextPos;
    }
    pos = nextPos;
  }
  return null;
}

/** Extract `<attached_file name="...">` and `<file path="...">` blocks outside top-level fenced code blocks into compact attachment pills. */
export function parseUserAttachedFiles(
  text: string,
  opts?: { allowFileTags?: boolean },
): {
  displayText: string;
  files: UserAttachedFile[];
} {
  const allowFileTags = opts?.allowFileTags ?? true;
  if (!text || (!text.includes("<attached_file") && (!allowFileTags || !text.includes("<file")))) {
    return { displayText: text, files: [] };
  }
  const files: UserAttachedFile[] = [];
  const seen = new Set<string>();
  const outParts: string[] = [];
  const lineOpenTagRe = allowFileTags
    ? /^ {0,3}(?:<attached_file\s+name="([^"]*)"\s*>|<file\s+path="([^"]*)"\s*>)/
    : /^ {0,3}<attached_file\s+name="([^"]*)"\s*>/;
  const fenceIndex =
    text.includes("```") || text.includes("~~~") ? new FenceIndex(text) : null;

  let pos = 0;
  while (pos < text.length) {
    const nlIdx = text.indexOf("\n", pos);
    const lineEnd = nlIdx === -1 ? text.length : nlIdx;
    const nextPos = nlIdx === -1 ? text.length : nlIdx + 1;
    const atLineStart = pos === 0 || text[pos - 1] === "\n";

    if (atLineStart) {
      let line = text.slice(pos, lineEnd);
      if (line.endsWith("\r")) {
        line = line.slice(0, -1);
      }
      if (fenceIndex) {
        const fence = matchFenceOpen(line, false);
        if (fence) {
          const closeEnd = findTopLevelFenceClose(text, nextPos, fence);
          if (closeEnd !== null) {
            outParts.push(text.slice(pos, closeEnd));
            pos = closeEnd;
          } else {
            // Unclosed fence marker; keep line and continue scanning so trailing attachments still parse.
            outParts.push(text.slice(pos, nextPos));
            pos = nextPos;
          }
          continue;
        }
      }

      const match = lineOpenTagRe.exec(line);
      if (match) {
        const matchStart = pos;
        const matchEnd = pos + match[0].length;
        const isAttachedFile = match[1] !== undefined;
        const closeTag = isAttachedFile ? "</attached_file>" : "</file>";
        const isMultiline = match[0].length === line.length;
        const closeIdx = findAttachmentCloseTag(
          text,
          matchEnd,
          closeTag,
          isMultiline,
          fenceIndex,
        );
        if (closeIdx !== -1) {
          outParts.push(text.slice(pos, matchStart));
          const rawLabel = ((isAttachedFile ? match[1] : match[2]) ?? "").replace(/&quot;/g, '"');
          const label = rawLabel.trim();
          const kind: UserAttachedFile["kind"] = isAttachedFile ? "attached_file" : "file";
          const keyPrefix = isAttachedFile ? "a" : "f";
          if (label && !seen.has(`${keyPrefix}:${label}`)) {
            seen.add(`${keyPrefix}:${label}`);
            files.push({ label, kind });
          }
          pos = closeIdx + closeTag.length;
          continue;
        }
      }
    }

    outParts.push(text.slice(pos, nextPos));
    pos = nextPos;
  }

  if (files.length === 0) {
    return { displayText: text, files: [] };
  }
  const displayText = outParts.join("").replace(/\n{3,}/g, "\n\n").trim();
  return { displayText, files };
}

/** Index of the first finalized assistant turn in `entries`, or `-1` if no completed turn exists yet. */
export function firstCompletedTurnIndex(entries: readonly TimelineEntry[]): number {
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (
      e.kind === "assistant" &&
      !e.streaming &&
      e.stopReason !== "tool_use" &&
      e.stopReason !== "failed" &&
      e.stopReason !== "cancelled"
    ) {
      return i;
    }
  }
  return -1;
}

/**
 * Whether entry at `index` has a prior completed turn so `session.fork(..., before_item_id)` can succeed.
 * With `hasOlder` the prior turn counts as being in the unloaded part; the server still validates.
 */
export function canForkTimelineEntry(
  entries: readonly TimelineEntry[],
  index: number,
  hasOlder: boolean,
  firstCompletedIdx = firstCompletedTurnIndex(entries),
): boolean {
  if (!hasOlder && (firstCompletedIdx < 0 || index <= firstCompletedIdx)) return false;
  const entry = entries[index];
  if (!entry) return false;
  if (entry.kind === "user") return Boolean(entry.entryId);
  if (entry.kind === "assistant") return !entry.streaming && Boolean(entry.entryId);
  return false;
}

/** Latest forkable user entry for slash `/fork` without explicit target item. */
export function findLastForkableUserEntry(
  entries: readonly TimelineEntry[],
  hasOlder: boolean,
): Extract<TimelineEntry, { kind: "user" }> | null {
  const firstCompletedIdx = firstCompletedTurnIndex(entries);
  if (firstCompletedIdx < 0 && !hasOlder) return null;
  for (let i = entries.length - 1; i > (hasOlder ? -1 : firstCompletedIdx); i--) {
    const e = entries[i]!;
    if (e.kind === "user" && e.entryId) return e;
  }
  return null;
}
