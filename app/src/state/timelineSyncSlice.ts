import { batch } from "solid-js";
import type { ThemeSnapshot } from "@mare-web/node-renderer";
import { t } from "../i18n";
import { formatErrorText } from "../lib/utils";
import { RpcCallError } from "../rpc/client";
import type {
  AgentEventEnvelope,
  BaselineActiveItem,
  QueuedInput,
  SessionItem,
  SnapshotNotification,
  StatusSnapshot,
  WebCatalogChangedEvent,
} from "../rpc/types";
import { clearDone, onTurn, type AttentionStep } from "./attention";
import {
  applyLateResults,
  dropReplayedCopies,
  hasOlder,
  openWindow,
  prependEntries,
  readNewest,
  readOlder,
  type HistoryPage,
  type HistoryWindow,
} from "./historyWindow";
import {
  applyReduceMotion,
} from "./storeHelpers";
import {
  MAX_BUFFERED_HYDRATION_EVENTS,
  MAX_RECOVERY_RETRIES,
  MAX_STALE_PAGINATION_RETRIES,
  SESSION_LIST_ITEMS_PAGE_LIMIT,
  type StoreContext,
  type ToastNotice,
} from "./storeTypes";

export { MAX_BUFFERED_HYDRATION_EVENTS };
import {
  applyTimelineEvent,
  applyTimelineEventImmutable,
  buildTimelineFromBaseline,
  buildTimelineFromSessionItems,
  mergeActiveItemsIntoTimeline,
  type TimelineEntry,
} from "./timeline";

/** Chunk size for `session.get_item` reads; matches the server's inline item limit. */
const GET_ITEM_CHUNK_BYTES = 64 * 1024;
/** Full restarts allowed when corpus_revision changes mid-read. */
const GET_ITEM_MAX_ATTEMPTS = 3;

