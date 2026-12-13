import type { WireNode } from "@mare-web/node-renderer";
import type {
  ApprovalDecision,
  ApprovalRequestParams,
  ApprovalRequestResult,
  KeymapSnapshot,
  MarkdownPresentationSnapshot,
  McpElicitationParams,
  RequestId,
  StatusSnapshot,
  UiCloseOverlayParams,
  UiCloseOverlayResult,
  UiComponentUpdateParams,
  UiConfirmParams,
  UiEditorConfigParams,
  UiEditorHintParams,
  UiEditorParams,
  UiEditorStateParams,
  UiInputParams,
  UiNotifyParams,
  UiOverlayParams,
  UiQuestionsParams,
  UiQuestionsResult,
  UiResponderChangedParams,
  UiSelectCloseParams,
  UiSelectParams,
  UiSelectResult,
  UiSelectUpdateParams,
  UiSetEditorParams,
  UiShellSnapshot,
  UiStatusParams,
  UiViewport,
  UiWidgetParams,
  UiWorkingSnapshot,
} from "../rpc/types";
import { resolveSessionDisplayTitle } from "./composerDrafts";
import {
  extractPlainNodeText,
  formatUiNotificationText,
  isIncomingPresentationFresher,
  nonEmptyStr,
  overlayMatchesTarget,
  safeStorageGet,
  safeStorageSet,
  statusIdOf,
  widgetIdOf,
} from "./storeHelpers";
import {
  DISMISSED_OVERLAYS_STORAGE_KEY,
  MAX_LOCAL_DISMISSED_OVERLAYS,
  MAX_PRESENTATION_CACHE,
  type CloseOverlayTarget,
  type PendingApproval,
  type PendingDialog,
  type StoreContext,
} from "./storeTypes";

