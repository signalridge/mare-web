import { loadLocaleCatalog, locale, t, tCount } from "../i18n";
import { RpcCallError } from "../rpc/client";
import type {
  InitializeResult,
  LiveSession,
  RpcMethods,
  SessionCloseParams,
  SessionCloseResult,
  SessionItem,
  SessionSummary,
  UiAttachResult,
} from "../rpc/types";
import {
  consumeDroppedDraftAttachments,
  formatSessionPreviewText,
  loadPersistedComposerDraft,
  removePersistedComposerDraft,
  removePersistedSessionPreview,
  savePersistedComposerDraft,
  savePersistedSessionPreview,
  type SessionComposerDraft,
} from "./composerDrafts";
import { createDeferredSessionCloses, type IfUnusedCloseOutcome } from "./deferredSessionCloses";
import { clearDone } from "./attention";
import { buildSessionCatalogKey } from "./panelsSlice";
import {
  formatSessionInUseReason,
  formatSessionMutationError,
  isMethodNotFoundError,
  isRetriableRpcError,
  isSessionAlreadyLoadingError,
  makeRequestId,
  mergeLiveSession,
  nonEmptyStr,
  normalizeSessionSummary,
  safeStorageGet,
  safeStorageSet,
} from "./storeHelpers";
import {
  HOST_CATALOG_KEY,
  PENDING_CREATE_RETRY_TTL_MS,
  SESSION_SYNC_CHANNEL_NAME,
  SESSION_SYNC_STORAGE_KEY,
  TAB_SESSION_STORAGE_KEY,
  type SessionSyncMessage,
  type StoreContext,
} from "./storeTypes";
import {
  buildTimelineFromSessionItems,
  parseUserAttachedFiles,
  type TimelineEntry,
} from "./timeline";

