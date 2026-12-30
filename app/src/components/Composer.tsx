import {
  ArrowUp,
  Check,
  CornerDownRight,
  FileText,
  Paperclip,
  Pencil,
  Square,
  Terminal,
  X,
} from "lucide-solid";
import { BidiLabel, BidiText, stripBidiControls } from "@mare-web/node-renderer";
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack, type JSX } from "solid-js";
import { t, tCount } from "../i18n";
import { focusElementSafely, isComposingKeyEvent } from "../lib/utils";
import {
  findActiveMention, findActiveSkillMention, formatMentionInsertion,
  formatSkillInsertion, MENTION_LIMIT, mentionPopupDescriptor, replaceToken,
  skillCandidates, skillPopupDescriptor, slashCandidates, type MentionToken,
} from "./composer-tokens";
import type { CommandInfo, QueuedInput, UiEditorConfigParams } from "../rpc/types";
import type { SessionComposerDraft } from "../state/composerDrafts";
import type { ComposerAttachment } from "../state/store";

export interface ComposerToolbarControls {
  attachButton: JSX.Element;
  sendControls: JSX.Element;
}

export interface ComposerProps {
  sessionId?: string;
  workspaceCwd?: string;
  disabled: boolean;
  canSubmit?: boolean;
  busy: boolean;
  queue: QueuedInput[];
  commands: CommandInfo[];
  workspaceFiles?: string[];
  onListFiles?: (dirPath?: string) => Promise<string[]>;
  onSearchFiles?: (query: string) => Promise<string[] | null>;
  editorConfig?: UiEditorConfigParams | null;
  editorHint?: string | null;
  renderToolbar?: (controls: ComposerToolbarControls) => JSX.Element;
  onSend: (text: string, mode: "prompt" | "steer", attachments?: ComposerAttachment[]) => Promise<void>;
  onCancel: () => void;
  onDeleteQueued: (inputId: string) => void;
  onUpdateQueued?: (inputId: string, opts: { text?: string; lane?: "steer" | "follow_up" }) => Promise<void>;
  canEditQueuedItem?: (item: QueuedInput) => boolean;
  onInvalidatePromptRetry?: () => void;
  onValidationError?: (message: string) => void;
  onOpenHelp?: () => void;
  onDraftChange?: (text: string) => void;
  getSessionDraft?: (sessionId: string) => SessionComposerDraft | null;
  saveSessionDraft?: (sessionId: string, draft: SessionComposerDraft) => void;
  onRegisterApi?: (api: {
    focus: () => void;
    getDraft: () => string;
    setDraft: (value: string) => void;
    isEmpty: () => boolean;
  }) => void;
}

