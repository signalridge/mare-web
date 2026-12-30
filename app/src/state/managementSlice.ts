import { applyThemeToDocument, type ThemeSnapshot } from "@mare-web/node-renderer";
import { recordHostLocale } from "../i18n";
import { RpcCallError } from "../rpc/client";
import type {
  CommandInfo,
  ConfigDescribeResult,
  FsListEntry,
  MarkdownPresenterInfo,
  McpListServersResult,
  McpPromptInfo,
  McpResourceInfo,
  McpServerStatus,
  McpToolInfo,
  ModelInfo,
  PermissionPresetEntry,
  PermissionStateSnapshot,
  PluginsActionResult,
  PluginsListResult,
  PluginUpdateCheck,
  QueuedInput,
  SessionItem,
  StatusSnapshot,
  SubagentSummary,
  SubagentWaitResult,
  UsageSnapshot,
} from "../rpc/types";
import {
  applyReduceMotion,
  isMethodNotFoundError,
  resolvePersistedAppearanceOverride,
} from "./storeHelpers";
import type { ModelTargetScope, StoreContext } from "./storeTypes";

export function createManagementSlice(ctx: StoreContext) {
  const { rpc, signals, runtime, actions } = ctx;
  const {
    activeSession,
    sessions,
    queue,
    setQueue,
    setBusy,
    setActiveTurnId,
    setSubagents,
    setModels,
    currentModel,
    setCurrentModel,
    setCurrentEffort,
    setModelScope,
    setEffortScope,
    setUsage,
    setCommands,
    setPermission,
    setPermissionPresets,
    hostStatus,
    setHostStatus,
    setTheme,
    setMarkdownPresenters,
    panelsSupported,
    workspaceFileSearchSupported,
    setWorkspaceFileSearchSupported,
  } = signals;

  async function refreshMotionPreference(
    sessionId: string,
    transGen = runtime.sessionTransitionGen,
  ): Promise<void> {
    const myHistorySeq = runtime.promptHistorySeq;
    try {
      const res = await rpc.call<Record<string, unknown>>("options.get", {
        session_id: sessionId,
        keys: ["reduce_motion", "prompt_history"],
      });
      if (transGen !== runtime.sessionTransitionGen || activeSession()?.session_id !== sessionId) return;
      if (typeof res?.reduce_motion === "boolean") {
        applyReduceMotion(res.reduce_motion);
      }
      if (myHistorySeq === runtime.promptHistorySeq) {
        runtime.promptHistoryMode = res?.prompt_history === "memory" ? "memory" : "save";
      }
    } catch {
      // Non-fatal on older hosts
    }
  }

  function applyThemeSnapshot(snap: ThemeSnapshot | null | undefined): void {
    if (!snap || typeof snap !== "object" || !snap.styles) return;
    applyThemeToDocument(snap, undefined, resolvePersistedAppearanceOverride(snap));
    setTheme(snap);
  }

  async function refreshTheme(): Promise<void> {
    try {
      const snap = await rpc.call<ThemeSnapshot>("theme.get", {});
      applyThemeSnapshot(snap);
    } catch {
      // Non-fatal
    }
  }

  function applyLocaleSnapshot(raw: string | null | undefined): void {
    if (typeof raw !== "string" || !raw.trim()) return;
    recordHostLocale(raw);
  }

  async function refreshLocale(): Promise<void> {
    if (actions.methodExplicitlyMissing("locale.get")) return;
    try {
      const res = await rpc.call<{ locale?: string }>("locale.get", {});
      applyLocaleSnapshot(res?.locale);
    } catch {
      // Older hosts without locale.get fall back to navigator languages
    }
  }

  async function refreshMarkdownPresenters(): Promise<void> {
    try {
      const res = await rpc.call<{ data: MarkdownPresenterInfo[] }>(
        "ui.list_markdown_presenters",
        {},
      );
      setMarkdownPresenters(res.data ?? []);
    } catch {
      // Non-fatal
    }
  }

  async function refreshModels(): Promise<void> {
    try {
      const res = await rpc.call<{ data: ModelInfo[] }>("llm.list_models", {});
      setModels(res.data ?? []);
    } catch {
      // Non-fatal
    }
  }

  async function refreshCommands(): Promise<void> {
    try {
      const res = await rpc.call<{ data: CommandInfo[] }>("commands.list", {});
      setCommands(res.data ?? []);
    } catch {
      // Non-fatal
    }
  }

  async function refreshStatus(): Promise<void> {
    try {
      const res = await rpc.call<StatusSnapshot>("status.get", {});
      setHostStatus(res);
    } catch {
      // Non-fatal
    }
  }

  async function refreshModelAndUsage(
    sessionId: string,
    transGen = runtime.sessionTransitionGen,
    hintRef?: string,
  ): Promise<void> {
    const key = `${sessionId}\0${transGen}`;
    const existing = runtime.inflightModelUsage.get(key);
    if (existing) return existing;
    runtime.lastModelUsageRefresh = {
      sid: sessionId,
      ref: hintRef ?? currentModel()?.ref ?? "",
      at: Date.now(),
    };
    const req = Promise.all([
      rpc
        .call<ModelInfo>("llm.get_model", { session_id: sessionId })
        .then((m) => {
          if (transGen === runtime.sessionTransitionGen && activeSession()?.session_id === sessionId) {
            setCurrentModel(m);
            runtime.lastModelUsageRefresh = {
              sid: sessionId,
              ref: m?.ref ?? "",
              at: Date.now(),
            };
          }
        })
        .catch(() => {
          if (transGen === runtime.sessionTransitionGen && activeSession()?.session_id === sessionId) {
            setCurrentModel(null);
          }
        }),
      refreshUsage(sessionId, transGen),
    ])
      .then(() => undefined)
      .finally(() => {
        if (runtime.inflightModelUsage.get(key) === req) {
          runtime.inflightModelUsage.delete(key);
        }
      });
    runtime.inflightModelUsage.set(key, req);
    return req;
  }

  async function refreshUsage(
    sessionId: string,
    transGen = runtime.sessionTransitionGen,
  ): Promise<void> {
    try {
      const res = await rpc.call<UsageSnapshot>("usage.get", { session_id: sessionId });
      if (transGen !== runtime.sessionTransitionGen || activeSession()?.session_id !== sessionId) return;
      setUsage(res);
    } catch {
      // Non-fatal
    }
  }

  async function refreshAgentState(
    sessionId: string,
    transGen = runtime.sessionTransitionGen,
  ): Promise<void> {
    const myTurnSeq = runtime.agentTurnSeq;
    const myEffortSeq = runtime.effortChangeSeq;
    const myQueueGen = runtime.queueSyncGen;
    try {
      const res = await rpc.call<{ busy: boolean; effort?: string; turn_id?: string; queued?: number }>(
        "agent.get",
        { session_id: sessionId },
      );
      if (transGen !== runtime.sessionTransitionGen || activeSession()?.session_id !== sessionId) return;
      if (myTurnSeq === runtime.agentTurnSeq) {
        setBusy(Boolean(res.busy));
        setActiveTurnId(res.turn_id ?? null);
      }
      if (myEffortSeq === runtime.effortChangeSeq) {
        setCurrentEffort(res.effort ?? null);
      }
      if (typeof res.queued === "number" && myQueueGen === runtime.queueSyncGen) {
        if (res.queued > 0 && !runtime.hydratingSnapshot) {
          const listQueueGen = runtime.queueSyncGen;
          try {
            const qRes = await rpc.call<{ data?: QueuedInput[] }>(
              "agent.list_queue",
              { session_id: sessionId },
            );
            if (
              listQueueGen !== runtime.queueSyncGen ||
              transGen !== runtime.sessionTransitionGen ||
              activeSession()?.session_id !== sessionId
            ) {
              return;
            }
            const list = Array.isArray(qRes?.data) ? qRes.data : [];
            setQueue(actions.mergeQueueWithLocal(list, { pruneMissing: true, mode: "authoritative" }));
          } catch {
            // Non-fatal if host doesn't expose list_queue
          }
        } else if (res.queued === 0 && !runtime.hydratingSnapshot && queue().length > 0) {
          runtime.queueSyncGen += 1;
          setQueue([]);
        }
      }
    } catch {
      // Non-fatal
    }
  }

  async function refreshSubagents(
    sessionId: string,
    transGen = runtime.sessionTransitionGen,
  ): Promise<void> {
    const myGen = ++runtime.subagentsGeneration;
    const myAttachGen = runtime.attachGeneration;
    try {
      const res = await rpc.call<{ data?: SubagentSummary[] }>("subagent.list", {
        session_id: sessionId,
        limit: 50,
      });
      if (
        myGen !== runtime.subagentsGeneration ||
        myAttachGen !== runtime.attachGeneration ||
        transGen !== runtime.sessionTransitionGen ||
        activeSession()?.session_id !== sessionId
      ) {
        return;
      }
      setSubagents(Array.isArray(res?.data) ? res.data : []);
    } catch {
      if (
        myGen === runtime.subagentsGeneration &&
        myAttachGen === runtime.attachGeneration &&
        transGen === runtime.sessionTransitionGen &&
        activeSession()?.session_id === sessionId
      ) {
        setSubagents([]);
      }
    }
  }

  async function searchWorkspaceFiles(query: string): Promise<string[] | null> {
    if (!actions.hasMethod("file_ref.search") || !workspaceFileSearchSupported()) {
      return null;
    }
    const session = activeSession();
    const sid = session?.session_id;
    const cwd = session?.cwd;
    if (!sid) return [];
    try {
      const res = await rpc.call<{
        data?: Array<{ path: string; is_directory: boolean }>;
        truncated?: boolean;
      }>("file_ref.search", {
        session_id: sid,
        query,
        limit: 12,
      });
      const current = activeSession();
      if (current?.session_id !== sid || current?.cwd !== cwd) {
        return [];
      }
      return (res?.data ?? []).map((e) => e.path);
    } catch (err) {
      if (isMethodNotFoundError(err)) {
        setWorkspaceFileSearchSupported(false);
        return null;
      }
      return [];
    }
  }

  async function listWorkspaceFiles(dirPath?: string): Promise<string[]> {
    const cwd = activeSession()?.cwd ?? hostStatus()?.cwd;
    const target = dirPath
      ? dirPath.startsWith("/")
        ? dirPath
        : cwd
          ? `${cwd.replace(/\/+$/, "")}/${dirPath}`
          : dirPath
      : cwd;
    if (!target) return [];
    try {
      const res = await rpc.call<{ data?: FsListEntry[] }>("fs.list", { path: target });
      const entries = res?.data ?? [];
      return entries
        .filter((e) => !e.file_name.startsWith("."))
        .sort((a, b) => Number(b.is_directory) - Number(a.is_directory) || a.file_name.localeCompare(b.file_name))
        .map((e) => {
          const base = dirPath ? `${dirPath.replace(/\/+$/, "")}/${e.file_name}` : e.file_name;
          return e.is_directory ? `${base}/` : base;
        });
    } catch {
      return [];
    }
  }

  function applyPermissionSnapshot(res: PermissionStateSnapshot): void {
    setPermission({
      preset: res.preset,
      label: res.label,
      partial: res.partial,
      like: res.like,
      level: res.level,
      desc: res.desc,
    });
    setPermissionPresets((prev) =>
      prev.length > 0 ? prev.map((p) => ({ ...p, current: p.name === res.preset })) : prev,
    );
  }

  async function refreshPermissions(
    sessionId: string,
    expectedEpoch?: string,
    transGen = runtime.sessionTransitionGen,
  ): Promise<void> {
    const params = expectedEpoch
      ? { session_id: sessionId, expected_epoch: expectedEpoch }
      : { session_id: sessionId };
    const [getRes, listRes] = await Promise.allSettled([
      rpc.call<PermissionStateSnapshot>("permissions.get", params),
      rpc.call<{ data: PermissionPresetEntry[] }>("permissions.list", params),
    ]);
    if (transGen !== runtime.sessionTransitionGen || activeSession()?.session_id !== sessionId) return;
    if (listRes.status === "fulfilled" && Array.isArray(listRes.value?.data)) {
      setPermissionPresets(listRes.value.data);
    }
    if (getRes.status === "fulfilled" && getRes.value?.preset) {
      if (!runtime.hasLivePermission) {
        applyPermissionSnapshot(getRes.value);
      }
      return;
    }
    // Fallback for hosts before permissions.{get,list} RPCs exist.
    try {
      const opts = await rpc.call<Record<string, unknown>>("options.get", {
        session_id: sessionId,
        keys: ["plugins.permissions.preset"],
      });
      if (
        runtime.hasLivePermission ||
        transGen !== runtime.sessionTransitionGen ||
        activeSession()?.session_id !== sessionId
      ) {
        return;
      }
      if (typeof opts["plugins.permissions.preset"] === "string") {
        setPermission((p) => ({ ...p, preset: opts["plugins.permissions.preset"] as string }));
        return;
      }
      const cfg = await rpc.call<{
        options?: Record<string, { effective?: unknown }>;
      }>("config.describe", { keys: ["plugins.permissions.preset"] });
      if (
        runtime.hasLivePermission ||
        transGen !== runtime.sessionTransitionGen ||
        activeSession()?.session_id !== sessionId
      ) {
        return;
      }
      const eff = cfg?.options?.["plugins.permissions.preset"]?.effective;
      if (typeof eff === "string") {
        setPermission((p) => ({ ...p, preset: eff }));
      }
    } catch {
      // Ignore if permissions plugin is disabled
    }
  }

  async function selectModel(ref: string, target: ModelTargetScope = "global"): Promise<void> {
    const s = activeSession();
    if (!s) return;
    const gen = runtime.sessionTransitionGen;
    try {
      const model = await rpc.call<ModelInfo>("llm.set_model", {
        session_id: s.session_id,
        expected_epoch: s.session_epoch,
        ref,
        target,
        save: target === "global",
      });
      if (runtime.sessionTransitionGen !== gen || activeSession()?.session_id !== s.session_id) return;
      setModelScope(target);
      setCurrentModel(model);
      await refreshAgentState(s.session_id, gen);
      await refreshUsage(s.session_id, gen);
    } catch (err) {
      if (runtime.sessionTransitionGen === gen) {
        actions.pushToast(err instanceof Error ? err.message : String(err), "error");
      }
      throw err;
    }
  }

  async function selectEffort(effort: string, target: ModelTargetScope = "global"): Promise<void> {
    const s = activeSession();
    if (!s) return;
    const gen = runtime.sessionTransitionGen;
    try {
      await rpc.call("llm.set_effort", {
        session_id: s.session_id,
        expected_epoch: s.session_epoch,
        effort,
        target,
        save: target === "global",
      });
      if (runtime.sessionTransitionGen !== gen || activeSession()?.session_id !== s.session_id) return;
      runtime.effortChangeSeq += 1;
      setEffortScope(target);
      setCurrentEffort(effort);
    } catch (err) {
      if (runtime.sessionTransitionGen === gen) {
        actions.pushToast(err instanceof Error ? err.message : String(err), "error");
      }
      throw err;
    }
  }

  async function selectPermissionPreset(preset: string): Promise<void> {
    const s = activeSession();
    if (!s) throw new Error("No active session");
    const gen = runtime.sessionTransitionGen;
    try {
      const res = await rpc.call<PermissionStateSnapshot>("permissions.set", {
        session_id: s.session_id,
        expected_epoch: s.session_epoch,
        name: preset,
        confirm: true,
      });
      if (runtime.sessionTransitionGen !== gen || activeSession()?.session_id !== s.session_id) return;
      if (res && typeof res.preset === "string") {
        runtime.hasLivePermission = true;
        applyPermissionSnapshot(res);
        if (panelsSupported() && !runtime.switchingSession) {
          void actions.refreshHostPanels();
          if (s.session_epoch) {
            void actions.refreshSessionPanels(s.session_id, s.session_epoch);
          }
        }
      }
    } catch (err) {
      if (err instanceof RpcCallError && err.rpcCode === "cancelled") {
        return;
      }
      if (runtime.sessionTransitionGen === gen) {
        actions.pushToast(err instanceof Error ? err.message : String(err), "error");
      }
      throw err;
    }
  }

  async function listPlugins(): Promise<PluginsListResult> {
    return await rpc.call<PluginsListResult>("plugins.list", {});
  }

  async function checkPluginUpdates(names?: string[]): Promise<{ data: PluginUpdateCheck[] }> {
    return await rpc.call<{ data: PluginUpdateCheck[] }>(
      "plugins.check",
      names && names.length > 0 ? { names } : {},
    );
  }

  async function installPlugin(name: string, reload = true): Promise<PluginsActionResult> {
    return await rpc.call<PluginsActionResult>("plugins.install", { name, reload });
  }

  async function updatePlugin(
    name?: string,
    reload = true,
    stash = false,
  ): Promise<PluginsActionResult> {
    return await rpc.call<PluginsActionResult>("plugins.update", {
      ...(name ? { name } : {}),
      reload,
      ...(stash ? { stash } : {}),
    });
  }

  async function uninstallPlugin(name: string, reload = true): Promise<PluginsActionResult> {
    return await rpc.call<PluginsActionResult>("plugins.uninstall", { name, reload });
  }

  async function listMcpServers(): Promise<McpListServersResult> {
    return await rpc.call<McpListServersResult>("mcp.list_servers", {});
  }

  async function listMcpTools(server?: string): Promise<McpToolInfo[]> {
    const res = await rpc.call<{ data?: McpToolInfo[] }>(
      "mcp.list_tools",
      server ? { server } : {},
    );
    return Array.isArray(res?.data) ? res.data : [];
  }

  async function listMcpResources(
    server?: string,
  ): Promise<{ data: McpResourceInfo[]; resource_templates: McpResourceInfo[] }> {
    const res = await rpc.call<{ data?: McpResourceInfo[]; resource_templates?: McpResourceInfo[] }>(
      "mcp.list_resources",
      server ? { server } : {},
    );
    return {
      data: Array.isArray(res?.data) ? res.data : [],
      resource_templates: Array.isArray(res?.resource_templates) ? res.resource_templates : [],
    };
  }

  async function readMcpResource(
    server: string,
    uri: string,
  ): Promise<{ contents: Array<{ text?: string; blob?: string; mimeType?: string; uri?: string }> }> {
    const res = await rpc.call<{
      contents?: Array<{ text?: string; blob?: string; mimeType?: string; uri?: string }>;
    }>("mcp.read_resource", { server, uri });
    return { contents: Array.isArray(res?.contents) ? res.contents : [] };
  }

  async function listMcpPrompts(server?: string): Promise<McpPromptInfo[]> {
    const res = await rpc.call<{ data?: McpPromptInfo[] }>(
      "mcp.list_prompts",
      server ? { server } : {},
    );
    return Array.isArray(res?.data) ? res.data : [];
  }

  async function getMcpPrompt(
    server: string,
    name: string,
    args?: Record<string, string>,
  ): Promise<{ description?: string; messages: unknown[] }> {
    const res = await rpc.call<{ description?: string; messages?: unknown[] }>("mcp.get_prompt", {
      server,
      name,
      ...(args && Object.keys(args).length > 0 ? { arguments: args } : {}),
    });
    return {
      description: res?.description,
      messages: Array.isArray(res?.messages) ? res.messages : [],
    };
  }

  async function connectMcpServer(server: string): Promise<McpServerStatus> {
    return await rpc.call<McpServerStatus>("mcp.connect", { server });
  }

  async function reconnectMcpServer(server: string): Promise<McpServerStatus> {
    return await rpc.call<McpServerStatus>("mcp.reconnect", { server });
  }

  async function describeConfig(keys?: string[]): Promise<ConfigDescribeResult> {
    return await rpc.call<ConfigDescribeResult>(
      "config.describe",
      keys && keys.length > 0 ? { keys } : {},
    );
  }

  async function getOptions(keys?: string[], describe = false): Promise<Record<string, unknown>> {
    const sid = activeSession()?.session_id;
    if (!sid) throw new Error("No active session");
    return await rpc.call<Record<string, unknown>>("options.get", {
      session_id: sid,
      ...(keys && keys.length > 0 ? { keys } : {}),
      ...(describe ? { describe: true } : {}),
    });
  }

  async function setOptions(
    values: Record<string, unknown>,
    descriptors?: Record<string, { redacted?: boolean; sensitive?: boolean; effective?: unknown }>,
  ): Promise<boolean> {
    const sid = activeSession()?.session_id;
    if (!sid) throw new Error("No active session");
    const safeValues: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(values)) {
      const desc = descriptors?.[k];
      if (
        desc?.redacted ||
        desc?.sensitive ||
        desc?.effective === "[REDACTED]" ||
        v === "[REDACTED]"
      ) {
        continue;
      }
      safeValues[k] = v;
    }
    if (Object.keys(safeValues).length === 0) return false;
    await rpc.call("options.set", { session_id: sid, values: safeValues });
    return true;
  }

  async function fetchSubagentDetail(subagentId: string): Promise<{
    summary: SubagentSummary | null;
    wait: SubagentWaitResult | null;
    items: SessionItem[];
  }> {
    const sid = activeSession()?.session_id;
    if (!sid) return { summary: null, wait: null, items: [] };
    const gen = runtime.sessionTransitionGen;

    const [summaryRes, waitRes] = await Promise.allSettled([
      actions.hasMethod("subagent.get")
        ? rpc.call<SubagentSummary>("subagent.get", { session_id: sid, subagent_id: subagentId })
        : Promise.resolve(null),
      actions.hasMethod("subagent.wait")
        ? rpc.call<SubagentWaitResult>("subagent.wait", {
            session_id: sid,
            subagent_id: subagentId,
            timeout_ms: 0,
          })
        : Promise.resolve(null),
    ]);

    if (gen !== runtime.sessionTransitionGen || activeSession()?.session_id !== sid) {
      return { summary: null, wait: null, items: [] };
    }

    const summary = summaryRes.status === "fulfilled" ? summaryRes.value : null;
    const wait = waitRes.status === "fulfilled" ? waitRes.value : null;
    if (summary?.subagent_id) {
      setSubagents((prev) => {
        const idx = prev.findIndex((x) => x.subagent_id === summary.subagent_id);
        if (idx === -1) return [summary, ...prev];
        const cur = prev[idx]!;
        if (
          cur.status === summary.status &&
          cur.ended_at_ms === summary.ended_at_ms &&
          cur.label === summary.label &&
          cur.name === summary.name &&
          cur.task === summary.task &&
          cur.error === summary.error
        ) {
          return prev;
        }
        const next = prev.slice();
        next[idx] = { ...cur, ...summary };
        return next;
      });
    }

    const matchingChildSession = sessions().find(
      (s) =>
        s.parent_session_id === sid &&
        (s.session_id === subagentId ||
          (summary as (SubagentSummary & { child_session_id?: string }) | null)?.child_session_id ===
            s.session_id),
    );
    let items: SessionItem[] = [];
    if (matchingChildSession && actions.hasMethod("session.list_items")) {
      try {
        const listRes = await rpc.call<{ data?: SessionItem[] }>("session.list_items", {
          session_id: matchingChildSession.session_id,
          ...(matchingChildSession.session_epoch
            ? { expected_epoch: matchingChildSession.session_epoch }
            : {}),
          branch: "current",
          direction: "desc",
          limit: 40,
        });
        if (gen !== runtime.sessionTransitionGen || activeSession()?.session_id !== sid) {
          return { summary: null, wait: null, items: [] };
        }
        items = Array.isArray(listRes?.data) ? [...listRes.data].reverse() : [];
      } catch {
        // Non-fatal; wait/summary text remains available
      }
    }

    return { summary, wait, items };
  }

  async function steerSubagent(subagentId: string, text: string): Promise<void> {
    const sid = activeSession()?.session_id;
    const trimmed = text.trim();
    if (!sid || !trimmed) return;
    const gen = runtime.sessionTransitionGen;
    try {
      await rpc.call("subagent.steer", {
        session_id: sid,
        subagent_id: subagentId,
        text: trimmed,
      });
      if (gen !== runtime.sessionTransitionGen || activeSession()?.session_id !== sid) return;
      await refreshSubagents(sid, gen);
    } catch (err) {
      if (gen === runtime.sessionTransitionGen) {
        actions.pushToast(err instanceof Error ? err.message : String(err), "error");
      }
      throw err;
    }
  }

  async function cancelSubagent(subagentId: string): Promise<void> {
    const sid = activeSession()?.session_id;
    if (!sid) return;
    const gen = runtime.sessionTransitionGen;
    try {
      await rpc.call("subagent.cancel", {
        session_id: sid,
        subagent_id: subagentId,
      });
      if (gen !== runtime.sessionTransitionGen || activeSession()?.session_id !== sid) return;
      await refreshSubagents(sid, gen);
    } catch (err) {
      if (gen === runtime.sessionTransitionGen) {
        actions.pushToast(err instanceof Error ? err.message : String(err), "error");
      }
      throw err;
    }
  }

  return {
    refreshMotionPreference,
    applyThemeSnapshot,
    refreshTheme,
    applyLocaleSnapshot,
    refreshLocale,
    refreshMarkdownPresenters,
    refreshModels,
    refreshCommands,
    refreshStatus,
    refreshModelAndUsage,
    refreshUsage,
    refreshAgentState,
    refreshSubagents,
    listWorkspaceFiles,
    searchWorkspaceFiles,
    applyPermissionSnapshot,
    refreshPermissions,
    selectModel,
    selectEffort,
    selectPermissionPreset,
    listPlugins,
    checkPluginUpdates,
    installPlugin,
    updatePlugin,
    uninstallPlugin,
    listMcpServers,
    listMcpTools,
    listMcpResources,
    readMcpResource,
    listMcpPrompts,
    getMcpPrompt,
    connectMcpServer,
    reconnectMcpServer,
    describeConfig,
    getOptions,
    setOptions,
    fetchSubagentDetail,
    steerSubagent,
    cancelSubagent,
  };
}