export function createSessionsSlice(ctx: StoreContext) {
  const { rpc, persistTabSession, tabId, signals, runtime, actions } = ctx;
  const {
    connectionState,
    allowedMethods,
    hasMethodsList,
    serverMethods,
    panelsSupported,
    sessions,
    setSessions,
    sessionsCursor,
    setSessionsCursor,
    loadingMoreSessions,
    setLoadingMoreSessions,
    archivedSessions,
    setArchivedSessions,
    archivedSessionsCursor,
    setArchivedSessionsCursor,
    loadingMoreArchivedSessions,
    setLoadingMoreArchivedSessions,
    setSessionPreviews,
    setForkedSessionIds,
    activeSession,
    setActiveSession,
    sessionLoading,
    setSessionLoading,
    setCreatingSession,
    setSessionCreatedSeq,
    setSyncState,
    timeline,
    setTimeline,
    setHistoryWindow,
    setLoadingAllHistory,
    busy,
    setQueue,
    subagents,
    setSubagents,
    setUiResponder,
    setEditorState,
    setSessionPanels,
    viewport,
  } = signals;

  function readPersistedTabSessionId(): string | null {
    if (!persistTabSession) return null;
    return nonEmptyStr(safeStorageGet("session", TAB_SESSION_STORAGE_KEY));
  }

  function persistTabSessionId(sid: string | null): void {
    if (!persistTabSession) return;
    safeStorageSet("session", TAB_SESSION_STORAGE_KEY, sid);
  }

  function getComposerDraft(sessionId: string): SessionComposerDraft | null {
    const sid = nonEmptyStr(sessionId);
    if (!sid) return null;
    const mem = runtime.composerDraftsMap.get(sid);
    if (mem) return mem;
    if (!persistTabSession) return null;
    const loaded = loadPersistedComposerDraft(sid);
    const dropped = consumeDroppedDraftAttachments(sid, {
      persistHistory: runtime.promptHistoryMode !== "memory",
    });
    const describe = (names: string[]) => {
      const shown = names.slice(0, 3).join(", ");
      const formatted =
        names.length > 3
          ? t("toast.unsentAttachmentMore", { names: shown, count: names.length - 3 })
          : shown;
      return tCount(names.length, "toast.unsentAttachmentOne", "toast.unsentAttachmentOther", {
        names: formatted,
      });
    };
    if (dropped.tooLarge.length > 0) {
      actions.pushLocalizedToast("toast.droppedTooLarge", "warning", {
        label: describe(dropped.tooLarge),
      });
    }
    if (dropped.quota.length > 0) {
      actions.pushLocalizedToast("toast.droppedQuota", "warning", {
        label: describe(dropped.quota),
      });
    }
    if (loaded) {
      runtime.composerDraftsMap.set(sid, loaded);
    }
    return loaded;
  }

  function saveComposerDraft(sessionId: string, draft: SessionComposerDraft): void {
    const sid = nonEmptyStr(sessionId);
    if (!sid || runtime.recentlyDeletedSessionIds.has(sid)) return;
    runtime.composerDraftsMap.set(sid, draft);
    if (!persistTabSession) return;
    if (runtime.promptHistoryMode === "memory") {
      // Composer writes both keystrokes and ArrowUp-recalled entries into draft.text,
      // so skip persisting the draft under "memory" to keep typed/recalled text out of storage.
      if (draft.text.length === 0 && draft.attachments.length === 0) {
        removePersistedComposerDraft(sid);
      }
      return;
    }
    savePersistedComposerDraft(sid, draft);
  }

  function recordSessionPreview(sessionId: string | null | undefined, rawText: string): void {
    const sid = nonEmptyStr(sessionId);
    if (!sid) return;
    const formatted = formatSessionPreviewText(rawText);
    if (!formatted) return;
    setSessionPreviews((prev) => {
      if (prev[sid] === formatted) return prev;
      return { ...prev, [sid]: formatted };
    });
    if (persistTabSession && runtime.promptHistoryMode !== "memory") {
      savePersistedSessionPreview(sid, formatted);
    }
  }

  function extractPreviewFromTimeline(sessionId: string, entries: readonly TimelineEntry[]): void {
    const firstUser = entries.find((e): e is Extract<TimelineEntry, { kind: "user" }> => e.kind === "user");
    if (!firstUser) return;
    const raw =
      firstUser.attachedFiles !== undefined
        ? firstUser.text
        : parseUserAttachedFiles(firstUser.text).displayText || firstUser.text;
    if (raw.trim()) {
      recordSessionPreview(sessionId, raw);
    }
  }

  function applySessionSyncMessage(msg: SessionSyncMessage | null | undefined): void {
    if (!msg || msg.sourceTabId === tabId) return;
    if (msg.kind === "session-renamed" && msg.sessionId && typeof msg.name === "string") {
      if (activeSession()?.session_id === msg.sessionId) {
        setActiveSession((cur) => (cur ? { ...cur, name: msg.name } : cur));
      }
      setSessions((prev) =>
        prev.map((s) => (s.session_id === msg.sessionId ? { ...s, name: msg.name } : s)),
      );
    } else if (msg.kind === "preview-updated" && msg.sessionId && typeof msg.preview === "string") {
      recordSessionPreview(msg.sessionId, msg.preview);
    } else if ((msg.kind === "session-archived" || msg.kind === "session-deleted") && msg.sessionId) {
      const targetSid = msg.sessionId;
      if (msg.kind === "session-deleted") {
        runtime.recentlyDeletedSessionIds.add(targetSid);
        runtime.composerDraftsMap.delete(targetSid);
        setArchivedSessions((prev) => prev.filter((s) => s.session_id !== targetSid));
      } else {
        setActiveSession((cur) =>
          cur && cur.session_id === targetSid ? { ...cur, archived: true } : cur,
        );
      }
      setSessions((prev) => prev.filter((s) => s.session_id !== targetSid));
      if (activeSession()?.session_id === targetSid || runtime.pendingSwitchSessionId === targetSid) {
        if (connectionState() === "connected") {
          const myTransGen = beginSessionTransition();
          const pendingTag = msg.kind === "session-archived" ? "__archiving__" : "__deleting__";
          runtime.pendingSwitchSessionId = pendingTag;
          setSessionLoading(true);
          void retireSessionAndSelectNext(
            targetSid,
            true,
            myTransGen,
            msg.kind === "session-archived",
          ).finally(() => {
            if (myTransGen === runtime.sessionTransitionGen) {
              runtime.switchingSession = false;
              if (runtime.pendingSwitchSessionId === pendingTag) {
                runtime.pendingSwitchSessionId = null;
              }
              setSessionLoading(false);
            }
          });
          return;
        }
        clearTransientSessionUi();
        setActiveSession(null);
        return;
      }
    }
    if (connectionState() === "connected") {
      void refreshSessions();
      if (archivedSessions().length > 0) {
        void refreshArchivedSessions();
      }
    }
  }

  function broadcastSessionSync(
    kind: SessionSyncMessage["kind"],
    sessionId?: string,
    extra?: { name?: string; preview?: string },
  ): void {
    if (!persistTabSession || typeof window === "undefined") return;
    if (kind === "preview-updated" && runtime.promptHistoryMode === "memory") return;
    const payload: SessionSyncMessage = {
      sourceTabId: tabId,
      kind,
      ...(sessionId ? { sessionId } : {}),
      ...(extra?.name !== undefined ? { name: extra.name } : {}),
      ...(extra?.preview !== undefined ? { preview: extra.preview } : {}),
      at: Date.now(),
    };
    if (runtime.sessionSyncChannel) {
      try {
        runtime.sessionSyncChannel.postMessage(payload);
        return;
      } catch {
        // Fallback to localStorage storage event below
      }
    }
    safeStorageSet("local", SESSION_SYNC_STORAGE_KEY, JSON.stringify(payload));
  }

  const handleSessionSyncStorage = (ev: StorageEvent) => {
    if (ev.key === SESSION_SYNC_STORAGE_KEY && ev.newValue) {
      try {
        applySessionSyncMessage(JSON.parse(ev.newValue) as SessionSyncMessage);
      } catch {
        // Ignore malformed cross-tab payload
      }
    }
  };

  const handleWindowFocusOrVisible = () => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    if (connectionState() === "connected") {
      void refreshSessions();
    }
  };

  function startSessionSync(): void {
    if (!persistTabSession || typeof window === "undefined") return;
    if (!runtime.sessionSyncChannel && typeof BroadcastChannel !== "undefined") {
      try {
        runtime.sessionSyncChannel = new BroadcastChannel(SESSION_SYNC_CHANNEL_NAME);
        runtime.sessionSyncChannel.onmessage = (ev) => {
          applySessionSyncMessage(ev.data as SessionSyncMessage);
        };
      } catch {
        runtime.sessionSyncChannel = null;
      }
    }
    if (!runtime.storageListenerBound) {
      window.addEventListener("storage", handleSessionSyncStorage);
      runtime.storageListenerBound = true;
    }
    if (!runtime.focusListenerBound) {
      window.addEventListener("focus", handleWindowFocusOrVisible);
      document.addEventListener("visibilitychange", handleWindowFocusOrVisible);
      runtime.focusListenerBound = true;
    }
  }

  function stopSessionSync(): void {
    deferredCloses.stop();
    if (runtime.sessionSyncChannel) {
      try {
        runtime.sessionSyncChannel.close();
      } catch {
        // Ignore
      }
      runtime.sessionSyncChannel = null;
    }
    if (runtime.storageListenerBound && typeof window !== "undefined") {
      window.removeEventListener("storage", handleSessionSyncStorage);
      runtime.storageListenerBound = false;
    }
    if (runtime.focusListenerBound && typeof window !== "undefined") {
      window.removeEventListener("focus", handleWindowFocusOrVisible);
      document.removeEventListener("visibilitychange", handleWindowFocusOrVisible);
      runtime.focusListenerBound = false;
    }
  }

  function supportsSessionClose(): boolean {
    return (
      serverMethods().includes("session.close") ||
      runtime.serviceCatalogs.get(HOST_CATALOG_KEY)?.has("session.close") === true
    );
  }

  function supportsAtomicSessionClose(): boolean {
    return (
      supportsSessionClose() &&
      ((hasMethodsList() && actions.hasMethod("ui.close_overlay")) ||
        runtime.serviceCatalogs.get(HOST_CATALOG_KEY)?.has("ui.close_overlay") === true)
    );
  }

  async function awaitInflightSessionClose(sessionId: string): Promise<void> {
    const pending = runtime.inflightSessionCloses.get(sessionId);
    if (pending) await pending;
  }

  function closeSessionIfUnused(
    prevSession: LiveSession | null | undefined,
    wasBusy: boolean,
    hadPendingInteractive: boolean,
    hadRunningSubagents: boolean,
  ): void {
    const sid = nonEmptyStr(prevSession?.session_id);
    if (!sid || activeSession()?.session_id === sid) return;
    if (!supportsAtomicSessionClose()) return;
    if (wasBusy || hadPendingInteractive || hadRunningSubagents) {
      deferredCloses.defer(sid, prevSession?.session_epoch);
      return;
    }
    if (runtime.inflightSessionCloses.has(sid)) return;
    void requestSessionCloseIfUnused(sid, prevSession?.session_epoch);
  }

  function requestSessionCloseIfUnused(
    sid: string,
    epoch: string | undefined,
  ): Promise<IfUnusedCloseOutcome> {
    const params: SessionCloseParams = {
      session_id: sid,
      ...(epoch ? { expected_epoch: epoch } : {}),
      if_unused: true,
    };
    const outcome = rpc.call<SessionCloseResult>("session.close", params).then(
      (res): IfUnusedCloseOutcome => {
        if (res?.closed === false) return "in_use";
        runtime.visitedSessionIds.delete(sid);
        return "closed";
      },
      (err): IfUnusedCloseOutcome =>
        err instanceof RpcCallError &&
        (err.rpcCode === "unknown_session" || err.rpcCode === "stale_session")
          ? "gone"
          : "failed",
    );
    const tracked: Promise<void> = outcome
      .then(() => {})
      .finally(() => {
        if (runtime.inflightSessionCloses.get(sid) === tracked) {
          runtime.inflightSessionCloses.delete(sid);
        }
      });
    runtime.inflightSessionCloses.set(sid, tracked);
    return outcome;
  }

  const deferredCloses = createDeferredSessionCloses({
    runtime,
    activeSession,
    connectionState,
    supportsAtomicSessionClose,
    requestClose: requestSessionCloseIfUnused,
    refreshSessions,
  });

  async function attachSessionUi(
    sessionId: string,
    transGen = runtime.sessionTransitionGen,
  ): Promise<void> {
    const myAttachGen = ++runtime.attachGeneration;
    try {
      const res = await rpc.call<UiAttachResult>("ui.attach", {
        session_id: sessionId,
        takeover: ["working"],
        viewport: viewport(),
      });
      if (
        myAttachGen !== runtime.attachGeneration ||
        transGen !== runtime.sessionTransitionGen ||
        activeSession()?.session_id !== sessionId
      ) {
        return;
      }
      setUiResponder(Boolean(res.responder));
      actions.applyShellSnapshot(res.snapshot);
    } catch {
      if (
        myAttachGen !== runtime.attachGeneration ||
        transGen !== runtime.sessionTransitionGen ||
        activeSession()?.session_id !== sessionId
      ) {
        return;
      }
      setUiResponder(false);
      actions.clearUiSurfaces(false);
      actions.clearPendingInteractiveCallbacks(true, sessionId);
    }
  }

  async function hydrateSessionState(
    session: LiveSession,
    resetCursor = true,
    transGen = runtime.sessionTransitionGen,
  ): Promise<void> {
    if (transGen !== runtime.sessionTransitionGen) return;
    const normalized = normalizeSessionSummary(session);
    if (activeSession()?.session_id !== normalized.session_id) signals.setAttentionState(clearDone);
    setActiveSession(normalized);
    persistTabSessionId(normalized.session_id);
    runtime.visitedSessionIds.add(normalized.session_id);
    deferredCloses.forget(normalized.session_id);
    setSessions((prev) => mergeLiveSession(prev, normalized));
    if (resetCursor) {
      runtime.lastSeq = null;
      runtime.subscribedEpoch = null;
      runtime.hasLivePermission = false;
      runtime.agentTurnSeq += 1;
      runtime.effortChangeSeq += 1;
      runtime.recoveryRetryCount = 0;
      runtime.recoveryRetrySid = null;
    }
    const sessionCatalogKey = buildSessionCatalogKey(session.session_id, session.session_epoch);
    const shouldFetchSessionCatalog =
      serverMethods().includes("services.list") &&
      !runtime.deferredCatalogRefresh &&
      !runtime.serviceCatalogs.has(sessionCatalogKey) &&
      !runtime.inflightServicesByTarget.has(sessionCatalogKey);
    await Promise.all([
      actions.subscribeToSession(session.session_id, session.session_epoch, resetCursor, transGen),
      attachSessionUi(session.session_id, transGen),
      actions.refreshModelAndUsage(session.session_id, transGen),
      actions.refreshAgentState(session.session_id, transGen),
      actions.refreshPermissions(session.session_id, session.session_epoch, transGen),
      actions.refreshMotionPreference(session.session_id, transGen),
      ...(panelsSupported() ? [actions.refreshSessionPanels(session.session_id, session.session_epoch)] : []),
      ...(shouldFetchSessionCatalog
        ? [
            actions.refreshServiceCatalog({
              scope: "session",
              sessionId: session.session_id,
              sessionEpoch: session.session_epoch,
            }),
          ]
        : []),
    ]);
    if (transGen === runtime.sessionTransitionGen && activeSession()?.session_id === session.session_id) {
      void actions.refreshSubagents(session.session_id, transGen);
    }
  }

  function buildCreateRetryKey(opts?: { cwd?: string; name?: string }): string {
    return JSON.stringify([opts?.cwd ?? null, opts?.name ?? null]);
  }

  async function callSessionCreate(opts?: { cwd?: string; name?: string }): Promise<LiveSession> {
    const key = buildCreateRetryKey(opts);
    const pending = runtime.pendingCreateRetry;
    const now = Date.now();
    const canReusePending =
      pending !== null &&
      pending.key === key &&
      pending.stopGen === runtime.stopGen &&
      pending.reconnectsRemaining >= 0 &&
      now - pending.createdAt <= PENDING_CREATE_RETRY_TTL_MS;
    if (!canReusePending && pending !== null) {
      runtime.pendingCreateRetry = null;
    }
    const requestId = canReusePending ? pending.requestId : makeRequestId();
    const myStopGen = runtime.stopGen;
    const params: RpcMethods["session.create"]["params"] = {
      ...(opts?.cwd !== undefined ? { cwd: opts.cwd } : {}),
      ...(opts?.name !== undefined ? { name: opts.name } : {}),
      request_id: requestId,
    };
    try {
      const session = await rpc.call<LiveSession>("session.create", params);
      if (
        runtime.pendingCreateRetry?.requestId === requestId ||
        runtime.pendingCreateRetry?.key === key
      ) {
        runtime.pendingCreateRetry = null;
      }
      return session;
    } catch (err) {
      if (myStopGen === runtime.stopGen && isRetriableRpcError(err)) {
        runtime.pendingCreateRetry = {
          key,
          requestId,
          createdAt: Date.now(),
          stopGen: myStopGen,
          reconnectsRemaining: 1,
        };
      } else {
        runtime.pendingCreateRetry = null;
      }
      throw err;
    }
  }

  async function loadSessionWithRetry(sessionId: string, transGen: number): Promise<LiveSession> {
    const retryDelaysMs = [60, 150, 300, 600, 1000, 1500, 2000];
    for (let attempt = 0; ; attempt++) {
      try {
        return await rpc.call<LiveSession>("session.load", { session_id: sessionId });
      } catch (err) {
        if (
          attempt >= retryDelaysMs.length ||
          !isSessionAlreadyLoadingError(err) ||
          transGen !== runtime.sessionTransitionGen ||
          connectionState() !== "connected"
        ) {
          throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, retryDelaysMs[attempt]!));
        if (transGen !== runtime.sessionTransitionGen || connectionState() !== "connected") {
          throw err;
        }
      }
    }
  }

  async function hydrateAfterConnect(init: InitializeResult): Promise<void> {
    const liveSid = activeSession()?.session_id;
    const persistedSid = liveSid ? null : readPersistedTabSessionId();
    const prevSid = liveSid ?? persistedSid ?? undefined;
    const myConnectGen = ++runtime.sessionTransitionGen;
    runtime.subscribeGeneration += 1;
    runtime.attachGeneration += 1;
    runtime.subagentsGeneration += 1;
    runtime.pendingSwitchSessionId = null;
    runtime.switchingSession = false;
    runtime.deferredCatalogRefresh = false;
    runtime.hydratingBaseline = false;
    runtime.hydratingSnapshot = false;
    const methods = Array.isArray(init.capabilities?.methods) ? init.capabilities.methods : [];
    const hasPanels = methods.includes("webserver.list_panels");
    const hasAssets = methods.includes("webserver.list_assets");
    const hasLocale = methods.includes("locale.get");
    const shouldLoadServicesCatalog = methods.includes("services.list");
    const initialCatalogOpts = prevSid
      ? init.session?.session_id === prevSid
        ? {
            scope: "session" as const,
            sessionId: init.session.session_id,
            sessionEpoch: init.session.session_epoch,
          }
        : { scope: "session" as const, sessionId: prevSid }
      : init.session?.session_id
        ? {
            scope: "session" as const,
            sessionId: init.session.session_id,
            sessionEpoch: init.session.session_epoch,
          }
        : { scope: "host" as const };
    try {
      await Promise.all([
        refreshSessions(),
        actions.refreshModels(),
        actions.refreshCommands(),
        actions.refreshStatus(),
        actions.refreshTheme(),
        loadLocaleCatalog(locale()),
        ...(hasLocale ? [actions.refreshLocale()] : []),
        actions.refreshMarkdownPresenters(),
        ...(hasAssets ? [actions.refreshWebAssets()] : []),
        ...(hasPanels ? [actions.refreshHostPanels()] : []),
        ...(shouldLoadServicesCatalog ? [actions.refreshServiceCatalog(initialCatalogOpts)] : []),
        rpc
          .call("events.subscribe", {
            scope: "all",
            include: ["theme/changed", "option/changed", ...(hasLocale ? ["locale/changed"] : [])],
          })
          .catch(() => undefined),
      ]);
      if (myConnectGen !== runtime.sessionTransitionGen) return;

      const list = sessions();
      let session: LiveSession | null = null;
      if (prevSid) {
        if (init.session?.session_id === prevSid) {
          session = init.session;
        } else {
          try {
            session = await loadSessionWithRetry(prevSid, myConnectGen);
          } catch {
            if (myConnectGen !== runtime.sessionTransitionGen) return;
            if (persistedSid && !liveSid) {
              persistTabSessionId(null);
            } else {
              actions.pushLocalizedToast("toast.previousThreadUnavailable", "warning");
            }
          }
        }
      }
      if (!session) {
        if (init.session) {
          session = init.session;
        } else {
          const target = list.find((s) => !prevSid || s.session_id !== prevSid) ?? list[0];
          if (target) {
            try {
              session = await loadSessionWithRetry(target.session_id, myConnectGen);
            } catch {
              if (myConnectGen !== runtime.sessionTransitionGen) return;
              const fallback = list.find((s) => s.session_id !== target.session_id);
              session = fallback
                ? await loadSessionWithRetry(fallback.session_id, myConnectGen)
                : await callSessionCreate();
            }
          } else {
            session = await callSessionCreate();
          }
        }
      }
      if (myConnectGen !== runtime.sessionTransitionGen) return;
      if (!session || !prevSid || session.session_id !== prevSid) {
        runtime.pendingCreateRetry = null;
      } else if (runtime.pendingCreateRetry) {
        runtime.pendingCreateRetry.reconnectsRemaining -= 1;
        if (runtime.pendingCreateRetry.reconnectsRemaining < 0) {
          runtime.pendingCreateRetry = null;
        }
      }
      if (prevSid && (!session || session.session_id !== prevSid)) {
        runtime.failedPromptRetry = null;
        clearTransientSessionUi();
        if (!session) {
          setActiveSession(null);
        }
      }
      if (session) {
        await hydrateSessionState(session, true, myConnectGen);
      }
    } catch (err) {
      if (myConnectGen === runtime.sessionTransitionGen) {
        actions.pushToast(err instanceof Error ? err.message : String(err), "error");
      }
    }
  }

  async function prefetchLoadedSessionPreviews(list: SessionSummary[]): Promise<void> {
    if (!actions.hasMethod("session.list_items")) return;
    const previews = signals.sessionPreviews();
    const candidates = list
      .filter(
        (s) =>
          s.loaded &&
          !s.name &&
          !previews[s.session_id] &&
          !runtime.fetchedPreviewSessionIds.has(s.session_id),
      )
      .slice(0, 4);
    if (candidates.length === 0) return;
    await Promise.all(
      candidates.map(async (s) => {
        runtime.fetchedPreviewSessionIds.add(s.session_id);
        try {
          const res = await rpc.call<{ data: SessionItem[] }>("session.list_items", {
            session_id: s.session_id,
            branch: "current",
            direction: "asc",
            limit: 4,
            types: ["user_message"],
          });
          const first = (res.data ?? []).find((it) => it.type === "user_message" && it.message);
          if (!first?.message) return;
          const entries = buildTimelineFromSessionItems([first]);
          extractPreviewFromTimeline(s.session_id, entries);
        } catch {
          // Non-fatal
        }
      }),
    );
  }

  async function fetchAndApplySessions(): Promise<SessionSummary[] | null> {
    const fetchGen = ++runtime.sessionsFetchGen;
    try {
      const res = await rpc.call<{ data: SessionSummary[]; next_cursor?: string | null }>(
        "session.list",
        { limit: 50 },
      );
      if (fetchGen !== runtime.sessionsFetchGen) return null;
      const list = (res.data ?? [])
        .map(normalizeSessionSummary)
        .filter((s) => !runtime.recentlyDeletedSessionIds.has(s.session_id));
      setSessionsCursor(res.next_cursor ?? null);
      const cur = activeSession();
      if (cur) {
        const fresh = list.find((s) => s.session_id === cur.session_id);
        const curUpdated = cur.updated_at_ms;
        const freshUpdated = fresh?.updated_at_ms;
        if (
          fresh &&
          (fresh.name !== cur.name ||
            fresh.name_revision !== cur.name_revision ||
            freshUpdated !== curUpdated)
        ) {
          setActiveSession((prev) => (prev ? normalizeSessionSummary({ ...prev, ...fresh }) : prev));
        }
      }
      setSessions(mergeLiveSession(list, activeSession()));
      void prefetchLoadedSessionPreviews(list);
      deferredCloses.retry(list);
      return list;
    } catch {
      return null;
    }
  }

  async function refreshSessions(): Promise<void> {
    await fetchAndApplySessions();
  }

  async function refreshArchivedSessions(): Promise<void> {
    const fetchGen = ++runtime.archivedFetchGen;
    try {
      const res = await rpc.call<{ data: SessionSummary[]; next_cursor?: string | null }>(
        "session.list",
        { archived: true, limit: 50 },
      );
      if (fetchGen !== runtime.archivedFetchGen) return;
      const list = (res.data ?? [])
        .map(normalizeSessionSummary)
        .filter((s) => s.archived !== false && !runtime.recentlyDeletedSessionIds.has(s.session_id));
      setArchivedSessionsCursor(res.next_cursor ?? null);
      setArchivedSessions(list);
    } catch {
      // Non-fatal
    }
  }

  async function loadMoreArchivedSessions(): Promise<void> {
    const cursor = archivedSessionsCursor();
    if (!cursor || loadingMoreArchivedSessions()) return;
    const fetchGen = runtime.archivedFetchGen;
    setLoadingMoreArchivedSessions(true);
    try {
      const res = await rpc.call<{ data: SessionSummary[]; next_cursor?: string | null }>(
        "session.list",
        { archived: true, limit: 50, cursor },
      );
      if (fetchGen !== runtime.archivedFetchGen) return;
      const more = (res.data ?? [])
        .map(normalizeSessionSummary)
        .filter((s) => s.archived !== false && !runtime.recentlyDeletedSessionIds.has(s.session_id));
      setArchivedSessionsCursor(res.next_cursor ?? null);
      setArchivedSessions((prev) => {
        const seen = new Set(prev.map((s) => s.session_id));
        const merged = [...prev];
        for (const item of more) {
          if (!seen.has(item.session_id)) {
            seen.add(item.session_id);
            merged.push(item);
          }
        }
        return merged;
      });
    } catch (err) {
      if (fetchGen !== runtime.archivedFetchGen) return;
      actions.pushToast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setLoadingMoreArchivedSessions(false);
    }
  }

  async function loadMoreSessions(): Promise<void> {
    const cursor = sessionsCursor();
    if (!cursor || loadingMoreSessions()) return;
    const fetchGen = runtime.sessionsFetchGen;
    setLoadingMoreSessions(true);
    try {
      const res = await rpc.call<{ data: SessionSummary[]; next_cursor?: string | null }>(
        "session.list",
        { limit: 50, cursor },
      );
      if (fetchGen !== runtime.sessionsFetchGen) return;
      const more = (res.data ?? [])
        .map(normalizeSessionSummary)
        .filter((s) => !runtime.recentlyDeletedSessionIds.has(s.session_id));
      setSessionsCursor(res.next_cursor ?? null);
      setSessions((prev) => {
        const seen = new Set(prev.map((s) => s.session_id));
        const merged = [...prev];
        for (const item of more) {
          if (!seen.has(item.session_id)) {
            seen.add(item.session_id);
            merged.push(item);
          }
        }
        return merged;
      });
    } catch (err) {
      if (fetchGen !== runtime.sessionsFetchGen) return;
      if (err instanceof RpcCallError && err.rpcCode === "stale_session") {
        await refreshSessions();
      } else {
        actions.pushToast(err instanceof Error ? err.message : String(err), "error");
      }
    } finally {
      setLoadingMoreSessions(false);
    }
  }

  function clearTransientSessionUi(): void {
    runtime.subscribeGeneration += 1;
    runtime.attachGeneration += 1;
    runtime.subagentsGeneration += 1;
    runtime.queueSyncGen += 1;
    runtime.agentTurnSeq += 1;
    runtime.effortChangeSeq += 1;
    runtime.hydratingBaseline = false;
    runtime.hydratingSnapshot = false;
    runtime.bufferedEvents = [];
    runtime.lastSeq = null;
    runtime.subscribedEpoch = null;
    runtime.localQueueAttachments.clear();
    runtime.panelsFetchGenSession += 1;
    setSessionPanels([]);
    for (const [id, rec] of runtime.activePanelInstances) {
      if (rec.scope === "session") runtime.activePanelInstances.delete(id);
    }
    setTimeline([]);
    setHistoryWindow(null);
    setLoadingAllHistory(false);
    setQueue([]);
    setSubagents([]);
    setSyncState("idle");
    actions.clearUiSurfaces(true);
  }

  function syncDraftText(text: string): void {
    setEditorState((prev) => {
      if ((prev?.text ?? "") === text && (prev !== null || text === "")) {
        return prev;
      }
      return {
        session_id: prev?.session_id ?? activeSession()?.session_id,
        text,
        cursor: Array.from(text).length,
        shell_mode: prev?.shell_mode ?? false,
        image_markers: prev?.image_markers ?? [],
        attachments: prev?.attachments ?? [],
        external_editor_running: prev?.external_editor_running ?? false,
        revision: prev?.revision ?? 0,
      };
    });
  }

  function beginSessionTransition(): number {
    const gen = ++runtime.sessionTransitionGen;
    runtime.switchingSession = true;
    actions.clearSessionPanelsForTransition();
    return gen;
  }

  function recoverFailedSessionTransition(
    prevActive: LiveSession | null,
    myTransGen: number,
  ): void {
    runtime.switchingSession = false;
    runtime.pendingSwitchSessionId = null;
    const stillOnPrev = Boolean(
      prevActive && activeSession()?.session_id === prevActive.session_id,
    );
    if (
      stillOnPrev &&
      prevActive &&
      (runtime.lastSeq === null ||
        runtime.hydratingBaseline ||
        runtime.hydratingSnapshot ||
        signals.syncState() !== "live")
    ) {
      void hydrateSessionState(prevActive, runtime.lastSeq === null, myTransGen);
    }
    if (!actions.flushDeferredCatalogRefresh(stillOnPrev ? prevActive : activeSession()) && panelsSupported()) {
      const cur = activeSession();
      if (cur?.session_id && cur.session_epoch) {
        void actions.refreshSessionPanels(cur.session_id, cur.session_epoch);
      } else {
        void actions.refreshHostPanels();
      }
    }
  }

  async function releaseSessionAttachment(
    prevSessionId: string | null | undefined,
  ): Promise<void> {
    if (!prevSessionId) return;
    const hasLocale = serverMethods().includes("locale.get");
    const ops: Promise<unknown>[] = [
      rpc
        .call("events.subscribe", {
          scope: "all",
          include: ["theme/changed", "option/changed", ...(hasLocale ? ["locale/changed"] : [])],
        })
        .catch(() => undefined),
    ];
    if (actions.hasMethod("ui.detach")) {
      const detachPromise = rpc
        .call("ui.detach", { session_id: prevSessionId })
        .catch(() => undefined);
      if (
        (hasMethodsList() && allowedMethods().has("ui.detach")) ||
        runtime.serviceCatalogs.get(HOST_CATALOG_KEY)?.has("ui.detach") === true
      ) {
        ops.push(detachPromise);
      }
    }
    await Promise.all(ops);
  }

  async function finishSessionTransition(
    gen: number,
    session: LiveSession,
    clearUi = true,
    prevSessionId?: string | null,
  ): Promise<void> {
    if (gen !== runtime.sessionTransitionGen) return;
    runtime.switchingSession = false;
    if (clearUi) clearTransientSessionUi();
    if (prevSessionId && prevSessionId !== session.session_id) {
      await releaseSessionAttachment(prevSessionId);
      if (gen !== runtime.sessionTransitionGen) return;
    }
    await hydrateSessionState(session, true, gen);
    if (gen !== runtime.sessionTransitionGen) return;
    actions.flushDeferredCatalogRefresh(activeSession());
    await refreshSessions();
  }

  async function createSession(opts?: { cwd?: string; name?: string }): Promise<void> {
    if (runtime.inflightCreateSession) {
      return runtime.inflightCreateSession;
    }
    const prevActive = activeSession();
    const prevBusy = busy();
    const prevPending = prevActive ? actions.hasPendingInteractiveForSession(prevActive.session_id) : false;
    const prevRunningSubagents = subagents().some((sa) => sa.status === "running");
    const myTransGen = beginSessionTransition();
    runtime.pendingSwitchSessionId = "__creating__";
    runtime.failedPromptRetry = null;
    clearTransientSessionUi();
    setCreatingSession(true);
    setSessionLoading(true);
    let run!: Promise<void>;
    run = (async () => {
      try {
        const s = await callSessionCreate(opts);
        if (myTransGen !== runtime.sessionTransitionGen) return;
        runtime.pendingSwitchSessionId = s.session_id;
        await finishSessionTransition(myTransGen, s, false, prevActive?.session_id);
        if (myTransGen !== runtime.sessionTransitionGen) return;
        setSessionCreatedSeq((n) => n + 1);
        broadcastSessionSync("catalog-changed", s.session_id);
        closeSessionIfUnused(prevActive, prevBusy, prevPending, prevRunningSubagents);
      } catch (err) {
        if (myTransGen === runtime.sessionTransitionGen) {
          actions.pushToast(err instanceof Error ? err.message : String(err), "error");
          recoverFailedSessionTransition(prevActive, myTransGen);
        }
      } finally {
        if (runtime.inflightCreateSession === run) {
          runtime.inflightCreateSession = null;
          setCreatingSession(false);
        }
        if (myTransGen === runtime.sessionTransitionGen) {
          runtime.switchingSession = false;
          runtime.pendingSwitchSessionId = null;
          setSessionLoading(false);
        }
      }
    })();
    runtime.inflightCreateSession = run;
    return run;
  }

  async function switchSession(sessionId: string): Promise<void> {
    if (runtime.inflightSwitch?.sessionId === sessionId) {
      return runtime.inflightSwitch.promise;
    }
    if (runtime.pendingSwitchSessionId === sessionId) {
      return;
    }
    const prevActive = activeSession();
    if (
      prevActive?.session_id === sessionId &&
      !runtime.pendingSwitchSessionId &&
      !runtime.switchingSession
    ) {
      return;
    }
    const prevBusy = busy();
    const prevPending = prevActive ? actions.hasPendingInteractiveForSession(prevActive.session_id) : false;
    const prevRunningSubagents = subagents().some((sa) => sa.status === "running");
    const myTransGen = beginSessionTransition();
    runtime.pendingCreateRetry = null;
    runtime.pendingSwitchSessionId = sessionId;
    setSessionLoading(true);
    let run!: Promise<void>;
    run = (async () => {
      try {
        await awaitInflightSessionClose(sessionId);
        if (myTransGen !== runtime.sessionTransitionGen) return;
        const s = await loadSessionWithRetry(sessionId, myTransGen);
        if (myTransGen !== runtime.sessionTransitionGen) return;
        runtime.failedPromptRetry = null;
        runtime.pendingCreateRetry = null;
        runtime.pendingSwitchSessionId = s.session_id;
        await finishSessionTransition(myTransGen, s, true, prevActive?.session_id);
        if (myTransGen !== runtime.sessionTransitionGen) return;
        closeSessionIfUnused(prevActive, prevBusy, prevPending, prevRunningSubagents);
      } catch (err) {
        if (myTransGen === runtime.sessionTransitionGen) {
          actions.pushToast(err instanceof Error ? err.message : String(err), "error");
          recoverFailedSessionTransition(prevActive, myTransGen);
        }
      } finally {
        if (runtime.inflightSwitch?.promise === run) {
          runtime.inflightSwitch = null;
        }
        if (myTransGen === runtime.sessionTransitionGen) {
          runtime.switchingSession = false;
          runtime.pendingSwitchSessionId = null;
          setSessionLoading(false);
        }
      }
    })();
    runtime.inflightSwitch = { sessionId, promise: run };
    return run;
  }

  async function forkSession(sessionId: string, beforeItemId?: string): Promise<void> {
    const prevActive = activeSession();
    const prevBusy = busy();
    const prevPending = prevActive ? actions.hasPendingInteractiveForSession(prevActive.session_id) : false;
    const prevRunningSubagents = subagents().some((sa) => sa.status === "running");
    const forkTargetEntry =
      beforeItemId && prevActive?.session_id === sessionId
        ? timeline().find(
            (entry): entry is Extract<TimelineEntry, { kind: "user" }> =>
              entry.kind === "user" && (entry.entryId === beforeItemId || entry.id === beforeItemId),
          )
        : undefined;
    const parsedForkDraft = forkTargetEntry
      ? forkTargetEntry.attachedFiles !== undefined
        ? forkTargetEntry.text
        : parseUserAttachedFiles(forkTargetEntry.text).displayText
      : "";
    const restoredForkDraft = parsedForkDraft.trim().length > 0 ? parsedForkDraft : "";
    const parentPreview = signals.sessionPreviews()[sessionId];
    const myTransGen = beginSessionTransition();
    runtime.pendingSwitchSessionId = "__forking__";
    runtime.failedPromptRetry = null;
    runtime.pendingCreateRetry = null;
    clearTransientSessionUi();
    setSessionLoading(true);
    try {
      const s = await rpc.call<LiveSession>("session.fork", {
        session_id: sessionId,
        ...(beforeItemId ? { before_item_id: beforeItemId } : {}),
      });
      if (myTransGen !== runtime.sessionTransitionGen) return;
      runtime.pendingCreateRetry = null;
      setForkedSessionIds((prev) => {
        const next = new Set(prev);
        next.add(s.session_id);
        return next;
      });
      if (!s.name && !beforeItemId && parentPreview) {
        recordSessionPreview(s.session_id, parentPreview);
      }
      runtime.pendingSwitchSessionId = s.session_id;
      await finishSessionTransition(myTransGen, s, false, prevActive?.session_id);
      if (myTransGen !== runtime.sessionTransitionGen) return;
      if (restoredForkDraft) {
        setEditorState((prev) => {
          if ((prev?.text ?? "").length > 0) return prev;
          return {
            session_id: s.session_id,
            text: restoredForkDraft,
            cursor: Array.from(restoredForkDraft).length,
            shell_mode: prev?.shell_mode ?? false,
            image_markers: prev?.image_markers ?? [],
            attachments: prev?.attachments ?? [],
            external_editor_running: prev?.external_editor_running ?? false,
            revision: Math.max((prev?.revision ?? 0) + 1, 1),
          };
        });
      }
      setSessionCreatedSeq((n) => n + 1);
      broadcastSessionSync("catalog-changed", s.session_id);
      closeSessionIfUnused(prevActive, prevBusy, prevPending, prevRunningSubagents);
    } catch (err) {
      if (myTransGen === runtime.sessionTransitionGen) {
        actions.pushToast(err instanceof Error ? err.message : String(err), "error");
        recoverFailedSessionTransition(prevActive, myTransGen);
      }
    } finally {
      if (myTransGen === runtime.sessionTransitionGen) {
        runtime.switchingSession = false;
        runtime.pendingSwitchSessionId = null;
        setSessionLoading(false);
      }
    }
  }

  async function renameSession(sessionId: string, name: string): Promise<void> {
    if (runtime.switchingSession || runtime.pendingSwitchSessionId !== null || sessionLoading()) {
      throw new Error("Please wait for the session transition to finish before renaming.");
    }
    const updated = await rpc.call<LiveSession>("session.update", { session_id: sessionId, name });
    if (activeSession()?.session_id === sessionId) {
      setActiveSession((prev) =>
        prev
          ? normalizeSessionSummary({
              ...prev,
              ...(updated && typeof updated === "object" && "session_id" in updated
                ? updated
                : { name }),
            })
          : prev,
      );
    }
    await refreshSessions();
    broadcastSessionSync("session-renamed", sessionId, { name });
  }

  async function closeSessionRuntimeForMutation(
    sessionId: string,
    wasActive: boolean,
    prevActive: LiveSession | null,
    targetSummary: SessionSummary | undefined,
  ): Promise<boolean> {
    await awaitInflightSessionClose(sessionId);
    const atomicClose = supportsAtomicSessionClose();
    if (
      !(atomicClose
        ? wasActive || Boolean(targetSummary?.loaded) || runtime.visitedSessionIds.has(sessionId)
        : supportsSessionClose() && (wasActive || runtime.visitedSessionIds.has(sessionId)))
    ) {
      return false;
    }
    try {
      const closeParams: SessionCloseParams = {
        session_id: sessionId,
        ...(wasActive && prevActive?.session_epoch
          ? { expected_epoch: prevActive.session_epoch }
          : {}),
        ...(atomicClose ? { if_unused: true } : {}),
      };
      const closeRes = await rpc.call<SessionCloseResult>("session.close", closeParams);
      if (closeRes?.closed === false && closeRes.reason) {
        throw new Error(formatSessionInUseReason(closeRes.reason));
      }
      runtime.visitedSessionIds.delete(sessionId);
      return true;
    } catch (closeErr) {
      if (
        !(
          closeErr instanceof RpcCallError &&
          (closeErr.rpcCode === "unknown_session" || isMethodNotFoundError(closeErr))
        )
      ) {
        throw closeErr;
      }
      return false;
    }
  }

  function recoverFailedMutationTransition(
    wasActive: boolean,
    myTransGen: number,
    prevActive: LiveSession | null,
    closedBeforeError: boolean,
  ): void {
    if (!wasActive || myTransGen !== runtime.sessionTransitionGen) return;
    runtime.switchingSession = false;
    runtime.pendingSwitchSessionId = null;
    if (prevActive && activeSession()?.session_id === prevActive.session_id) {
      if (closedBeforeError) {
        void rpc
          .call<LiveSession>("session.load", { session_id: prevActive.session_id })
          .then((reloaded) => {
            if (myTransGen === runtime.sessionTransitionGen) {
              void hydrateSessionState(reloaded, true, myTransGen);
            }
          })
          .catch(() => {});
      } else {
        void hydrateSessionState(prevActive, runtime.lastSeq === null, myTransGen);
      }
    }
    if (!actions.flushDeferredCatalogRefresh() && panelsSupported()) {
      const cur = activeSession();
      if (cur?.session_id && cur.session_epoch) {
        void actions.refreshSessionPanels(cur.session_id, cur.session_epoch);
      }
    }
  }

  async function retireSessionAndSelectNext(
    sessionId: string,
    wasActive: boolean,
    myTransGen: number,
    refreshArchived = false,
  ): Promise<void> {
    const retiredSummary =
      (activeSession()?.session_id === sessionId ? activeSession() : undefined) ??
      sessions().find((s) => s.session_id === sessionId);
    const retiredParentId = nonEmptyStr(retiredSummary?.parent_session_id);
    runtime.visitedSessionIds.delete(sessionId);
    deferredCloses.forget(sessionId);
    actions.clearLocallyDismissedOverlays(sessionId);
    if (readPersistedTabSessionId() === sessionId) {
      persistTabSessionId(null);
    }
    setSessions((prev) => prev.filter((s) => s.session_id !== sessionId));
    let ownedGen = wasActive ? myTransGen : -1;
    if (wasActive) {
      if (myTransGen !== runtime.sessionTransitionGen) return;
      clearTransientSessionUi();
      setActiveSession(null);
    } else if (activeSession()?.session_id === sessionId) {
      ownedGen = beginSessionTransition();
      clearTransientSessionUi();
      setActiveSession(null);
    }
    await Promise.all([
      refreshSessions(),
      ...(refreshArchived ? [refreshArchivedSessions()] : []),
    ]);
    if (ownedGen !== -1) {
      if (ownedGen !== runtime.sessionTransitionGen) return;
      runtime.pendingSwitchSessionId = null;
      runtime.switchingSession = false;
      actions.flushDeferredCatalogRefresh(null);
      const remaining = sessions().filter(
        (s) =>
          s.session_id !== sessionId &&
          !runtime.recentlyDeletedSessionIds.has(s.session_id) &&
          !s.archived,
      );
      if (remaining.length > 0) {
        const previews = signals.sessionPreviews();
        const nextTarget =
          (retiredParentId ? remaining.find((s) => s.session_id === retiredParentId) : undefined) ??
          remaining.find((s) =>
            Boolean(nonEmptyStr(s.name) || nonEmptyStr(s.leaf_entry_id) || nonEmptyStr(s.path) || previews[s.session_id]),
          ) ??
          remaining[0]!;
        await switchSession(nextTarget.session_id);
        if (
          !activeSession() &&
          !isSessionTransitionInFlight() &&
          connectionState() === "connected"
        ) {
          await createSession();
        }
      } else {
        await createSession();
      }
    }
  }

  function isSessionTransitionInFlight(): boolean {
    return runtime.switchingSession || runtime.pendingSwitchSessionId !== null || sessionLoading();
  }

  function isSessionLikelyUnsaved(
    wasActive: boolean,
    targetSummary?: SessionSummary,
  ): boolean {
    if (wasActive) {
      return (
        timeline().every((e) => e.kind !== "user" && e.kind !== "assistant") &&
        !targetSummary?.leaf_entry_id
      );
    }
    return Boolean(
      targetSummary &&
        !targetSummary.leaf_entry_id &&
        (!targetSummary.path || targetSummary.ephemeral),
    );
  }

  async function deleteSession(sessionId: string): Promise<void> {
    if (isSessionTransitionInFlight()) {
      actions.pushLocalizedToast("toast.waitBeforeDelete", "warning");
      return;
    }
    const prevActive = activeSession();
    const wasActive = prevActive?.session_id === sessionId;
    const targetSummary =
      sessions().find((s) => s.session_id === sessionId) ??
      archivedSessions().find((s) => s.session_id === sessionId);
    const wasLikelyUnsaved = isSessionLikelyUnsaved(wasActive, targetSummary);
    const myTransGen = wasActive ? beginSessionTransition() : runtime.sessionTransitionGen;
    let deletingPending = false;
    let closedBeforeDelete = false;
    if (wasActive) {
      runtime.pendingSwitchSessionId = "__deleting__";
      deletingPending = true;
      runtime.failedPromptRetry = null;
      setSessionLoading(true);
    }
    try {
      closedBeforeDelete = await closeSessionRuntimeForMutation(
        sessionId,
        wasActive,
        prevActive,
        targetSummary,
      );
      try {
        await rpc.call("session.delete", { session_id: sessionId });
      } catch (delErr) {
        const isMissing =
          delErr instanceof RpcCallError &&
          (delErr.rpcCode === "unknown_session" || /no session matches/i.test(delErr.message));
        if (!(isMissing && (wasLikelyUnsaved || closedBeforeDelete))) {
          throw delErr;
        }
      }
      runtime.recentlyDeletedSessionIds.add(sessionId);
      runtime.composerDraftsMap.delete(sessionId);
      if (persistTabSession) {
        removePersistedComposerDraft(sessionId);
        removePersistedSessionPreview(sessionId);
      }
      setArchivedSessions((prev) => prev.filter((s) => s.session_id !== sessionId));
      broadcastSessionSync("session-deleted", sessionId);
      deletingPending = false;
      await retireSessionAndSelectNext(sessionId, wasActive, myTransGen);
    } catch (err) {
      deletingPending = false;
      recoverFailedMutationTransition(wasActive, myTransGen, prevActive, closedBeforeDelete);
      actions.pushToast(formatSessionMutationError("delete", err), "error");
    } finally {
      if (wasActive && myTransGen === runtime.sessionTransitionGen) {
        runtime.switchingSession = false;
        if (deletingPending && runtime.pendingSwitchSessionId === "__deleting__") {
          runtime.pendingSwitchSessionId = null;
        }
        setSessionLoading(false);
      }
    }
  }

  async function archiveSession(sessionId: string): Promise<void> {
    if (isSessionTransitionInFlight()) {
      actions.pushLocalizedToast("toast.waitBeforeArchive", "warning");
      return;
    }
    const prevActive = activeSession();
    const wasActive = prevActive?.session_id === sessionId;
    const targetSummary = sessions().find((s) => s.session_id === sessionId);
    const wasLikelyUnsaved = isSessionLikelyUnsaved(wasActive, targetSummary);
    if (wasLikelyUnsaved) {
      actions.pushLocalizedToast("toast.onlySavedCanArchive", "warning");
      return;
    }
    const myTransGen = wasActive ? beginSessionTransition() : runtime.sessionTransitionGen;
    let archivingPending = false;
    let closedBeforeArchive = false;
    if (wasActive) {
      runtime.pendingSwitchSessionId = "__archiving__";
      archivingPending = true;
      runtime.failedPromptRetry = null;
      setSessionLoading(true);
    }
    try {
      closedBeforeArchive = await closeSessionRuntimeForMutation(
        sessionId,
        wasActive,
        prevActive,
        targetSummary,
      );
      let partialFailure: string | null = null;
      try {
        await rpc.call("session.archive", { session_id: sessionId });
      } catch (archiveErr) {
        // The parent is archived; only some child sessions failed.
        if (!(archiveErr instanceof RpcCallError && archiveErr.rpcCode === "session.partial_failure")) {
          throw archiveErr;
        }
        partialFailure = formatSessionMutationError("archive", archiveErr);
      }
      broadcastSessionSync("session-archived", sessionId);
      if (partialFailure) {
        actions.pushToast(partialFailure, "warning");
      } else {
        actions.pushLocalizedToast("toast.sessionArchived", "info");
      }
      archivingPending = false;
      await retireSessionAndSelectNext(sessionId, wasActive, myTransGen, true);
    } catch (err) {
      archivingPending = false;
      recoverFailedMutationTransition(wasActive, myTransGen, prevActive, closedBeforeArchive);
      actions.pushToast(formatSessionMutationError("archive", err), "error");
    } finally {
      if (wasActive && myTransGen === runtime.sessionTransitionGen) {
        runtime.switchingSession = false;
        if (archivingPending && runtime.pendingSwitchSessionId === "__archiving__") {
          runtime.pendingSwitchSessionId = null;
        }
        setSessionLoading(false);
      }
    }
  }

  async function unarchiveSession(sessionId: string): Promise<void> {
    try {
      let partialFailure: string | null = null;
      try {
        await rpc.call("session.unarchive", { session_id: sessionId });
      } catch (unarchiveErr) {
        // The parent is unarchived; only some child sessions failed.
        if (!(unarchiveErr instanceof RpcCallError && unarchiveErr.rpcCode === "session.partial_failure")) {
          throw unarchiveErr;
        }
        partialFailure = formatSessionMutationError("unarchive", unarchiveErr);
      }
      setArchivedSessions((prev) => prev.filter((s) => s.session_id !== sessionId));
      await Promise.all([refreshSessions(), refreshArchivedSessions()]);
      broadcastSessionSync("catalog-changed", sessionId);
      if (partialFailure) {
        actions.pushToast(partialFailure, "warning");
      } else {
        actions.pushLocalizedToast("toast.sessionRestored", "success");
      }
    } catch (err) {
      actions.pushToast(formatSessionMutationError("unarchive", err), "error");
    }
  }

  return {
    getComposerDraft,
    saveComposerDraft,
    recordSessionPreview,
    extractPreviewFromTimeline,
    prefetchLoadedSessionPreviews,
    broadcastSessionSync,
    startSessionSync,
    stopSessionSync,
    attachSessionUi,
    hydrateSessionState,
    hydrateAfterConnect,
    fetchAndApplySessions,
    pauseDeferredSessionCloses: deferredCloses.pause,
    refreshSessions,
    refreshArchivedSessions,
    loadMoreArchivedSessions,
    loadMoreSessions,
    clearTransientSessionUi,
    syncDraftText,
    beginSessionTransition,
    recoverFailedSessionTransition,
    retireSessionAndSelectNext,
    isSessionLikelyUnsaved,
    createSession,
    switchSession,
    forkSession,
    renameSession,
    deleteSession,
    archiveSession,
    unarchiveSession,
  };
}
