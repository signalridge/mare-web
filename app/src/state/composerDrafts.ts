import { stripBidiControls } from "@mare-web/node-renderer";
import { t } from "../i18n";
import type { SessionSummary } from "../rpc/types";
import type { ComposerAttachment } from "./store";

export interface SessionComposerDraft {
  text: string;
  attachments: ComposerAttachment[];
  history: string[];
}

const DRAFTS_STORAGE_KEY = "mare:web:composer-drafts:v1";
const PREVIEWS_STORAGE_KEY = "mare:web:session-previews:v1";
const MAX_STORED_DRAFTS = 40;
const MAX_STORED_PREVIEWS = 100;
const MAX_STORED_ATTACHMENT_DATA_CHARS = 512 * 1024;
const MAX_HISTORY_ENTRIES = 50;

interface StoredDraftEntry {
  text: string;
  attachments: ComposerAttachment[];
  history?: string[];
  updatedAt: number;
  droppedLargeAttachments?: string[];
  /** Attachments dropped because browser storage quota could not hold them (not the per-file cap). */
  droppedQuotaAttachments?: string[];
}

interface StoredPreviewEntry {
  text: string;
  updatedAt: number;
}

function getLocalStorageSafe(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function readJsonRecord<T>(key: string): Record<string, T> {
  const storage = getLocalStorageSafe();
  if (!storage) return {};
  try {
    const raw = storage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, T>;
  } catch {
    return {};
  }
}

/** Write newest-first, evicting the oldest entries on QuotaExceededError; false if even the newest alone fails. */
function tryWriteNewestFirst<T>(storage: Storage, key: string, entries: Array<[string, T]>): boolean {
  for (let count = entries.length; count >= 1; count--) {
    try {
      storage.setItem(key, JSON.stringify(Object.fromEntries(entries.slice(0, count))));
      return true;
    } catch {
      // Evict oldest entries on QuotaExceededError and retry.
    }
  }
  return false;
}

function writeBoundedRecord<T extends { updatedAt: number }>(
  key: string,
  map: Record<string, T>,
  maxEntries: number,
  newest?: { id: string; shrink?: (entry: T) => T | null },
): void {
  const storage = getLocalStorageSafe();
  if (!storage) return;
  // The entry being written ranks first even when its timestamp ties an older one.
  const rank = (id: string) => (id === newest?.id ? 1 : 0);
  const entries = Object.entries(map).sort(
    (a, b) => rank(b[0]) - rank(a[0]) || (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0),
  );
  const trimmed = entries.slice(0, maxEntries);
  if (trimmed.length === 0) {
    try {
      storage.removeItem(key);
    } catch {
      // Storage unavailable.
    }
    return;
  }
  if (tryWriteNewestFirst(storage, key, trimmed)) return;
  // The newest entry alone exceeds the quota: retry with a smaller version of it. If that fails
  // too, keep what is already stored instead of wiping every other entry.
  const [newestKey, newestEntry] = trimmed[0]!;
  const smaller = newestKey === newest?.id ? newest.shrink?.(newestEntry) : null;
  if (smaller) tryWriteNewestFirst(storage, key, [[newestKey, smaller], ...trimmed.slice(1)]);
}

/** Drop attachment payloads from a draft that exceeds storage quota, remembering their names for the user. */
function dropDraftAttachments(entry: StoredDraftEntry): StoredDraftEntry | null {
  if (entry.attachments.length === 0) return null;
  const names = entry.attachments.map((att) => att.name).filter((n): n is string => typeof n === "string" && n.length > 0);
  return {
    ...entry,
    attachments: [],
    droppedQuotaAttachments: [...(entry.droppedQuotaAttachments ?? []), ...names],
  };
}

function writeDraftRecord(map: Record<string, StoredDraftEntry>, savedSessionId?: string): void {
  writeBoundedRecord(
    DRAFTS_STORAGE_KEY,
    map,
    MAX_STORED_DRAFTS,
    savedSessionId ? { id: savedSessionId, shrink: dropDraftAttachments } : undefined,
  );
}

export function hasUsableAttachmentPayload(att: ComposerAttachment): boolean {
  if (!att || typeof att !== "object") return false;
  if (att.kind === "image") {
    return (
      typeof att.mime === "string" &&
      att.mime.length > 0 &&
      typeof att.data === "string" &&
      att.data.length > 0
    );
  }
  return Boolean(att.path) || typeof att.textContent === "string";
}

function sanitizeAttachmentForStorage(att: ComposerAttachment): ComposerAttachment | null {
  const copy: ComposerAttachment = {
    id: att.id,
    kind: att.kind,
    name: att.name,
    mime: att.mime,
    size: att.size,
    ...(att.path ? { path: att.path } : {}),
  };
  if (typeof att.data === "string" && att.data.length <= MAX_STORED_ATTACHMENT_DATA_CHARS) {
    copy.data = att.data;
  }
  if (typeof att.textContent === "string" && att.textContent.length <= MAX_STORED_ATTACHMENT_DATA_CHARS) {
    copy.textContent = att.textContent;
  }
  return hasUsableAttachmentPayload(copy) ? copy : null;
}

function normalizeDraft(draft: Omit<SessionComposerDraft, "history"> & { history?: string[] }): SessionComposerDraft {
  return {
    text: typeof draft.text === "string" ? draft.text : "",
    attachments: Array.isArray(draft.attachments)
      ? draft.attachments.filter(hasUsableAttachmentPayload)
      : [],
    history: Array.isArray(draft.history)
      ? draft.history.filter((h): h is string => typeof h === "string" && h.length > 0).slice(0, MAX_HISTORY_ENTRIES)
      : [],
  };
}

export function isDraftEmpty(draft: SessionComposerDraft): boolean {
  return draft.text.length === 0 && draft.attachments.length === 0 && draft.history.length === 0;
}

export function loadPersistedComposerDraft(sessionId: string): SessionComposerDraft | null {
  const map = readJsonRecord<StoredDraftEntry>(DRAFTS_STORAGE_KEY);
  const entry = map[sessionId];
  if (!entry || typeof entry !== "object") return null;
  const norm = normalizeDraft(entry);
  return isDraftEmpty(norm) ? null : norm;
}

export interface DroppedDraftAttachments {
  /** Over the 512 KB per-attachment draft cap. */
  tooLarge: string[];
  /** Evicted because browser draft storage was full. */
  quota: string[];
}

const nameList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((n): n is string => typeof n === "string" && n.length > 0) : [];

export function consumeDroppedLargeAttachmentNames(sessionId: string): string[] {
  return consumeDroppedDraftAttachments(sessionId).tooLarge;
}

export function consumeDroppedDraftAttachments(
  sessionId: string,
  opts?: { persistHistory?: boolean },
): DroppedDraftAttachments {
  const persistHistory = opts?.persistHistory !== false;
  const map = readJsonRecord<StoredDraftEntry>(DRAFTS_STORAGE_KEY);
  const entry = map[sessionId];
  const dropped = {
    tooLarge: nameList(entry?.droppedLargeAttachments),
    quota: nameList(entry?.droppedQuotaAttachments),
  };
  if (!entry || (dropped.tooLarge.length === 0 && dropped.quota.length === 0)) {
    return { tooLarge: [], quota: [] };
  }
  const norm = normalizeDraft(entry);
  const history = persistHistory ? norm.history : [];
  if (norm.text.length === 0 && norm.attachments.length === 0 && history.length === 0) {
    delete map[sessionId];
  } else {
    map[sessionId] = {
      text: norm.text,
      attachments: norm.attachments,
      ...(persistHistory ? { history } : {}),
      updatedAt: typeof entry.updatedAt === "number" ? entry.updatedAt : Date.now(),
    };
  }
  writeDraftRecord(map);
  return dropped;
}

export function savePersistedComposerDraft(
  sessionId: string,
  draft: SessionComposerDraft,
  opts?: { persistHistory?: boolean },
): void {
  const persistHistory = opts?.persistHistory !== false;
  const map = readJsonRecord<StoredDraftEntry>(DRAFTS_STORAGE_KEY);
  const norm = normalizeDraft(draft);
  const history = persistHistory ? norm.history : [];
  const persistedAttachments: ComposerAttachment[] = [];
  const droppedLargeAttachments: string[] = [];
  for (const att of norm.attachments) {
    const clean = sanitizeAttachmentForStorage(att);
    if (clean) {
      persistedAttachments.push(clean);
    } else if (typeof att.name === "string" && att.name.length > 0) {
      droppedLargeAttachments.push(att.name);
    }
  }
  if (
    norm.text.length === 0 &&
    persistedAttachments.length === 0 &&
    history.length === 0 &&
    droppedLargeAttachments.length === 0
  ) {
    if (sessionId in map) {
      delete map[sessionId];
      writeDraftRecord(map);
    }
    return;
  }
  map[sessionId] = {
    text: norm.text,
    attachments: persistedAttachments,
    ...(persistHistory ? { history } : {}),
    ...(droppedLargeAttachments.length > 0 ? { droppedLargeAttachments } : {}),
    updatedAt: Date.now(),
  };
  writeDraftRecord(map, sessionId);
}

export function removePersistedComposerDraft(sessionId: string): void {
  const map = readJsonRecord<StoredDraftEntry>(DRAFTS_STORAGE_KEY);
  if (sessionId in map) {
    delete map[sessionId];
    writeDraftRecord(map);
  }
}

export function formatSessionPreviewText(raw: string): string {
  const clean = stripBidiControls(raw).replace(/\s+/g, " ").trim();
  if (!clean) return "";
  if (clean.length <= 56) return clean;
  return `${clean.slice(0, 55).trimEnd()}…`;
}

export function loadPersistedSessionPreviews(): Record<string, string> {
  const map = readJsonRecord<StoredPreviewEntry>(PREVIEWS_STORAGE_KEY);
  const out: Record<string, string> = {};
  for (const [sid, entry] of Object.entries(map)) {
    if (entry && typeof entry.text === "string" && entry.text.trim()) {
      out[sid] = entry.text;
    }
  }
  return out;
}

export function savePersistedSessionPreview(sessionId: string, text: string): void {
  const formatted = formatSessionPreviewText(text);
  if (!formatted) return;
  const map = readJsonRecord<StoredPreviewEntry>(PREVIEWS_STORAGE_KEY);
  map[sessionId] = { text: formatted, updatedAt: Date.now() };
  writeBoundedRecord(PREVIEWS_STORAGE_KEY, map, MAX_STORED_PREVIEWS);
}

export function removePersistedSessionPreview(sessionId: string): void {
  const map = readJsonRecord<StoredPreviewEntry>(PREVIEWS_STORAGE_KEY);
  if (sessionId in map) {
    delete map[sessionId];
    writeBoundedRecord(PREVIEWS_STORAGE_KEY, map, MAX_STORED_PREVIEWS);
  }
}

export function resolveSessionDisplayTitle(
  session: Pick<SessionSummary, "session_id" | "name"> | null | undefined,
  previews?: Record<string, string>,
  disambiguateUnnamed = false,
): string {
  if (!session) return t("sidebar.newThread");
  const explicitName = typeof session.name === "string" ? stripBidiControls(session.name).trim() : "";
  if (explicitName) return explicitName;
  const preview = previews?.[session.session_id];
  if (preview) {
    const clean = stripBidiControls(preview).trim();
    if (clean) return clean;
  }
  return disambiguateUnnamed
    ? t("sidebar.newThreadShort", { id: session.session_id.slice(0, 6) })
    : t("sidebar.newThread");
}
