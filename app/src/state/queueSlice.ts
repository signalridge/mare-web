import type { QueuedInput } from "../rpc/types";
import { resolveSessionDisplayTitle } from "./composerDrafts";
import {
  contentMetaCompatible,
  extractSlashCommandMessage,
  filterConsumedInlineAttachments,
  formatAttachedFileOpenTag,
  hasImageBytes,
  imagesMetaCompatible,
  isRetriableRpcError,
  localReceiptMatchesServerItem,
  makeRequestId,
  nonEmptyStr,
} from "./storeHelpers";
import type { ComposerAttachment, QueueMergeMode, StoreContext } from "./storeTypes";
import { historyStrings } from "../lib/strings/history";
import { hasOlder } from "./historyWindow";
import { findLastForkableUserEntry } from "./timeline";

export function createQueueSlice(ctx: StoreContext) {
  const { rpc, signals, runtime, actions } = ctx;
  const {
    sessions,
    sessionsCursor,
    hasMoreSessions,
    archivedSessions,
    sessionPreviews,
    activeSession,
    sessionLoading,
    setSessionLoading,
    timeline,
    historyWindow,
    busy,
    activeTurnId,
    queue,
    setQueue,
    localQueueVersion,
    setLocalQueueVersion,
  } = signals;

  function invalidatePromptRetry(): void {
    runtime.failedPromptRetry = null;
  }

  function mergeQueueWithLocal(
    items: QueuedInput[],
    opts: {
      pruneMissing?: boolean;
      mode?: QueueMergeMode;
      targetIds?: ReadonlySet<string>;
      authoritativeIds?: ReadonlySet<string>;
      knownIds?: ReadonlySet<string>;
    } = {},
  ): QueuedInput[] {
    const pruneMissing = opts.pruneMissing ?? true;
    const mode: QueueMergeMode = opts.mode ?? "event";
    const prevById = new Map<string, QueuedInput>();
    for (const q of queue()) {
      const id = q.input_id ?? q.id;
      if (id) prevById.set(id, q);
    }
    const activeIds = new Set<string>();
    const merged = items.map((item) => {
      const id = item.input_id ?? item.id;
      if (id) activeIds.add(id);
      if (mode === "local_patch" && (!id || !opts.targetIds?.has(id))) {
        return item;
      }
      const isAuthoritativeItem =
        mode === "authoritative" || Boolean(id && opts.authoritativeIds?.has(id));
      const prev = id ? prevById.get(id) : undefined;
      let localEntry = id ? runtime.localQueueAttachments.get(id) : undefined;
      if (isAuthoritativeItem && id && localEntry && !localReceiptMatchesServerItem(localEntry, item)) {
        runtime.localQueueAttachments.delete(id);
        setLocalQueueVersion((n) => n + 1);
        localEntry = undefined;
      }
      const localAtts = localEntry?.attachments;

      const hasImages = Array.isArray(item.images) && item.images.length > 0;
      const serverClearedImages =
        isAuthoritativeItem &&
        Array.isArray(item.images) &&
        item.images.length === 0;
      const serverHasUsableImages =
        hasImages && item.images!.every((img) => hasImageBytes(img));
      const prevHasUsableImages =
        Array.isArray(prev?.images) &&
        prev!.images.length > 0 &&
        prev!.images.every((img) => hasImageBytes(img)) &&
        (!hasImages || mode === "event" || imagesMetaCompatible(prev!.images!, item.images!));
      const localImageParts = localAtts
        ?.filter((a) => a.kind === "image" && hasImageBytes(a))
        .map((a) => ({
          mime: a.mime,
          size: a.size,
          data: a.data!,
          ...(a.path ? { path: a.path } : {}),
        }));
      const nextImages = serverHasUsableImages
        ? item.images
        : serverClearedImages
          ? undefined
          : prevHasUsableImages
            ? prev!.images
            : localImageParts && localImageParts.length > 0
              ? localImageParts
              : hasImages
                ? item.images
                : prev?.images;

      const hasServerContent = Array.isArray(item.content) && item.content.length > 0;
      const hasServerNonTextContent = Boolean(item.content?.some((b) => b.type !== "text"));
      const serverClearedContent =
        isAuthoritativeItem &&
        (Array.isArray(item.images) || Array.isArray(item.content)) &&
        !hasServerNonTextContent;
      const serverContentHasUsableMedia =
        hasServerContent &&
        item.content!.every((b) => b.type !== "image" || hasImageBytes(b));
      const prevContentHasUsableMedia =
        Array.isArray(prev?.content) &&
        prev!.content.length > 0 &&
        prev!.content.every((b) => b.type !== "image" || hasImageBytes(b)) &&
        (!hasServerContent || mode === "event" || contentMetaCompatible(prev!.content, item.content!));
      const localFileContent = localAtts
        ?.filter((a) => a.kind === "file" && Boolean(a.path))
        .map((a) => ({
          type: "file",
          path: a.path!,
          name: a.name,
          ...(a.mime ? { mime: a.mime } : {}),
        }));
      const nextContent = serverContentHasUsableMedia
        ? item.content
        : serverClearedContent
          ? hasServerContent
            ? item.content
            : undefined
          : prevContentHasUsableMedia
            ? prev!.content
            : localFileContent && localFileContent.length > 0
              ? localFileContent
              : hasServerContent
                ? item.content
                : prev?.content;

      const itemHasExplicitMeta = Array.isArray(item.images) || Array.isArray(item.content);
      let attachmentsKnown = false;
      if (isAuthoritativeItem) {
        attachmentsKnown = true;
      } else if (mode === "local_patch") {
        if (id && opts.knownIds?.has(id)) {
          attachmentsKnown = true;
        } else {
          attachmentsKnown = Boolean(prev?.attachmentsKnown && (!prev || item.text === prev.text));
        }
      } else {
        const localInlineFiles = localEntry?.attachments.filter(
          (a) => a.kind !== "image" && !a.path && a.textContent !== undefined,
        );
        const matchesInitialLocal =
          !prev &&
          localEntry?.pendingFirstEvent === true &&
          (localInlineFiles && localInlineFiles.length > 0
            ? localInlineFiles.every((a) => item.text.includes(formatAttachedFileOpenTag(a.name)))
            : item.text === localEntry.submittedText);
        if (localEntry) {
          localEntry.pendingFirstEvent = false;
        }
        attachmentsKnown = Boolean(itemHasExplicitMeta || matchesInitialLocal);
      }
      return {
        ...item,
        ...(nextImages && nextImages.length > 0 ? { images: nextImages } : {}),
        ...(nextContent && nextContent.length > 0 ? { content: nextContent } : {}),
        attachmentsKnown,
      };
    });
    if (pruneMissing) {
      for (const key of runtime.localQueueAttachments.keys()) {
        if (!activeIds.has(key)) runtime.localQueueAttachments.delete(key);
      }
    }
    return merged;
  }

  async function reconcileQueueMetadata(
    sessionId: string,
    transGen = runtime.sessionTransitionGen,
  ): Promise<void> {
    const myQueueGen = runtime.queueSyncGen;
    try {
      const qRes = await rpc.call<{ data?: QueuedInput[] }>(
        "agent.list_queue",
        { session_id: sessionId },
      );
      if (
        myQueueGen !== runtime.queueSyncGen ||
        transGen !== runtime.sessionTransitionGen ||
        activeSession()?.session_id !== sessionId
      ) {
        return;
      }
      const list = Array.isArray(qRes?.data) ? qRes.data : [];
      setQueue(mergeQueueWithLocal(list, { pruneMissing: true, mode: "authoritative" }));
    } catch {
      // Non-fatal; attachmentsKnown === false keeps replacement editing safely blocked.
    }
  }

  function buildPromptInput(
    text: string,
    attachments?: ComposerAttachment[],
  ): string | Array<Record<string, unknown>> {
    if (!attachments || attachments.length === 0) {
      return text;
    }
    const parts: Array<Record<string, unknown>> = [];
    if (text) {
      parts.push({ type: "text", text });
    }
    for (const att of attachments) {
      if (att.kind === "image" && hasImageBytes(att)) {
        parts.push({
          type: "image",
          mime: att.mime,
          data: att.data!,
          ...(att.path ? { path: att.path } : {}),
        });
      } else if (att.kind !== "image" && att.path) {
        parts.push({
          type: "file",
          path: att.path,
          name: att.name,
          ...(att.mime ? { mime: att.mime } : {}),
        });
      } else if (att.textContent !== undefined) {
        parts.push({
          type: "text",
          text: `\n${formatAttachedFileOpenTag(att.name)}\n${att.textContent}\n</attached_file>`,
        });
      }
    }
    return parts.length > 0 ? parts : text;
  }

  function recordLocalQueueReceipt(
    sessionId: string,
    transGen: number,
    inputId: string,
    attachments: ComposerAttachment[],
    submittedText: string,
  ): void {
    const alreadyQueued = queue().some((q) => (q.input_id ?? q.id) === inputId);
    runtime.localQueueAttachments.set(inputId, {
      attachments,
      submittedText,
      pendingFirstEvent: !alreadyQueued,
    });
    setLocalQueueVersion((n) => n + 1);
    runtime.queueSyncGen += 1;
    let nextQueue: QueuedInput[] = [];
    setQueue((prev) => {
      nextQueue = mergeQueueWithLocal(prev, {
        pruneMissing: false,
        mode: "local_patch",
        targetIds: new Set([inputId]),
        knownIds: new Set([inputId]),
      });
      return nextQueue;
    });
    if (nextQueue.some((q) => q.attachmentsKnown === false) && actions.hasMethod("agent.list_queue")) {
      void reconcileQueueMetadata(sessionId, transGen);
    }
  }

  async function sendPrompt(
    text: string,
    mode: "prompt" | "steer" = "prompt",
    attachments?: ComposerAttachment[],
  ): Promise<void> {
    if (runtime.switchingSession || runtime.pendingSwitchSessionId !== null || sessionLoading()) {
      const msg = "Please wait for the new session to finish loading before sending.";
      actions.pushToast(msg, "warning");
      throw new Error(msg);
    }
    const s = activeSession();
    if (!s) throw new Error("No active session");
    const gen = runtime.sessionTransitionGen;
    const trimmed = text.trim();
    const hasAttachments = Boolean(attachments && attachments.length > 0);
    if (!trimmed && !hasAttachments) return;

    // Never forward `!` / `!!` shell-mode submissions to agent.prompt, agent.steer, or ui.send_editor.
    if (trimmed.startsWith("!")) {
      runtime.failedPromptRetry = null;
      const msg =
        "Shell commands (! / !!) are not supported in Web and are blocked from being sent to the model.";
      actions.pushToast(msg, "warning");
      throw new Error(msg);
    }

    const isSlash = trimmed.startsWith("/") && mode === "prompt" && !hasAttachments;
    const input = isSlash ? trimmed : buildPromptInput(trimmed, attachments);
    if (
      !isSlash &&
      ((typeof input === "string" && input.length === 0) ||
        (Array.isArray(input) && input.length === 0))
    ) {
      const msg = "Attachment payload is missing; please re-attach the file and try again.";
      actions.pushToast(msg, "warning");
      throw new Error(msg);
    }
    const retryMethod = mode === "steer" && busy() ? "agent.steer" : "agent.prompt";
    const expectedTurnId =
      retryMethod === "agent.steer" ? (activeTurnId() ?? undefined) : undefined;
    const retryKey = isSlash
      ? ""
      : JSON.stringify([
          s.session_id,
          s.session_epoch ?? "",
          retryMethod,
          expectedTurnId ?? "",
          input,
        ]);
    const requestId =
      retryKey && runtime.failedPromptRetry?.key === retryKey
        ? runtime.failedPromptRetry.requestId
        : makeRequestId();
    const isNewOrClearSlash = isSlash && /^\/(?:new|clear)(?:\s|$)/.test(trimmed);
    if (!isNewOrClearSlash) {
      runtime.pendingCreateRetry = null;
    }

    try {
      if (isSlash) {
        if (isNewOrClearSlash) {
          runtime.failedPromptRetry = null;
          if (busy()) {
            const turnId = nonEmptyStr(activeTurnId());
            if (!turnId) {
              actions.pushToast(
                "Wait for the current turn to finish before starting a new session.",
                "warning",
              );
              return;
            }
            const cancelRes = await rpc.call<{
              turn_id?: string;
              cancelled?: boolean;
              removed?: unknown[];
            }>("agent.cancel", {
              session_id: s.session_id,
              ...(s.session_epoch ? { expected_epoch: s.session_epoch } : {}),
              turn_id: turnId,
              clear_queue: true,
            });
            if (runtime.sessionTransitionGen !== gen || activeSession()?.session_id !== s.session_id) {
              return;
            }
            const acknowledged =
              cancelRes?.cancelled !== false && cancelRes?.turn_id === turnId;
            if (!acknowledged) {
              actions.pushToast(
                "Current turn could not be cancelled yet; wait for it to finish before starting a new session.",
                "warning",
              );
              return;
            }
          }
          await actions.createSession();
          return;
        }
        if (/^\/clone(?:\s|$)/.test(trimmed)) {
          runtime.failedPromptRetry = null;
          if (busy()) {
            actions.pushToast("Wait for the current turn to finish before cloning.", "warning");
            return;
          }
          const hasAnyTurn =
            timeline().some((e) => e.kind === "user" || e.kind === "assistant") ||
            Boolean(s.leaf_entry_id);
          if (!hasAnyTurn) {
            actions.pushToast("Cannot clone an empty thread yet; send a message first.", "warning");
            return;
          }
          await actions.forkSession(s.session_id);
          return;
        }
        const forkMatch = /^\/fork(?:\s+(.*))?$/.exec(trimmed);
        if (forkMatch) {
          runtime.failedPromptRetry = null;
          if (busy()) {
            actions.pushToast("Wait for the current turn to finish before forking.", "warning");
            return;
          }
          const forkArg = (forkMatch[1] ?? "").trim();
          if (!forkArg) {
            const findTarget = () => findLastForkableUserEntry(timeline(), hasOlder(historyWindow()));
            let target = findTarget();
            // The window can hold only the tail of a long turn, whose message is in an older page.
            while (!target && (await actions.loadOlderHistory())) target = findTarget();
            if (activeSession()?.session_id !== s.session_id) return;
            if (!target?.entryId && historyWindow()?.error) {
              actions.pushToast(historyStrings.loadEarlierFailed, "error");
              return;
            }
            if (!target?.entryId) {
              actions.pushToast(
                "Fork is available after the first completed turn (or use /clone to duplicate the whole thread).",
                "warning",
              );
              return;
            }
            await actions.forkSession(s.session_id, target.entryId);
            return;
          }
          actions.pushToast("Use the Fork button on a message or in the sidebar to fork from a turn.", "info");
          return;
        }
        const resumeMatch = /^\/(?:resume|sessions)(?:\s+(.*))?$/.exec(trimmed);
        if (resumeMatch) {
          runtime.failedPromptRetry = null;
          if (busy()) {
            actions.pushToast("Wait for the current turn to finish before switching sessions.", "warning");
            return;
          }
          const targetArg = (resumeMatch[1] ?? "").trim();
          if (targetArg && targetArg !== "all" && !targetArg.startsWith("search ")) {
            const startGen = runtime.sessionTransitionGen;
            const startSid = activeSession()?.session_id;
            const targetLower = targetArg.toLowerCase();
            let exactIdMatch = sessions().find((item) => item.session_id === targetArg);
            if (!exactIdMatch) {
              await actions.refreshSessions();
              if (
                runtime.sessionTransitionGen !== startGen ||
                activeSession()?.session_id !== startSid ||
                busy()
              ) {
                return;
              }
              exactIdMatch = sessions().find((item) => item.session_id === targetArg);
              let pageCount = 0;
              while (!exactIdMatch && hasMoreSessions() && pageCount < 20) {
                const prevCursor = sessionsCursor();
                await actions.loadMoreSessions();
                if (
                  runtime.sessionTransitionGen !== startGen ||
                  activeSession()?.session_id !== startSid ||
                  busy()
                ) {
                  return;
                }
                pageCount += 1;
                exactIdMatch = sessions().find((item) => item.session_id === targetArg);
                if (sessionsCursor() === prevCursor) break;
              }
            }
            if (exactIdMatch) {
              await actions.switchSession(exactIdMatch.session_id);
              return;
            }
            const candidates = sessions().filter(
              (item) =>
                item.session_id.startsWith(targetArg) ||
                Boolean(item.name && item.name.toLowerCase() === targetLower),
            );
            if (candidates.length === 1) {
              await actions.switchSession(candidates[0]!.session_id);
              return;
            }
            if (candidates.length > 1) {
              actions.pushToast(
                `Ambiguous session match for "${targetArg}" (${candidates.length} sessions match). Use the full session ID or the sidebar.`,
                "warning",
              );
              return;
            }
            actions.pushToast(
              `No session matches "${targetArg}". Use the sidebar or Command Palette (Ctrl+K) to switch sessions.`,
              "warning",
            );
            return;
          }
          actions.pushToast("Use the sidebar or Command Palette (Ctrl+K) to switch sessions in Web.", "info");
          return;
        }
        const prevSummary = sessions().find((item) => item.session_id === s.session_id);
        const wasLikelyUnsaved = actions.isSessionLikelyUnsaved(true, prevSummary);
        const isArchiveCmd = /^\/archive(?:\s|$)/.test(trimmed);
        const isExitCmd = /^\/(?:exit|quit|q)(?:\s|$)/.test(trimmed);
        const isBareMermaidCmd = /^\/mermaid\s*$/.test(trimmed);
        if (isArchiveCmd) {
          runtime.pendingArchiveLabel = resolveSessionDisplayTitle(s, sessionPreviews());
        }
        const prevToastSeq = runtime.toastActivitySeq;
        const prevOverlaySeq = runtime.overlayActivitySeq;
        let res: { result?: unknown } | undefined;
        try {
          res = await rpc.call<{ result?: unknown }>("commands.run", {
            line: trimmed,
            session_id: s.session_id,
          });
        } finally {
          if (isArchiveCmd) {
            runtime.pendingArchiveLabel = null;
          }
        }
        if (runtime.overlayActivitySeq === prevOverlaySeq && runtime.toastActivitySeq === prevToastSeq) {
          const msg = extractSlashCommandMessage(res?.result);
          if (msg) {
            actions.pushToast(msg.text, msg.level);
          } else if (isExitCmd) {
            actions.pushToast(
              "Close this browser tab to leave the Web UI (the mare server stays running until stopped in the terminal).",
              "info",
            );
          } else if (isBareMermaidCmd) {
            actions.pushToast(
              "Usage: /mermaid [view|on|off|toggle|prefs|copy [index]|zoom <50-200|in|out|reset|status>|status]",
              "info",
            );
          }
        }
        if (/^\/theme(?:\s|$)/.test(trimmed)) {
          void actions.refreshTheme();
        } else if (/^\/name(?:\s|$)/.test(trimmed)) {
          await actions.refreshSessions();
          actions.broadcastSessionSync("catalog-changed", s.session_id);
        } else if (/^\/archive(?:\s|$)/.test(trimmed)) {
          const myTransGen = actions.beginSessionTransition();
          runtime.pendingSwitchSessionId = "__archiving__";
          setSessionLoading(true);
          try {
            const [rawActiveList] = await Promise.all([
              actions.fetchAndApplySessions(),
              actions.refreshArchivedSessions(),
            ]);
            if (myTransGen !== runtime.sessionTransitionGen) return;
            const stillInServerActive = rawActiveList
              ? rawActiveList.some((item) => item.session_id === s.session_id && !item.archived)
              : sessions().some((item) => item.session_id === s.session_id && !item.archived);
            const inArchivedList = archivedSessions().some((item) => item.session_id === s.session_id);
            const didArchiveActive =
              inArchivedList ||
              (!stillInServerActive && !wasLikelyUnsaved && /^\/archive\s*$/.test(trimmed));
            if (didArchiveActive) {
              actions.broadcastSessionSync("session-archived", s.session_id);
              await actions.retireSessionAndSelectNext(s.session_id, true, myTransGen, true);
            } else {
              if (!wasLikelyUnsaved) {
                actions.broadcastSessionSync("catalog-changed", s.session_id);
              }
              actions.recoverFailedSessionTransition(s, myTransGen);
            }
          } finally {
            if (myTransGen === runtime.sessionTransitionGen) {
              runtime.switchingSession = false;
              if (runtime.pendingSwitchSessionId === "__archiving__") {
                runtime.pendingSwitchSessionId = null;
              }
              setSessionLoading(false);
            }
          }
        }
        return;
      }

      if (retryMethod === "agent.steer") {
        const res = await rpc.call<{ input_id?: string }>("agent.steer", {
          session_id: s.session_id,
          expected_epoch: s.session_epoch,
          ...(expectedTurnId ? { expected_turn_id: expectedTurnId } : {}),
          input,
          request_id: requestId,
          source: "web",
        });
        runtime.failedPromptRetry = null;
        if (
          res?.input_id &&
          gen === runtime.sessionTransitionGen &&
          activeSession()?.session_id === s.session_id
        ) {
          recordLocalQueueReceipt(s.session_id, gen, res.input_id, attachments ?? [], trimmed);
        }
        return;
      }

      const res = await rpc.call<{ status?: string; input_id?: string }>("agent.prompt", {
        session_id: s.session_id,
        expected_epoch: s.session_epoch,
        input,
        request_id: requestId,
        source: "web",
      });
      runtime.failedPromptRetry = null;
      if (trimmed && !sessionPreviews()[s.session_id]) {
        actions.recordSessionPreview(s.session_id, trimmed);
        actions.broadcastSessionSync("preview-updated", s.session_id, { preview: trimmed });
      }
      if (
        res?.input_id &&
        gen === runtime.sessionTransitionGen &&
        activeSession()?.session_id === s.session_id
      ) {
        recordLocalQueueReceipt(s.session_id, gen, res.input_id, attachments ?? [], trimmed);
      }
    } catch (err) {
      if (retryKey && isRetriableRpcError(err)) {
        runtime.failedPromptRetry = { key: retryKey, requestId };
      } else {
        runtime.failedPromptRetry = null;
      }
      actions.pushToast(err instanceof Error ? err.message : String(err), "error");
      throw err;
    }
  }

  async function cancelTurn(clearQueue = false): Promise<void> {
    runtime.failedPromptRetry = null;
    const s = activeSession();
    if (!s) return;
    await rpc.call("agent.cancel", {
      session_id: s.session_id,
      expected_epoch: s.session_epoch,
      turn_id: activeTurnId() ?? undefined,
      clear_queue: clearQueue,
      reason: "user",
    });
  }

  async function deleteQueuedInput(inputId: string): Promise<void> {
    const s = activeSession();
    if (!s) return;
    runtime.localQueueAttachments.delete(inputId);
    await rpc.call("agent.delete_queued", {
      session_id: s.session_id,
      expected_epoch: s.session_epoch,
      input_id: inputId,
    });
  }

  function buildUpdatedQueuedInput(
    inputId: string,
    nextText: string,
  ): string | Array<Record<string, unknown>> {
    const existing = queue().find((q) => (q.input_id ?? q.id) === inputId);
    if (existing?.attachmentsKnown === false) {
      throw new Error(
        "Queued attachment metadata is not confirmed yet; promote to steer or remove and resend.",
      );
    }
    const localEntry = runtime.localQueueAttachments.get(inputId);
    if (localEntry !== undefined) {
      const localAtts = localEntry.attachments;
      if (localAtts.length === 0) {
        return nextText;
      }
      if (localAtts.some((att) => att.kind === "image" && !hasImageBytes(att))) {
        throw new Error(
          "Queued image attachments cannot be preserved without image data; promote to steer or remove and resend.",
        );
      }
      const remainingAtts = filterConsumedInlineAttachments(localAtts, nextText);
      return buildPromptInput(nextText, remainingAtts);
    }
    const nonTextBlocks = (existing?.content ?? []).filter((b) => b.type !== "text");
    const hasImages = Boolean(existing?.images && existing.images.length > 0);
    if (!hasImages && nonTextBlocks.length === 0) {
      return nextText;
    }
    const parts: Array<Record<string, unknown>> = [];
    if (nextText) {
      parts.push({ type: "text", text: nextText });
    }
    if (nonTextBlocks.length > 0) {
      for (const blk of nonTextBlocks) {
        if ((blk.type === "file" || blk.type === "mention") && typeof blk.path === "string" && blk.path) {
          parts.push({
            type: "file",
            path: blk.path,
            ...(typeof blk.name === "string" ? { name: blk.name } : {}),
            ...(typeof blk.mime === "string" ? { mime: blk.mime } : {}),
          });
        } else if (blk.type === "image" && hasImageBytes(blk)) {
          parts.push({
            type: "image",
            mime: blk.mime,
            data: blk.data,
            ...(blk.path ? { path: blk.path } : {}),
          });
        } else {
          throw new Error(
            "Queued attachments cannot be preserved after reload when editing text; promote to steer or remove and resend.",
          );
        }
      }
    } else if (existing?.images) {
      for (const img of existing.images) {
        if (hasImageBytes(img)) {
          parts.push({
            type: "image",
            mime: img.mime,
            data: img.data,
            ...(img.path ? { path: img.path } : {}),
          });
        } else {
          throw new Error(
            "Queued image attachments cannot be preserved after reload when editing text; promote to steer or remove and resend.",
          );
        }
      }
    }
    return parts.length > 0 ? parts : nextText;
  }

  function canEditQueuedItem(item: QueuedInput | undefined): boolean {
    void localQueueVersion();
    if (!item) return true;
    if (item.attachmentsKnown === false) {
      return false;
    }
    const id = item.input_id ?? item.id;
    const localAtts = id ? runtime.localQueueAttachments.get(id)?.attachments : undefined;
    if (localAtts !== undefined) {
      return localAtts.every((att) =>
        att.kind === "image" ? hasImageBytes(att) : Boolean(att.path || att.textContent !== undefined),
      );
    }
    const nonTextBlocks = (item.content ?? []).filter((b) => b.type !== "text");
    if (nonTextBlocks.length > 0) {
      return nonTextBlocks.every(
        (blk) =>
          ((blk.type === "file" || blk.type === "mention") &&
            typeof blk.path === "string" &&
            blk.path.length > 0) ||
          (blk.type === "image" && hasImageBytes(blk)),
      );
    }
    if (item.images && item.images.length > 0) {
      return item.images.every((img) => hasImageBytes(img));
    }
    return true;
  }

  async function updateQueuedInput(
    inputId: string,
    opts: { text?: string; lane?: "steer" | "follow_up" },
  ): Promise<void> {
    const s = activeSession();
    if (!s) return;
    const gen = runtime.sessionTransitionGen;
    try {
      const nextInput =
        opts.text !== undefined ? buildUpdatedQueuedInput(inputId, opts.text) : undefined;
      const updated = await rpc.call<QueuedInput>("agent.update_queued", {
        session_id: s.session_id,
        expected_epoch: s.session_epoch,
        input_id: inputId,
        ...(nextInput !== undefined ? { input: nextInput } : {}),
        ...(opts.lane ? { lane: opts.lane } : {}),
      });
      if (runtime.sessionTransitionGen !== gen || activeSession()?.session_id !== s.session_id) return;
      if (updated?.input_id ?? updated?.id) {
        const localEntry = runtime.localQueueAttachments.get(inputId);
        if (opts.text !== undefined && localEntry) {
          runtime.localQueueAttachments.set(inputId, {
            attachments: filterConsumedInlineAttachments(localEntry.attachments, opts.text),
            submittedText: typeof updated.text === "string" ? updated.text : opts.text,
            pendingFirstEvent: false,
          });
          setLocalQueueVersion((n) => n + 1);
        }
        const updatedHasMeta =
          Array.isArray(updated.images) || Array.isArray(updated.content);
        const knownIds = opts.text !== undefined ? new Set([inputId]) : undefined;
        runtime.queueSyncGen += 1;
        let nextQueue: QueuedInput[] = [];
        setQueue((prev) => {
          nextQueue = mergeQueueWithLocal(
            prev.map((q) => {
              if ((q.input_id ?? q.id) !== inputId) return q;
              return q.id && !updated.id ? { ...updated, id: q.id } : updated;
            }),
            {
              pruneMissing: false,
              mode: "local_patch",
              targetIds: new Set([inputId]),
              authoritativeIds: updatedHasMeta ? new Set([inputId]) : undefined,
              knownIds,
            },
          );
          return nextQueue;
        });
        if (nextQueue.some((q) => q.attachmentsKnown === false) && actions.hasMethod("agent.list_queue")) {
          void reconcileQueueMetadata(s.session_id, gen);
        }
      }
    } catch (err) {
      actions.pushToast(err instanceof Error ? err.message : String(err), "error");
      throw err;
    }
  }

  return {
    invalidatePromptRetry,
    mergeQueueWithLocal,
    reconcileQueueMetadata,
    sendPrompt,
    cancelTurn,
    deleteQueuedInput,
    updateQueuedInput,
    canEditQueuedItem,
  };
}
