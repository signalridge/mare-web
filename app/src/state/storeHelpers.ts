import type { ThemeSnapshot } from "@mare-web/node-renderer";
import { t } from "../i18n";
import { RpcCallError } from "../rpc/client";
import type {
  ContentBlock,
  LiveSession,
  MarkdownPresentationSnapshot,
  QueuedInput,
  SessionSummary,
  UiOverlayParams,
  UiStatusParams,
  UiWidgetParams,
} from "../rpc/types";
import type { ComposerAttachment, LocalQueueEntry, ToastNotice } from "./storeTypes";

export function nonEmptyStr(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** Generate a unique client-side `request_id` for idempotent RPC mutations. */
export function makeRequestId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `web-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/** Return true for transient transport/disconnect failures where retrying with the same `request_id` is safe. */
export function isRetriableRpcError(err: unknown): boolean {
  if (err instanceof RpcCallError) {
    if (
      err.rpcCode === "disconnected" ||
      err.rpcCode === "cancelled" ||
      err.rpcCode === "timeout" ||
      err.rpcCode === "transport"
    ) {
      return true;
    }
    if (!err.rpcCode && /closed|disconnect|timeout|network|reset|abort/i.test(err.message)) {
      return true;
    }
    return false;
  }
  return true;
}

export function escapeAttachedFileName(name: string): string {
  return name.replace(/"/g, "&quot;");
}

export function formatAttachedFileOpenTag(name: string): string {
  return `<attached_file name="${escapeAttachedFileName(name)}">`;
}

export function overlayMatchesTarget(
  active: UiOverlayParams | null,
  target: { session_id?: string | null; title?: string | null; opening_id?: string | null },
  fallbackSessionId?: string | null,
): boolean {
  if (!active) return false;
  const targetSessionId = nonEmptyStr(target.session_id);
  const activeSessionId = nonEmptyStr(active.session_id) ?? nonEmptyStr(fallbackSessionId);
  if (targetSessionId && activeSessionId && targetSessionId !== activeSessionId) {
    return false;
  }
  const targetOpeningId = nonEmptyStr(target.opening_id);
  const activeOpeningId = nonEmptyStr(active.opening_id);
  if (targetOpeningId && activeOpeningId && targetOpeningId !== activeOpeningId) {
    return false;
  }
  const targetTitle = nonEmptyStr(target.title);
  const activeTitle = nonEmptyStr(active.title);
  if (targetTitle && activeTitle && targetTitle !== activeTitle) {
    return false;
  }
  return true;
}

export function formatSessionInUseReason(reason?: string | null): string {
  const cleaned = nonEmptyStr(reason);
  if (!cleaned) {
    return t("toast.sessionInUseDefault");
  }
  switch (cleaned) {
    case "in_use":
      return t("toast.sessionInUseDefault");
    case "other_attachments":
    case "attached":
      return t("toast.sessionInUseOtherTab");
    case "busy":
      return t("toast.sessionInUseBusy");
    case "running_subagents":
    case "subagents":
      return t("toast.sessionInUseSubagents");
    case "background_jobs":
    case "jobs":
      return t("toast.sessionInUseJobs");
    case "pending_interactive":
    case "pending_approvals":
      return t("toast.sessionInUsePending");
    default:
      if (/^session is in use/i.test(cleaned)) {
        return cleaned;
      }
      return cleaned.includes(" ")
        ? t("toast.sessionInUseDetail", { reason: cleaned })
        : t("toast.sessionInUseCode", { reason: cleaned });
  }
}

export function formatSessionMutationError(action: "delete" | "archive" | "unarchive", err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const rpcCode = err instanceof RpcCallError ? err.rpcCode : undefined;
  // A partial failure means the parent was mutated and only some children
  // failed; the per-child reasons may mention locks, so keep the server text.
  if (rpcCode !== "session.partial_failure" && (/session is (?:already open|locked by another process)/i.test(raw) || rpcCode === "in_use")) {
    return action === "delete"
      ? t("toast.cannotDeleteOtherTab")
      : action === "archive"
        ? t("toast.cannotArchiveOtherTab")
        : t("toast.cannotUnarchiveOtherTab");
  }
  const sanitized = raw
    .replace(/\s*\((?:\/|[A-Za-z]:[\\/])[^)]*\)/g, "")
    .replace(/:\s*(?:\/|[A-Za-z]:[\\/])\S+/g, "")
    .trim();
  if (!sanitized && rpcCode === "busy") {
    return action === "delete"
      ? t("toast.cannotDeleteBusy")
      : action === "archive"
        ? t("toast.cannotArchiveBusy")
        : t("toast.cannotUnarchiveBusy");
  }
  return sanitized;
}

export function formatSlashCommandItem(item: unknown): string | null {
  if (typeof item === "string") {
    return nonEmptyStr(item);
  }
  if (typeof item === "number" || typeof item === "boolean") {
    return String(item);
  }
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return null;
  }
  const rawRec = item as Record<string, unknown>;
  const rec: Record<string, unknown> =
    rawRec.record && typeof rawRec.record === "object" && !Array.isArray(rawRec.record)
      ? { ...(rawRec.record as Record<string, unknown>), ...rawRec }
      : rawRec;
  const primary =
    nonEmptyStr(rec.title) ??
    nonEmptyStr(rec.name) ??
    nonEmptyStr(rec.label) ??
    nonEmptyStr(rec.prompt) ??
    nonEmptyStr(rec.command) ??
    nonEmptyStr(rec.description) ??
    nonEmptyStr(rec.text) ??
    nonEmptyStr(rec.message) ??
    nonEmptyStr(rec.id) ??
    nonEmptyStr(rec.key);
  const scheduleExpr =
    nonEmptyStr(rec.cron) ??
    nonEmptyStr(rec.schedule) ??
    nonEmptyStr(rec.rrule) ??
    nonEmptyStr(rec.interval) ??
    nonEmptyStr(rec.kind) ??
    nonEmptyStr(rec.when) ??
    nonEmptyStr(rec.at);
  const stateTag =
    rec.paused === true
      ? "paused"
      : rec.enabled === false || rec.active === false
        ? "disabled"
        : nonEmptyStr(rec.status);
  const nextRun =
    nonEmptyStr(rec.next_run) ?? nonEmptyStr(rec.nextRun) ?? nonEmptyStr(rec.scheduled_at);
  const meta: string[] = [];
  if (scheduleExpr && scheduleExpr !== primary) meta.push(scheduleExpr);
  if (stateTag && stateTag !== primary) meta.push(stateTag);
  if (nextRun && nextRun !== primary) meta.push(`next: ${nextRun}`);
  const idTag = nonEmptyStr(rec.id);
  if (primary) {
    const prefix = idTag && idTag !== primary ? `[${idTag}] ` : "";
    return meta.length > 0 ? `${prefix}${primary} (${meta.join(", ")})` : `${prefix}${primary}`;
  }
  const pairs = Object.entries(rec)
    .filter(
      ([, val]) => typeof val === "string" || typeof val === "number" || typeof val === "boolean",
    )
    .map(([k, val]) => `${k}: ${String(val)}`);
  return pairs.length > 0 ? pairs.join(", ") : null;
}

export function formatSlashCommandList(items: unknown[], heading?: string | null): string | null {
  if (items.length === 0) {
    return heading ? `${heading}: None` : "No items.";
  }
  const lines = items
    .map((entry) => formatSlashCommandItem(entry))
    .filter((line): line is string => Boolean(line));
  if (lines.length === 0) return heading ?? null;
  const body = lines.map((line) => `• ${line}`).join("\n");
  return heading ? `${heading}\n${body}` : body;
}

export function extractSlashCommandMessage(
  result: unknown,
): { text: string; level: ToastNotice["level"] } | null {
  if (typeof result === "string") {
    const trimmed = result.trim();
    return trimmed ? { text: trimmed, level: "info" } : null;
  }
  if (Array.isArray(result)) {
    const formatted = formatSlashCommandList(result);
    return formatted ? { text: formatted, level: "info" } : null;
  }
  if (!result || typeof result !== "object") {
    return null;
  }
  const obj = result as Record<string, unknown>;
  const level: ToastNotice["level"] =
    obj.ok === false || obj.status === "error" || nonEmptyStr(obj.error)
      ? "error"
      : obj.status === "rejected" || obj.status === "skipped" || nonEmptyStr(obj.reason)
        ? "warning"
        : "info";
  const directMsg =
    nonEmptyStr(obj.error) ??
    nonEmptyStr(obj.message) ??
    nonEmptyStr(obj.summary) ??
    nonEmptyStr(obj.reason);
  const heading = directMsg ?? nonEmptyStr(obj.title) ?? nonEmptyStr(obj.label);
  const listValue =
    Array.isArray(obj.items)
      ? obj.items
      : Array.isArray(obj.schedules)
        ? obj.schedules
        : Array.isArray(obj.tasks)
          ? obj.tasks
          : Array.isArray(obj.jobs)
            ? obj.jobs
            : Array.isArray(obj.entries)
              ? obj.entries
              : Array.isArray(obj.data)
                ? obj.data
                : null;
  if (listValue) {
    if (listValue.length === 0 && directMsg) {
      return { text: directMsg, level };
    }
    const formattedList = formatSlashCommandList(listValue, heading);
    if (formattedList) {
      return { text: formattedList, level };
    }
  }
  if (directMsg) {
    return { text: directMsg, level };
  }
  const hasDescriptiveKeys = Boolean(
    nonEmptyStr(obj.title) ??
      nonEmptyStr(obj.name) ??
      nonEmptyStr(obj.label) ??
      nonEmptyStr(obj.text) ??
      nonEmptyStr(obj.description) ??
      nonEmptyStr(obj.prompt) ??
      nonEmptyStr(obj.command) ??
      nonEmptyStr(obj.cron) ??
      nonEmptyStr(obj.schedule),
  );
  if (hasDescriptiveKeys) {
    const formattedItem = formatSlashCommandItem(obj);
    if (formattedItem) {
      return { text: formattedItem, level };
    }
  }
  return null;
}

export function formatUiNotificationText(
  text: string,
  archiveFallbackLabel?: string | null,
): string {
  const archiveMatch = /^Archived\s+(.+?)\s*\(\/resume,\s*Ctrl\+A lists archived sessions\)$/.exec(
    text.trim(),
  );
  if (archiveMatch) {
    const rawTarget = archiveMatch[1]!.trim();
    const displayTarget =
      rawTarget.endsWith(".jsonl")
        ? nonEmptyStr(archiveFallbackLabel) ?? "session"
        : rawTarget;
    return `Archived ${displayTarget} (see Archived in the sidebar to restore)`;
  }
  const trimmed = text.trim();
  const jsonStart = trimmed.startsWith("{")
    ? 0
    : trimmed.search(/\n\{/);
  if (jsonStart < 0) return text;
  const candidate = (jsonStart === 0 ? trimmed : trimmed.slice(jsonStart + 1)).trim();
  if (!candidate.startsWith("{") || !candidate.endsWith("}")) return text;
  try {
    const parsed = JSON.parse(candidate) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return text;
    if (!Array.isArray((parsed as Record<string, unknown>).items)) return text;
    const formatted = extractSlashCommandMessage(parsed);
    if (!formatted?.text) return text;
    return formatted.text === "No items." ? "No scheduled tasks." : formatted.text;
  } catch {
    return text;
  }
}

export function safeStorageGet(kind: "session" | "local", key: string): string | null {
  try {
    if (typeof window === "undefined") return null;
    const storage = kind === "session" ? window.sessionStorage : window.localStorage;
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function safeStorageSet(kind: "session" | "local", key: string, value: string | null): void {
  try {
    if (typeof window === "undefined") return;
    const storage = kind === "session" ? window.sessionStorage : window.localStorage;
    if (!storage) return;
    if (value === null) storage.removeItem(key);
    else storage.setItem(key, value);
  } catch {
    // Storage may be unavailable or full under private/test modes
  }
}

export function applyReduceMotion(enabled: boolean): void {
  if (typeof document !== "undefined") {
    document.documentElement.dataset.reduceMotion = enabled ? "true" : "false";
  }
}

export function hasImageBytes<T extends { mime?: unknown; data?: unknown }>(
  img: T | undefined | null,
): img is T & { mime: string; data: string } {
  return (
    typeof img?.mime === "string" &&
    img.mime.length > 0 &&
    typeof img?.data === "string" &&
    img.data.length > 0
  );
}

export function filterConsumedInlineAttachments(
  attachments: ComposerAttachment[],
  nextText: string,
): ComposerAttachment[] {
  return attachments.filter((att) => {
    if (att.kind === "image" || att.path) return true;
    if (att.textContent !== undefined) {
      return !nextText.includes(formatAttachedFileOpenTag(att.name));
    }
    return true;
  });
}

export function imagesMetaCompatible(
  retained: Array<{ mime: string; path?: string; size?: number; data?: string }>,
  server: Array<{ mime: string; path?: string; size?: number }>,
): boolean {
  if (retained.length !== server.length) return false;
  for (let i = 0; i < retained.length; i++) {
    const r = retained[i]!;
    const s = server[i]!;
    if (r.mime !== s.mime) return false;
    if ((r.path ?? undefined) !== (s.path ?? undefined)) return false;
    if (
      typeof s.size === "number" &&
      typeof r.size === "number" &&
      s.size !== r.size &&
      s.size !== r.data?.length
    ) {
      return false;
    }
  }
  return true;
}

export function contentMetaCompatible(
  retained: ContentBlock[] | undefined,
  server: ContentBlock[],
): boolean {
  if (!retained || retained.length === 0) return false;
  const retImages = retained.filter((b) => b.type === "image");
  const srvImages = server.filter((b) => b.type === "image");
  if (retImages.length !== srvImages.length) return false;
  for (let i = 0; i < retImages.length; i++) {
    const r = retImages[i]!;
    const s = srvImages[i]!;
    if (r.mime !== s.mime) return false;
    if ((r.path ?? undefined) !== (s.path ?? undefined)) return false;
  }
  const retFiles = retained.filter((b) => b.type === "file" || b.type === "mention");
  const srvFiles = server.filter((b) => b.type === "file" || b.type === "mention");
  if (retFiles.length !== srvFiles.length) return false;
  for (let i = 0; i < retFiles.length; i++) {
    if (retFiles[i]!.path !== srvFiles[i]!.path) return false;
  }
  return true;
}

export function localReceiptMatchesServerItem(entry: LocalQueueEntry, item: QueuedInput): boolean {
  const localImages = entry.attachments.filter((a) => a.kind === "image");
  const localPathFiles = entry.attachments.filter((a) => a.kind !== "image" && Boolean(a.path));
  const localInlineFiles = entry.attachments.filter(
    (a) => a.kind !== "image" && !a.path && a.textContent !== undefined,
  );

  if (Array.isArray(item.images)) {
    if (item.images.length !== localImages.length) return false;
    for (let i = 0; i < localImages.length; i++) {
      const srv = item.images[i]!;
      const loc = localImages[i]!;
      if (srv.mime !== loc.mime) return false;
      if ((srv.path ?? undefined) !== (loc.path ?? undefined)) return false;
      if (
        typeof srv.size === "number" &&
        srv.size !== loc.data?.length &&
        srv.size !== loc.size
      ) {
        return false;
      }
    }
  } else if (localImages.length > 0) {
    return false;
  }

  const contentBlocks = Array.isArray(item.content) ? item.content : [];
  const srvFiles = contentBlocks.filter((b) => b.type === "file" || b.type === "mention");
  const srvOtherNonText = contentBlocks.filter(
    (b) => b.type !== "text" && b.type !== "image" && b.type !== "file" && b.type !== "mention",
  );
  if (srvOtherNonText.length > 0) return false;

  const srvContentImages = contentBlocks.filter((b) => b.type === "image");
  if (srvContentImages.length > 0) {
    if (srvContentImages.length !== localImages.length) return false;
    for (let i = 0; i < localImages.length; i++) {
      const blk = srvContentImages[i]!;
      const loc = localImages[i]!;
      if (blk.mime !== loc.mime) return false;
      if ((blk.path ?? undefined) !== (loc.path ?? undefined)) return false;
    }
  }

  if (contentBlocks.length > 0) {
    if (srvFiles.length !== localPathFiles.length) return false;
    for (let i = 0; i < localPathFiles.length; i++) {
      const blk = srvFiles[i]!;
      const loc = localPathFiles[i]!;
      if (blk.path !== loc.path) return false;
      if (loc.mime && blk.mime && blk.mime !== loc.mime) return false;
    }
  } else if (localPathFiles.length > 0) {
    return false;
  }

  if (localInlineFiles.length === 0) {
    if (item.text !== entry.submittedText) return false;
  } else {
    for (const att of localInlineFiles) {
      if (!item.text.includes(formatAttachedFileOpenTag(att.name))) {
        return false;
      }
    }
  }
  return true;
}

export function extractPlainNodeText(node: unknown): string {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object") return "";
  const rec = node as Record<string, unknown>;
  if (typeof rec.text === "string") return rec.text;
  if (Array.isArray(rec.spans)) return rec.spans.map(extractPlainNodeText).join("");
  if (Array.isArray(rec.items)) return rec.items.map(extractPlainNodeText).join("\n");
  if (rec.child !== undefined) return extractPlainNodeText(rec.child);
  return "";
}

export function widgetIdOf(w: UiWidgetParams): string {
  return w.widget_id ?? (w as { id?: string }).id ?? "";
}

export function statusIdOf(s: UiStatusParams): string {
  return s.status_id ?? (s as { id?: string }).id ?? "";
}

export function isIncomingPresentationFresher(
  cur: MarkdownPresentationSnapshot,
  next: MarkdownPresentationSnapshot,
): boolean {
  if (cur.session_id && next.session_id && cur.session_id !== next.session_id) {
    return true;
  }
  if (cur.session_epoch && next.session_epoch && cur.session_epoch !== next.session_epoch) {
    return true;
  }
  if (typeof next.render_seq === "number" && typeof cur.render_seq === "number") {
    if (next.render_seq < cur.render_seq) return false;
    if (next.render_seq > cur.render_seq) return true;
  }
  if (typeof next.revision === "number" && typeof cur.revision === "number") {
    if (next.revision < cur.revision) return false;
    if (next.revision > cur.revision) return true;
  }
  if (!cur.source || !next.source || cur.source === next.source) {
    if (typeof next.pending === "number" && typeof cur.pending === "number") {
      if (next.pending > cur.pending) return false;
      if (next.pending < cur.pending) return true;
    }
    if (cur.enhanced && !next.enhanced) {
      return false;
    }
  }
  return true;
}

export function normalizeSessionSummary<T extends SessionSummary>(s: T): T {
  const created = s.created_at_ms;
  const updated = s.updated_at_ms ?? created;
  return {
    ...s,
    name: s.name ?? undefined,
    ...(created !== undefined ? { created_at_ms: created } : {}),
    ...(updated !== undefined ? { updated_at_ms: updated } : {}),
  };
}

export function mergeLiveSession(
  list: SessionSummary[],
  current: LiveSession | null,
): SessionSummary[] {
  if (!current || current.archived) return list;
  const normalizedCurrent = normalizeSessionSummary(current);
  const idx = list.findIndex((s) => s.session_id === normalizedCurrent.session_id);
  if (idx === -1) {
    return [normalizedCurrent, ...list];
  }
  const next = list.slice();
  next[idx] = { ...next[idx]!, ...normalizedCurrent };
  return next;
}

export function isMethodNotFoundError(err: unknown): boolean {
  return err instanceof RpcCallError && (err.code === -32601 || err.rpcCode === "method_not_found");
}

export function isSessionAlreadyLoadingError(err: unknown): boolean {
  if (err instanceof RpcCallError && err.rpcCode === "session_already_loading") return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /session is already loading/i.test(msg);
}

/** localStorage key for the user's "dark" | "light" appearance override. */
export const APPEARANCE_STORAGE_KEY = "mare:appearance-override";
export { LOCALE_STORAGE_KEY } from "../i18n";

export function resolvePersistedAppearanceOverride(snap: ThemeSnapshot): "dark" | "light" | undefined {
  if (typeof localStorage === "undefined") return undefined;
  try {
    const saved = localStorage.getItem(APPEARANCE_STORAGE_KEY);
    if ((saved === "dark" || saved === "light") && saved !== snap.appearance) {
      return saved;
    }
  } catch {
    // Ignore storage read errors in restricted contexts
  }
  return undefined;
}