export function createTimelineSyncSlice(ctx: StoreContext) {
  const { rpc, signals, runtime, actions } = ctx;
  const {
    activeSession,
    setActiveSession,
    setSessions,
    syncState,
    setSyncState,
    timeline,
    setTimeline,
    historyWindow,
    setHistoryWindow,
    setLoadingAllHistory,
    busy,
    setBusy,
    setActiveTurnId,
    setQueue,
    setPermission,
    setKeymapRevision,
    setAttentionState,
    serverMethods,
    panelsSupported,
  } = signals;

  async function fetchAllCurrentBranchItems(
    sessionId: string,
    loadGen: number,
    transGen: number,
    expectedEpoch?: string,
    pageLimit: number = SESSION_LIST_ITEMS_PAGE_LIMIT,
    partialOut?: SessionItem[],
  ): Promise<SessionItem[] | null> {
    const isValid = () =>
      loadGen === runtime.subscribeGeneration &&
      transGen === runtime.sessionTransitionGen &&
      activeSession()?.session_id === sessionId &&
      (!expectedEpoch || !runtime.subscribedEpoch || runtime.subscribedEpoch === expectedEpoch);

    for (let attempt = 0; attempt <= MAX_STALE_PAGINATION_RETRIES; attempt++) {
      if (!isValid()) return null;
      const all: SessionItem[] = [];
      let cursor: string | undefined;
      const seenCursors = new Set<string>();
      let restart = false;

      while (true) {
        if (!isValid()) return null;
        try {
          const res = await rpc.call<{ data: SessionItem[]; next_cursor?: string | null }>(
            "session.list_items",
            {
              session_id: sessionId,
              ...(expectedEpoch ? { expected_epoch: expectedEpoch } : {}),
              branch: "current",
              direction: "asc",
              limit: pageLimit,
              ...(cursor ? { cursor } : {}),
            },
          );
          if (!isValid()) return null;
          all.push(...(res.data ?? []));
          const next = res.next_cursor ?? undefined;
          if (!next || seenCursors.has(next)) break;
          seenCursors.add(next);
          cursor = next;
        } catch (err) {
          if (!isValid()) return null;
          if (
            err instanceof RpcCallError &&
            err.rpcCode === "stale_session" &&
            attempt < MAX_STALE_PAGINATION_RETRIES
          ) {
            restart = true;
            break;
          }
          if (partialOut) {
            partialOut.splice(0, partialOut.length, ...all);
          }
          throw err;
        }
      }

      if (!restart) {
        return all;
      }
    }
    return null;
  }

  /** The newest page, or null when the server cannot carry the timeline's rows in items. */
  async function readNewestWindow(sessionId: string, epoch: string | null): Promise<HistoryPage | null> {
    if (!runtime.itemsCarryRecords || !actions.hasMethod("session.list_items")) return null;
    try {
      return await readNewest(rpc, sessionId, epoch);
    } catch (err) {
      if (!(err instanceof RpcCallError && err.rpcCode === "invalid_arguments")) throw err;
      // A mare without `record` items: load the whole history on this connection.
      runtime.itemsCarryRecords = false;
      return null;
    }
  }

  let olderRead: Promise<boolean> = Promise.resolve(false);
  let allRead: { sessionId: string; epoch: string | null; promise: Promise<boolean> } | null = null;

  /** Put the next older page before the loaded rows, one read at a time. False when nothing was added. */
  function loadOlderHistory(): Promise<boolean> {
    const from = historyWindow();
    if (!from?.olderCursor) return Promise.resolve(false);
    if (!from.loading) olderRead = readAndPrepend(from);
    return olderRead;
  }

  /**
   * Read older pages until the start of history is loaded, yielding between pages so a long
   * session keeps the tab responsive. Stops on a session/epoch switch, a resubscribe, or a failed
   * read (leaving `historyWindow().error` true for Retry).
   */
  function loadAllHistory(): Promise<boolean> {
    const start = historyWindow();
    if (!start?.olderCursor) return Promise.resolve(false);
    if (allRead && allRead.sessionId === start.sessionId && allRead.epoch === start.epoch) {
      return allRead.promise;
    }
    const startTransGen = runtime.sessionTransitionGen;
    const sameWindow = (w: HistoryWindow | null): w is HistoryWindow =>
      w !== null &&
      w.sessionId === start.sessionId &&
      w.epoch === start.epoch &&
      runtime.sessionTransitionGen === startTransGen &&
      activeSession()?.session_id === start.sessionId;
    const entry = {
      sessionId: start.sessionId,
      epoch: start.epoch,
      promise: Promise.resolve(false),
    };
    setLoadingAllHistory(true);
    const run = (async () => {
      try {
        while (true) {
          const w = historyWindow();
          if (!sameWindow(w)) return false;
          if (!w.olderCursor) return true;
          const ok = await loadOlderHistory();
          const after = historyWindow();
          if (!ok || !sameWindow(after)) return false;
          if (!after.olderCursor) return true;
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      } finally {
        if (allRead === entry) {
          allRead = null;
          setLoadingAllHistory(false);
        }
      }
    })();
    entry.promise = run;
    allRead = entry;
    return run;
  }

  async function readAndPrepend(from: HistoryWindow): Promise<boolean> {
    // A resubscribe can replace the window meanwhile; the page fits only the cursor it was read for.
    const current = () => {
      const w = historyWindow();
      return w?.sessionId === from.sessionId && w.epoch === from.epoch && w.olderCursor === from.olderCursor
        ? w
        : null;
    };
    setHistoryWindow({ ...from, loading: true, error: false });
    let page: HistoryPage;
    try {
      page = await readOlder(rpc, from);
    } catch (err) {
      const w = current();
      if (!w) return false;
      setHistoryWindow({ ...w, loading: false, error: true });
      if (err instanceof RpcCallError && err.rpcCode === "stale_session") {
        triggerRecoverySubscribe(from.sessionId, runtime.sessionTransitionGen);
      }
      return false;
    }
    const w = current();
    if (!w) return false;
    const next = { ...w, olderCursor: page.olderCursor, loading: false, error: false };
    const older = buildTimelineFromSessionItems(page.items, { turnActive: busy(), hasOlder: hasOlder(next) });
    next.lateResults = applyLateResults(older, w.lateResults);
    batch(() => {
      setHistoryWindow(next);
      setTimeline(prependEntries(timeline(), older));
    });
    recordPreview(from.sessionId, timeline());
    return true;
  }

  /** The thread's preview is its first message, which only a fully loaded history shows. */
  function recordPreview(sessionId: string, entries: readonly TimelineEntry[]): void {
    const active = activeSession();
    if (!hasOlder(historyWindow())) actions.extractPreviewFromTimeline(sessionId, entries);
    else if (active) void actions.prefetchLoadedSessionPreviews([{ ...active, loaded: true }]);
  }

  /** Fold a live event into the timeline; a result whose call is not loaded waits in the window. */
  function foldLiveEvent(ev: AgentEventEnvelope): { next: TimelineEntry[]; offsetMismatch: boolean } {
    const res = applyTimelineEventImmutable(timeline(), ev, { hasOlder: hasOlder(historyWindow()) });
    if (res.unknownCall) setHistoryWindow((w) => w && { ...w, lateResults: [...w.lateResults, ev] });
    setTimeline(res.next);
    return res;
  }

  async function handleSnapshot(snap: SnapshotNotification): Promise<void> {
    if (
      runtime.pendingSwitchSessionId &&
      (!snap.session_id || snap.session_id !== runtime.pendingSwitchSessionId)
    ) {
      return;
    }
    const active = activeSession();
    if (!active) return;
    if (snap.session_id && snap.session_id !== active.session_id) return;

    const snapSid = active.session_id;
    const myTransGen = runtime.sessionTransitionGen;
    const myGen = ++runtime.subscribeGeneration;
    runtime.hydratingBaseline = true;
    runtime.hydratingSnapshot = true;
    setSyncState("syncing");
    runtime.baselineCutSeq = snap.seq;
    runtime.subscribedEpoch = snap.session_epoch;
    runtime.bufferedEvents = [];

    const isCurrent = () =>
      myGen === runtime.subscribeGeneration &&
      myTransGen === runtime.sessionTransitionGen &&
      activeSession()?.session_id === snapSid &&
      runtime.subscribedEpoch === snap.session_epoch;
    const bail = () => {
      if (myGen === runtime.subscribeGeneration) {
        runtime.hydratingBaseline = false;
        runtime.hydratingSnapshot = false;
      }
    };

    if (snap.session_epoch && active.session_epoch !== snap.session_epoch) {
      setActiveSession((cur) =>
        cur && cur.session_id === snapSid ? { ...cur, session_epoch: snap.session_epoch } : cur,
      );
      if (panelsSupported() && !runtime.switchingSession) {
        void actions.refreshSessionPanels(snapSid, snap.session_epoch);
      }
      if (serverMethods().includes("services.list") && !runtime.switchingSession) {
        void actions.refreshServiceCatalog({
          scope: "session",
          sessionId: snapSid,
          sessionEpoch: snap.session_epoch,
        });
      }
    }

    const retained = snap.retained ?? {};
    runtime.agentTurnSeq += 1;
    setBusy(retained.state === "running");
    setActiveTurnId(retained.active_turn?.turn_id ?? null);
    const steer = retained.queue?.steer ?? [];
    const follow = retained.queue?.follow_up ?? [];
    runtime.queueSyncGen += 1;
    setQueue(
      actions.mergeQueueWithLocal([...steer, ...follow], {
        pruneMissing: true,
        mode: "authoritative",
      }),
    );

    const permEv = retained.events?.["permission/changed"] as
      | { preset?: string; label?: string; partial?: boolean }
      | undefined;
    if (permEv?.preset) {
      runtime.hasLivePermission = true;
      setPermission({ preset: permEv.preset, label: permEv.label, partial: permEv.partial });
    }
    const themeEv = retained.events?.["theme/changed"] as ThemeSnapshot | undefined;
    if (themeEv?.styles) {
      actions.applyThemeSnapshot(themeEv);
    }
    const localeEv = retained.events?.["locale/changed"] as { locale?: string } | undefined;
    if (typeof localeEv?.locale === "string" && localeEv.locale.trim()) {
      actions.applyLocaleSnapshot(localeEv.locale);
    }
    if (retained.events?.["ui/keymap-changed"]) {
      setKeymapRevision((n) => n + 1);
    }
    // The retained status is this session's current state, even when older than the last one shown.
    const statusEv = retained.events?.["status/changed"] as StatusSnapshot | undefined;
    if (statusEv && typeof statusEv === "object") {
      actions.applyHostStatusSnapshot(statusEv, { authoritative: true });
    }
    // A turn that started while the stream was down still ends an earlier `done`.
    if (retained.state === "running") setAttentionState(clearDone);

    try {
      const newest = snap.session_id ? await readNewestWindow(snapSid, snap.session_epoch) : null;
      const rawEntries: unknown[] = [];
      const activeItems: BaselineActiveItem[] = Array.isArray(retained.active_items)
        ? retained.active_items
        : [];

      const readBaselinePart = async <T>(
        part: "entries" | "active_items",
        into: T[],
      ): Promise<boolean> => {
        let cursor: string | undefined;
        while (true) {
          if (!isCurrent()) return false;
          const page = await rpc.call<{ data: T[]; next_cursor?: string }>("baseline.read", {
            baseline_id: snap.baseline_id!,
            part,
            ...(cursor ? { cursor } : {}),
          });
          if (!isCurrent()) return false;
          into.push(...(page.data ?? []));
          if (!page.next_cursor) return true;
          cursor = page.next_cursor;
        }
      };

      const readActiveItemsFallbackSafe = async (): Promise<boolean> => {
        if (!snap.baseline_id || !Array.isArray(snap.parts) || !snap.parts.includes("active_items")) {
          return true;
        }
        const fullActive: BaselineActiveItem[] = [];
        try {
          const ok = await readBaselinePart("active_items", fullActive);
          if (!ok) return false;
          if (fullActive.length > 0) {
            activeItems.splice(0, activeItems.length, ...fullActive);
          }
        } catch (activeErr) {
          if (activeErr instanceof RpcCallError && activeErr.rpcCode === "baseline.item_too_large") {
            if (fullActive.length > 0) {
              activeItems.splice(0, activeItems.length, ...fullActive);
            }
          } else {
            throw activeErr;
          }
        }
        return true;
      };

      if (newest) {
        if (!(await readActiveItemsFallbackSafe()) || !isCurrent()) {
          bail();
          return;
        }
        const window = openWindow(newest, snapSid, snap.session_epoch);
        const entries = mergeActiveItemsIntoTimeline(
          buildTimelineFromSessionItems(newest.items, {
            turnActive: retained.state === "running",
            hasOlder: hasOlder(window),
          }),
          activeItems,
        );
        commitHydratedTimeline(entries, snap.seq, snapSid, myGen, myTransGen, snap.session_epoch, window);
        return;
      }

      if (snap.baseline_id && Array.isArray(snap.parts)) {
        if (snap.parts.includes("entries")) {
          try {
            const ok = await readBaselinePart("entries", rawEntries);
            if (!ok) {
              bail();
              return;
            }
          } catch (entriesErr) {
            if (!(entriesErr instanceof RpcCallError && entriesErr.rpcCode === "baseline.item_too_large")) {
              throw entriesErr;
            }
            const activeOk = await readActiveItemsFallbackSafe();
            if (!activeOk) {
              bail();
              return;
            }

            const partialListItems: SessionItem[] = [];
            if (snap.session_id && actions.hasMethod("session.list_items")) {
              let items: SessionItem[] | null = null;
              try {
                items = await fetchAllCurrentBranchItems(
                  snap.session_id,
                  myGen,
                  myTransGen,
                  snap.session_epoch,
                );
              } catch {
                if (isCurrent()) {
                  try {
                    items = await fetchAllCurrentBranchItems(
                      snap.session_id,
                      myGen,
                      myTransGen,
                      snap.session_epoch,
                      1,
                      partialListItems,
                    );
                  } catch {
                    items = null;
                  }
                }
              }
              if (!isCurrent()) {
                bail();
                return;
              }
              if (items !== null) {
                const fromItems = mergeActiveItemsIntoTimeline(
                  buildTimelineFromSessionItems(items, { turnActive: retained.state === "running" }),
                  activeItems,
                );
                commitHydratedTimeline(
                  fromItems,
                  snap.seq,
                  snapSid,
                  myGen,
                  myTransGen,
                  snap.session_epoch,
                );
                return;
              }
            }

            if (!isCurrent()) {
              bail();
              return;
            }
            let partialEntries: TimelineEntry[];
            if (partialListItems.length > 0) {
              partialEntries = mergeActiveItemsIntoTimeline(
                buildTimelineFromSessionItems(partialListItems, {
                  turnActive: retained.state === "running",
                }),
                activeItems,
              );
            } else if (rawEntries.length > 0 || activeItems.length > 0) {
              const retainedLeafId =
                typeof retained.leaf_entry_id === "string" && retained.leaf_entry_id.length > 0
                  ? retained.leaf_entry_id
                  : null;
              const explicitNullLeaf = "leaf_entry_id" in retained && retained.leaf_entry_id === null;
              const leafPresent = Boolean(
                retainedLeafId &&
                  rawEntries.some(
                    (entry) =>
                      Boolean(entry) &&
                      typeof entry === "object" &&
                      (entry as { entry_id?: unknown }).entry_id === retainedLeafId,
                  ),
              );
              partialEntries = buildTimelineFromBaseline(rawEntries, activeItems, {
                hasLeafEntryId: explicitNullLeaf || leafPresent,
                leafEntryId: leafPresent ? retainedLeafId : null,
                turnActive: retained.state === "running",
              });
            } else {
              partialEntries = [];
            }
            partialEntries.push({
              kind: "notice",
              id: `baseline-oversized-${snap.baseline_id}`,
              level: "warning",
              title: "Partial session history",
              text: "An oversized session entry exceeded the baseline transfer limit and could not be loaded.",
            });
            commitHydratedTimeline(
              partialEntries,
              snap.seq,
              snapSid,
              myGen,
              myTransGen,
              snap.session_epoch,
            );
            actions.pushLocalizedToast("toast.partialHistory", "warning");
            return;
          }
        }
        const activeOk = await readActiveItemsFallbackSafe();
        if (!activeOk) {
          bail();
          return;
        }
      } else if (snap.session_id) {
        const items = await fetchAllCurrentBranchItems(
          snap.session_id,
          myGen,
          myTransGen,
          snap.session_epoch,
        );
        if (items === null) {
          if (isCurrent()) {
            runtime.hydratingBaseline = false;
            runtime.hydratingSnapshot = false;
            setSyncState("error");
          } else {
            bail();
          }
          return;
        }
        if (!isCurrent()) {
          bail();
          return;
        }
        const fromItems = mergeActiveItemsIntoTimeline(
          buildTimelineFromSessionItems(items, { turnActive: retained.state === "running" }),
          activeItems,
        );
        commitHydratedTimeline(
          fromItems,
          snap.seq,
          snapSid,
          myGen,
          myTransGen,
          snap.session_epoch,
        );
        return;
      }

      const nextEntries = buildTimelineFromBaseline(rawEntries, activeItems, {
        hasLeafEntryId: "leaf_entry_id" in retained,
        leafEntryId: typeof retained.leaf_entry_id === "string" ? retained.leaf_entry_id : null,
        turnActive: retained.state === "running",
      });
      commitHydratedTimeline(
        nextEntries,
        snap.seq,
        snapSid,
        myGen,
        myTransGen,
        snap.session_epoch,
      );
    } catch (err) {
      if (myGen !== runtime.subscribeGeneration || myTransGen !== runtime.sessionTransitionGen) return;
      runtime.hydratingBaseline = false;
      runtime.hydratingSnapshot = false;
      setSyncState("error");
      if (err instanceof RpcCallError && (err.rpcCode === "baseline.stale" || err.rpcCode === "stale_session")) {
        const sid = activeSession()?.session_id;
        if (sid && sid === snapSid) {
          triggerRecoverySubscribe(sid, myTransGen);
        }
      }
    }
  }

  function triggerRecoverySubscribe(sid: string, transGen: number): void {
    if (runtime.recoveryRetrySid !== sid) {
      runtime.recoveryRetrySid = sid;
      runtime.recoveryRetryCount = 0;
    }
    runtime.recoveryRetryCount += 1;
    if (runtime.recoveryRetryCount > MAX_RECOVERY_RETRIES) {
      runtime.subscribeGeneration += 1;
      runtime.hydratingBaseline = false;
      runtime.hydratingSnapshot = false;
      setSyncState("error");
      actions.pushLocalizedToast("toast.streamSyncPaused", "warning");
      return;
    }
    void subscribeToSession(sid, undefined, true, transGen);
  }

  function resolveNavigatedSessionId(ev: AgentEventEnvelope): string | undefined {
    if (typeof ev.session_id === "string" && ev.session_id.length > 0) return ev.session_id;
    const dataSid = ev.data?.session_id;
    return typeof dataSid === "string" && dataSid.length > 0 ? dataSid : undefined;
  }

  function isBlockedBySessionSwitch(targetSid: string): boolean {
    return (
      runtime.switchingSession ||
      (runtime.pendingSwitchSessionId !== null && runtime.pendingSwitchSessionId !== targetSid)
    );
  }

  function commitHydratedTimeline(
    entries: TimelineEntry[],
    nextSeq: number | null,
    sessionId: string,
    myGen: number,
    myTransGen: number,
    expectedEpoch?: string | null,
    window: HistoryWindow | null = null,
  ): boolean {
    if (
      myGen !== runtime.subscribeGeneration ||
      myTransGen !== runtime.sessionTransitionGen ||
      activeSession()?.session_id !== sessionId ||
      (expectedEpoch && runtime.subscribedEpoch !== expectedEpoch)
    ) {
      if (myGen === runtime.subscribeGeneration) {
        runtime.hydratingBaseline = false;
        runtime.hydratingSnapshot = false;
      }
      return false;
    }

    const pending = runtime.bufferedEvents;
    runtime.bufferedEvents = [];
    pending.sort((a, b) => a.seq - b.seq);
    let resolvedSeq = nextSeq;
    let mismatch = false;
    let navigated = false;
    const boundedCompletions: AgentEventEnvelope[] = [];
    const paged = window && new Set(entries);
    for (const ev of pending) {
      if (resolvedSeq !== null && ev.seq <= resolvedSeq) continue;
      resolvedSeq = ev.seq;
      const res = applyTimelineEvent(entries, ev, { hasOlder: hasOlder(window) });
      if (res.unknownCall) window?.lateResults.push(ev);
      if (ev.type === "item/completed" && isBoundedCompletion(ev)) boundedCompletions.push(ev);
      applySideEffects(ev, { deferNavigationResync: true, live: false });
      if (ev.type === "session/navigated" && resolveNavigatedSessionId(ev) === sessionId) {
        navigated = true;
      }
      if (res.offsetMismatch) {
        mismatch = true;
        break;
      }
    }

    if (paged) entries = dropReplayedCopies(paged, entries);

    const shouldResyncAfterNav =
      !mismatch && navigated && !isBlockedBySessionSwitch(sessionId);

    runtime.lastSeq = resolvedSeq;
    runtime.hydratingBaseline = false;
    runtime.hydratingSnapshot = false;
    if (!mismatch && !navigated) {
      runtime.baselineInvalidated = false;
    } else if (mismatch) {
      runtime.baselineInvalidated = true;
    }
    if (!shouldResyncAfterNav) {
      batch(() => {
        setHistoryWindow(window);
        setTimeline(entries);
      });
      recordPreview(sessionId, entries);
      setSyncState("live");
      if (!mismatch) {
        runtime.recoveryRetryCount = 0;
      }
    }

    if (mismatch) {
      triggerRecoverySubscribe(sessionId, myTransGen);
    } else if (shouldResyncAfterNav) {
      void subscribeToSession(sessionId, undefined, true, myTransGen);
    } else if (boundedCompletions.length > 0 && serverMethods().includes("session.get_item")) {
      // Bounded completions buffered during hydration still need their canonical items.
      for (const ev of boundedCompletions) void hydrateBoundedItem(sessionId, ev);
    }
    return true;
  }

  function applySideEffects(
    ev: AgentEventEnvelope,
    opts?: { deferNavigationResync?: boolean; live?: boolean },
  ): void {
    const data = ev.data ?? {};
    if (ev.type === "turn/started" || ev.type === "turn/completed") {
      let step: AttentionStep | null = null;
      setAttentionState((s) => {
        step = onTurn(s, ev, opts?.live ?? true);
        return step.next;
      });
      if (step!.notify) {
        actions.notifyAttention(step!.next.attention);
      }
    }
    if (ev.type === "turn/started") {
      runtime.agentTurnSeq += 1;
      setBusy(true);
      setActiveTurnId(typeof data.turn_id === "string" ? data.turn_id : ev.turn_id ?? null);
    } else if (ev.type === "turn/completed") {
      runtime.agentTurnSeq += 1;
      setBusy(false);
      setActiveTurnId(null);
      const sid = activeSession()?.session_id;
      if (sid) {
        void actions.refreshUsage(sid);
        void actions.refreshSessions();
        void actions.refreshSubagents(sid);
        actions.broadcastSessionSync("catalog-changed", sid);
      }
    } else if (ev.type === "status/changed") {
      const statusPayload = {
        ...(data as unknown as StatusSnapshot),
        seq: typeof data.seq === "number" ? data.seq : ev.seq,
      } as StatusSnapshot;
      actions.applyHostStatusSnapshot(statusPayload);
    } else if (ev.type === "queue/changed") {
      runtime.queueSyncGen += 1;
      const items = Array.isArray(data.items) ? (data.items as QueuedInput[]) : [];
      const merged = actions.mergeQueueWithLocal(items, { pruneMissing: true, mode: "event" });
      setQueue(merged);
      const sid = activeSession()?.session_id;
      if (sid && merged.some((q) => q.attachmentsKnown === false) && actions.hasMethod("agent.list_queue")) {
        void actions.reconcileQueueMetadata(sid, runtime.sessionTransitionGen);
      }
    } else if (ev.type === "item/started" || ev.type === "item/completed") {
      const sid = activeSession()?.session_id;
      const it = (data.item ?? data) as {
        type?: string;
        name?: string;
        message?: { content?: Array<{ type?: string; name?: string }> };
      };
      const isSubagentTool =
        (typeof it?.name === "string" && it.name.startsWith("subagent")) ||
        Boolean(it?.message?.content?.some((c) => c.type === "tool_call" && c.name?.startsWith("subagent")));
      if (sid && isSubagentTool) {
        void actions.refreshSubagents(sid);
      }
      if (sid && ev.type === "item/completed" && it?.type === "user_message") {
        void actions.refreshSessions();
        actions.broadcastSessionSync("catalog-changed", sid);
      }
    } else if (ev.type.startsWith("subagent/")) {
      const sid = activeSession()?.session_id;
      if (sid) {
        void actions.refreshSubagents(sid);
      }
    } else if (ev.type === "model/changed") {
      const sid = activeSession()?.session_id;
      const evRef = typeof data.ref === "string" ? data.ref : "";
      if (sid) {
        const now = Date.now();
        const sameRefBurst =
          now - runtime.lastModelUsageRefresh.at < 250 &&
          runtime.lastModelUsageRefresh.sid === sid &&
          (evRef ? runtime.lastModelUsageRefresh.ref === evRef : true);
        if (!sameRefBurst) {
          void actions.refreshModelAndUsage(sid, runtime.sessionTransitionGen, evRef || undefined);
          void actions.refreshAgentState(sid, runtime.sessionTransitionGen);
        }
      }
    } else if (ev.type === "permission/changed") {
      runtime.hasLivePermission = true;
      const preset = typeof data.preset === "string" ? data.preset : "auto";
      actions.applyPermissionSnapshot({
        preset,
        label: typeof data.label === "string" ? data.label : preset.toUpperCase(),
        partial: typeof data.partial === "boolean" ? data.partial : false,
        like:
          data.like === "read-only" || data.like === "auto" || data.like === "full-access"
            ? data.like
            : undefined,
        policy_revision: typeof data.policy_revision === "number" ? data.policy_revision : 0,
      });
      if (panelsSupported() && !runtime.switchingSession) {
        void actions.refreshHostPanels();
        const cur = activeSession();
        if (cur?.session_id && cur.session_epoch) {
          void actions.refreshSessionPanels(cur.session_id, cur.session_epoch);
        }
      }
    } else if (ev.type === "usage/changed") {
      const sid = activeSession()?.session_id;
      if (sid) void actions.refreshUsage(sid);
    } else if (ev.type === "compact/completed") {
      const sid = activeSession()?.session_id;
      if (sid) void actions.refreshUsage(sid);
      if (!data.cancelled) {
        if (!data.error && (data.changed || data.status === "completed")) {
          const fmtTok = (n: unknown) =>
            typeof n === "number" && Number.isFinite(n)
              ? n >= 1000
                ? `${Math.floor(n / 1000)}k`
                : String(n)
              : null;
          const b = fmtTok(data.tokens_before);
          const a = fmtTok(data.tokens_after);
          if (b && a) {
            actions.pushLocalizedToast("toast.compactedTokens", "success", { before: b, after: a });
          } else {
            actions.pushLocalizedToast("toast.compacted", "success");
          }
        } else {
          const errText = formatErrorText(data.error);
          const isNothing = !errText || /not_compacted/i.test(errText);
          const fallbackText = isNothing ? t("toast.nothingToCompact") : errText;
          const fallbackLevel: ToastNotice["level"] = isNothing ? "info" : "error";
          if (runtime.lastCompactionCoreNoticeAt > 0 && Date.now() - runtime.lastCompactionCoreNoticeAt < 2_000) {
            runtime.lastCompactionCoreNoticeAt = 0;
          } else {
            runtime.lastCompactionFallbackToast = {
              at: Date.now(),
              text: fallbackText,
              kind: fallbackLevel === "info" ? "skipped" : "failed",
            };
            if (isNothing) {
              actions.pushLocalizedToast("toast.nothingToCompact", fallbackLevel);
            } else {
              actions.pushToast(fallbackText, fallbackLevel);
            }
          }
        }
      }
    } else if ((ev.type === "host/notice" || ev.type === "notice") && typeof data.text === "string") {
      const lvl =
        data.level === "warning" || data.level === "error" || data.level === "success"
          ? data.level
          : "info";
      const notifyId = typeof data.id === "string" && data.id ? data.id : undefined;
      actions.pushNoticeToast(data.text, lvl, notifyId ? { notifyId } : undefined);
    } else if (ev.type === "theme/changed") {
      const candidate =
        data && typeof data === "object" && "snapshot" in data
          ? (data.snapshot as ThemeSnapshot | undefined)
          : (data as unknown as ThemeSnapshot);
      actions.applyThemeSnapshot(candidate);
    } else if (ev.type === "locale/changed") {
      const loc = typeof data.locale === "string" ? data.locale : undefined;
      if (loc) actions.applyLocaleSnapshot(loc);
    } else if (ev.type === "option/changed" && data.name === "reduce_motion") {
      applyReduceMotion(Boolean(data.value));
    } else if (ev.type === "option/changed" && data.name === "prompt_history") {
      runtime.promptHistorySeq += 1;
      runtime.promptHistoryMode = data.value === "memory" ? "memory" : "save";
    } else if (ev.type === "ui/presenter-changed") {
      void actions.refreshMarkdownPresenters();
    } else if (ev.type === "webserver/panels-changed") {
      actions.handleWebCatalogChanged("panels", data as unknown as WebCatalogChangedEvent);
    } else if (ev.type === "webserver/assets-changed") {
      actions.handleWebCatalogChanged("assets", data as unknown as WebCatalogChangedEvent);
    } else if (ev.type === "ui/keymap-changed") {
      setKeymapRevision((n) => n + 1);
    } else if (ev.type === "session/changed") {
      const changedSid =
        typeof data.session_id === "string"
          ? data.session_id
          : typeof data.id === "string"
            ? data.id
            : undefined;
      if (changedSid) {
        if (changedSid === activeSession()?.session_id && typeof data.name === "string") {
          setActiveSession((cur) => (cur ? { ...cur, name: data.name as string } : cur));
        }
        void actions.refreshSessions();
      }
    } else if (ev.type === "session/named") {
      const targetSid =
        typeof ev.session_id === "string"
          ? ev.session_id
          : typeof data.session_id === "string"
            ? data.session_id
            : activeSession()?.session_id;
      const nextName = typeof data.name === "string" ? data.name : undefined;
      if (targetSid && nextName !== undefined) {
        if (targetSid === activeSession()?.session_id) {
          setActiveSession((cur) => (cur ? { ...cur, name: nextName } : cur));
        }
        setSessions((prev) =>
          prev.map((item) => (item.session_id === targetSid ? { ...item, name: nextName } : item)),
        );
        actions.broadcastSessionSync("session-renamed", targetSid, { name: nextName });
      }
      void actions.refreshSessions();
    } else if (ev.type === "session/navigated") {
      const targetSid = resolveNavigatedSessionId(ev);
      const active = activeSession();
      if (!active || !targetSid || targetSid !== active.session_id || isBlockedBySessionSwitch(targetSid)) {
        return;
      }
      runtime.baselineInvalidated = true;
      const nextLeaf =
        typeof data.leaf_entry_id === "string" && data.leaf_entry_id.length > 0
          ? data.leaf_entry_id
          : undefined;
      setActiveSession((cur) =>
        cur && cur.session_id === active.session_id ? { ...cur, leaf_entry_id: nextLeaf } : cur,
      );
      void actions.refreshSessions();
      if (!opts?.deferNavigationResync) {
        void subscribeToSession(active.session_id, undefined, true, runtime.sessionTransitionGen);
      }
    } else if (
      ev.type === "session/new" ||
      ev.type === "session/deleted" ||
      ev.type === "session/closed"
    ) {
      if (!runtime.switchingSession) {
        void actions.refreshSessions();
      }
    }
  }

  function isBoundedCompletion(ev: AgentEventEnvelope): boolean {
    const data = ev.data ?? {};
    const item = data.item as { truncated?: unknown; message?: { truncated?: unknown } } | undefined;
    return Boolean(data.item_omitted || data.truncated || item?.truncated || item?.message?.truncated);
  }

  /**
   * Bounded `item/completed` events (`item_omitted` / `truncated`) carry a projection of an
   * item larger than the wire budget. Fetch the canonical item via chunked `session.get_item`
   * reads (oversized items always exceed its inline limit) and merge it into the timeline.
   */
  async function hydrateBoundedItem(sessionId: string, ev: AgentEventEnvelope): Promise<void> {
    const data = ev.data ?? {};
    const itemId = typeof data.item_id === "string" ? data.item_id : "";
    if (!itemId) return;
    // Fence on the live subscription, not the transition counter: a failed switch that stays on
    // this session keeps the same subscription, while a real switch or resubscribe changes it.
    const subGen = runtime.subscribeGeneration;
    const epoch = runtime.subscribedEpoch;
    const isCurrent = () =>
      subGen === runtime.subscribeGeneration &&
      runtime.subscribedEpoch === epoch &&
      activeSession()?.session_id === sessionId;
    let item: SessionItem | undefined;
    try {
      // corpus_revision digests the whole session, so any append between chunk reads changes it.
      // Never mix chunks across revisions: restart from offset 0, a bounded number of times.
      for (let attempt = 0; attempt < GET_ITEM_MAX_ATTEMPTS && !item; attempt++) {
        let encoded = "";
        let offset = 0;
        let revision: string | undefined;
        let restarted = false;
        while (true) {
          const res = await rpc.call<{ chunk?: string; next_offset?: number; corpus_revision?: string }>(
            "session.get_item",
            { session_id: sessionId, item_id: itemId, offset, max_bytes: GET_ITEM_CHUNK_BYTES },
          );
          if (!isCurrent()) return;
          if (revision !== undefined && res?.corpus_revision !== revision) {
            restarted = true;
            break;
          }
          revision = res?.corpus_revision;
          encoded += res?.chunk ?? "";
          if (typeof res?.next_offset !== "number" || res.next_offset <= offset) break;
          offset = res.next_offset;
        }
        if (!restarted) item = JSON.parse(encoded) as SessionItem;
      }
    } catch {
      return;
    }
    if (!item || typeof item !== "object" || (item.item_id && item.item_id !== itemId)) return;
    foldLiveEvent({ ...ev, data: { ...data, item, item_omitted: false, truncated: false } });
  }

  function applyLiveEvent(ev: AgentEventEnvelope): void {
    applySideEffects(ev);
    const res = foldLiveEvent(ev);
    const sid = activeSession()?.session_id;
    if (
      sid &&
      ev.type === "item/completed" &&
      isBoundedCompletion(ev) &&
      serverMethods().includes("session.get_item")
    ) {
      void hydrateBoundedItem(sid, ev);
    }
    if (sid && (ev.type === "item/started" || ev.type === "item/completed")) {
      recordPreview(sid, res.next);
    }
    if (res.offsetMismatch && sid) {
      runtime.baselineInvalidated = true;
      triggerRecoverySubscribe(sid, runtime.sessionTransitionGen);
    } else if (!res.offsetMismatch && !runtime.hydratingBaseline) {
      runtime.recoveryRetryCount = 0;
    }
  }

  async function subscribeToSession(
    sessionId: string,
    epoch?: string,
    resetCursor = false,
    transGen = runtime.sessionTransitionGen,
  ): Promise<void> {
    const myGen = ++runtime.subscribeGeneration;
    runtime.hydratingSnapshot = false;
    const canResume =
      !resetCursor &&
      !runtime.baselineInvalidated &&
      epoch &&
      runtime.subscribedEpoch === epoch &&
      runtime.lastSeq !== null;
    if (resetCursor) {
      setSyncState("syncing");
    }
    const isCurrent = () =>
      myGen === runtime.subscribeGeneration &&
      transGen === runtime.sessionTransitionGen &&
      activeSession()?.session_id === sessionId;

    let res: { mode?: string; session_epoch?: string; seq?: number } | undefined;
    try {
      res = await rpc.call<{ mode?: string; session_epoch?: string; seq?: number }>(
        "events.subscribe",
        {
          session_id: sessionId,
          ...(canResume ? { session_epoch: epoch, last_seq: runtime.lastSeq } : { last_seq: 0 }),
          include: ["*"],
        },
      );
    } catch {
      if (isCurrent()) {
        runtime.hydratingBaseline = false;
        runtime.hydratingSnapshot = false;
        setSyncState("error");
      }
      return;
    }
    if (!isCurrent()) return;
    if (res?.mode === "replay") {
      // The server replays retained events from last_seq + 1 without a snapshot, so the
      // retained local timeline and cursor are the baseline. Without them, re-baseline.
      if (canResume && !runtime.baselineInvalidated && timeline().length > 0 && runtime.lastSeq !== null) {
        if (typeof res.session_epoch === "string" && res.session_epoch) {
          runtime.subscribedEpoch = res.session_epoch;
        }
        runtime.hydratingBaseline = false;
        runtime.bufferedEvents = [];
        setSyncState("live");
      } else {
        await subscribeToSession(sessionId, undefined, true, transGen);
      }
      return;
    }
    if (res?.mode === "live") {
      if (typeof res.session_epoch === "string" && res.session_epoch) {
        runtime.subscribedEpoch = res.session_epoch;
        setActiveSession((cur) =>
          cur && cur.session_id === sessionId ? { ...cur, session_epoch: res.session_epoch! } : cur,
        );
        if (res.session_epoch !== epoch) {
          if (panelsSupported()) {
            void actions.refreshSessionPanels(sessionId, res.session_epoch);
          }
          if (serverMethods().includes("services.list")) {
            void actions.refreshServiceCatalog({
              scope: "session",
              sessionId,
              sessionEpoch: res.session_epoch,
            });
          }
        }
      }
      const snapSeq = typeof res.seq === "number" ? (res.seq > 0 ? res.seq - 1 : 0) : runtime.lastSeq;
      if (resetCursor || timeline().length === 0 || runtime.baselineInvalidated) {
        runtime.hydratingBaseline = true;
        runtime.baselineCutSeq = snapSeq ?? 0;
        runtime.bufferedEvents = [];
        try {
          const newest = await readNewestWindow(sessionId, runtime.subscribedEpoch);
          if (newest) {
            const window = openWindow(newest, sessionId, runtime.subscribedEpoch);
            const entries = buildTimelineFromSessionItems(newest.items, { hasOlder: hasOlder(window) });
            commitHydratedTimeline(entries, snapSeq, sessionId, myGen, transGen, runtime.subscribedEpoch, window);
            return;
          }
          const items = await fetchAllCurrentBranchItems(
            sessionId,
            myGen,
            transGen,
            runtime.subscribedEpoch ?? undefined,
          );
          if (items === null) {
            if (isCurrent()) {
              runtime.hydratingBaseline = false;
              setSyncState("error");
            } else if (myGen === runtime.subscribeGeneration) {
              runtime.hydratingBaseline = false;
            }
            return;
          }
          if (!isCurrent()) {
            if (myGen === runtime.subscribeGeneration) runtime.hydratingBaseline = false;
            return;
          }
          const nextEntries = buildTimelineFromSessionItems(items);
          commitHydratedTimeline(
            nextEntries,
            snapSeq,
            sessionId,
            myGen,
            transGen,
            runtime.subscribedEpoch,
          );
        } catch {
          if (isCurrent()) {
            runtime.hydratingBaseline = false;
            setSyncState("error");
          }
          return;
        }
      } else {
        if (snapSeq !== null && runtime.lastSeq === null) {
          runtime.lastSeq = snapSeq;
        }
        setSyncState("live");
      }
    }
  }

  function registerTimelineHandlers(): void {
    rpc.onNotification<{ error: string }>("stream.failed", (params) => {
      actions.pushLocalizedToast("toast.eventStreamFailed", "error", {
        error: params?.error ?? t("toast.unknown"),
      });
      const s = activeSession();
      if (s) {
        triggerRecoverySubscribe(s.session_id, runtime.sessionTransitionGen);
      }
    });

    rpc.onNotification<{ count?: number; session_id?: string | null; session_epoch?: string | null }>(
      "dropped",
      (params) => {
        const s = activeSession();
        if (!s) return;
        if (params?.session_id && params.session_id !== s.session_id) return;
        if (
          params?.session_epoch &&
          runtime.subscribedEpoch &&
          params.session_epoch !== runtime.subscribedEpoch
        ) {
          return;
        }
        triggerRecoverySubscribe(s.session_id, runtime.sessionTransitionGen);
      },
    );

    rpc.onNotification<SnapshotNotification>("snapshot", (snap) => {
      void handleSnapshot(snap);
    });

    rpc.onNotification<AgentEventEnvelope>("event", (ev) => {
      if (ev.type === "locale/changed") {
        const loc = typeof ev.data?.locale === "string" ? ev.data.locale : undefined;
        if (loc) actions.applyLocaleSnapshot(loc);
        return;
      }
      const active = activeSession();
      if (!active) return;
      if (ev.session_id && ev.session_id !== active.session_id) return;
      if (ev.type === "session/navigated") {
        const navSid = resolveNavigatedSessionId(ev);
        if (navSid && navSid !== active.session_id) return;
      }
      if (ev.session_epoch && runtime.subscribedEpoch && ev.session_epoch !== runtime.subscribedEpoch) {
        return;
      }

      if (runtime.hydratingBaseline) {
        if (ev.seq >= runtime.baselineCutSeq + 1) {
          if (runtime.bufferedEvents.length >= MAX_BUFFERED_HYDRATION_EVENTS) {
            runtime.bufferedEvents = [];
            runtime.hydratingBaseline = false;
            runtime.hydratingSnapshot = false;
            runtime.subscribeGeneration += 1;
            triggerRecoverySubscribe(active.session_id, runtime.sessionTransitionGen);
            return;
          }
          runtime.bufferedEvents.push(ev);
        }
        return;
      }

      if (syncState() === "syncing" || syncState() === "error") {
        return;
      }

      if (runtime.lastSeq !== null && ev.seq <= runtime.lastSeq) return;
      runtime.lastSeq = ev.seq;
      applyLiveEvent(ev);
    });
  }

  return {
    handleSnapshot,
    triggerRecoverySubscribe,
    applyLiveEvent,
    loadOlderHistory,
    loadAllHistory,
    subscribeToSession,
    registerTimelineHandlers,
  };
}