const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
export const MAX_ATTACHMENT_COUNT = 16;
export const MAX_TOTAL_ATTACHMENT_BYTES = 32 * 1024 * 1024;
const WORKSPACE_FILE_SEARCH_DEBOUNCE_MS = 80;

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = typeof reader.result === "string" ? reader.result : "";
      const comma = res.indexOf(",");
      resolve(comma >= 0 ? res.slice(comma + 1) : res);
    };
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read text file"));
    reader.readAsText(file);
  });
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${bytes} B`;
}

function isOnFirstLine(el: HTMLTextAreaElement): boolean {
  const pos = el.selectionStart ?? 0;
  return !el.value.slice(0, pos).includes("\n");
}

function isOnLastLine(el: HTMLTextAreaElement): boolean {
  const pos = el.selectionEnd ?? el.value.length;
  return !el.value.slice(pos).includes("\n");
}

function mergeDraftAttachments(
  saved: readonly ComposerAttachment[],
  preTyped: readonly ComposerAttachment[],
): ComposerAttachment[] {
  const merged: ComposerAttachment[] = [];
  for (const att of [...saved, ...preTyped]) {
    if (isDuplicateAttachment(att, merged)) continue;
    merged.push(att);
  }
  return merged;
}

function isDuplicateAttachment(
  candidate: ComposerAttachment,
  existing: readonly ComposerAttachment[],
): boolean {
  return existing.some((a) => {
    if (
      a.kind !== candidate.kind ||
      a.name !== candidate.name ||
      a.size !== candidate.size ||
      a.mime !== candidate.mime
    ) {
      return false;
    }
    if (a.path && candidate.path) return a.path === candidate.path;
    if (candidate.kind === "image") return a.data === candidate.data;
    return a.textContent === candidate.textContent;
  });
}

export function Composer(props: ComposerProps) {
  let textareaRef!: HTMLTextAreaElement;
  let fileInputRef!: HTMLInputElement;
  const [text, setText] = createSignal("");
  const [caretPos, setCaretPos] = createSignal(0);
  const [sending, setSending] = createSignal(false);
  const [slashDismissed, setSlashDismissed] = createSignal(false);
  const [slashIndex, setSlashIndex] = createSignal(0);
  const [mentionDismissed, setMentionDismissed] = createSignal(false);
  const [skillDismissed, setSkillDismissed] = createSignal(false);
  const [mentionIndex, setMentionIndex] = createSignal(0);
  const setPopupsDismissed = (v: boolean) => {
    setSlashDismissed(v);
    setMentionDismissed(v);
    setSkillDismissed(v);
  };
  const [remoteFiles, setRemoteFiles] = createSignal<string[]>([]);
  const [searchResults, setSearchResults] = createSignal<string[] | null>(null);
  const [attachments, setAttachments] = createSignal<ComposerAttachment[]>([]);

  const [dragActive, setDragActive] = createSignal(false);
  const [history, setHistory] = createSignal<string[]>([]);
  const [historyCursor, setHistoryCursor] = createSignal<number>(-1);
  const [draftBeforeHistory, setDraftBeforeHistory] = createSignal("");
  const [editingQueueId, setEditingQueueId] = createSignal<string | null>(null);
  const [editingQueueText, setEditingQueueText] = createSignal("");

  const localDrafts = new Map<string, SessionComposerDraft>();
  const fetchedDirs = new Map<string, string[]>();
  const [hasBoundSession, setHasBoundSession] = createSignal(false);
  let prevSessionId: string | undefined;
  let searchSeq = 0;
  let sessionGeneration = 0;
  let reservedAttachmentCount = 0;
  let reservedAttachmentBytes = 0;

  const persistSessionDraft = (
    sid: string | undefined,
    draft: SessionComposerDraft,
  ) => {
    if (!sid) return;
    localDrafts.set(sid, draft);
    props.saveSessionDraft?.(sid, draft);
  };

  const persistCurrentDraft = (sid = props.sessionId) => {
    persistSessionDraft(sid, {
      text: untrack(text),
      attachments: untrack(attachments),
      history: untrack(history),
    });
  };

  const updateDraftText = (value: string) => {
    setText(value);
    props.onDraftChange?.(value);
    persistSessionDraft(props.sessionId, {
      text: value,
      attachments: untrack(attachments),
      history: untrack(history),
    });
  };

  createEffect(() => {
    void props.workspaceCwd;
    fetchedDirs.clear();
    searchSeq += 1;
    setRemoteFiles([]);
    setSearchResults(null);
  });

  createEffect(() => {
    const nextSid = props.sessionId;
    fetchedDirs.clear();
    searchSeq += 1;
    setRemoteFiles([]);
    setSearchResults(null);
    if (prevSessionId && prevSessionId !== nextSid) {
      if (nextSid) {
        persistCurrentDraft(prevSessionId);
      }
      setQueuedSubmitBeforeReady(null);
    }
    if (prevSessionId && !nextSid) {
      sessionGeneration += 1;
      reservedAttachmentCount = 0;
      reservedAttachmentBytes = 0;
      setSending(false);
      setHistory([]);
      setText("");
      setCaretPos(0);
      setAttachments([]);
      setHistoryCursor(-1);
      setDraftBeforeHistory("");
      setPopupsDismissed(false);
      setEditingQueueId(null);
      setEditingQueueText("");
      props.onDraftChange?.("");
      queueMicrotask(autoResize);
    } else if (nextSid && prevSessionId !== nextSid) {
      sessionGeneration += 1;
      reservedAttachmentCount = 0;
      reservedAttachmentBytes = 0;
      setSending(false);
      const saved = props.getSessionDraft
        ? untrack(() => props.getSessionDraft!(nextSid))
        : (localDrafts.get(nextSid) ?? null);
      const isInitialBind = !untrack(hasBoundSession);
      const preTypedText = isInitialBind ? untrack(text) : "";
      const preTypedAtts = isInitialBind ? untrack(attachments) : [];
      const hasPreTyped = preTypedText.length > 0 || preTypedAtts.length > 0;
      const keptSavedText = saved?.text?.trimEnd() ?? "";
      const nextText =
        keptSavedText && preTypedText
          ? `${keptSavedText}\n\n${preTypedText}`
          : preTypedText || saved?.text || "";
      const nextAtts = mergeDraftAttachments(saved?.attachments ?? [], preTypedAtts);
      const nextHist = saved?.history ? [...saved.history] : [];
      if (hasPreTyped) {
        persistSessionDraft(nextSid, {
          text: nextText,
          attachments: nextAtts,
          history: nextHist,
        });
      }
      setHasBoundSession(true);
      setHistory(nextHist);
      setText(nextText);
      setCaretPos(nextText.length);
      setAttachments(nextAtts);
      setHistoryCursor(-1);
      setDraftBeforeHistory("");
      setPopupsDismissed(false);
      setEditingQueueId(null);
      setEditingQueueText("");
      props.onDraftChange?.(nextText);
      queueMicrotask(autoResize);
    }
    prevSessionId = nextSid;
  });

  createEffect(() => {
    props.onRegisterApi?.({
      focus: () => textareaRef?.focus(),
      getDraft: () => untrack(text),
      setDraft: (value: string) => {
        updateDraftText(value);
        setCaretPos(value.length);
        setPopupsDismissed(true);
        textareaRef?.focus();
        queueMicrotask(autoResize);
      },
      isEmpty: () =>
        untrack(() => text().length === 0 && attachments().length === 0 && editingQueueId() === null),
    });
  });

  const isShellMode = createMemo(() => text().trimStart().startsWith("!"));

  const slashPrefix = createMemo(() => {
    const val = text();
    if (!val.startsWith("/") || val.includes("\n") || val.includes(" ")) return null;
    return val.slice(1).toLowerCase();
  });

  const matchingCommands = createMemo(() => {
    const prefix = slashPrefix();
    return prefix === null || slashDismissed() ? [] : slashCandidates(props.commands, prefix);
  });

  const activeMention = createMemo(() => {
    if (mentionDismissed() || matchingCommands().length > 0) return null;
    return findActiveMention(text(), caretPos());
  });

  createEffect(() => {
    const m = activeMention();
    const sid = props.sessionId;
    const cwd = props.workspaceCwd;
    const searchFiles = props.onSearchFiles;
    if (!m) {
      searchSeq += 1;
      setSearchResults(null);
      return;
    }
    const query = m.query;
    const slashIdx = query.lastIndexOf("/");
    const dir = slashIdx >= 0 ? query.slice(0, slashIdx) : "";
    const mySeq = ++searchSeq;
    let cancelled = false;

    const loadDirectoryFallback = () => {
      if (
        !props.onListFiles ||
        cancelled ||
        mySeq !== searchSeq ||
        props.sessionId !== sid ||
        props.workspaceCwd !== cwd
      ) {
        return;
      }
      const cached = fetchedDirs.get(dir);
      if (cached) {
        setRemoteFiles(cached);
        return;
      }
      void props.onListFiles(dir || undefined).then(
        (entries) => {
          if (
            cancelled ||
            mySeq !== searchSeq ||
            props.sessionId !== sid ||
            props.workspaceCwd !== cwd
          ) {
            return;
          }
          fetchedDirs.set(dir, entries);
          setRemoteFiles(entries);
        },
        () => {},
      );
    };

    if (searchFiles) {
      const timer = setTimeout(() => {
        if (
          cancelled ||
          mySeq !== searchSeq ||
          props.sessionId !== sid ||
          props.workspaceCwd !== cwd
        ) {
          return;
        }
        void searchFiles(query).then(
          (entries) => {
            if (
              cancelled ||
              mySeq !== searchSeq ||
              props.sessionId !== sid ||
              props.workspaceCwd !== cwd
            ) {
              return;
            }
            if (entries === null) {
              setSearchResults(null);
              loadDirectoryFallback();
              return;
            }
            setSearchResults(entries);
          },
          () => {},
        );
      }, WORKSPACE_FILE_SEARCH_DEBOUNCE_MS);
      onCleanup(() => {
        cancelled = true;
        clearTimeout(timer);
      });
      return;
    }

    setSearchResults(null);
    loadDirectoryFallback();
    onCleanup(() => {
      cancelled = true;
    });
  });

  const mentionCandidates = createMemo(() => {
    const m = activeMention();
    if (!m) return [];
    const server = searchResults();
    if (server !== null) {
      return server.slice(0, MENTION_LIMIT);
    }
    const q = m.query.toLowerCase();
    const pool = new Set<string>([...(props.workspaceFiles ?? []), ...remoteFiles()]);
    return Array.from(pool)
      .filter((p) => p.toLowerCase().includes(q))
      .slice(0, MENTION_LIMIT);
  });

  const activeSkill = createMemo(() =>
    isShellMode() || skillDismissed() || matchingCommands().length > 0 || activeMention()
      ? null
      : findActiveSkillMention(text(), caretPos()),
  );
  const skillMatches = createMemo(() => {
    const m = activeSkill();
    return m ? skillCandidates(props.commands, m.query) : [];
  });
  const tokenPopup = createMemo(() => {
    const files = mentionCandidates();
    if (files.length > 0 && activeMention()) {
      return {
        ...mentionPopupDescriptor(files),
        pick: (i: number) => applyMention(files[i]!),
        dismiss: () => setMentionDismissed(true),
      };
    }
    const skills = skillMatches();
    if (skills.length > 0 && activeSkill()) {
      return {
        ...skillPopupDescriptor(skills),
        pick: (i: number) => applySkill(skills[i]!.name),
        dismiss: () => setSkillDismissed(true),
      };
    }
    return null;
  });

  createEffect(() => { if (slashIndex() >= matchingCommands().length) setSlashIndex(0); });
  let lastPopupKind: string | undefined;
  createEffect(() => {
    const p = tokenPopup();
    if (p?.component !== lastPopupKind) { lastPopupKind = p?.component; setMentionIndex(0); }
    else if (mentionIndex() >= (p?.items.length ?? 0)) setMentionIndex(0);
  });

  createEffect(() => {
    const cmds = matchingCommands();
    if (cmds.length === 0) return;
    const idx = slashIndex();
    queueMicrotask(() => {
      document.getElementById(`slash-cmd-${idx}`)?.scrollIntoView?.({ block: "nearest" });
    });
  });

  const autoResize = () => {
    if (!textareaRef) return;
    textareaRef.style.height = "auto";
    textareaRef.style.height = `${Math.min(200, Math.max(44, textareaRef.scrollHeight))}px`;
  };

  const applySlashCommand = (cmd: CommandInfo) => {
    props.onInvalidatePromptRetry?.();
    const next = cmd.args ? `/${cmd.name} ` : `/${cmd.name}`;
    updateDraftText(next);
    setCaretPos(next.length);
    setSlashDismissed(true);
    textareaRef?.focus();
    queueMicrotask(autoResize);
    if (cmd.auto_execute && !cmd.args) {
      void submit("prompt");
    }
  };

  const applyToken = (m: MentionToken, insertion: string, caretAdvance: number, dismiss: () => void) => {
    props.onInvalidatePromptRetry?.();
    const { value, caret } = replaceToken(text(), m, insertion, caretAdvance);
    updateDraftText(value);
    setCaretPos(caret);
    dismiss();
    textareaRef?.focus();
    queueMicrotask(() => {
      if (textareaRef) textareaRef.selectionStart = textareaRef.selectionEnd = caret;
      autoResize();
    });
  };
  const applyMention = (path: string) => {
    const m = activeMention();
    if (!m) return;
    const insertion = formatMentionInsertion(path);
    applyToken(m, insertion, insertion.length, () => setMentionDismissed(path.endsWith("/") ? false : true));
  };
  const applySkill = (name: string) => {
    const m = activeSkill();
    if (!m) return;
    const { insertion, caretAdvance } = formatSkillInsertion(name, text().slice(m.end));
    applyToken(m, insertion, caretAdvance, () => setSkillDismissed(true));
  };

  const ingestFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    const gen = sessionGeneration;
    const added: ComposerAttachment[] = [];
    const rejected: string[] = [];
    let callReservedCount = 0;
    let callReservedBytes = 0;
    const releaseReservation = (count: number, bytes: number) => {
      if (gen !== sessionGeneration) return;
      reservedAttachmentCount = Math.max(0, reservedAttachmentCount - count);
      reservedAttachmentBytes = Math.max(0, reservedAttachmentBytes - bytes);
    };
    try {
      for (const file of files) {
        if (gen !== sessionGeneration) return;
        const label = file.name || t("composer.defaultFileName");
        if (file.size > MAX_ATTACHMENT_BYTES) {
          rejected.push(t("composer.rejectTooLarge", { label }));
          continue;
        }
        const cur = attachments();
        const curBytes = cur.reduce((sum, a) => sum + a.size, 0);
        if (cur.length + reservedAttachmentCount + 1 > MAX_ATTACHMENT_COUNT) {
          rejected.push(t("composer.rejectTooMany", { label, max: MAX_ATTACHMENT_COUNT }));
          continue;
        }
        if (curBytes + reservedAttachmentBytes + file.size > MAX_TOTAL_ATTACHMENT_BYTES) {
          rejected.push(t("composer.rejectTotalSize", { label }));
          continue;
        }
        reservedAttachmentCount += 1;
        reservedAttachmentBytes += file.size;
        callReservedCount += 1;
        callReservedBytes += file.size;
        const releaseSingle = () => {
          callReservedCount -= 1;
          callReservedBytes -= file.size;
          releaseReservation(1, file.size);
        };
        const id = `att-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
        const mime = file.type || "application/octet-stream";
        if (mime.startsWith("image/")) {
          try {
            const data = await readFileAsBase64(file);
            if (gen !== sessionGeneration) return;
            const candidate: ComposerAttachment = {
              id,
              kind: "image",
              name: file.name || "image.png",
              mime,
              size: file.size,
              data,
            };
            if (isDuplicateAttachment(candidate, [...attachments(), ...added])) {
              releaseSingle();
              continue;
            }
            added.push(candidate);
          } catch {
            releaseSingle();
            if (gen !== sessionGeneration) return;
            rejected.push(t("composer.rejectImageRead", { label }));
          }
        } else {
          try {
            const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
            if (gen !== sessionGeneration) return;
            if (head.includes(0)) {
              releaseSingle();
              rejected.push(t("composer.rejectBinary", { label }));
              continue;
            }
            const textContent = await readFileAsText(file);
            if (gen !== sessionGeneration) return;
            const candidate: ComposerAttachment = {
              id,
              kind: "file",
              name: file.name || "file.txt",
              mime,
              size: file.size,
              textContent,
            };
            if (isDuplicateAttachment(candidate, [...attachments(), ...added])) {
              releaseSingle();
              continue;
            }
            added.push(candidate);
          } catch {
            releaseSingle();
            if (gen !== sessionGeneration) return;
            rejected.push(t("composer.rejectFileRead", { label }));
          }
        }
      }
      if (gen !== sessionGeneration) return;
      if (added.length > 0) {
        props.onInvalidatePromptRetry?.();
        const nextAttachments = [...attachments(), ...added];
        setAttachments(nextAttachments);
        persistCurrentDraft();
      }
      if (rejected.length > 0) {
        props.onValidationError?.(rejected.join("; "));
      }
    } finally {
      releaseReservation(callReservedCount, callReservedBytes);
    }
  };

  const removeAttachment = (id: string) => {
    props.onInvalidatePromptRetry?.();
    setAttachments((prev) => prev.filter((a) => a.id !== id));
    persistCurrentDraft();
    queueMicrotask(() => focusElementSafely(textareaRef));
  };

  const [queuedSubmitBeforeReady, setQueuedSubmitBeforeReady] = createSignal<{
    val: string;
    mode: "prompt" | "steer";
    attachments: ComposerAttachment[];
  } | null>(null);

  const dispatchSend = async (
    val: string,
    mode: "prompt" | "steer",
    currentAttachments: ComposerAttachment[],
    gen: number,
    targetSid: string | undefined,
  ) => {
    setSending(true);
    try {
      if (currentAttachments.length > 0) {
        await props.onSend(val, mode, currentAttachments);
      } else {
        await props.onSend(val, mode);
      }
    } catch {
      if (gen === sessionGeneration) {
        // Restore the failed prompt ahead of anything typed since, and keep its attachments.
        const typed = text();
        const prefix = val && typed ? `${val}\n\n` : val;
        const restored = typed ? `${prefix}${typed}` : val;
        setText(restored);
        props.onDraftChange?.(restored);
        setCaretPos(typed ? prefix.length + caretPos() : val.length);
        setAttachments(mergeDraftAttachments(currentAttachments, attachments()));
        persistCurrentDraft(targetSid);
        queueMicrotask(autoResize);
      }
    } finally {
      if (gen === sessionGeneration) {
        setSending(false);
        queueMicrotask(() => {
          if (typeof document !== "undefined" && document.activeElement === document.body) {
            focusElementSafely(textareaRef);
          }
        });
      }
    }
  };

  const canQueuePreReady = () =>
    !props.sessionId && !hasBoundSession() && queuedSubmitBeforeReady() === null;

  createEffect(() => {
    const queued = queuedSubmitBeforeReady();
    if (!queued) return;
    if (props.disabled) {
      setQueuedSubmitBeforeReady(null);
      if (!untrack(text)) {
        setText(queued.val);
        props.onDraftChange?.(queued.val);
        setCaretPos(queued.val.length);
        setAttachments(mergeDraftAttachments(queued.attachments, untrack(attachments)));
        queueMicrotask(autoResize);
      }
      return;
    }
    if (props.canSubmit !== false && !sending()) {
      setQueuedSubmitBeforeReady(null);
      void dispatchSend(
        queued.val,
        queued.mode,
        queued.attachments,
        sessionGeneration,
        props.sessionId,
      );
    }
  });

  const submit = async (mode: "prompt" | "steer") => {
    const val = text().trim();
    const currentAttachments = attachments();
    if ((!val && currentAttachments.length === 0) || props.disabled || sending()) return;
    if (props.canSubmit === false && !canQueuePreReady()) return;
    const gen = sessionGeneration;
    const targetSid = props.sessionId;
    if (val) {
      setHistory((prev) => (prev[0] === val ? prev : [val, ...prev.slice(0, 49)]));
    }
    setHistoryCursor(-1);
    setDraftBeforeHistory("");
    setText("");
    props.onDraftChange?.("");
    setCaretPos(0);
    setAttachments([]);
    persistCurrentDraft(targetSid);
    setPopupsDismissed(false);
    queueMicrotask(() => {
      autoResize();
      focusElementSafely(textareaRef);
    });
    if (props.canSubmit === false) {
      setQueuedSubmitBeforeReady({ val, mode, attachments: currentAttachments });
      return;
    }
    await dispatchSend(val, mode, currentAttachments, gen, targetSid);
  };

  const handlePaste = (ev: ClipboardEvent) => {
    const items = ev.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === "file") {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      ev.preventDefault();
      void ingestFiles(files);
    }
  };

  const handleDrop = (ev: DragEvent) => {
    ev.preventDefault();
    setDragActive(false);
    if (ev.dataTransfer?.files && ev.dataTransfer.files.length > 0) {
      void ingestFiles(ev.dataTransfer.files);
    }
  };

  const commitQueueEdit = async (inputId: string) => {
    const nextText = editingQueueText().trim();
    setEditingQueueId(null);
    if (!nextText || !props.onUpdateQueued) return;
    try {
      await props.onUpdateQueued(inputId, { text: nextText });
    } catch {
      // Error toast is already pushed by store.updateQueuedInput.
    }
  };

  const onKeyDown = (ev: KeyboardEvent) => {
    if (isComposingKeyEvent(ev)) return;

    const cmds = matchingCommands();
    if (cmds.length > 0 && !text().includes(" ")) {
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        setSlashIndex((i) => (i + 1) % cmds.length);
        return;
      }
      if (ev.key === "ArrowUp") {
        ev.preventDefault();
        setSlashIndex((i) => (i - 1 + cmds.length) % cmds.length);
        return;
      }
      if (ev.key === "Tab") {
        ev.preventDefault();
        const chosen = cmds[slashIndex()];
        if (chosen) applySlashCommand(chosen);
        return;
      }
      if (ev.key === "Enter" && !ev.shiftKey) {
        ev.preventDefault();
        const chosen = cmds[slashIndex()];
        if (chosen && `/${chosen.name}` !== text().trim()) {
          applySlashCommand(chosen);
          return;
        }
      }
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        setSlashDismissed(true);
        return;
      }
    }

    const popup = tokenPopup();
    if (popup) {
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        setMentionIndex((i) => (i + 1) % popup.items.length);
        return;
      }
      if (ev.key === "ArrowUp") {
        ev.preventDefault();
        setMentionIndex((i) => (i - 1 + popup.items.length) % popup.items.length);
        return;
      }
      if (ev.key === "Tab" || (ev.key === "Enter" && !ev.shiftKey)) {
        ev.preventDefault();
        if (popup.items[mentionIndex()]) popup.pick(mentionIndex());
        return;
      }
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        popup.dismiss();
        return;
      }
    }

    // Prompt input history on first/last line
    const hist = history();
    if (hist.length > 0 && !ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      if (ev.key === "ArrowUp" && isOnFirstLine(textareaRef)) {
        const cur = historyCursor();
        if (cur === -1) {
          setDraftBeforeHistory(text());
        }
        const nextIdx = Math.min(hist.length - 1, cur + 1);
        if (nextIdx !== cur || cur === -1) {
          ev.preventDefault();
          const recalled = hist[nextIdx]!;
          props.onInvalidatePromptRetry?.();
          setHistoryCursor(nextIdx);
          updateDraftText(recalled);
          setCaretPos(recalled.length);
          queueMicrotask(() => {
            if (textareaRef) {
              textareaRef.selectionStart = textareaRef.selectionEnd = recalled.length;
            }
            autoResize();
          });
          return;
        }
      }
      if (ev.key === "ArrowDown" && historyCursor() >= 0 && isOnLastLine(textareaRef)) {
        ev.preventDefault();
        const nextIdx = historyCursor() - 1;
        setHistoryCursor(nextIdx);
        const restored = nextIdx >= 0 ? hist[nextIdx]! : draftBeforeHistory();
        props.onInvalidatePromptRetry?.();
        updateDraftText(restored);
        setCaretPos(restored.length);
        queueMicrotask(() => {
          if (textareaRef) {
            textareaRef.selectionStart = textareaRef.selectionEnd = restored.length;
          }
          autoResize();
        });
        return;
      }
    }

    if (ev.key === "Escape" && props.busy) {
      ev.preventDefault();
      ev.stopPropagation();
      props.onCancel();
      return;
    }

    if (ev.ctrlKey && !ev.metaKey && !ev.altKey && ev.key.toLowerCase() === "j") {
      ev.preventDefault();
      const start = textareaRef.selectionStart ?? text().length;
      const end = textareaRef.selectionEnd ?? start;
      const next = text().slice(0, start) + "\n" + text().slice(end);
      updateDraftText(next);
      setCaretPos(start + 1);
      queueMicrotask(() => {
        textareaRef.selectionStart = textareaRef.selectionEnd = start + 1;
        autoResize();
      });
      return;
    }

    if (ev.ctrlKey && !ev.metaKey && !ev.altKey && ev.key.toLowerCase() === "s" && props.busy) {
      ev.preventDefault();
      void submit("steer");
      return;
    }

    if (ev.altKey && ev.key === "Enter" && props.busy) {
      ev.preventDefault();
      void submit("prompt");
      return;
    }

    if (ev.key === "Enter" && !ev.shiftKey && !ev.altKey) {
      ev.preventDefault();
      void submit("prompt");
    }
  };

  const canSend = () =>
    !props.disabled &&
    !sending() &&
    (props.canSubmit !== false || canQueuePreReady()) &&
    (Boolean(text().trim()) || attachments().length > 0);

  const attachButton = (
    <button
      type="button"
      class="composer-icon-btn"
      disabled={props.disabled}
      title={t("composer.attachTitle")}
      aria-label={t("composer.attachAria")}
      onClick={() => fileInputRef?.click()}
    >
      <Paperclip size={15} aria-hidden="true" />
    </button>
  );

  const sendControls = (
    <Show
      when={props.busy}
      fallback={
        <button
          type="button"
          class="composer-send-btn btn-primary"
          disabled={!canSend()}
          aria-label={t("composer.sendAria")}
          title={t("composer.sendTitle")}
          onClick={() => void submit("prompt")}
        >
          <ArrowUp size={16} aria-hidden="true" />
        </button>
      }
    >
      <Show when={canSend()}>
        <button
          type="button"
          class="btn btn-ghost btn-sm"
          title={t("composer.steerTitle")}
          onClick={() => void submit("steer")}
        >
          <CornerDownRight size={13} aria-hidden="true" />
          <span>{t("composer.steer")}</span>
        </button>
      </Show>
      <button
        type="button"
        class="composer-stop-btn"
        aria-label={t("composer.stopAria")}
        title={t("composer.stopTitle")}
        onClick={props.onCancel}
      >
        <Square size={12} fill="currentColor" aria-hidden="true" />
      </button>
    </Show>
  );

  return (
    <div class="composer-inner" data-component="composer">
      <Show when={props.queue.length > 0}>
        <div class="queue-strip" data-component="queue-strip">
          <For each={props.queue}>
            {(item) => {
              const queueId = () => item.input_id ?? item.id ?? "";
              const isEditing = () => editingQueueId() === queueId();
              const editable = () => (props.canEditQueuedItem ? props.canEditQueuedItem(item) : true);
              const mediaStats = () => {
                const blocks = item.content ?? [];
                const imgs = Math.max(
                  item.images?.length ?? 0,
                  blocks.filter((b) => b.type === "image").length,
                );
                const files = blocks.filter((b) => b.type === "file" || b.type === "mention").length;
                return { imgs, files };
              };
              return (
                <div class="queue-chip">
                  <span class="queue-chip-lane">
                    {item.lane === "follow_up"
                      ? t("composer.queueLaneQueued")
                      : t("composer.queueLaneSteer")}
                  </span>
                  <Show
                    when={!isEditing()}
                    fallback={
                      <input
                        type="text"
                        class="queue-chip-edit"
                        aria-label={t("composer.queueEditAria")}
                        value={editingQueueText()}
                        onInput={(e) => setEditingQueueText(e.currentTarget.value)}
                        onKeyDown={(e) => {
                          if (isComposingKeyEvent(e)) return;
                          if (e.key === "Enter") {
                            e.preventDefault();
                            e.stopPropagation();
                            void commitQueueEdit(queueId());
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            e.stopPropagation();
                            setEditingQueueId(null);
                          }
                        }}
                      />
                    }
                  >
                    <span class="queue-chip-text" title={stripBidiControls(item.text)}>
                      <BidiText
                        text={
                          item.text ||
                          (mediaStats().imgs > 0
                            ? t("composer.queuePlaceholderImage")
                            : t("composer.queuePlaceholderAttachment"))
                        }
                      />
                    </span>
                    <Show when={mediaStats().imgs > 0}>
                      <span class="queue-chip-media" title={t("composer.queueImageTitle")}>
                        {tCount(
                          mediaStats().imgs,
                          "composer.queueImageCountOne",
                          "composer.queueImageCountOther",
                        )}
                      </span>
                    </Show>
                    <Show when={mediaStats().files > 0}>
                      <span class="queue-chip-media" title={t("composer.queueFileTitle")}>
                        {tCount(
                          mediaStats().files,
                          "composer.queueFileCountOne",
                          "composer.queueFileCountOther",
                        )}
                      </span>
                    </Show>
                  </Show>
                  <Show when={isEditing()} fallback={
                    <>
                      <Show when={props.onUpdateQueued && item.lane === "follow_up"}>
                        <button
                          type="button"
                          class="btn btn-ghost btn-sm btn-icon-sm"
                          onClick={() =>
                            void props.onUpdateQueued?.(queueId(), { lane: "steer" }).catch(() => {})
                          }
                          title={t("composer.queuePromoteTitle")}
                          aria-label={t("composer.queuePromoteAria")}
                        >
                          <CornerDownRight size={13} aria-hidden="true" />
                        </button>
                      </Show>
                      <Show when={props.onUpdateQueued}>
                        <button
                          type="button"
                          class="btn btn-ghost btn-sm btn-icon-sm"
                          disabled={!editable()}
                          onClick={() => {
                            if (!editable()) return;
                            setEditingQueueId(queueId());
                            setEditingQueueText(item.text);
                          }}
                          title={
                            editable()
                              ? t("composer.queueEditTitle")
                              : item.attachmentsKnown === false
                                ? t("composer.queueEditSyncingTitle")
                                : t("composer.queueEditReloadTitle")
                          }
                          aria-label={t("composer.queueEditButtonAria")}
                        >
                          <Pencil size={12} aria-hidden="true" />
                        </button>
                      </Show>
                    </>
                  }>
                    <button
                      type="button"
                      class="btn btn-ghost btn-sm btn-icon-sm"
                      onClick={() => void commitQueueEdit(queueId())}
                      title={t("composer.queueSaveTitle")}
                      aria-label={t("composer.queueSaveAria")}
                    >
                      <Check size={13} aria-hidden="true" />
                    </button>
                  </Show>
                  <button
                    type="button"
                    class="btn btn-ghost btn-sm btn-icon-sm"
                    onClick={() => props.onDeleteQueued(queueId())}
                    title={t("composer.queueRemoveTitle")}
                    aria-label={
                      item.text
                        ? t("composer.queueRemoveItemAria", { text: item.text })
                        : t("composer.queueRemoveAria")
                    }
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                </div>
              );
            }}
          </For>
        </div>
      </Show>

      <Show when={matchingCommands().length > 0}>
        <div
          id="composer-slash-listbox"
          class="slash-popup"
          role="listbox"
          aria-label={t("composer.slashCommandsAria")}
        >
          <For each={matchingCommands()}>
            {(cmd, idx) => (
              <button
                id={`slash-cmd-${idx()}`}
                type="button"
                role="option"
                aria-selected={slashIndex() === idx()}
                class={`slash-item ${slashIndex() === idx() ? "selected" : ""}`}
                onClick={() => applySlashCommand(cmd)}
              >
                <span class="slash-name">
                  /{cmd.name}
                  {cmd.args ? ` ${cmd.args}` : ""}
                </span>
                <span class="slash-desc">{cmd.description ?? ""}</span>
              </button>
            )}
          </For>
        </div>
      </Show>

      <Show when={tokenPopup()}>
        {(popup) => (
          <div class="slash-popup" data-component={popup().component} role="listbox" aria-label={popup().label}>
            <For each={popup().items}>
              {(item, idx) => (
                <button
                  id={`${popup().idPrefix}-${idx()}`}
                  type="button"
                  role="option"
                  aria-selected={mentionIndex() === idx()}
                  class={`slash-item ${mentionIndex() === idx() ? "selected" : ""}`}
                  onClick={() => popup().pick(idx())}
                >
                  <span class="slash-name">{popup().sigil}<BidiLabel text={item.text} /></span>
                  <span class="slash-desc">{item.detail}</span>
                </button>
              )}
            </For>
          </div>
        )}
      </Show>

      <div
        class={`composer-box ${isShellMode() ? "composer-shell-active" : ""} ${dragActive() ? "composer-drag-active" : ""}`}
        onDragEnter={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDragActive(false);
        }}
        onDrop={handleDrop}
      >
        <Show when={isShellMode()}>
          <div class="composer-shell-bar" data-component="shell-mode-indicator">
            <span class="inline-flex items-center gap-1.5 font-medium">
              <Terminal size={13} aria-hidden="true" />
              <span>{t("composer.shellPrefixLabel")}</span>
            </span>
            <span class="text-muted-foreground">{t("composer.shellPrefixUnsupported")}</span>
          </div>
        </Show>

        <Show when={attachments().length > 0}>
          <div class="composer-attachments" data-component="composer-attachments">
            <For each={attachments()}>
              {(att) => (
                <div class="composer-attachment-chip">
                  <Show
                    when={att.kind === "image" && att.data}
                    fallback={<FileText size={14} class="text-muted-foreground shrink-0" />}
                  >
                    <img
                      src={`data:${att.mime};base64,${att.data}`}
                      alt={stripBidiControls(att.name)}
                      class="composer-attachment-thumb"
                    />
                  </Show>
                  <BidiLabel class="truncate" text={att.name} />
                  <span class="text-dim-foreground shrink-0 tabular-nums">{formatBytes(att.size)}</span>
                  <button
                    type="button"
                    class="btn btn-ghost btn-sm composer-attachment-remove"
                    aria-label={t("composer.removeAttachmentAria", { name: stripBidiControls(att.name) })}
                    onClick={() => removeAttachment(att.id)}
                  >
                    <X size={13} />
                  </button>
                </div>
              )}
            </For>
          </div>
        </Show>

        <textarea
          ref={textareaRef}
          id="composer-input"
          class="composer-textarea"
          role="combobox"
          aria-label={t("composer.messageInputAria")}
          aria-autocomplete="list"
          aria-controls="composer-slash-listbox"
          aria-expanded={matchingCommands().length > 0 || Boolean(tokenPopup())}
          aria-activedescendant={
            matchingCommands().length > 0
              ? `slash-cmd-${slashIndex()}`
              : tokenPopup()
                ? `${tokenPopup()!.idPrefix}-${mentionIndex()}`
                : undefined
          }
          placeholder={
            props.disabled
              ? t("composer.placeholderDisconnected")
              : props.busy
                ? props.editorConfig?.busy_placeholder || t("composer.placeholderBusy")
                : props.editorConfig?.placeholder || t("composer.placeholderIdle")
          }
          disabled={props.disabled}
          value={text()}
          onInput={(e) => {
            props.onInvalidatePromptRetry?.();
            updateDraftText(e.currentTarget.value);
            setCaretPos(e.currentTarget.selectionStart ?? e.currentTarget.value.length);
            setHistoryCursor(-1);
            setPopupsDismissed(false);
            autoResize();
          }}
          onClick={(e) => setCaretPos(e.currentTarget.selectionStart ?? e.currentTarget.value.length)}
          onKeyUp={(e) => setCaretPos(e.currentTarget.selectionStart ?? e.currentTarget.value.length)}
          onPaste={handlePaste}
          onKeyDown={onKeyDown}
        />

        <Show when={props.editorHint}>
          {(hint) => (
            <div class="composer-editor-hint" data-component="editor-hint">
              {hint()}
            </div>
          )}
        </Show>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          tabIndex={-1}
          class="sr-only"
          aria-label={t("composer.attachInputAria")}
          onChange={(e) => {
            if (e.currentTarget.files) {
              void ingestFiles(e.currentTarget.files);
              e.currentTarget.value = "";
            }
          }}
        />

        {props.renderToolbar ? (
          props.renderToolbar({ attachButton, sendControls })
        ) : (
          <div class="composer-toolbar">
            <div class="composer-toolbar-left">{attachButton}</div>
            <div class="composer-toolbar-right">{sendControls}</div>
          </div>
        )}
      </div>
    </div>
  );
}