export function createUiSurfacesSlice(ctx: StoreContext) {
  const { rpc, persistTabSession, signals, runtime, actions } = ctx;
  const {
    connectionState,
    activeSession,
    sessionPreviews,
    overlay,
    setOverlay,
    setWidgets,
    setStatusSegments,
    setWorkingLabel,
    setWorkingDetail,
    setEditorConfig,
    setEditorHint,
    setEditorState,
    setFlags,
    setPermission,
    setHostStatus,
    uiResponder,
    setUiResponder,
    viewport,
    setViewport,
    markdownPresenters,
    setMarkdownPresentations,
    pendingApprovals,
    setPendingApprovals,
    pendingDialogs,
    setPendingDialogs,
  } = signals;

  let lastServerEditorText = "";
  let pendingSetEditorOverride: { sessionId: string | null; expectedServerText: string } | null = null;

  function loadDismissedOverlaysMap(): Record<string, string[]> {
    if (!persistTabSession) return {};
    const raw = safeStorageGet("session", DISMISSED_OVERLAYS_STORAGE_KEY);
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, string[]>)
        : {};
    } catch {
      return {};
    }
  }

  function isLocallyDismissedOverlay(sessionId: string | null | undefined, openingId?: string | null): boolean {
    const sid = nonEmptyStr(sessionId);
    const oid = nonEmptyStr(openingId);
    if (!sid || !oid) return false;
    const mem = runtime.locallyDismissedOverlays.get(sid);
    if (mem?.includes(oid)) return true;
    const persisted = loadDismissedOverlaysMap()[sid];
    return Array.isArray(persisted) && persisted.includes(oid);
  }

  function markOverlayLocallyDismissed(sessionId: string | null | undefined, openingId?: string | null): void {
    const sid = nonEmptyStr(sessionId);
    const oid = nonEmptyStr(openingId);
    if (!sid || !oid) return;
    let list = runtime.locallyDismissedOverlays.get(sid);
    if (!list) {
      const persisted = loadDismissedOverlaysMap()[sid];
      list = Array.isArray(persisted)
        ? persisted.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
        : [];
      if (list.length > 0) {
        runtime.locallyDismissedOverlays.set(sid, list);
      }
    }
    if (!list.includes(oid)) {
      const next = [...list, oid].slice(-MAX_LOCAL_DISMISSED_OVERLAYS);
      runtime.locallyDismissedOverlays.set(sid, next);
      if (persistTabSession) {
        const persisted = loadDismissedOverlaysMap();
        persisted[sid] = next;
        safeStorageSet("session", DISMISSED_OVERLAYS_STORAGE_KEY, JSON.stringify(persisted));
      }
    }
  }

  function clearLocallyDismissedOverlays(sessionId: string): void {
    const sid = nonEmptyStr(sessionId);
    if (!sid) return;
    runtime.locallyDismissedOverlays.delete(sid);
    if (persistTabSession) {
      const persisted = loadDismissedOverlaysMap();
      if (Object.prototype.hasOwnProperty.call(persisted, sid)) {
        delete persisted[sid];
        safeStorageSet(
          "session",
          DISMISSED_OVERLAYS_STORAGE_KEY,
          Object.keys(persisted).length > 0 ? JSON.stringify(persisted) : null,
        );
      }
    }
  }

  function resolveCallbackOwnerSessionId(params: unknown): string | null {
    if (params && typeof params === "object") {
      const sid = nonEmptyStr((params as { session_id?: unknown }).session_id);
      if (sid) return sid;
    }
    return activeSession()?.session_id ?? null;
  }

  function hasPendingInteractiveForSession(sessionId: string): boolean {
    return (
      pendingApprovals().some((a) => (a.ownerSessionId ?? null) === sessionId) ||
      pendingDialogs().some((d) => (d.ownerSessionId ?? null) === sessionId)
    );
  }

  function clearUiSurfaces(keepPinnedStatus = false): void {
    setWidgets([]);
    setStatusSegments((prev) => (keepPinnedStatus ? prev.filter((s) => s.keep) : []));
    setOverlay(null);
    setWorkingLabel(null);
    setWorkingDetail(null);
    setEditorConfig(null);
    setEditorHint(null);
    setEditorState(null);
    lastServerEditorText = "";
    pendingSetEditorOverride = null;
    setFlags({});
    runtime.presentationClearGen += 1;
    runtime.presentationCache.clear();
    runtime.inflightPresentations.clear();
    setMarkdownPresentations({});
  }

  function cancelPendingDialog(d: PendingDialog): void {
    switch (d.kind) {
      case "confirm":
        d.resolve({ confirmed: null });
        break;
      case "input":
      case "editor":
        d.resolve({ text: null });
        break;
      case "select":
        d.resolve({ index: null, reason: "cancelled" });
        break;
      case "questions":
        d.resolve({ answers: {}, dismissed: true, reason: "cancelled" });
        break;
      case "elicitation":
        d.resolve({ action: "cancel" });
        break;
    }
  }

  function clearPendingInteractiveCallbacks(
    sendCancelReply: boolean,
    onlySessionId?: string | null,
  ): void {
    const scopeSid = nonEmptyStr(onlySessionId);
    const matchesScope = (ownerSid?: string | null) =>
      scopeSid === null || (ownerSid ?? null) === scopeSid;

    if (sendCancelReply) {
      const settledIds = new Set<string>();
      const remainingApprovals: PendingApproval[] = [];
      for (const approval of pendingApprovals()) {
        if (matchesScope(approval.ownerSessionId)) {
          settledIds.add(String(approval.rpcId));
          approval.resolve({ decision: "deny", reason: "cancelled" });
        } else {
          remainingApprovals.push(approval);
        }
      }
      const remainingDialogs: PendingDialog[] = [];
      for (const dlg of pendingDialogs()) {
        if (matchesScope(dlg.ownerSessionId)) {
          settledIds.add(String(dlg.rpcId));
          cancelPendingDialog(dlg);
        } else {
          remainingDialogs.push(dlg);
        }
      }
      setPendingApprovals(remainingApprovals);
      setPendingDialogs(remainingDialogs);
      rpc.abortInflightCallbacks(
        scopeSid !== null ? { excludeIds: settledIds, sessionId: scopeSid } : settledIds,
      );
      return;
    }

    if (scopeSid !== null) {
      rpc.abortInflightCallbacks({ sessionId: scopeSid });
      setPendingApprovals((prev) => prev.filter((a) => !matchesScope(a.ownerSessionId)));
      setPendingDialogs((prev) => prev.filter((d) => !matchesScope(d.ownerSessionId)));
      return;
    }
    rpc.abortInflightCallbacks();
    setPendingApprovals([]);
    setPendingDialogs([]);
  }

  function registerDialogCallback<P, R>(
    method: string,
    makeDialog: (
      rpcId: RequestId,
      params: P,
      resolve: (res: R) => void,
    ) => PendingDialog,
    cancelValue: R,
  ): void {
    rpc.onCallback<P, R>(method, (params, { id, signal }) => {
      const ownerSessionId = resolveCallbackOwnerSessionId(params);
      runtime.overlayActivitySeq += 1;
      return new Promise<R>((resolve) => {
        const done = (res: R) => {
          setPendingDialogs((prev) => prev.filter((d) => d.rpcId !== id));
          resolve(res);
        };
        signal.addEventListener("abort", () => done(cancelValue));
        setPendingDialogs((prev) => [
          ...prev,
          { ...makeDialog(id, params, done), ownerSessionId },
        ]);
      });
    });
  }

  function applyHostStatusSnapshot(status: StatusSnapshot | undefined): void {
    if (!status || typeof status !== "object") return;
    setHostStatus((prev) => {
      if (
        prev &&
        typeof status.seq === "number" &&
        typeof prev.seq === "number" &&
        status.seq < prev.seq
      ) {
        return prev;
      }
      return status;
    });
  }

  function isActiveSessionTarget(sid?: string | null): boolean {
    const cur = activeSession()?.session_id;
    return !sid || !cur || sid === cur;
  }

  function upsertWidget(w: UiWidgetParams): void {
    if (!w || !isActiveSessionTarget(w.session_id)) return;
    const id = widgetIdOf(w);
    if (!id) return;
    const normalized: UiWidgetParams = { ...w, widget_id: id };
    setWidgets((prev) => {
      const rest = prev.filter((item) => widgetIdOf(item) !== id);
      if (normalized.node === null || normalized.node === undefined) return rest;
      return [...rest, normalized].sort(
        (a, b) => (a.order ?? 0) - (b.order ?? 0) || widgetIdOf(a).localeCompare(widgetIdOf(b)),
      );
    });
  }

  function upsertStatusSegment(s: UiStatusParams): void {
    if (!s || !isActiveSessionTarget(s.session_id)) return;
    const id = statusIdOf(s);
    if (!id) return;
    if (id === "left" && s.node) {
      const text = extractPlainNodeText(s.node);
      if (text.includes("READ")) {
        setPermission((p) => ({ ...p, preset: "read-only", label: "READ", partial: text.includes("PARTIAL") }));
      } else if (text.includes("AUTO")) {
        setPermission((p) => ({ ...p, preset: "auto", label: "AUTO", partial: text.includes("PARTIAL") }));
      } else if (text.includes("FULL")) {
        setPermission((p) => ({ ...p, preset: "full-access", label: "FULL", partial: text.includes("PARTIAL") }));
      }
    }
    const normalized: UiStatusParams = { ...s, status_id: id };
    setStatusSegments((prev) => {
      const rest = prev.filter((item) => statusIdOf(item) !== id);
      if (normalized.node === null || normalized.node === undefined) return rest;
      return [...rest, normalized].sort(
        (a, b) => (a.order ?? 0) - (b.order ?? 0) || statusIdOf(a).localeCompare(statusIdOf(b)),
      );
    });
  }

  function applyOverlayState(o: UiOverlayParams): void {
    if (!o || !isActiveSessionTarget(o.session_id)) return;
    const activeSid = activeSession()?.session_id ?? null;
    const sid = nonEmptyStr(o.session_id) ?? activeSid;
    if (!o.open || o.node === null || o.node === undefined) {
      const cur = overlay();
      if (cur && overlayMatchesTarget(cur, o, activeSid)) {
        setOverlay(null);
      }
      return;
    }
    if (isLocallyDismissedOverlay(sid, o.opening_id)) {
      return;
    }
    runtime.overlayActivitySeq += 1;
    setOverlay(
      sid && !nonEmptyStr(o.session_id)
        ? { ...o, session_id: sid }
        : o,
    );
  }

  function applyShellSnapshot(snap: UiShellSnapshot | null | undefined): void {
    if (!snap) return;
    setWidgets([]);
    setStatusSegments((prev) => prev.filter((s) => s.keep));
    setOverlay(null);
    setWorkingLabel(snap.working?.label ?? null);
    setWorkingDetail(snap.working?.detail ?? null);
    setEditorConfig(snap.editor_config ?? null);
    setEditorHint(snap.editor_hint ? snap.editor_hint : null);
    lastServerEditorText = snap.editor_state?.text ?? "";
    pendingSetEditorOverride = null;
    setEditorState(snap.editor_state ?? null);
    setFlags(snap.flags ? { ...snap.flags } : {});
    for (const w of snap.widgets ?? []) upsertWidget(w);
    for (const s of snap.statuses ?? []) upsertStatusSegment(s);
    const sid = activeSession()?.session_id ?? null;
    const activeOverlay = (snap.overlays ?? []).find(
      (o) =>
        o.open &&
        o.node != null &&
        !isLocallyDismissedOverlay(nonEmptyStr(o.session_id) ?? sid, o.opening_id),
    );
    if (activeOverlay) applyOverlayState(activeOverlay);
  }

  function handleResponderChanged(params: UiResponderChangedParams): void {
    if (!params || typeof params.responder !== "boolean") return;
    const curSid = nonEmptyStr(activeSession()?.session_id);
    if (!curSid) return;
    const targetSid = nonEmptyStr(params.session_id);
    if (targetSid && targetSid !== curSid) return;
    setUiResponder(params.responder);
  }

  function syncMarkdownPresentationsSignal(): void {
    const next: Record<string, MarkdownPresentationSnapshot> = {};
    for (const [docId, entry] of runtime.presentationCache) {
      next[docId] = entry.snap;
    }
    setMarkdownPresentations(next);
  }

  function setBoundedPresentation(
    snap: MarkdownPresentationSnapshot,
    cacheKey: string | null = null,
  ): void {
    const existing = runtime.presentationCache.get(snap.document_id);
    if (existing && !isIncomingPresentationFresher(existing.snap, snap)) {
      if (cacheKey && existing.key === null && existing.snap.source === snap.source) {
        runtime.presentationCache.delete(snap.document_id);
        runtime.presentationCache.set(snap.document_id, { key: cacheKey, snap: existing.snap });
      }
      return;
    }
    const nextKey =
      cacheKey ??
      (existing && existing.snap.source === snap.source ? existing.key : null);
    runtime.presentationCache.delete(snap.document_id);
    runtime.presentationCache.set(snap.document_id, { key: nextKey, snap });
    while (runtime.presentationCache.size > MAX_PRESENTATION_CACHE) {
      const oldestDocId = runtime.presentationCache.keys().next().value;
      if (oldestDocId === undefined) break;
      runtime.presentationCache.delete(oldestDocId);
    }
    syncMarkdownPresentationsSignal();
  }

  function handleMarkdownChangedNotification(snap: MarkdownPresentationSnapshot): void {
    if (!snap || !snap.document_id || !isActiveSessionTarget(snap.session_id)) return;
    setBoundedPresentation(snap, null);
  }

  function handleComponentUpdate(params: UiComponentUpdateParams): void {
    if (!params || !isActiveSessionTarget(params.session_id)) return;
    const payload = params.payload as Record<string, unknown> | undefined;
    if (params.component.startsWith("widget:") && payload && ("id" in payload || "widget_id" in payload)) {
      upsertWidget(payload as unknown as UiWidgetParams);
      return;
    }
    if (params.component === "status" && payload && ("id" in payload || "status_id" in payload)) {
      upsertStatusSegment(payload as unknown as UiStatusParams);
      return;
    }
    if (params.component === "overlay" && payload && "open" in payload) {
      applyOverlayState(payload as unknown as UiOverlayParams);
      return;
    }
    if (params.component === "working") {
      const w = (payload ?? null) as UiWorkingSnapshot | null;
      setWorkingLabel(w?.label ?? null);
      setWorkingDetail(w?.detail ?? null);
      return;
    }
    if (params.component === "editor" && payload && "text" in payload) {
      applyEditorStateNotification(payload as unknown as UiEditorStateParams);
      return;
    }
    if (params.component.startsWith("widget:") || params.component === "status") {
      void invalidateUi(params.component);
    }
  }

  function handleSelectUpdate(params: UiSelectUpdateParams): void {
    if (!params?.select_id) return;
    setPendingDialogs((prev) =>
      prev.map((d) =>
        d.kind === "select" && d.params.select_id === params.select_id
          ? {
              ...d,
              params: {
                ...d.params,
                items: Array.isArray(params.items) ? params.items : [],
                tabs: Array.isArray(params.tabs) ? params.tabs : [],
              },
            }
          : d,
      ),
    );
  }

  function handleSelectClose(params: UiSelectCloseParams): void {
    if (!params?.select_id) return;
    const matching = pendingDialogs().filter(
      (d): d is Extract<PendingDialog, { kind: "select" }> =>
        d.kind === "select" && d.params.select_id === params.select_id,
    );
    for (const d of matching) {
      d.resolve({ index: null });
    }
  }

  function answerApproval(
    rpcId: RequestId,
    decision: ApprovalDecision,
    amendment?: unknown,
    reason?: string,
  ): void {
    const target = pendingApprovals().find((a) => a.rpcId === rpcId);
    if (!target) return;
    const trimmedReason = reason?.trim();
    target.resolve({
      decision,
      ...(decision === "allow_amend" && amendment !== undefined ? { amendment } : {}),
      ...((decision === "deny" || decision === "abort") && trimmedReason
        ? { reason: trimmedReason }
        : {}),
    });
  }

  async function invalidateUi(component?: string): Promise<void> {
    const sid = activeSession()?.session_id;
    if (!sid) return;
    try {
      await rpc.call("ui.invalidate", {
        session_id: sid,
        ...(component ? { component } : {}),
      });
    } catch {
      // Non-fatal
    }
  }

  async function fetchSelectPreview(
    selectId: string,
    index: number,
    tab?: number,
    sessionId?: string | null,
  ): Promise<WireNode | undefined> {
    const sid = sessionId ?? activeSession()?.session_id;
    if (!sid) return undefined;
    try {
      const res = await rpc.call<{ preview?: WireNode }>("ui.get_select_preview", {
        session_id: sid,
        select_id: selectId,
        index,
        ...(tab !== undefined ? { tab } : {}),
      });
      return res?.preview;
    } catch {
      return undefined;
    }
  }

  async function setViewportAndInvalidate(next: UiViewport): Promise<void> {
    const prev = viewport();
    const changed =
      prev.width !== next.width ||
      prev.height !== next.height ||
      prev.supports_images !== next.supports_images ||
      prev.supports_artifact_images !== next.supports_artifact_images;
    setViewport(next);
    if (!changed) return;
    const sid = activeSession()?.session_id;
    if (!sid || connectionState() !== "connected") return;
    try {
      await rpc.call("ui.invalidate", { session_id: sid, viewport: next });
    } catch {
      // Non-fatal
    }
  }

  function closeOverlay(target?: CloseOverlayTarget): void {
    const cur = overlay();
    const activeSid = nonEmptyStr(activeSession()?.session_id);
    if (target) {
      if (cur && !overlayMatchesTarget(cur, target, activeSid)) {
        return;
      }
      const targetSid = nonEmptyStr(target.session_id);
      if (!cur && targetSid && activeSid && targetSid !== activeSid) {
        return;
      }
    }
    const sid = nonEmptyStr(target?.session_id) ?? nonEmptyStr(cur?.session_id) ?? activeSid;
    const title = nonEmptyStr(target?.title) ?? nonEmptyStr(cur?.title);
    const openingId = nonEmptyStr(target?.opening_id) ?? nonEmptyStr(cur?.opening_id);
    markOverlayLocallyDismissed(sid, openingId);
    setOverlay(null);
    if (uiResponder() && sid && actions.hasMethod("ui.close_overlay")) {
      const params: UiCloseOverlayParams = {
        session_id: sid,
        ...(title ? { title } : {}),
        ...(openingId ? { opening_id: openingId } : {}),
      };
      void rpc.call<UiCloseOverlayResult>("ui.close_overlay", params).catch(() => {});
    }
  }

  async function getKeymap(context?: string): Promise<KeymapSnapshot | null> {
    const sid = activeSession()?.session_id;
    if (!sid) return null;
    try {
      return await rpc.call<KeymapSnapshot>("ui.get_keymap", {
        session_id: sid,
        ...(context ? { context } : {}),
      });
    } catch {
      return null;
    }
  }

  async function callKeymap(opts: {
    context?: string;
    key?: string;
    action?: string;
  }): Promise<boolean> {
    if (connectionState() !== "connected") return false;
    const sid = activeSession()?.session_id;
    if (!sid || !uiResponder()) return false;
    try {
      const res = await rpc.call<{ handled?: boolean }>("ui.call_keymap", {
        session_id: sid,
        ...(opts.context ? { context: opts.context } : {}),
        ...(opts.key ? { key: opts.key } : {}),
        ...(opts.action ? { action: opts.action } : {}),
      });
      return Boolean(res?.handled);
    } catch {
      return false;
    }
  }

  function hasPresentableFence(source: string): boolean {
    const langs = new Set(markdownPresenters().map((p) => p.language.toLowerCase()));
    if (langs.size === 0) return false;
    const re = /(?:^|\n)[ \t]*```([a-zA-Z0-9_-]+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(source)) !== null) {
      if (langs.has((m[1] ?? "").toLowerCase())) return true;
    }
    return false;
  }

  function requestMarkdownPresentation(documentId: string, source: string): Promise<void> {
    const sid = activeSession()?.session_id;
    if (!sid || !source || !hasPresentableFence(source)) return Promise.resolve();
    const vp = viewport();
    const cacheKey = `${sid}\0${documentId}\0${vp.width ?? 0}x${vp.height ?? 0}\0${Boolean(vp.supports_artifact_images)}\0${source}`;
    const cached = runtime.presentationCache.get(documentId);
    if (cached && cached.key === cacheKey) {
      runtime.presentationCache.delete(documentId);
      runtime.presentationCache.set(documentId, cached);
      syncMarkdownPresentationsSignal();
      return Promise.resolve();
    }
    const existingInflight = runtime.inflightPresentations.get(cacheKey);
    if (existingInflight) {
      return existingInflight.promise;
    }
    const myClearGen = runtime.presentationClearGen;
    const token = {};
    let settled = false;
    const promise = (async () => {
      try {
        const snap = await rpc.call<MarkdownPresentationSnapshot>("ui.render_markdown", {
          session_id: sid,
          document_id: documentId,
          source,
          viewport: vp,
        });
        if (
          myClearGen === runtime.presentationClearGen &&
          snap &&
          snap.document_id &&
          activeSession()?.session_id === sid
        ) {
          setBoundedPresentation(snap, cacheKey);
        }
      } catch {
        // Fall back silently to client Markdown rendering; do not cache failures.
      } finally {
        settled = true;
        if (runtime.inflightPresentations.get(cacheKey)?.token === token) {
          runtime.inflightPresentations.delete(cacheKey);
        }
      }
    })();
    if (!settled) {
      runtime.inflightPresentations.set(cacheKey, { promise, token });
    }
    return promise;
  }

  function computeExpectedServerEditorText(
    serverText: string,
    params: UiSetEditorParams,
  ): string {
    const incoming = params.text ?? "";
    if (params.keep_draft && serverText.length > 0) {
      return serverText;
    }
    if (params.prepend && serverText.length > 0) {
      return incoming ? `${incoming}\n\n${serverText}` : serverText;
    }
    return incoming;
  }

  function applyEditorStateNotification(params: UiEditorStateParams): void {
    const targetSid = nonEmptyStr(params.session_id) ?? activeSession()?.session_id ?? null;
    const pending = pendingSetEditorOverride;
    pendingSetEditorOverride = null;
    const incomingText = params.text ?? "";
    lastServerEditorText = incomingText;
    if (
      pending &&
      (!pending.sessionId || !targetSid || pending.sessionId === targetSid) &&
      incomingText === pending.expectedServerText
    ) {
      setEditorState((prev) => {
        const preservedText = prev?.text ?? "";
        return {
          ...params,
          text: preservedText,
          cursor: Array.from(preservedText).length,
        };
      });
      return;
    }
    setEditorState(params);
  }

  function registerUiHandlers(): void {
    rpc.onCallback<ApprovalRequestParams, ApprovalRequestResult>(
      "approval.request",
      (params, { id, signal }) => {
        const ownerSessionId = resolveCallbackOwnerSessionId(params);
        return new Promise<ApprovalRequestResult>((resolve) => {
          const entry: PendingApproval = {
            rpcId: id,
            params,
            ownerSessionId,
            resolve: (res) => {
              setPendingApprovals((prev) => prev.filter((a) => a.rpcId !== id));
              resolve(res);
            },
          };
          signal.addEventListener("abort", () => {
            setPendingApprovals((prev) => prev.filter((a) => a.rpcId !== id));
            resolve({ decision: "deny", reason: "cancelled" });
          });
          setPendingApprovals((prev) => [...prev, entry]);
        });
      },
    );

    registerDialogCallback<UiConfirmParams, { confirmed: boolean | null }>(
      "ui.confirm",
      (rpcId, params, resolve) => ({ kind: "confirm", rpcId, params, resolve }),
      { confirmed: null },
    );
    registerDialogCallback<UiInputParams, { text: string | null }>(
      "ui.input",
      (rpcId, params, resolve) => ({ kind: "input", rpcId, params, resolve }),
      { text: null },
    );
    registerDialogCallback<UiEditorParams, { text: string | null }>(
      "ui.editor",
      (rpcId, params, resolve) => ({ kind: "editor", rpcId, params, resolve }),
      { text: null },
    );
    registerDialogCallback<UiSelectParams, UiSelectResult>(
      "ui.select",
      (rpcId, params, resolve) => ({ kind: "select", rpcId, params, resolve }),
      { index: null, reason: "cancelled" },
    );
    registerDialogCallback<UiQuestionsParams, UiQuestionsResult>(
      "ui.questions",
      (rpcId, params, resolve) => ({ kind: "questions", rpcId, params, resolve }),
      { answers: {}, dismissed: true, reason: "cancelled" },
    );
    registerDialogCallback<
      McpElicitationParams,
      { action: "accept" | "decline" | "cancel"; content?: Record<string, unknown> }
    >(
      "mcp.elicitation",
      (rpcId, params, resolve) => ({ kind: "elicitation", rpcId, params, resolve }),
      { action: "cancel" },
    );

    rpc.onNotification<UiNotifyParams>("ui.notify", (params) => {
      if (!params?.text) return;
      const lvl =
        params.level === "success" || params.level === "warning" || params.level === "error"
          ? params.level
          : "info";
      const fallbackLabel =
        runtime.pendingArchiveLabel ??
        (activeSession() ? resolveSessionDisplayTitle(activeSession()!, sessionPreviews()) : null);
      actions.pushNoticeToast(formatUiNotificationText(params.text, fallbackLabel), lvl, {
        notifyId: (params as { id?: string | null }).id,
      });
    });

    rpc.onNotification<StatusSnapshot>("status/changed", (status) => {
      applyHostStatusSnapshot(status);
    });
    rpc.onNotification<UiWidgetParams>("ui.widget", upsertWidget);
    rpc.onNotification<UiStatusParams>("ui.status", upsertStatusSegment);
    rpc.onNotification<UiOverlayParams>("ui.overlay", applyOverlayState);
    rpc.onNotification<UiResponderChangedParams>("ui.responder_changed", handleResponderChanged);
    rpc.onNotification<UiResponderChangedParams>("ui/responder-changed", handleResponderChanged);
    rpc.onNotification<UiEditorStateParams>("ui.editor_state", (params) => {
      if (!params || !isActiveSessionTarget(params.session_id)) return;
      applyEditorStateNotification(params);
    });
    rpc.onNotification<UiSetEditorParams>("ui.set_editor", (params) => {
      if (!params || !isActiveSessionTarget(params.session_id)) return;
      const expectedServerText = computeExpectedServerEditorText(lastServerEditorText, params);
      const targetSid = nonEmptyStr(params.session_id) ?? activeSession()?.session_id ?? null;
      let resolvedLocalText = "";
      setEditorState((prev) => {
        const curText = prev?.text ?? "";
        if (params.keep_draft && curText.length > 0) {
          resolvedLocalText = curText;
          return prev;
        }
        let nextText = params.text ?? "";
        if (params.prepend && curText.length > 0) {
          if (!nextText) {
            resolvedLocalText = curText;
            return prev;
          }
          nextText = `${nextText}\n\n${curText}`;
        }
        resolvedLocalText = nextText;
        return {
          session_id: params.session_id ?? prev?.session_id ?? activeSession()?.session_id,
          text: nextText,
          cursor: Array.from(nextText).length,
          shell_mode: prev?.shell_mode ?? false,
          image_markers: prev?.image_markers ?? [],
          attachments: prev?.attachments ?? [],
          external_editor_running: prev?.external_editor_running ?? false,
          revision: (prev?.revision ?? 0) + 1,
        };
      });
      if ((params.keep_draft || params.prepend) && resolvedLocalText !== expectedServerText) {
        pendingSetEditorOverride = { sessionId: targetSid, expectedServerText };
      } else {
        pendingSetEditorOverride = null;
      }
    });
    rpc.onNotification<UiEditorHintParams>("ui.editor_hint", (params) => {
      if (!params || !isActiveSessionTarget(params.session_id)) return;
      setEditorHint(params.text ? params.text : null);
    });
    rpc.onNotification<UiEditorConfigParams>("ui.editor_config", (params) => {
      if (!params || !isActiveSessionTarget(params.session_id)) return;
      setEditorConfig(params);
    });
    rpc.onNotification<MarkdownPresentationSnapshot>(
      "ui.markdown_changed",
      handleMarkdownChangedNotification,
    );
    rpc.onNotification<MarkdownPresentationSnapshot>(
      "ui/markdown-changed",
      handleMarkdownChangedNotification,
    );
    rpc.onNotification<UiComponentUpdateParams>("ui.component.update", handleComponentUpdate);
    rpc.onNotification<UiComponentUpdateParams>("ui/component-updated", handleComponentUpdate);
    rpc.onNotification<UiSelectUpdateParams>("ui.select.update", handleSelectUpdate);
    rpc.onNotification<UiSelectUpdateParams>("ui/select-updated", handleSelectUpdate);
    rpc.onNotification<UiSelectCloseParams>("ui.select.close", handleSelectClose);
    rpc.onNotification<UiSelectCloseParams>("ui/select-closed", handleSelectClose);
  }

  return {
    clearLocallyDismissedOverlays,
    hasPendingInteractiveForSession,
    clearUiSurfaces,
    clearPendingInteractiveCallbacks,
    applyHostStatusSnapshot,
    applyShellSnapshot,
    answerApproval,
    invalidateUi,
    fetchSelectPreview,
    setViewportAndInvalidate,
    closeOverlay,
    getKeymap,
    callKeymap,
    requestMarkdownPresentation,
    registerUiHandlers,
  };
}
