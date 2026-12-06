import { stripBidiControls } from "@mare-web/node-renderer";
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

interface StoredDraftEntry extends SessionComposerDraft {
  updatedAt: number;
  droppedLargeAttachments?: string[];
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

function writeBoundedRecord<T extends { updatedAt: number }>(
  key: string,
  map: Record<string, T>,
  maxEntries: number,
): void {
  const storage = getLocalStorageSafe();
  if (!storage) return;
  const entries = Object.entries(map).sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0));
  const trimmed = entries.slice(0, maxEntries);
  for (let count = trimmed.length; count >= 0; count--) {
    const obj = Object.fromEntries(trimmed.slice(0, count));
    try {
      if (count === 0) {
        storage.removeItem(key);
      } else {
        storage.setItem(key, JSON.stringify(obj));
      }
      return;
    } catch {
      // Evict oldest entries on QuotaExceededError and retry.
    }
  }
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

function normalizeDraft(draft: SessionComposerDraft): SessionComposerDraft {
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

export function consumeDroppedLargeAttachmentNames(sessionId: string): string[] {
  const map = readJsonRecord<StoredDraftEntry>(DRAFTS_STORAGE_KEY);
  const entry = map[sessionId];
  if (!entry || !Array.isArray(entry.droppedLargeAttachments) || entry.droppedLargeAttachments.length === 0) {
    return [];
  }
  const names = entry.droppedLargeAttachments.filter(
    (n): n is string => typeof n === "string" && n.length > 0,
  );
  const norm = normalizeDraft(entry);
  if (isDraftEmpty(norm)) {
    delete map[sessionId];
  } else {
    map[sessionId] = {
      text: norm.text,
      attachments: norm.attachments,
      history: norm.history,
      updatedAt: typeof entry.updatedAt === "number" ? entry.updatedAt : Date.now(),
    };
  }
  writeBoundedRecord(DRAFTS_STORAGE_KEY, map, MAX_STORED_DRAFTS);
  return names;
}

export function savePersistedComposerDraft(sessionId: string, draft: SessionComposerDraft): void {
  const map = readJsonRecord<StoredDraftEntry>(DRAFTS_STORAGE_KEY);
  const norm = normalizeDraft(draft);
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
    norm.history.length === 0 &&
    droppedLargeAttachments.length === 0
  ) {
    if (sessionId in map) {
      delete map[sessionId];
      writeBoundedRecord(DRAFTS_STORAGE_KEY, map, MAX_STORED_DRAFTS);
    }
    return;
  }
  map[sessionId] = {
    text: norm.text,
    attachments: persistedAttachments,
    history: norm.history,
    ...(droppedLargeAttachments.length > 0 ? { droppedLargeAttachments } : {}),
    updatedAt: Date.now(),
  };
  writeBoundedRecord(DRAFTS_STORAGE_KEY, map, MAX_STORED_DRAFTS);
}

export function removePersistedComposerDraft(sessionId: string): void {
  const map = readJsonRecord<StoredDraftEntry>(DRAFTS_STORAGE_KEY);
  if (sessionId in map) {
    delete map[sessionId];
    writeBoundedRecord(DRAFTS_STORAGE_KEY, map, MAX_STORED_DRAFTS);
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
  if (!session) return "New thread";
  const explicitName = typeof session.name === "string" ? stripBidiControls(session.name).trim() : "";
  if (explicitName) return explicitName;
  const preview = previews?.[session.session_id];
  if (preview) {
    const clean = stripBidiControls(preview).trim();
    if (clean) return clean;
  }
  return disambiguateUnnamed ? `New thread · ${session.session_id.slice(0, 6)}` : "New thread";
}
