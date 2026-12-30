type ListItemsMsg = { id?: number | string; method?: string; params?: { direction?: string; record_kinds?: string[] } };

/**
 * What a mare without `record` items answers to the newest-window read, or null for any other
 * message. The client then loads the whole history, through the baseline or ascending pages.
 */
export function olderMareReply(msg: ListItemsMsg): Record<string, unknown> | null {
  if (msg.method !== "session.list_items" || !msg.params?.record_kinds) return null;
  return {
    jsonrpc: "2.0",
    id: msg.id,
    error: {
      code: -32602,
      message: "invalid service arguments: $: Additional properties are not allowed ('record_kinds' was unexpected)",
      data: { code: "invalid_arguments" },
    },
  };
}

/** Chronological `items` in the direction the request asks for. */
export function inListOrder<T>(msg: ListItemsMsg, items: T[]): T[] {
  return msg.params?.direction === "desc" ? items.slice().reverse() : items;
}
