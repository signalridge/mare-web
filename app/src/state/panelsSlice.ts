import { PanelSdkError, isPlainObject, type PanelCallContext } from "@mare-web/panel-sdk";
import {
  resolveMountGeneration,
  resolvePanelAllowedMethods,
  sortPanelsDeterministic,
} from "../lib/panel-helpers";
import { RpcCallError } from "../rpc/client";
import type {
  LiveSession,
  OpenPanelResult,
  PanelScope,
  PanelSnapshot,
  PanelView,
  ServiceCatalogEntry,
  ServicesListResult,
  WebAssetInfo,
  WebCatalogChangedEvent,
} from "../rpc/types";
import { isMethodNotFoundError } from "./storeHelpers";
import { HOST_CATALOG_KEY, type ServiceDescriptorMeta, type StoreContext } from "./storeTypes";

export function buildSessionCatalogKey(
  sessionId?: string | null,
  sessionEpoch?: string | null,
): string {
  if (!sessionId) return HOST_CATALOG_KEY;
  return `session:${sessionId}\u0000${sessionEpoch ?? ""}`;
}

export function createPanelsSlice(ctx: StoreContext) {
  const { rpc, signals, runtime } = ctx;
  const {
    connectionGeneration,
    activeSession,
    serverMethods,
    panelsSupported,
    setPanelsSupported,
    panelsError,
    setPanelsError,
    hostPanels,
    setHostPanels,
    sessionPanels,
    setSessionPanels,
    setWebAssets,
    activeMainPanel,
    setActiveMainPanel,
    activeInspectorPanel,
    setActiveInspectorPanel,
    panels,
  } = signals;

  function reconcileSelectedPanelsAfterRefresh(): void {
    const cur = panels();
    const mainKey = activeMainPanel();
    if (mainKey && !cur.some((p) => p.plugin === mainKey.plugin && p.panel_id === mainKey.panel_id)) {
      setActiveMainPanel(null);
    }
    const inspKey = activeInspectorPanel();
    if (inspKey && !cur.some((p) => p.plugin === inspKey.plugin && p.panel_id === inspKey.panel_id)) {
      setActiveInspectorPanel(null);
    }
  }

  async function refreshWebAssets(): Promise<void> {
    const myGen = ++runtime.assetsFetchGen;
    const myConnGen = connectionGeneration();
    try {
      const res = await rpc.call<{ data?: WebAssetInfo[] }>("webserver.list_assets", {});
      if (myGen !== runtime.assetsFetchGen || myConnGen !== connectionGeneration()) return;
      setWebAssets(Array.isArray(res?.data) ? res.data : []);
    } catch {
      // Non-fatal on hosts without webserver.list_assets
    }
  }

  async function refreshHostPanels(): Promise<void> {
    const myGen = ++runtime.panelsFetchGenHost;
    const myConnGen = connectionGeneration();
    try {
      const res = await rpc.call<PanelSnapshot>("webserver.list_panels", {});
      if (myGen !== runtime.panelsFetchGenHost || myConnGen !== connectionGeneration()) return;
      const list = Array.isArray(res?.data) ? res.data : [];
      setPanelsSupported(true);
      setPanelsError(null);
      setHostPanels(sortPanelsDeterministic(list.filter((p) => p.scope === "host")));
      reconcileSelectedPanelsAfterRefresh();
    } catch (err) {
      if (myGen !== runtime.panelsFetchGenHost || myConnGen !== connectionGeneration()) return;
      if (isMethodNotFoundError(err)) {
        setPanelsSupported(false);
        setPanelsError(null);
        setHostPanels([]);
      } else {
        setPanelsError(err instanceof Error ? err.message : String(err));
      }
    }
  }

  async function refreshSessionPanels(
    sessionId = activeSession()?.session_id,
    sessionEpoch = activeSession()?.session_epoch,
  ): Promise<void> {
    const myGen = ++runtime.panelsFetchGenSession;
    const myConnGen = connectionGeneration();
    if (!sessionId || !sessionEpoch) {
      setSessionPanels([]);
      return;
    }
    if (runtime.switchingSession) {
      return;
    }
    try {
      const res = await rpc.call<PanelSnapshot>("webserver.list_panels", {
        session_id: sessionId,
      });
      const cur = activeSession();
      if (
        myGen !== runtime.panelsFetchGenSession ||
        myConnGen !== connectionGeneration() ||
        runtime.switchingSession ||
        cur?.session_id !== sessionId ||
        cur?.session_epoch !== sessionEpoch
      ) {
        return;
      }
      const list = Array.isArray(res?.data) ? res.data : [];
      setPanelsSupported(true);
      setPanelsError(null);
      setHostPanels(sortPanelsDeterministic(list.filter((p) => p.scope === "host")));
      setSessionPanels(sortPanelsDeterministic(list.filter((p) => p.scope === "session")));
      reconcileSelectedPanelsAfterRefresh();
    } catch (err) {
      if (myGen !== runtime.panelsFetchGenSession || myConnGen !== connectionGeneration()) return;
      if (isMethodNotFoundError(err)) {
        setPanelsSupported(false);
        setPanelsError(null);
        setSessionPanels([]);
      } else if (!(err instanceof RpcCallError && err.rpcCode === "unknown_session" && activeSession()?.session_id !== sessionId)) {
        setPanelsError(err instanceof Error ? err.message : String(err));
      }
    }
  }

  function resolveCatalogTarget(opts?: {
    scope?: PanelScope;
    sessionId?: string | null;
    sessionEpoch?: string | null;
  }): { key: string; scope: PanelScope; sessionId?: string; sessionEpoch?: string } {
    if (opts?.scope === "host") {
      return { key: HOST_CATALOG_KEY, scope: "host" };
    }
    const sid = opts?.sessionId !== undefined ? opts.sessionId : activeSession()?.session_id;
    const epoch =
      opts?.sessionId !== undefined ? opts.sessionEpoch : activeSession()?.session_epoch;
    if (!sid) {
      return { key: HOST_CATALOG_KEY, scope: "host" };
    }
    return {
      key: buildSessionCatalogKey(sid, epoch),
      scope: "session",
      sessionId: sid,
      sessionEpoch: epoch ?? undefined,
    };
  }

  async function refreshServiceCatalog(opts?: {
    scope?: PanelScope;
    sessionId?: string | null;
    sessionEpoch?: string | null;
  }): Promise<void> {
    const target = resolveCatalogTarget(opts);
    const existing = runtime.inflightServicesByTarget.get(target.key);
    if (existing) {
      existing.queued = true;
      return existing.promise;
    }
    const myConnGen = connectionGeneration();
    const myToken = {};
    const entry = {
      promise: Promise.resolve(),
      token: myToken,
      queued: false,
    };
    runtime.inflightServicesByTarget.set(target.key, entry);

    const pending = (async () => {
      try {
        do {
          entry.queued = false;
          const myGen = ++runtime.servicesFetchGen;
          try {
            let res: ServicesListResult;
            if (target.scope === "session" && target.sessionId) {
              try {
                res = await rpc.call<ServicesListResult>("services.list", {
                  session_id: target.sessionId,
                });
              } catch (err) {
                if (
                  err instanceof RpcCallError &&
                  (err.code === -32602 ||
                    err.rpcCode === "invalid_arguments" ||
                    err.rpcCode === "invalid_params")
                ) {
                  res = await rpc.call<ServicesListResult>("services.list", {});
                } else {
                  throw err;
                }
              }
            } else {
              res = await rpc.call<ServicesListResult>("services.list", {});
            }
            const curEntry = runtime.inflightServicesByTarget.get(target.key);
            if (
              myGen !== runtime.servicesFetchGen ||
              myConnGen !== connectionGeneration() ||
              !curEntry ||
              curEntry.token !== myToken
            ) {
              return;
            }
            if (target.scope === "session" && target.sessionId) {
              const cur = activeSession();
              if (cur && cur.session_id !== target.sessionId) {
                return;
              }
              if (
                target.sessionEpoch &&
                cur?.session_id === target.sessionId &&
                cur.session_epoch &&
                cur.session_epoch !== target.sessionEpoch
              ) {
                return;
              }
            }
            if (curEntry.queued) {
              // Another reload/refresh arrived while this RPC was in flight; re-fetch before committing.
              continue;
            }
            const nextCatalog = new Map<string, ServiceDescriptorMeta>();
            const list: ServiceCatalogEntry[] = Array.isArray(res?.data) ? res.data : [];
            for (const svc of list) {
              if (!svc || typeof svc.name !== "string" || !isPlainObject(svc.methods)) continue;
              for (const [mName, mDesc] of Object.entries(svc.methods)) {
                if (!mDesc || typeof mDesc !== "object") continue;
                const fullMethod = `${svc.name}.${mName}`;
                const scope = typeof mDesc.scope === "string" ? mDesc.scope : "host";
                const paramsSchema = isPlainObject(mDesc.parameters) ? mDesc.parameters : undefined;
                const props = isPlainObject(paramsSchema?.properties)
                  ? paramsSchema.properties
                  : undefined;
                const hasSessionProp = Boolean(props && "session_id" in props);
                const hasEpochProp = Boolean(props && "expected_epoch" in props);
                const acceptsSessionId = scope === "session" || hasSessionProp;
                const acceptsExpectedEpoch =
                  scope === "session"
                    ? !props || !hasSessionProp || hasEpochProp
                    : hasSessionProp && hasEpochProp;
                nextCatalog.set(fullMethod, {
                  scope,
                  acceptsSessionId,
                  acceptsExpectedEpoch,
                });
              }
            }
            if (target.scope === "session" && target.sessionId) {
              const prefix = `session:${target.sessionId}\u0000`;
              for (const k of runtime.serviceCatalogs.keys()) {
                if (k.startsWith(prefix) && k !== target.key) {
                  runtime.serviceCatalogs.delete(k);
                }
              }
            }
            runtime.serviceCatalogs.set(target.key, nextCatalog);
          } catch {
            // Callers fail closed via resolveSessionMethodRouting when metadata is absent.
          }
        } while (
          entry.queued &&
          runtime.inflightServicesByTarget.get(target.key)?.token === myToken &&
          myConnGen === connectionGeneration()
        );
      } finally {
        if (runtime.inflightServicesByTarget.get(target.key)?.token === myToken) {
          runtime.inflightServicesByTarget.delete(target.key);
        }
      }
    })();
    if (runtime.inflightServicesByTarget.get(target.key)?.token === myToken) {
      entry.promise = pending;
    }
    return pending;
  }

  function resolveSessionMethodRouting(
    method: string,
    catalogKey?: string,
  ): "session_and_epoch" | "session_id_only" | "strip_session" {
    const targetCatalog = catalogKey ? runtime.serviceCatalogs.get(catalogKey) : undefined;
    const meta = targetCatalog?.get(method);
    if (!meta) {
      throw new PanelSdkError(
        "service_metadata_unavailable",
        `Service metadata unavailable for method '${method}'`,
      );
    }
    if (meta.acceptsSessionId && meta.acceptsExpectedEpoch) {
      return "session_and_epoch";
    }
    if (meta.acceptsSessionId) {
      return "session_id_only";
    }
    return "strip_session";
  }

  async function refreshPanels(): Promise<void> {
    const refreshServices = serverMethods().includes("services.list");
    const cur = activeSession();
    if (cur?.session_id && cur?.session_epoch) {
      await Promise.all([
        refreshWebAssets(),
        refreshSessionPanels(cur.session_id, cur.session_epoch),
        ...(refreshServices
          ? [
              refreshServiceCatalog({
                scope: "session",
                sessionId: cur.session_id,
                sessionEpoch: cur.session_epoch,
              }),
            ]
          : []),
      ]);
      return;
    }
    await Promise.all([
      refreshWebAssets(),
      refreshHostPanels(),
      ...(refreshServices ? [refreshServiceCatalog({ scope: "host" })] : []),
    ]);
  }

  function handleWebCatalogChanged(
    kind: "panels" | "assets",
    ev: WebCatalogChangedEvent | undefined,
  ): void {
    if (kind === "assets") {
      if (typeof ev?.revision === "number" && ev.revision < runtime.lastAssetsChangeRevision) {
        return;
      }
      if (typeof ev?.revision === "number") {
        runtime.lastAssetsChangeRevision = ev.revision;
      }
      void refreshWebAssets();
      if (!panelsSupported()) return;
      if (runtime.switchingSession) {
        runtime.deferredCatalogRefresh = true;
        return;
      }
      void refreshPanels();
      return;
    }

    if (typeof ev?.revision === "number" && ev.revision < runtime.lastPanelsChangeRevision) {
      return;
    }
    if (typeof ev?.revision === "number") {
      runtime.lastPanelsChangeRevision = ev.revision;
    }
    if (runtime.switchingSession) {
      runtime.deferredCatalogRefresh = true;
      return;
    }
    const cur = activeSession();
    if (serverMethods().includes("services.list")) {
      if (ev?.session_id) {
        if (cur && ev.session_id === cur.session_id) {
          void refreshServiceCatalog({
            scope: "session",
            sessionId: cur.session_id,
            sessionEpoch: cur.session_epoch,
          });
        } else {
          const prefix = `session:${ev.session_id}\u0000`;
          for (const k of runtime.serviceCatalogs.keys()) {
            if (k.startsWith(prefix)) runtime.serviceCatalogs.delete(k);
          }
          for (const [k, inflight] of runtime.inflightServicesByTarget) {
            if (k.startsWith(prefix)) {
              inflight.queued = true;
            }
          }
        }
      } else {
        void refreshServiceCatalog(
          cur?.session_id
            ? { scope: "session", sessionId: cur.session_id, sessionEpoch: cur.session_epoch }
            : { scope: "host" },
        );
      }
    }

    if (ev?.session_id) {
      if (cur && ev.session_id === cur.session_id) {
        void refreshSessionPanels(cur.session_id, cur.session_epoch);
      }
      return;
    }

    if (cur) {
      void refreshSessionPanels(cur.session_id, cur.session_epoch);
    } else {
      void refreshHostPanels();
    }
  }

  async function openPanel(panel: PanelView, _signal?: AbortSignal): Promise<OpenPanelResult> {
    if (!panel.ready) {
      throw new PanelSdkError("panel_unavailable", "Panel is not ready");
    }
    const s = activeSession();
    if (panel.scope === "session" && (!s?.session_id || !s.session_epoch)) {
      throw new PanelSdkError("session_unavailable", "No active session for session-scoped panel");
    }
    const expectedMountGen = resolveMountGeneration(panel);
    const methods = resolvePanelAllowedMethods(panel);
    const opened: OpenPanelResult = {
      instance_id: `${panel.plugin}:${panel.panel_id}:${runtime.nextPanelInstanceSeq++}`,
      mount_generation: expectedMountGen,
      entry_url: panel.entry_url ?? "",
      dist_digest: panel.dist_digest,
      methods,
    };

    runtime.activePanelInstances.set(opened.instance_id, {
      methods: new Set(opened.methods),
      scope: panel.scope,
      mountGeneration: opened.mount_generation || expectedMountGen,
    });
    return opened;
  }

  async function callPanelMethod(
    instanceId: string,
    method: string,
    params: unknown,
    callCtx: PanelCallContext,
    panel: PanelView,
  ): Promise<unknown> {
    if (callCtx.signal.aborted) {
      throw new PanelSdkError("aborted", "Panel call was aborted");
    }
    const catalogList = callCtx.binding.scope === "host" ? hostPanels() : sessionPanels();
    const livePanel = catalogList.find(
      (p) =>
        p.plugin === callCtx.binding.plugin &&
        p.panel_id === callCtx.binding.panel_id &&
        p.scope === callCtx.binding.scope,
    );
    if (!livePanel && panelsSupported() && !panelsError()) {
      throw new PanelSdkError("panel_unavailable", "Panel is no longer registered");
    }
    const activeCatalogPanel = livePanel ?? panel;
    const expectedMountGen = resolveMountGeneration(activeCatalogPanel);
    if (!activeCatalogPanel.ready || expectedMountGen !== callCtx.mountGeneration) {
      throw new PanelSdkError("stale_mount", "Panel instance is no longer active");
    }

    const instanceRec = runtime.activePanelInstances.get(instanceId);
    if (
      instanceRec &&
      (instanceRec.mountGeneration !== callCtx.mountGeneration || instanceRec.scope !== callCtx.binding.scope)
    ) {
      throw new PanelSdkError("stale_mount", "Panel instance lease no longer matches");
    }

    const allowedSet = instanceRec
      ? instanceRec.methods
      : new Set(resolvePanelAllowedMethods(activeCatalogPanel));
    if (!allowedSet.has(method)) {
      throw new PanelSdkError("method_not_allowed", `Method '${method}' is not delegated to this panel`);
    }

    if (params !== undefined && !isPlainObject(params)) {
      throw new PanelSdkError("invalid_params", "Panel RPC params must be a JSON object");
    }
    const rawParams = isPlainObject(params) ? { ...params } : {};
    let scopedParams: Record<string, unknown>;
    if (callCtx.binding.scope === "session") {
      const catalogKey = buildSessionCatalogKey(
        callCtx.binding.session_id,
        callCtx.binding.session_epoch,
      );
      const targetCatalog = runtime.serviceCatalogs.get(catalogKey);
      if (!targetCatalog?.has(method) && serverMethods().includes("services.list")) {
        await refreshServiceCatalog({
          scope: "session",
          sessionId: callCtx.binding.session_id,
          sessionEpoch: callCtx.binding.session_epoch,
        });
        if (callCtx.signal.aborted) {
          throw new PanelSdkError("aborted", "Panel call was aborted");
        }
      }
      const mode = resolveSessionMethodRouting(method, catalogKey);
      if (mode === "session_and_epoch") {
        delete rawParams.session_epoch;
        scopedParams = {
          ...rawParams,
          session_id: callCtx.binding.session_id,
          expected_epoch: callCtx.binding.session_epoch,
        };
      } else if (mode === "session_id_only") {
        delete rawParams.session_epoch;
        delete rawParams.expected_epoch;
        scopedParams = {
          ...rawParams,
          session_id: callCtx.binding.session_id,
        };
      } else {
        delete rawParams.session_id;
        delete rawParams.session_epoch;
        delete rawParams.expected_epoch;
        scopedParams = rawParams;
      }
    } else {
      if (
        rawParams.session_id !== undefined ||
        rawParams.session_epoch !== undefined ||
        rawParams.expected_epoch !== undefined
      ) {
        throw new PanelSdkError(
          "cross_session_denied",
          "Host-scoped panel cannot target session parameters",
        );
      }
      scopedParams = rawParams;
    }

    try {
      return await rpc.call(method, scopedParams, { signal: callCtx.signal });
    } catch (err) {
      if (err instanceof RpcCallError) {
        throw new PanelSdkError(err.rpcCode ?? "call_failed", err.message, err.data);
      }
      throw err;
    }
  }

  async function closePanel(instanceId: string, _reason?: string): Promise<void> {
    runtime.activePanelInstances.delete(instanceId);
  }

  function openPanelInSlot(panel: PanelView): void {
    const key = { plugin: panel.plugin, panel_id: panel.panel_id };
    if (panel.slot === "main") {
      setActiveMainPanel(key);
    } else {
      setActiveInspectorPanel(key);
    }
  }

  function closePanelSlot(slot: "main" | "inspector"): void {
    if (slot === "main") {
      setActiveMainPanel(null);
    } else {
      setActiveInspectorPanel(null);
    }
  }

  function clearSessionPanelsForTransition(): void {
    runtime.panelsFetchGenSession += 1;
    setSessionPanels([]);
    for (const [id, rec] of runtime.activePanelInstances) {
      if (rec.scope === "session") runtime.activePanelInstances.delete(id);
    }
  }

  function flushDeferredCatalogRefresh(session: LiveSession | null = activeSession()): boolean {
    if (!runtime.deferredCatalogRefresh) return false;
    runtime.deferredCatalogRefresh = false;
    void refreshWebAssets();
    if (panelsSupported()) {
      void refreshHostPanels();
      if (session?.session_id && session.session_epoch) {
        void refreshSessionPanels(session.session_id, session.session_epoch);
      }
    }
    if (serverMethods().includes("services.list")) {
      void refreshServiceCatalog(
        session?.session_id
          ? { scope: "session", sessionId: session.session_id, sessionEpoch: session.session_epoch }
          : { scope: "host" },
      );
    }
    return true;
  }

  function registerPanelHandlers(): void {
    rpc.onNotification<WebCatalogChangedEvent>("webserver/panels-changed", (ev) => {
      handleWebCatalogChanged("panels", ev);
    });
    rpc.onNotification<WebCatalogChangedEvent>("webserver/assets-changed", (ev) => {
      handleWebCatalogChanged("assets", ev);
    });
  }

  return {
    reconcileSelectedPanelsAfterRefresh,
    refreshWebAssets,
    refreshHostPanels,
    refreshSessionPanels,
    refreshServiceCatalog,
    refreshPanels,
    handleWebCatalogChanged,
    openPanel,
    callPanelMethod,
    closePanel,
    openPanelInSlot,
    closePanelSlot,
    clearSessionPanelsForTransition,
    flushDeferredCatalogRefresh,
    registerPanelHandlers,
  };
}
