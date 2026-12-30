import type { MareRpcClient } from "../rpc/client";
import type { RpcMethods } from "../rpc/generated";
import type { AgentEventEnvelope, SessionItem } from "../rpc/types";
import { applyTimelineEvent, type AssistantBlock, type TimelineEntry, type ToolCallView } from "./timeline";

/** The loaded part of a session's history: the newest items plus the older pages read so far. */
export interface HistoryWindow {
  sessionId: string;
  epoch: string | null;
  /** `session.list_items` desc cursor of the next older page; null once the start is loaded. */
  olderCursor: string | null;
  loading: boolean;
  /** The last older page failed to load and waits for a retry. */
  error: boolean;
  /** Live results of tool calls that are still in an unread page; applied once it is loaded. */
  lateResults: AgentEventEnvelope[];
}

export interface HistoryPage {
  /** In chronological order. */
  items: SessionItem[];
  olderCursor: string | null;
}

const FIRST_PAGE_ITEMS = 50;
const OLDER_PAGE_ITEMS = 200;

type ListItemsParams = RpcMethods["session.list_items"]["params"];

const WINDOW_ITEM_TYPES: ListItemsParams["types"] = [
  "user_message",
  "assistant_message",
  "tool_call",
  "custom",
  "compaction",
  "record",
];
/** The only journal record kind the timeline shows. */
const WINDOW_RECORD_KINDS = ["ui/card"];

async function readPage(
  rpc: MareRpcClient,
  sessionId: string,
  epoch: string | null,
  limit: number,
  cursor?: string,
): Promise<HistoryPage> {
  const params: ListItemsParams = {
    session_id: sessionId,
    ...(epoch ? { expected_epoch: epoch } : {}),
    branch: "current",
    direction: "desc",
    limit,
    types: WINDOW_ITEM_TYPES,
    record_kinds: WINDOW_RECORD_KINDS,
    ...(cursor ? { cursor } : {}),
  };
  const res = await rpc.call<{ data?: SessionItem[]; next_cursor?: string | null }>("session.list_items", params);
  return { items: (res.data ?? []).slice().reverse(), olderCursor: res.next_cursor ?? null };
}

export function readNewest(rpc: MareRpcClient, sessionId: string, epoch: string | null): Promise<HistoryPage> {
  return readPage(rpc, sessionId, epoch, FIRST_PAGE_ITEMS);
}

export function readOlder(rpc: MareRpcClient, w: HistoryWindow): Promise<HistoryPage> {
  return readPage(rpc, w.sessionId, w.epoch, OLDER_PAGE_ITEMS, w.olderCursor ?? undefined);
}

export function openWindow(page: HistoryPage, sessionId: string, epoch: string | null): HistoryWindow {
  return { sessionId, epoch, olderCursor: page.olderCursor, loading: false, error: false, lateResults: [] };
}

export function hasOlder(w: HistoryWindow | null | undefined): boolean {
  return Boolean(w?.olderCursor);
}

/**
 * Apply results that arrived before their call was loaded. Returns the events whose call is not
 * in `older` either, so they wait for the next page.
 */
export function applyLateResults(older: TimelineEntry[], events: AgentEventEnvelope[]): AgentEventEnvelope[] {
  return events.filter((ev) => applyTimelineEvent(older, ev, { hasOlder: true }).unknownCall);
}

/**
 * Put an older page before the loaded rows, one row per id. A page boundary can split an assistant
 * message from its tool calls; the loaded half then carries the message's id (see
 * `buildTimelineFromSessionItems`), and its tool views, which saw the live events, win.
 */
export function prependEntries(current: TimelineEntry[], older: TimelineEntry[]): TimelineEntry[] {
  const loaded = new Map(current.map((e) => [e.id, e]));
  const merged = new Set<string>();
  const head = older.map((entry) => {
    const half = loaded.get(entry.id);
    if (!half) return entry;
    merged.add(entry.id);
    return entry.kind === "assistant" && half.kind === "assistant"
      ? { ...entry, blocks: mergeToolBlocks(entry.blocks, half.blocks) }
      : half;
  });
  return [...head, ...current.filter((e) => !merged.has(e.id))];
}

function mergeToolBlocks(full: AssistantBlock[], half: AssistantBlock[]): AssistantBlock[] {
  const views = new Map(
    half.filter((b): b is ToolCallView => b.type === "tool_call").map((b) => [b.toolCallId, b]),
  );
  const merged = full.map((b) => {
    if (b.type !== "tool_call") return b;
    const view = views.get(b.toolCallId);
    views.delete(b.toolCallId);
    return view ?? b;
  });
  return [...merged, ...views.values()];
}

/**
 * The first page is read after the snapshot cut, so a card or compaction written in between is both
 * in the page and in the buffered events. Those two are announced without their entry id; drop the
 * replayed row when the page already has the same one.
 */
export function dropReplayedCopies(paged: ReadonlySet<TimelineEntry>, entries: TimelineEntry[]): TimelineEntry[] {
  const key = (e: TimelineEntry) =>
    e.kind === "notice"
      ? JSON.stringify([e.kind, e.title, e.text])
      : e.kind === "compaction"
        ? JSON.stringify([e.kind, e.summary, e.tokensBefore, e.tokensAfter])
        : null;
  const known = new Set([...paged].map(key));
  return entries.filter((e) => paged.has(e) || key(e) === null || !known.has(key(e)));
}
